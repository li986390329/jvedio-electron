/**
 * image-proxy-service —— 发现页图片代理/缓存领域逻辑（P1-3 从 discovery.ipc.ts 原样迁出）
 * ----------------------------------------------------------------------------
 * 此前约 400 行图像领域逻辑（魔数校验、DMM 占位图识别、验证 memo、缓存键迁移、
 * 防盗链重试、头像并发池）长在 IPC handler 里并直连 HttpClient —— handler 只应编排。
 * 本模块把这些规则收成单一真源：netflav / javdb 两套「单张代理 + 批量预检」
 * 共用同一套「文件名规则 + 有效性判定 + 占位图自愈」。
 *
 * 迁出约定：函数体为 discovery.ipc.ts 原实现逐行搬运，行为不变；
 * 头像批量补全的进度经 onProgress 回调交还 IPC 层 emit（编排留在 IPC）。
 */
import * as fsMod from 'fs'
import * as pathMod from 'path'
import * as cryptoMod from 'crypto'
import { app } from 'electron'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'
import { discoveryService } from './discovery-service'
import { fetchImageBuffer, withImageSlot } from './image-fetch-core'

/**
 * 图片魔数（JPEG/PNG/WEBP/GIF）。用来识别被文本解码写坏的缓存文件，
 * 让它们自动重新下载 —— 旧代理只判断「文件存在」，坏图一旦落盘就永远修不回来。
 */
function hasImageMagic(buf: Buffer): boolean {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true
  const head = buf.slice(0, 12).toString('ascii')
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return true
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return true
  // AVIF：imgur 对现代 UA 会把 .jpg 请求回成 AVIF（浏览器能显示，旧魔数表不认 →
  // 误判「响应不是有效图片」→ 头像/封面全失败）。ISO BMFF 头 ftyp + avif/avis/mif1。
  if (buf.length >= 12 && buf.slice(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.slice(8, 12).toString('ascii')
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1') return true
  }
  return false
}

function isValidImageFile(file: string): boolean {
  try {
    if (!fsMod.existsSync(file) || fsMod.statSync(file).size < 64) return false
    const fd = fsMod.openSync(file, 'r')
    try {
      const head = Buffer.alloc(12)
      fsMod.readSync(fd, head, 0, 12, 0)
      return hasImageMagic(head)
    } finally { fsMod.closeSync(fd) }
  } catch { return false }
}

/** DMM 对不存在的封面路径不返回 404，而是 HTTP 200 + 一张很小的
 *  "Now Printing" 占位 JPEG。历史反推封面把这类坏图落了盘，魔数检查发现不了，
 *  这里按「DMM 域 + 体积/内容指纹」识别，让缓存自愈重下、重下仍是占位就判失败回落占位块。
 *  【2026-11-15 两轮校准】竖版占位图实测 19378 字节（31 个缓存文件中招）→ md5 黑名单精确命中；
 *  但阈值一度调到 24KB，误杀 18KB 级的 dmm 真头像（actjpgs）——回退 14KB，占位图的
 *  大变体一律靠 md5 指纹（内容恒定，比体积可靠），体积只兜底旧的小横版变体。 */
const DMM_PLACEHOLDER_MAX = 14 * 1024
/** 已知 "Now Printing" 占位图的 md5（发现新变体时往这里补） */
const DMM_PLACEHOLDER_MD5 = new Set([
  '8c6455760bf9c0c487142280fcef1877', // 竖版 600x765（19378 字节，用户缓存中 31 个）
])
function isDmmHost(url: string): boolean { return /dmm\.co\.jp/i.test(url) }
/** 【关键】"Now Printing" 占位图只出现在番号封面路径 pics.dmm.co.jp/digital/video/...，
 *  女优头像是 pics.dmm.co.jp/mono/actjpgs/xxx.jpg（真实小图，常 <14KB）。
 *  旧逻辑对所有 dmm 域的小 JPEG 一律判占位 → actjpgs 头像被全部误杀（用户反馈「头像一直加载失败」）。
 *  体积启发式必须限定封面路径；内容 md5 指纹仍对全 dmm 域生效（恒定内容，误伤概率极低）。 */
function isDmmCoverUrl(url: string): boolean { return /pics\.dmm\.co\.jp\/digital\/video\//i.test(url) }
function md5Of(buf: Buffer): string {
  return cryptoMod.createHash('md5').update(buf).digest('hex')
}
/** 【性能关键】占位图内容恒定为 ~19KB，体积上限超过这个值就绝不可能是占位图。
 *  命中缓存时若对每个大图都 readFileSync(整文件)+md5（缓存中位数 172KB、最大 1.3MB），
 *  120 张片单封面重的图片代理会卡在同步 IO 上 —— 用户反馈「缓存了却秒不开」的直接原因。
 *  设 32KB 硬上限：只有小图才值得算内容指纹，大图直接判「非占位」零读取。 */
const DMM_MD5_SCAN_MAX = 32 * 1024
function isDmmPlaceholderBuffer(buf: Buffer, url: string): boolean {
  if (!isDmmHost(url) || !Buffer.isBuffer(buf) || buf.length === 0) return false
  // 体积启发式只用于番号封面（digital/video），绝不能碰女优头像（mono/actjpgs）
  if (isDmmCoverUrl(url) && buf.length < DMM_PLACEHOLDER_MAX && buf[0] === 0xff && buf[1] === 0xd8) return true
  if (buf.length > DMM_MD5_SCAN_MAX) return false // 大图不可能命中已知小占位图，跳过 md5
  return DMM_PLACEHOLDER_MD5.has(md5Of(buf))
}
function isDmmPlaceholderFile(file: string, url: string): boolean {
  if (!isDmmHost(url)) return false
  try {
    const stat = fsMod.statSync(file)
    if (isDmmCoverUrl(url) && stat.size < DMM_PLACEHOLDER_MAX) {
      const head = Buffer.alloc(3)
      const fd = fsMod.openSync(file, 'r')
      try { fsMod.readSync(fd, head, 0, 3, 0) } finally { fsMod.closeSync(fd) }
      return head[0] === 0xff && head[1] === 0xd8
    }
    // 只有小图才读全文算指纹；32KB 以上的真封面一律跳过（避免同步读大文件拖慢每页 120 张图）
    if (stat.size > DMM_MD5_SCAN_MAX) return false
    const buf = fsMod.readFileSync(file)
    return DMM_PLACEHOLDER_MD5.has(md5Of(buf))
  } catch { return false }
}

/** 【性能】图片验证 memo：file → stat 签名（mtime+size）。签名未变 = 有效且非占位，零读取直放行。
 *  此前每张图片请求都 stat+openSync 读魔数（+mkdirSync）——年度片单一页 120 张封面
 *  全部同步 IO 堆在主进程，渲染层等图、界面卡顿。文件被删/重写（占位图清理）后签名失配自动重验。 */
const imageValidMemo = new Map<string, string>()
function isValidImageCached(file: string, url: string): boolean {
  try {
    const stat = fsMod.statSync(file)
    if (stat.size < 64) return false
    const sig = `${Math.round(stat.mtimeMs)}:${stat.size}`
    if (imageValidMemo.get(file) === sig) return true
    if (!isValidImageFile(file) || isDmmPlaceholderFile(file, url)) return false
    imageValidMemo.set(file, sig)
    return true
  } catch { return false }
}
function invalidateImageMemo(file: string): void {
  imageValidMemo.delete(file)
}

/** 由 key + url 计算本地缓存文件绝对路径。单独抽出供单张代理与批量预检共用，
 *  保证两处文件名规则完全一致（否则预检查到 file://、单张却另存一份，缓存永远对不上）。 */
function netflavImageFile(key: string, url: string): string {
  const dir = pathMod.join(app.getPath('userData'), 'imgcache', 'netflav')
  const ext = url.match(/\.(jpe?g|png|webp|gif)(?:[?#]|$)/i)?.[1] || 'jpg'
  const safeKey = key.startsWith('actress:')
    ? 'ava-' + cryptoMod.createHash('md5').update(key).digest('hex').slice(0, 16)
    : (key || pathMod.basename(url, pathMod.extname(url)))
  return pathMod.join(dir, `${safeKey}.${ext}`.replace(/[<>:"|?*\\/]/g, '_'))
}

/** JavDB 封面缓存路径（imgcache/javdb/{videoId}.{ext}，键即 /v/{code} 路径码）。
 *  与 netflav 同一套「单张代理 + 批量预检共用文件名」规则。 */
function javdbImageFile(key: string, url: string): string {
  const dir = pathMod.join(app.getPath('userData'), 'imgcache', 'javdb')
  const ext = url.match(/\.(jpe?g|png|webp|gif)(?:[?#]|$)/i)?.[1] || 'jpg'
  const safeKey = (key || pathMod.basename(url, pathMod.extname(url)))
  return pathMod.join(dir, `${safeKey}.${ext}`.replace(/[<>:"|?*\\/]/g, '_'))
}

/** 兼容迁移（2026-11-21 plKey 加 URL 指纹）：旧文件名 pl_{code}_{i} 的已本地化片单封面
 *  在新键（pl:{code}:{i}:{tag}）下会永远 miss 而整批重复下载。新文件无效且 key 形如
 *  pl:{code}:{i}:{tag} 时检查旧名文件——有效则重命名为新键文件（自愈迁移，
 *  仅 pl- 键生效，actress:/videoId 等其他键不受影响）。 */
function netflavImageFileWithMigration(key: string, url: string): string {
  const file = netflavImageFile(key, url)
  if (isValidImageCached(file, url)) return file
  const m = key.match(/^pl:([^:]+):(\d+):/)
  if (!m) return file
  const legacy = netflavImageFile(`pl:${m[1]}:${m[2]}`, url)
  if (legacy !== file && isValidImageCached(legacy, url)) {
    try {
      fsMod.mkdirSync(pathMod.dirname(file), { recursive: true })
      fsMod.renameSync(legacy, file)
      invalidateImageMemo(legacy)
      return file
    } catch { return legacy /* 迁移失败就地用旧文件（预检仍能命中） */ }
  }
  return file
}

/* ==================== 单张代理 / 批量预检 ==================== */

type ImageResult = { ok: boolean; data?: { file: string }; error?: string }

/** Netflav 图片代理：命中缓存零读取直回；未命中走 getBuffer（【关键】必须 getBuffer：
 *  HttpClient.get() 把响应当 UTF-8 文本解码，JPEG 非 ASCII 字节变 U+FFFD 不可逆，
 *  落盘的是损坏文件 —— 这是「几个 Tab 下影片图片都不对」的根因）+ 魔数校验 + 落盘。 */
export async function resolveNetflavImage(url: string, key: string): Promise<ImageResult> {
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: '非法图片地址' }
  try {
    // 带 pl- 旧文件名迁移：已本地化的封面换键后直接命中，不重复下载
    const file = netflavImageFileWithMigration(key, url)
    // 【memo 命中】签名未变 = 有效且非占位：零读取直放行（mkdirSync 也省掉）。
    // 魔数校验仅在 memo 失配（首次/文件被删重写）时执行，坏图仍自动重下。
    if (isValidImageCached(file, url)) return { ok: true, data: { file } }
    const dir = pathMod.join(app.getPath('userData'), 'imgcache', 'netflav')
    fsMod.mkdirSync(dir, { recursive: true })
    const placeholder = isDmmPlaceholderFile(file, url)
    if (!isValidImageFile(file) || placeholder) {
      if (placeholder) { try { fsMod.unlinkSync(file) } catch { /* ignore */ } invalidateImageMemo(file) }
      // 【镜像源防盗链重试】女优作品列表后段混有 7mmtv/99av 等镜像站的封面，
      //  它们做 Referer 防盗链：无 Referer 被拒 → 带 netflav 页面 Referer 重试一次。
      // 【2026-11-29】attempts 循环整体进全局图片并发池（withImageSlot），语义不变。
      const baseHeaders = { Accept: 'image/*,*/*' }
      const attempts = isDmmHost(url)
        ? [{ ...baseHeaders, Referer: 'https://netflav5.com/' }]
        : [baseHeaders, { ...baseHeaders, Referer: 'https://netflav5.com/' }]
      const r = await withImageSlot(async (): Promise<{ status: number; data: Buffer } | null> => {
        let last: { status: number; data: Buffer } | null = null
        for (const headers of attempts) {
          const t = await HttpClient.getBuffer(url, { timeout: 12, retries: 0, quiet: true, headers })
          if (t && t.status >= 200 && t.status < 400 && hasImageMagic(t.data)) return t
          last = t
        }
        return last
      })
      if (!r || r.status < 200 || r.status >= 400) return { ok: false, error: `HTTP ${r?.status || 0}` }
      if (!hasImageMagic(r.data)) return { ok: false, error: '响应不是有效图片' }
      if (isDmmPlaceholderBuffer(r.data, url)) return { ok: false, error: 'DMM Now Printing 占位封面' }
      fsMod.writeFileSync(file, r.data)
      invalidateImageMemo(file) // 新写入：下次请求按新签名入 memo
    }
    return { ok: true, data: { file } }
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) }
  }
}

/** 【批量预检】返回所有「已缓存且有效」的本地路径，未命中/失效的 key 不返回。
 *  背景：应用重启后渲染层的内存映射全空，若逐张走单张代理（并发 5），
 *  片单页 120 张封面 = 24 批进程往返，即使全部命中缓存也要几百 ms 才铺满 ——
 *  用户感知「缓存了却秒不开」。批量预检只在主进程做 stat+12B 魔数读（零网络、零 md5），
 *  一次返回全部命中，渲染层直接 set file://；只有 miss 的才进单张下载队列。 */
export function precheckNetflavImages(items: Array<{ key?: string; url?: string }>): { ok: boolean; data?: { files: Array<{ key: string; file: string }> }; error?: string } {
  const files: Array<{ key: string; file: string }> = []
  try {
    for (const it of items) {
      const url = String(it?.url || '').trim()
      const key = String(it?.key || '').trim()
      if (!/^https?:\/\//i.test(url) || !key) continue
      // 带 pl- 旧文件名迁移：预检 miss 时先把旧键文件改名接过来，已本地化的图秒回
      const file = netflavImageFileWithMigration(key, url)
      // 只判「文件有效且非占位」（memo 命中零读取）；大图跳过 md5
      if (!isValidImageCached(file, url)) continue
      files.push({ key, file })
    }
    return { ok: true, data: { files } }
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) }
  }
}

/** JavDB 图片代理（封面在 c0.jdbstatic.com，与 netflav 同一套：getBuffer + 落盘 + 魔数校验） */
export async function resolveJavdbImage(url: string, key: string): Promise<ImageResult> {
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: '非法图片地址' }
  try {
    const file = javdbImageFile(key, url)
    if (isValidImageCached(file, url)) return { ok: true, data: { file } }
    {
      fsMod.mkdirSync(pathMod.dirname(file), { recursive: true })
      // 【2026-11-29】fetchImageBuffer：进全局图片并发池 + JavBus 族域名网络失败自动换
      // 镜像重试一次（JavBus 面板封面复用本通道，此前只有详情缩略图有镜像重试）。
      // jdbstatic 等 javdb 域名不在族内，行为与改动前一致（无 Referer、无镜像逻辑）。
      const r = await fetchImageBuffer(url, { Accept: 'image/*,*/*' }, 12)
      if (!r || r.status < 200 || r.status >= 400) return { ok: false, error: `HTTP ${r?.status || 0}` }
      if (!hasImageMagic(r.data)) return { ok: false, error: '响应不是有效图片' }
      fsMod.writeFileSync(file, r.data)
    }
    return { ok: true, data: { file } }
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) }
  }
}

/** JavDB 图片批量预检（与 netflav 批量预检同模式：重启后一次 IPC 铺满已缓存封面） */
export function precheckJavdbImages(items: Array<{ key?: string; url?: string }>): { ok: boolean; data?: { files: Array<{ key: string; file: string }> }; error?: string } {
  const files: Array<{ key: string; file: string }> = []
  try {
    for (const it of items) {
      const url = String(it?.url || '').trim()
      const key = String(it?.key || '').trim()
      if (!/^https?:\/\//i.test(url) || !key) continue
      const file = javdbImageFile(key, url)
      if (!isValidImageCached(file, url)) continue
      files.push({ key, file })
    }
    return { ok: true, data: { files } }
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) }
  }
}

/* ==================== 头像批量补全（并发池 / 单条超时 / 可取消） ==================== */

/** 头像批量补全的取消控制器 */
let avatarController: AbortController | null = null

/** 取消正在进行的头像批量补全 */
export function cancelAvatarBatch(): void {
  avatarController?.abort()
}

/** 演员头像批量补全进度（IPC 层据此 emit discovery:avatarProgress） */
export type AvatarProgress =
  | { phase: 'item'; name: string; current: number; total: number; ok: boolean; localAvatarPath?: string; actorId?: number; inLibrary?: boolean; error?: string }
  | { phase: 'canceled' | 'done'; total: number; current: number; success: number; failed: number }

/**
 * 头像批量补全：并发 5 / 单条 30s 超时 / 主控制器整体取消。
 * 原实现在 discovery.ipc.ts 内（含 worker 池与逐条进度事件），逐行迁出。
 */
export async function fetchActorAvatarsBatch(
  items: Array<{ name: string; remoteUrl?: string }>,
  onProgress: (p: AvatarProgress) => void,
): Promise<{ ok: boolean; data?: any; error?: string }> {
  if (!items.length) return { ok: true, data: { total: 0, success: 0, failed: 0, results: [] } }
  try {
    // 主控制器：用户点「停止补全」时整体取消（挂接到每条独立控制器）
    const master = new AbortController()
    avatarController = master
    // 并发上限：避免一次性打爆源站 / 占用过多连接
    const CONCURRENCY = 5
    // 单条超时：任一演员抓取超过该时长即放弃，绝不让单个挂起拖垮整批
    const ITEM_TIMEOUT_MS = 30_000
    const results: any[] = new Array(items.length)
    let done = 0, success = 0, failed = 0

    let cursor = 0
    const worker = async (): Promise<void> => {
      while (true) {
        const i = cursor++
        if (i >= items.length) return
        if (master.signal.aborted) return
        const it = items[i]
        // 每条独立控制器：挂接主取消信号 + 单条超时，超时/取消即 abort 穿透到底层 net 请求
        const itemCtrl = new AbortController()
        const onMasterAbort = (): void => { try { itemCtrl.abort() } catch { /* ignore */ } }
        if (master.signal.aborted) itemCtrl.abort()
        else master.signal.addEventListener('abort', onMasterAbort, { once: true })
        const itemTimer = setTimeout(() => {
          logService.warn('ImageProxy', `[actorAvatars] 单条超时 ${ITEM_TIMEOUT_MS}ms，放弃 ${it.name}`)
          itemCtrl.abort()
        }, ITEM_TIMEOUT_MS)
        try {
          const r = await discoveryService.fetchActorAvatar({
            name: it.name, remoteUrl: it.remoteUrl, signal: itemCtrl.signal,
          })
          success++
          results[i] = { ...r, ok: true }
          done++
          onProgress({
            phase: 'item',
            name: it.name, current: done, total: items.length, ok: true,
            localAvatarPath: r.localAvatarPath, actorId: r.actorId, inLibrary: r.inLibrary,
          })
        } catch (e: any) {
          failed++
          results[i] = { name: it.name, ok: false, error: e?.message || String(e) }
          done++
          onProgress({
            phase: 'item',
            name: it.name, current: done, total: items.length, ok: false,
            error: e?.message || String(e),
          })
        } finally {
          clearTimeout(itemTimer)
          try { master.signal.removeEventListener('abort', onMasterAbort) } catch { /* ignore */ }
        }
      }
    }

    const poolSize = Math.min(CONCURRENCY, items.length)
    await Promise.all(Array.from({ length: poolSize }, () => worker()))

    const canceled = master.signal.aborted
    const filled = results.filter(Boolean)
    onProgress({
      phase: canceled ? 'canceled' : 'done', total: items.length,
      current: done, success, failed,
    })
    return { ok: true, data: { total: items.length, success, failed, canceled, results: filled } }
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) }
  } finally {
    avatarController = null
  }
}
