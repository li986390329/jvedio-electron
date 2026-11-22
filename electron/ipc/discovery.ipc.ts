// 「发现」栏目 IPC
// 渲染进程通过 api.discovery.* 调用（preload 已暴露）
import type { BrowserWindow, IpcMain } from 'electron'
import { discoveryService } from '../services/discovery-service'
import { logService } from '../services/log-service'
import { discoveryWishlist } from '../services/discovery-wishlist'
import type { WishInput } from '../services/discovery-wishlist'
import { probeStreaming, listStreamingSites } from '../services/streaming-source.service'
import { searchMagnetAggregate } from '../services/magnet-aggregate.service'
import { resolveFullVideo } from '../services/fullvideo-source.service'
import {
  fetchNetflavHome, fetchNetflavList, fetchNetflavYear,
} from '../services/netflav-browse.service'
import * as fsMod from 'fs'
import * as pathMod from 'path'
import * as cryptoMod from 'crypto'
import { app } from 'electron'
import * as urlMod from 'url'
import { fetchJavdbTab } from '../services/javdb-browse.service'
import { fetchPreviewImage } from '../services/preview-source.service'
import { HttpClient } from '../utils/http-client'
import {
  prepareTrailer, resolveTrailer, resolveTrailerFallback, fetchTrailerSegment,
  reportTrailerSuccess, forgetTrailerSuccess, markTrailerSourceFailed,
} from '../services/trailer-source.service'
import type { TrailerPlaybackResult } from '../shared/api-contract'
import { blacklistedActorNames, isActorBlacklisted, toggleActorBlacklist } from '../services/actor-blacklist'
import { ipcHandle } from '../utils/ipc-utils'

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

/** 头像批量补全的取消控制器 */
let avatarController: AbortController | null = null

export function registerDiscoveryIpc(
  ipcMain: IpcMain,
  getMainWindow: () => BrowserWindow | null = () => null,
): void {
  const emit = (channel: string, data: any): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, data)
  }

  /**
   * 演员排行榜（JavLibrary /cn/star_mostfav.php）
   * @param params.force   true 强制重新抓取（忽略缓存）
   * @param params.baseUrl 覆盖站点根地址
   */
  ipcHandle(ipcMain, 'discovery:actorRanking', async (_e, params?: { force?: boolean; baseUrl?: string }) => {
    try {
      const data = await discoveryService.getActorRanking(params || {})
      return { ok: true, data }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 影片榜单（高评价 /cn/vl_bestrated.php、新发行 /cn/vl_newrelease.php）
   * @param params.kind 'bestRated' | 'newRelease'
   * @param params.mode 'month'=上个月 / 'all'=全部
   * @param params.page 页码，从 1 起
   */
  ipcHandle(ipcMain, 'discovery:videoRanking', async (_e, params?: {
    kind?: 'bestRated' | 'newRelease'; mode?: 'month' | 'all';
    page?: number; force?: boolean; baseUrl?: string;
  }) => {
    try {
      const data = await discoveryService.getVideoRanking(params || {})
      return { ok: true, data }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 影片详情（应用内查看，替代跳转外部浏览器）
   * 解析 JavLibrary 详情页：核心信息 + 预览图 + 评论里可能存在的下载/预览链接
   * @param params.videoId 站内影片 ID（详情页文件名），优先
   * @param params.url     详情页完整地址（videoId 为空时使用）
   * @param params.force   true 忽略缓存强制重新抓取
   */
  ipcHandle(ipcMain, 'discovery:videoDetail', async (_e, params?: {
    videoId?: string; url?: string; force?: boolean; baseUrl?: string;
    seed?: { vid?: string; title?: string; cover?: string; score?: number; date?: string };
  }) => {
    try {
      const data = await discoveryService.getVideoDetail(params || {})
      return { ok: true, data }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 演员作品页（/cn/vl_star.php?s=xxxx）：应用内查看该演员的全部作品
   * 点击作品卡片再走 discovery:videoDetail，与「高评价 / 新发行」共用一套详情面板
   * @param params.starId 星级 ID（与 url 二选一）
   * @param params.url    作品页完整地址
   * @param params.name   演员名（页面解析不出时的兜底）
   * @param params.mode   comments=有评论的影片 / all=所有的影片
   * @param params.page   页码，从 1 起
   * @param params.force  true 忽略缓存强制重新抓取
   */
  ipcHandle(ipcMain, 'discovery:actorWorks', async (_e, params?: {
    starId?: string; url?: string; name?: string;
    mode?: 'comments' | 'all'; page?: number; force?: boolean; baseUrl?: string;
  }) => {
    try {
      const data = await discoveryService.getActorWorks(params || {})
      return { ok: true, data }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 单个演员头像：本地优先，本地缺失则从演员数据源抓取并落盘
   * @param params.name      演员名
   * @param params.remoteUrl 榜单页远程头像地址（兜底候选）
   */
  ipcHandle(ipcMain, 'discovery:actorAvatar', async (
    _e, params?: { name?: string; remoteUrl?: string },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    const name = String(params?.name || '').trim()
    if (!name) return { ok: false, error: '演员名为空' }
    try {
      const data = await discoveryService.fetchActorAvatar({ name, remoteUrl: params?.remoteUrl })
      return { ok: true, data }
    } catch (e: any) {
      logService.warn('DiscoveryIPC', `[actorAvatar] ${name} 失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 批量补全头像（榜单加载后由 UI 主动调用，逐个从演员数据源补齐）
   * 通过 discovery:avatarProgress 实时推送：{ name, ok, localAvatarPath, current, total }
   */
  ipcHandle(ipcMain, 'discovery:actorAvatars', async (
    _e, params?: { names?: { name: string; remoteUrl?: string }[] },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    const items = (params?.names || []).filter(x => x && String(x.name || '').trim())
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
            logService.warn('DiscoveryIPC', `[actorAvatars] 单条超时 ${ITEM_TIMEOUT_MS}ms，放弃 ${it.name}`)
            itemCtrl.abort()
          }, ITEM_TIMEOUT_MS)
          try {
            const r = await discoveryService.fetchActorAvatar({
              name: it.name, remoteUrl: it.remoteUrl, signal: itemCtrl.signal,
            })
            success++
            results[i] = { ...r, ok: true }
            done++
            emit('discovery:avatarProgress', {
              name: it.name, current: done, total: items.length, phase: 'item', ok: true,
              localAvatarPath: r.localAvatarPath, actorId: r.actorId, inLibrary: r.inLibrary,
            })
          } catch (e: any) {
            failed++
            results[i] = { name: it.name, ok: false, error: e?.message || String(e) }
            done++
            emit('discovery:avatarProgress', {
              name: it.name, current: done, total: items.length, phase: 'item', ok: false,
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
      emit('discovery:avatarProgress', {
        phase: canceled ? 'canceled' : 'done', total: items.length,
        current: done, success, failed,
      })
      return { ok: true, data: { total: items.length, success, failed, canceled, results: filled } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    } finally {
      avatarController = null
    }
  })

  /** 取消正在进行的头像批量补全 */
  ipcHandle(ipcMain, 'discovery:cancelAvatars', async (): Promise<{ ok: boolean }> => {
    avatarController?.abort()
    return { ok: true }
  })

  /* ==================== 意向收藏 ====================
     远程影片的「想看」清单：存在 <userData>/discovery-wishlist.json，
     跨影片库（与当前选中的 datas 库无关），详见 discovery-wishlist.ts。 */

  /** 清单（收藏时间倒序），已实时回填本地库命中 */
  ipcHandle(ipcMain, 'discovery:wishlistList', async (): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const items = discoveryWishlist.list()
      return { ok: true, data: { items, total: items.length } }
    } catch (e: any) {
      logService.warn('DiscoveryIPC', `[wishlistList] 失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 某番号是否已收藏（详情页据此切换「加入 / 取消」按钮） */
  ipcHandle(ipcMain, 'discovery:wishlistHas', async (
    _e, params?: WishInput,
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      return { ok: true, data: discoveryWishlist.has(params || {}) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 加入收藏（已存在则刷新快照，added=false） */
  ipcHandle(ipcMain, 'discovery:wishlistAdd', async (
    _e, params?: WishInput,
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const r = discoveryWishlist.add(params || {})
      return { ok: true, data: r }
    } catch (e: any) {
      logService.warn('DiscoveryIPC', `[wishlistAdd] 失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 取消收藏 */
  ipcHandle(ipcMain, 'discovery:wishlistRemove', async (
    _e, params?: WishInput,
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const removed = discoveryWishlist.remove(params || {})
      return { ok: true, data: { removed } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 改备注 */
  ipcHandle(ipcMain, 'discovery:wishlistNote', async (
    _e, params?: WishInput & { note?: string },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const note = String((params as any)?.note || '')
      const updated = discoveryWishlist.setNote(params || {}, note)
      return { ok: true, data: { updated } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 清空清单 */
  ipcHandle(ipcMain, 'discovery:wishlistClear', async (): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const cleared = discoveryWishlist.clear()
      return { ok: true, data: { cleared } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 当前生效的 JavLibrary 站点地址（供 UI 展示来源） */
  ipcHandle(ipcMain, 'discovery:libraryBaseUrl', async () => {
    try {
      return { ok: true, data: discoveryService.getLibraryBaseUrl() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T2 在线片源探测：手动触发，主进程有总预算 / 熔断 / 低并发，避免拖慢应用
  ipcHandle(ipcMain, 'discovery:probeStreaming', async (_e, params: {
    vid: string; disabled?: string[]; hideFailed?: boolean; multipleNavi?: boolean;
    force?: boolean; retrySites?: string[]; onlyNew?: boolean;
  }) => {
    try {
      if (!params?.vid) return { ok: false, error: 'vid required' }
      const results = await probeStreaming(params.vid, {
        disabled: params.disabled,
        hideFailed: params.hideFailed,
        multipleNavi: params.multipleNavi,
        force: params.force,
        retrySites: params.retrySites,
        onlyNew: params.onlyNew,
      }, (ev) => {
        // 探测进度实时推给渲染层（UI 展示「正在探测谁/完成几个」，不假死）
        emit('discovery:streamingProgress', ev)
      })
      return { ok: true, data: results }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 在线片源站点清单（含默认隐藏标记与信誉统计），供 UI 渲染开关
  ipcHandle(ipcMain, 'discovery:streamingSites', async () => {
    try {
      return { ok: true, data: listStreamingSites() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // Netflav 图片代理：主进程拉取封面/头像 → imgcache/netflav/ 本地持久化 → file:// 返回
  // （dmm / imgur 图床被墙，渲染层直连 img 全部裂图——走主进程 net 通道+本地缓存解决）
  // 【关键】必须用 getBuffer：HttpClient.get() 把响应当 UTF-8 文本解码，
  // JPEG 里的非 ASCII 字节会变成 U+FFFD，再 `Buffer.from(str,'binary')` 回转已不可逆，
  // 落盘的是损坏文件 —— 这是「几个 Tab 下影片图片都不对」的根因。
  ipcHandle(ipcMain, 'discovery:netflavImage', async (_e, params?: { videoId?: string; url?: string }) => {
    const url = String(params?.url || '').trim()
    const key = String(params?.videoId || '').trim()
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
        const baseHeaders = { Accept: 'image/*,*/*' }
        const attempts = isDmmHost(url)
          ? [{ ...baseHeaders, Referer: 'https://netflav5.com/' }]
          : [baseHeaders, { ...baseHeaders, Referer: 'https://netflav5.com/' }]
        let r: { status: number; data: Buffer } | null = null
        for (const headers of attempts) {
          const t = await HttpClient.getBuffer(url, { timeout: 12, retries: 0, quiet: true, headers })
          if (t && t.status >= 200 && t.status < 400 && hasImageMagic(t.data)) { r = t; break }
          r = t
        }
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
  })

  // 【批量预检】一次 IPC 返回所有「已缓存且有效」的本地路径，未命中/失效的 key 不返回。
  //  背景：应用重启后渲染层的内存映射全空，若逐张走 netflavImage（并发 5），
  //  片单页 120 张封面 = 24 批进程往返，即使全部命中缓存也要几百 ms 才铺满 ——
  //  用户感知「缓存了却秒不开」。批量预检只在主进程做 stat+12B 魔数读（零网络、零 md5），
  //  一次返回全部命中，渲染层直接 set file://；只有 miss 的才进单张下载队列。
  ipcHandle(ipcMain, 'discovery:netflavImageBatch', async (
    _e, params?: { items?: Array<{ key?: string; url?: string }> },
  ) => {
    const items = Array.isArray(params?.items) ? params!.items! : []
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
  })

  // JavDB 列表（发现栏 DB tab / 新片速递）：固定 tab + 筛选档（vft）+ 站点排序档（vst）+ 多页合并，24h 本地优先
  ipcHandle(ipcMain, 'discovery:javdbTab', async (
    _e, params?: { tab?: string; filter?: string; vst?: number; force?: boolean },
  ) => {
    try {
      const r = await fetchJavdbTab(String(params?.tab || 'all'), {
        force: !!params?.force, filter: String(params?.filter || 'magnet'), vst: params?.vst,
      })
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // JavDB 图片代理（封面在 c0.jdbstatic.com，与 netflavImage 同一套：getBuffer + 落盘 + 魔数校验）
  ipcHandle(ipcMain, 'discovery:javdbImage', async (_e, params?: { videoId?: string; url?: string }) => {
    const url = String(params?.url || '').trim()
    const key = String(params?.videoId || '').trim()
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: '非法图片地址' }
    try {
      const file = javdbImageFile(key, url)
      if (isValidImageCached(file, url)) return { ok: true, data: { file } }
      {
        fsMod.mkdirSync(pathMod.dirname(file), { recursive: true })
        const r = await HttpClient.getBuffer(url, {
          timeout: 12, retries: 0, quiet: true,
          headers: { Accept: 'image/*,*/*' }, // jdbstatic 不带站外 Referer（外域 Referer 被拒的坑）
        })
        if (!r || r.status < 200 || r.status >= 400) return { ok: false, error: `HTTP ${r?.status || 0}` }
        if (!hasImageMagic(r.data)) return { ok: false, error: '响应不是有效图片' }
        fsMod.writeFileSync(file, r.data)
      }
      return { ok: true, data: { file } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // JavDB 图片批量预检（与 netflavImageBatch 同模式：重启后一次 IPC 铺满已缓存封面）
  ipcHandle(ipcMain, 'discovery:javdbImageBatch', async (
    _e, params?: { items?: Array<{ key?: string; url?: string }> },
  ) => {
    const items = Array.isArray(params?.items) ? params!.items! : []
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
  })

  // 在线预览（三源预览大图，对齐 other-func2.js v3.0.7 的 Ka 模块）：
  // 依次尝试 javfree → projectjav → javstore，返回预览大图 URL；三源都无图返回 null
  ipcHandle(ipcMain, 'discovery:previewImage', async (_e, params?: { vid?: string }) => {
    try {
      const r = await fetchPreviewImage(String(params?.vid || ''))
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // Netflav 浏览（发现栏同级）：主页聚合/列表/年度，7 天本地优先
  ipcHandle(ipcMain, 'discovery:netflavHome', async (_e, params?: { force?: boolean }) => {
    try {
      const r = await fetchNetflavHome({ force: !!params?.force })
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcHandle(ipcMain, 'discovery:netflavList', async (_e, params?: {
    path?: string; title?: string; force?: boolean;
  }) => {
    try {
      const r = await fetchNetflavList(String(params?.path || ''), String(params?.title || ''), { force: !!params?.force })
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcHandle(ipcMain, 'discovery:netflavYear', async (_e, params?: { year?: string; force?: boolean }) => {
    try {
      // 封面后台补全完成后推送：渲染层静默重拉（缓存直出，拿到带封面的完整数据）
      const r = await fetchNetflavYear(String(params?.year || ''), {
        force: !!params?.force,
        onCoversEnriched: (y) => emit('discovery:netflavYearCovers', { year: y }),
      })
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 完整正片播放：MissAV 正片流解析（移植 other-func2 JAVDB_FULL_VIDEO）
  ipcHandle(ipcMain, 'discovery:fullVideoResolve', async (_e, params?: {
    vid?: string; preference?: 'censored' | 'uncensored' | 'chinese-subtitle' | '';
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    try {
      const r = await resolveFullVideo(vid, { preference: params?.preference || '' })
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 磁力聚合搜索（移植 other-func2 六引擎）：按番号并发搜索 → btih 去重 → 来源标注。
  // 缓存 24h 优先（force=true 重搜）；进度经 discovery:magnetProgress 推给渲染层。
  ipcHandle(ipcMain, 'discovery:magnetSearch', async (_e, params?: {
    vid?: string; force?: boolean;
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    try {
      const r = await searchMagnetAggregate(vid, { force: !!params?.force }, (ev) => {
        emit('discovery:magnetProgress', ev)
      })
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T3 演员黑名单：列出已屏蔽演员
  ipcHandle(ipcMain, 'discovery:blacklistActors', async () => {
    try {
      return { ok: true, data: { names: blacklistedActorNames() } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T3 演员黑名单：切换某演员的屏蔽态，返回最新名单
  ipcHandle(ipcMain, 'discovery:toggleActorBlacklist', async (_e, params?: {
    name?: string; starId?: string;
  }) => {
    try {
      const name = String(params?.name || '').trim()
      if (!name) return { ok: false, error: 'name required' }
      const r = toggleActorBlacklist(name, params?.starId)
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T1b 预告片①：照搬 other-func.js 的 TrailerResolver.get()
  // 首次查询只传 vid；播放失败后渲染层把「已失败来源名」放进 skip 再调一次，
  // 这里按脚本 fallbackJavxyResult 的规则补 source / purpose 并标记 DMM 失败。
  ipcHandle(ipcMain, 'discovery:trailerSources', async (_e, params?: {
    vid?: string; links?: Array<{ url: string; kind?: string }>; force?: boolean;
    skip?: string[]; source?: string[]; playbackFallback?: boolean;
    proxyPlayback?: boolean; requestID?: string; staleUrl?: string;
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    // 记忆里的地址本次播不了：先清掉，避免下次继续撞同一堵墙
    // （渲染层会同时带 source=记忆来源 重新查询，直接拿同源的新签名地址）
    const stale = !!params?.staleUrl && forgetTrailerSuccess(vid, params?.staleUrl)
    try {
      const r = (params?.playbackFallback || !!params?.skip?.length)
        ? await resolveTrailerFallback(vid, params?.skip || [], params?.requestID)
        : await resolveTrailer({
          vid,
          force: !!params?.force,
          links: params?.links || [],
          // 【修复2】来源偏好必须透传：渲染层记忆失效/信任源重查都带 source
          source: params?.source,
          proxyPlayback: !!params?.proxyPlayback,
          requestID: params?.requestID,
        })
      const diagnostics = stale
        ? ['记住的地址已失效，已按同源优先重新查询', ...r.diagnostics]
        : r.diagnostics
      return { ok: true, data: { ...r, diagnostics } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T1b 预告片④：起播成功后回报，主进程持久化该番号的可播放源（下次零请求复用）
  //   sourceFail：某来源重查 3 次仍不可播被弃用 → 源级统计记一次失败，
  //   之后的取源偏好不再优先它（URL 过期不算源失败，只有真正弃源才计）。
  ipcHandle(ipcMain, 'discovery:trailerSuccess', async (_e, params?: {
    vid?: string; url?: string; result?: TrailerPlaybackResult; forget?: boolean; sourceFail?: string;
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    if (params?.sourceFail) markTrailerSourceFailed(params.sourceFail, vid)
    if (params?.forget || !params?.url || !params?.result) {
      forgetTrailerSuccess(vid)
      return { ok: true, data: { remembered: false, vid } }
    }
    reportTrailerSuccess(vid, params.url, params.result as any)
    return { ok: true, data: { remembered: true, vid } }
  })

  // T1b 预告片②：HLS 分片 / 播放列表的跨域请求（主进程发，等价 GM_xmlhttpRequest）
  // 渲染层自定义 Hls loader 先试 fetch，失败才走这里；不用于 MP4 播放。
  ipcHandle(ipcMain, 'discovery:trailerFetch', async (_e, params?: {
    url?: string; binary?: boolean; timeout?: number; headers?: Record<string, string>;
  }) => {
    const url = String(params?.url || '').trim()
    if (!url) return { ok: false, error: 'url required' }
    const r = await fetchTrailerSegment({
      url, binary: !!params?.binary, timeout: params?.timeout, headers: params?.headers,
    })
    return { ok: true, data: r }
  })

  // T1b 预告片③：把「当前播放地址」另存到本地并校验（播放通道不经过这里）
  // 单个源失败是业务结果，不是 IPC 异常 → 信封固定 ok:true
  ipcHandle(ipcMain, 'discovery:prepareTrailer', async (_e, params?: {
    vid?: string; url?: string; force?: boolean;
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    const r = await prepareTrailer({ vid, url: params?.url, force: params?.force })
    return { ok: true, data: r }
  })
}
