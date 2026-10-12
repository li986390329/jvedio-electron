// 资源路径服务 ResourcePaths
//
// 【要解决的问题】数据库、刮削图片、发现页缓存、日志默认全落在
// app.getPath('userData') —— Windows 上就是 C:\Users\<user>\AppData\Roaming\...。
// 图片与缓存动辄几个 GB，C 盘被吃满后系统都会变卡，而此前没有任何办法挪走。
//
// 【关键设计：引导文件必须放在 data 目录之外】
//   配置本身也存在 SQLite（app_configs.sqlite）里，而 SQLite 就在 data 目录里。
//   若把「data 目录在哪」写进库内，就形成鸡生蛋：要先打开库才知道库在哪。
//   因此这份配置单独落在 <userData>/resource-paths.json —— 位置固定、先于 DB 读取。
//
// 【迁移语义】
//   · 迁移 = 把旧目录的内容**搬**到新目录（同盘用 rename，跨盘用复制后删源）
//   · 数据库目录变化会影响所有已打开的 SQLite 句柄 → 必须先 closeAll，
//     搬完再写配置，并清掉 ConfigService 的缓存（它持有 config DB 的 repo）
//   · 数据库迁移后需要重启进程：运行中还有大量模块按旧路径缓存了信息，
//     硬切换会出现「读写到一半换库」。图片/缓存/日志则即时生效。
//
// 这个模块**故意不 import 任何 DB / config 模块**：它要在最早期被加载，
// 一旦引入 DBConnection 就会形成循环依赖。

import fs from 'fs'
import path from 'path'
import { app } from 'electron'
/**
 * 这里**不能** import log-service：log-service 也要读本模块来决定日志目录，
 * 两者互相引入会形成循环依赖（模块初始化顺序不定，拿到 undefined）。
 * 直接用 electron-log，它自己不依赖任何本项目的服务。
 */
import log from 'electron-log'

/** 四项关键资源。RootDir 只是「一键设定」的快捷方式，真正生效的是这四项 */
export type ResourceKind = 'DataDir' | 'PicDir' | 'CacheDir' | 'LogDir'

export interface ResourcePathsConfig {
  /** 数据库（app_datas.sqlite / app_configs.sqlite 及备份） */
  DataDir: string
  /** 刮削图片（海报 / 缩略图 / 预览 / 截图 / GIF / 演员头像） */
  PicDir: string
  /** 发现页与刮削缓存 */
  CacheDir: string
  /** 日志 */
  LogDir: string
}

/** snapshot 的返回结构：生效路径与默认路径分开装，避免与「配置本身」混淆 */
export interface ResourcePathsSnapshot {
  /** 当前生效路径（空配置已展开为默认位置） */
  paths: ResourcePathsConfig
  /** 对应的默认位置，用于 UI 判断「是否已自定义」 */
  defaults: ResourcePathsConfig
}

/**
 * 「一键设定根目录」时各项在根下的子目录名。
 * 刻意用**平铺**而不是沿用默认的嵌套（默认图片在 data/pic 下）：
 * 迁移时若仍嵌套，搬 DataDir 会把 PicDir 一起卷走，两个配置项就互相打架了。
 */
export const RESOURCE_SUBDIR: Record<ResourceKind, string> = {
  DataDir: 'data',
  PicDir: 'pic',
  CacheDir: 'cache',
  LogDir: 'log',
}

/**
 * 默认位置：**必须与改造前的实际位置逐字一致**，否则升级后所有人的
 * 图片和数据库会「凭空消失」（其实是换了个目录）。
 */
const DEFAULT_RELATIVE: Record<ResourceKind, string> = {
  DataDir: 'data',
  PicDir: path.join('data', 'pic'),
  CacheDir: 'discovery',
  LogDir: path.join('data', 'log'),
}

export const RESOURCE_META: {
  key: ResourceKind
  label: string
  desc: string
}[] = [
  { key: 'DataDir',  label: '数据库',   desc: '影片信息库（app_datas.sqlite）与配置库，迁移后需要重启应用' },
  { key: 'PicDir',   label: '刮削图片', desc: '海报 / 缩略图 / 预览图 / 截图 / GIF / 演员头像' },
  { key: 'CacheDir', label: '发现缓存', desc: '「发现」栏目的榜单缓存与演员源索引' },
  { key: 'LogDir',   label: '日志',     desc: '运行日志与 mpv 日志' },
]

function emptyConfig(): ResourcePathsConfig {
  return { DataDir: '', PicDir: '', CacheDir: '', LogDir: '' }
}

/**
 * child 是否就是 parent 本身、或位于 parent 之内。
 * Windows 路径大小写不敏感，比较前统一小写。
 */
export function isSameOrDescendant(child: string, parent: string): boolean {
  const c = path.resolve(child)
  const p = path.resolve(parent)
  const ci = process.platform === 'win32' ? c.toLowerCase() : c
  const pi = process.platform === 'win32' ? p.toLowerCase() : p
  if (ci === pi) return true
  const rel = path.relative(pi, ci)
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** 默认位置：<userData>/<相对路径>。配置留空即表示「用默认位置」 */
function defaultDir(kind: ResourceKind): string {
  try {
    return path.join(app.getPath('userData'), DEFAULT_RELATIVE[kind])
  } catch {
    return path.join(process.cwd(), DEFAULT_RELATIVE[kind])
  }
}

class ResourcePathsService {
  private loaded = false
  private cfg: ResourcePathsConfig = emptyConfig()

  /** 引导文件路径：固定在 userData 根，不随任何资源目录变动 */
  private file(): string {
    try {
      return path.join(app.getPath('userData'), 'resource-paths.json')
    } catch {
      return path.join(process.cwd(), 'resource-paths.json')
    }
  }

  private load(): ResourcePathsConfig {
    if (this.loaded) return this.cfg
    this.cfg = emptyConfig()
    try {
      const f = this.file()
      if (fs.existsSync(f)) {
        const obj = JSON.parse(fs.readFileSync(f, 'utf-8')) as Partial<ResourcePathsConfig>
        for (const k of Object.keys(this.cfg) as ResourceKind[]) {
          const v = String((obj as any)?.[k] || '').trim()
          if (v) this.cfg[k] = v
        }
      }
    } catch (e: any) {
      log.warn('[ResourcePaths] 读取资源路径配置失败，回落默认位置：', e?.message || e)
    }
    this.loaded = true
    return this.cfg
  }

  private persist(): void {
    try {
      const f = this.file()
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify(this.cfg, null, 2), 'utf-8')
    } catch (e: any) {
      log.error('[ResourcePaths] 写入资源路径配置失败：', e?.message || e)
      throw new Error('保存资源路径失败：' + (e?.message || e))
    }
  }

  /** 取某项资源的当前目录（已确保存在） */
  getDir(kind: ResourceKind): string {
    const cfg = this.load()
    const dir = cfg[kind] || defaultDir(kind)
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    } catch { /* 只读盘等异常情况：调用方会在真正写文件时报错 */ }
    return dir
  }

  /** 用户是否自定义过（用于 UI 展示「默认 / 自定义」） */
  isCustom(kind: ResourceKind): boolean {
    return !!this.load()[kind]
  }

  /**
   * 全部生效路径（含默认值展开）与默认位置，供 UI 展示。
   *
   * 【为什么是 { paths, defaults } 而不是平铺】
   * 平铺形态下调用方极易写成 `snap.paths.DataDir` 或 `snap.DataDir` 两种写法混用，
   * 一旦取错就整个 stats/paths 变空（曾因此让「共占用」恒显示 0 B）。
   * 结构化后两种语义不再可能取串。
   */
  snapshot(): ResourcePathsSnapshot {
    const cfg = this.load()
    const out = emptyConfig()
    const def = emptyConfig()
    for (const k of Object.keys(out) as ResourceKind[]) {
      out[k] = cfg[k] || defaultDir(k)
      def[k] = defaultDir(k)
    }
    return { paths: out, defaults: def }
  }

  /** 根数据集路径（DBConnection 用） */
  getDataDir(): string { return this.getDir('DataDir') }
  getPicDir(): string { return this.getDir('PicDir') }
  getCacheDir(): string { return this.getDir('CacheDir') }
  getLogDir(): string { return this.getDir('LogDir') }

  /**
   * 设定路径（只写配置，不搬文件）。
   * 传空字符串 = 恢复该项到默认位置。
   */
  setDirs(patch: Partial<Record<ResourceKind, string>>): ResourcePathsSnapshot {
    this.load()
    for (const [k, v] of Object.entries(patch) as [ResourceKind, string][]) {
      this.cfg[k] = String(v || '').trim()
    }
    // 目录不存在就先建好，避免「配了却写不进去」
    for (const k of Object.keys(this.cfg) as ResourceKind[]) {
      const dir = this.cfg[k] || defaultDir(k)
      if (!fs.existsSync(dir)) {
        try { fs.mkdirSync(dir, { recursive: true }) } catch { /* 让后续写操作报错 */ }
      }
    }
    this.persist()
    return this.snapshot()
  }

  /** 一键设定：四项统一挂到同一个根目录下 */
  setRoot(root: string): ResourcePathsSnapshot {
    const r = String(root || '').trim()
    if (!r) throw new Error('根目录为空')
    const patch: Partial<Record<ResourceKind, string>> = {}
    for (const k of Object.keys(RESOURCE_SUBDIR) as ResourceKind[]) {
      patch[k] = path.join(r, RESOURCE_SUBDIR[k])
    }
    return this.setDirs(patch)
  }

  /**
   * 统计某个目录的体积与文件数（迁移前给用户一个「要搬多少」的预期）。
   *
   * 【exclude：为什么必须能排除子目录】
   * 默认布局里 PicDir=data/pic、LogDir=data/log 都嵌在 DataDir=data 之内。
   * 若不做排除，「数据库」这一项会显示成 2.3 GB（其实是图片的体积），
   * 四项相加的「共占用」更是把图片和日志各算了两遍 —— 4.6 GB vs 实际 2.36 GB。
   * 排除掉挂在自己下面的其它资源目录后，各项口径互斥，总和才等于真实磁盘占用。
   *
   * 【maxFiles：为什么要设上限】
   * 这是同步遍历，跑在主进程上。图片目录动辄几万个文件，真跑满会让界面卡住；
   * 超过上限就停止并标记 truncated，宁可显示「> N 个文件」也不能冻结 UI。
   */
  statDir(
    dir: string,
    exclude?: string[],
    maxFiles = 60000,
  ): { bytes: number; files: number; truncated: boolean } {
    const { root, exAbs } = this.statScope(dir, exclude)
    const hit = this.statCacheGet(root, exAbs, maxFiles)
    if (hit) return hit

    let bytes = 0
    let files = 0
    let truncated = false
    for (const size of this.scanFiles(root, exAbs, maxFiles)) {
      bytes += size
      files++
      if (files >= maxFiles) { truncated = true; break }
    }
    const val = { bytes, files, truncated }
    this.statCacheSet(root, exAbs, maxFiles, val)
    return val
  }

  /**
   * 异步版统计：每扫若干个文件就让出一次事件循环。
   *
   * 【为什么需要】实测用户库 2.9 万个图片文件，同步遍历要 ~2 秒 —— 这段时间
   * 主进程无法响应**任何** IPC（不只是设置页），整应用都像卡住。
   * 分片后每次只占 ~100ms，其余时间主进程照常处理请求。
   */
  async statDirAsync(
    dir: string,
    exclude?: string[],
    maxFiles = 60000,
  ): Promise<{ bytes: number; files: number; truncated: boolean }> {
    const { root, exAbs } = this.statScope(dir, exclude)
    const hit = this.statCacheGet(root, exAbs, maxFiles)
    if (hit) return hit

    let bytes = 0
    let files = 0
    let truncated = false
    let since = 0
    for (const size of this.scanFiles(root, exAbs, maxFiles)) {
      bytes += size
      files++
      if (files >= maxFiles) { truncated = true; break }
      if (++since >= 1500) { since = 0; await new Promise<void>(r => setImmediate(r)) }
    }
    const val = { bytes, files, truncated }
    this.statCacheSet(root, exAbs, maxFiles, val)
    return val
  }

  /** 统计范围：根目录 + 需要排除的子树（只排除挂在自己下面的） */
  private statScope(dir: string, exclude?: string[]): { root: string; exAbs: string[] } {
    const root = path.resolve(dir)
    const lower = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)
    const rootL = lower(root)
    const exAbs = (exclude || [])
      .map(x => path.resolve(x))
      // 只排除挂在自己下面的；祖先目录或无关目录不生效。
      // 与自己相同的也要丢掉 —— 否则「排除自己」会把所有子目录一起排除掉。
      .filter(x => lower(x) !== rootL && isSameOrDescendant(x, root))
    return { root, exAbs }
  }

  /** 逐文件产出体积。DFS 用显式栈，调用方决定同步跑完还是分批次跑 */
  private *scanFiles(root: string, exAbs: string[], maxFiles: number): Generator<number> {
    const stack: { d: string; depth: number }[] = [{ d: root, depth: 0 }]
    while (stack.length) {
      const cur = stack.pop()!
      if (cur.depth > 6) continue
      const dAbs = path.resolve(cur.d)
      if (cur.depth > 0 && exAbs.some(x => isSameOrDescendant(dAbs, x))) continue
      let entries: fs.Dirent[] = []
      try { entries = fs.readdirSync(cur.d, { withFileTypes: true }) } catch { continue }
      for (const e of entries) {
        const p = path.join(cur.d, e.name)
        try {
          if (e.isDirectory()) stack.push({ d: p, depth: cur.depth + 1 })
          else { const s = fs.statSync(p); yield s.size }
        } catch { /* 权限/占用跳过 */ }
      }
    }
  }

  /** 体积缓存：同一组路径 60 秒内不重复扫描（设置页反复开关不必每次等 2 秒） */
  private statCache = new Map<string, { at: number; val: { bytes: number; files: number; truncated: boolean } }>()
  private statCacheKey(root: string, exAbs: string[], maxFiles: number): string {
    return `${root}|${exAbs.slice().sort().join(';')}|${maxFiles}`
  }
  private statCacheGet(root: string, exAbs: string[], maxFiles: number) {
    const hit = this.statCache.get(this.statCacheKey(root, exAbs, maxFiles))
    if (hit && Date.now() - hit.at < 60000) return hit.val
    return null
  }
  private statCacheSet(root: string, exAbs: string[], maxFiles: number, val: any): void {
    this.statCache.set(this.statCacheKey(root, exAbs, maxFiles), { at: Date.now(), val })
  }

  /**
   * 把旧目录内容搬到新目录。
   * 同盘 rename（秒级）；跨盘只能复制（慢，但给出进度回调）。
   * 已存在的同名文件以目标为准（保留目标，跳过），避免半途失败留下两份。
   */
  moveContents(from: string, to: string, onProgress?: (done: number, total: number) => void): void {
    if (!from || !to) return
    const fromAbs = path.resolve(from)
    const toAbs = path.resolve(to)
    if (fromAbs === toAbs) return
    if (!fs.existsSync(fromAbs)) return
    // 目标在源之内（如把 data 迁到 data/backup）：搬的过程中会把自己吃掉，直接拒绝
    if (isSameOrDescendant(toAbs, fromAbs)) {
      throw new Error(`目标目录不能位于源目录之内：${toAbs}`)
    }

    // 先尝试整目录 rename：同一卷上是原子操作，最快且不会留下半成品。
    // 【注意顺序】必须**先于** mkdirSync(toAbs) —— 一旦目标被建出来，
    // `!existsSync(toAbs)` 就恒为 false，rename 分支永远进不来，
    // 同盘迁移会退化成逐文件复制（几万个文件，慢一个数量级）。
    if (!fs.existsSync(toAbs)) {
      try {
        fs.mkdirSync(path.dirname(toAbs), { recursive: true })
        fs.renameSync(fromAbs, toAbs)
        return
      } catch { /* 跨卷 rename 抛 EXDEV：落到下面的逐项复制 */ }
    } else {
      // 目标是个空目录（多半是 setDirs 预建的）：先删掉它，rename 才有位置可去
      try {
        if (fs.readdirSync(toAbs).length === 0) {
          fs.rmdirSync(toAbs)
          fs.renameSync(fromAbs, toAbs)
          return
        }
      } catch { /* 非空或 rename 失败：走合并复制 */ }
    }

    fs.mkdirSync(toAbs, { recursive: true })
    const entries = fs.readdirSync(fromAbs, { withFileTypes: true })
    let done = 0
    for (const e of entries) {
      const src = path.join(fromAbs, e.name)
      const dst = path.join(toAbs, e.name)
      try {
        if (e.isDirectory()) {
          fs.mkdirSync(dst, { recursive: true })
          this.moveDirRecursive(src, dst)
        } else if (!fs.existsSync(dst)) {
          fs.copyFileSync(src, dst)
        }
      } catch (err: any) {
        log.warn('[ResourcePaths] 迁移失败', src, err?.message || err)
      }
      done++
      onProgress?.(done, entries.length)
    }
    // 源目录已全部搬走（或已存在），删掉源。删不掉不算失败 —— 数据已在新位置
    try { fs.rmSync(fromAbs, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }

  private moveDirRecursive(src: string, dst: string): void {
    fs.mkdirSync(dst, { recursive: true })
    let entries: fs.Dirent[] = []
    try { entries = fs.readdirSync(src, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const s = path.join(src, e.name)
      const d = path.join(dst, e.name)
      try {
        if (e.isDirectory()) this.moveDirRecursive(s, d)
        else if (!fs.existsSync(d)) fs.copyFileSync(s, d)
      } catch { /* 单个文件失败不拖垮整体 */ }
    }
  }
}

export const resourcePaths = new ResourcePathsService()
export default resourcePaths
