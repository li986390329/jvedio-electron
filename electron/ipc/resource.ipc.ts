// resource.ipc.ts：关键资源目录（数据库 / 图片 / 缓存 / 日志）的查看与迁移
//
// 【为什么单独一个文件】它不读 config 表（配置表本身就在可迁移的 data 目录里），
// 走的是 <userData>/resource-paths.json 这份引导配置，生命周期早于 DB。

import fs from 'fs'
import path from 'path'
import type { BrowserWindow, IpcMain } from 'electron'
import { app, dialog } from 'electron'
import { DBConnection } from '../db/connection'
import { ConfigService } from '../services/config-service'
import {
  resourcePaths,
  RESOURCE_META,
  RESOURCE_SUBDIR,
  isSameOrDescendant,
  type ResourceKind,
  type ResourcePathsSnapshot,
} from '../services/resource-paths'
import { ipcHandle } from '../utils/ipc-utils'

/**
 * 路径 + 体积，让渲染层能给出「要搬多少」的预期。
 *
 * 【exclude 的意义】统计 DataDir 时要排除嵌在它里面的 PicDir/LogDir，
 * 否则「数据库」会显示成图片的体积，四项相加还会把图片重复计一遍。
 * 排除后各项口径互斥，total 才等于真实磁盘占用。
 */
async function withStats(snapshot: ResourcePathsSnapshot, withStat = true): Promise<any> {
  const out: any = {
    paths: {}, defaults: {}, stats: {}, meta: RESOURCE_META,
    total: 0, truncated: false, statsReady: false,
  }
  const keys = (Object.keys(snapshot.paths || {}) as ResourceKind[])
  for (const k of keys) out.paths[k] = snapshot.paths[k]
  out.defaults = snapshot.defaults || {}
  if (!withStat) return out // 只要路径时立刻返回，体积留给下一段请求（几万文件要扫一会儿）

  for (const k of keys) {
    const dir = snapshot.paths[k]
    const others = keys.filter(x => x !== k).map(x => snapshot.paths[x])
    try {
      out.stats[k] = await resourcePaths.statDirAsync(dir, others)
    } catch {
      out.stats[k] = { bytes: 0, files: 0, truncated: false }
    }
  }
  out.total = keys.reduce((s, k) => s + (out.stats[k]?.bytes || 0), 0)
  out.truncated = keys.some(k => !!out.stats[k]?.truncated)
  out.statsReady = true
  return out
}

/**
 * 统一的迁移内核：先关库 → 搬运 → 写配置。
 *
 * 【顺序：子孙先搬】默认布局里 pic/log 嵌在 data 之内。若先搬 data，
 * 整棵子树（含 pic、log）会被一起卷走，轮到 pic/log 时源目录已经空了 ——
 * 结果就是图片和日志「迁移后消失」。按源路径长度降序（越深越先）即可保证
 * 子目录先离开父目录。
 *
 * 注意：这里接收的是**迁移前**的路径快照作为来源，配置必须等搬完再写，
 * 否则 before 与 want 相同，一项都不会搬。
 */
async function doMigrate(
  want: Partial<Record<ResourceKind, string>>,
  before: ResourcePathsSnapshot,
): Promise<any> {
  const keys = (Object.keys(want) as ResourceKind[]).filter(k => String(want[k] || '').trim())
  const dataDirChanged = keys.some(k => k === 'DataDir'
    && path.resolve(want.DataDir!) !== path.resolve(before.paths.DataDir))

  // 0) 先校验，避免搬到一半才发现非法（那时文件已经散落两处）
  for (const k of keys) {
    const from = before.paths[k]
    const to = path.resolve(String(want[k]).trim())
    if (!from) continue
    if (isSameOrDescendant(to, from)) {
      throw new Error(`「${k}」的目标目录不能位于源目录之内：${to}`)
    }
  }

  // 1) 关掉所有 SQLite 句柄：Windows 上打开的文件无法移动
  if (dataDirChanged) {
    try { DBConnection.closeAll() } catch { /* 关闭失败不阻断 */ }
    try { ConfigService.clearCache() } catch { /* 同上 */ }
  }

  // 2) 逐项搬运（源目录不存在就只写配置，等价于「换个新位置重新开始」）
  const ordered = keys.slice().sort(
    (a, b) => path.resolve(before.paths[b] || '').length - path.resolve(before.paths[a] || '').length,
  )
  const moved: Record<string, { from: string; to: string }> = {}
  for (const k of ordered) {
    const to = String(want[k] || '').trim()
    const from = before.paths[k]
    if (!from || path.resolve(from) === path.resolve(to)) continue
    // 这里刻意不预先统计体积：几万文件的目录扫一遍要好几秒，
    // 而搬运本身（同盘 rename）只要几十毫秒，不该让统计喧宾夺主
    try { fs.mkdirSync(to, { recursive: true }) } catch { /* 建不了会在搬运时报错 */ }
    resourcePaths.moveContents(from, to)
    moved[k] = { from, to }
  }

  // 3) 写配置（必须在搬运之后，见函数注释）。路径变了 → 体积缓存自然失效
  const snap = resourcePaths.setDirs(want)
  return { ok: true, data: await withStats(snap), moved, needRestart: dataDirChanged }
}

export function registerResourceIpc(
  ipcMain: IpcMain,
  getMainWindow: () => BrowserWindow | null = () => null,
): void {
  /**
   * 当前生效路径 + 各项体积。
   * `stats: false` 时只回路径（毫秒级），体积由下一段请求补 —— 大图片目录
   * 扫一遍要一两秒，不该让「打开设置页」卡在那里等。
   */
  ipcHandle(ipcMain, 'resource:get', async (_e, opts?: { stats?: boolean }) => {
    try {
      return { ok: true, data: await withStats(resourcePaths.snapshot(), opts?.stats !== false) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 打开系统目录选择框（返回用户选中的路径，取消则 undefined） */
  ipcHandle(ipcMain, 'resource:pickDir', async (_e, opts?: { title?: string; defaultPath?: string }) => {
    try {
      const win = getMainWindow()
      const res = await dialog.showOpenDialog(win || undefined!, {
        title: opts?.title || '选择目录',
        defaultPath: opts?.defaultPath || app.getPath('documents'),
        properties: ['openDirectory', 'createDirectory'],
      })
      if (res.canceled || !res.filePaths?.length) return { ok: true, data: null }
      return { ok: true, data: res.filePaths[0] }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 只改路径、不搬文件（适合「新目录是空的，我从头开始」） */
  ipcHandle(ipcMain, 'resource:set', async (_e, patch?: Partial<Record<ResourceKind, string>>) => {
    try {
      const p = (patch || {}) as Partial<Record<ResourceKind, string>>
      const before = resourcePaths.snapshot()
      // 只有真的换了位置才要求重启，否则「点一下恢复默认又取消」也会弹重启提示
      const dataDirChanged = !!p.DataDir && path.resolve(p.DataDir) !== path.resolve(before.paths.DataDir)
      const snap = resourcePaths.setDirs(p)
      return { ok: true, data: await withStats(snap), needRestart: dataDirChanged }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 一键设定根目录：四项统一挂到同一个根下（不搬文件） */
  ipcHandle(ipcMain, 'resource:setRoot', async (_e, root?: string) => {
    try {
      const before = resourcePaths.snapshot()
      const snap = resourcePaths.setRoot(String(root || ''))
      const dataDirChanged = path.resolve(snap.paths.DataDir) !== path.resolve(before.paths.DataDir)
      return { ok: true, data: await withStats(snap), needRestart: dataDirChanged }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 迁移：把旧目录的内容搬到新目录，然后写入配置。
   * 数据库目录变化涉及已打开的 SQLite 句柄 —— 先 closeAll + 清配置缓存，
   * 搬完由渲染层决定是否重启（needRestart=true 时进程内还有旧路径的缓存状态）。
   */
  ipcHandle(ipcMain, 'resource:migrate', async (
    _e, patch?: Partial<Record<ResourceKind, string>>,
  ) => {
    try {
      return await doMigrate(
        (patch || {}) as Partial<Record<ResourceKind, string>>,
        resourcePaths.snapshot(),
      )
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 一键迁移到根目录：四项统一挂到同一个根下，**并把已有数据搬过去**。
   *
   * 【为什么不能前端先 setRoot 再 migrate】setRoot 会立刻改写配置，
   * 之后再调 migrate 时读到的「当前路径」已经是新路径，from === to，
   * 于是每一项都被跳过 —— 表现是「提示迁移成功，但数据一件都没动」。
   * 迁移必须在一个接口里完成：先取旧快照、搬完再写配置。
   */
  ipcHandle(ipcMain, 'resource:migrateRoot', async (_e, root?: string) => {
    try {
      const r = String(root || '').trim()
      if (!r) throw new Error('根目录为空')
      const want: Partial<Record<ResourceKind, string>> = {}
      for (const k of Object.keys(RESOURCE_SUBDIR) as ResourceKind[]) {
        want[k] = path.join(r, RESOURCE_SUBDIR[k])
      }
      return await doMigrate(want, resourcePaths.snapshot())
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 在资源管理器里打开某个资源目录（便于用户自己查看/清理） */
  ipcHandle(ipcMain, 'resource:openDir', async (_e, kind?: ResourceKind) => {
    try {
      const k = (kind || 'DataDir') as ResourceKind
      const dir = resourcePaths.getDir(k)
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const { shell } = require('electron')
      shell.openPath(dir)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
