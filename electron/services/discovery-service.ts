// 「发现」栏目数据服务
// 数据来源：JavLibrary 榜单页（默认镜像 https://www.c99i.com/cn/）
//   - 演员排行榜：/cn/star_mostfav.php → .starbox .searchitem
// 设计要点：
//   1) 抓取走 HttpClient（electron.net 浏览器网络栈，复用系统/会话代理，避免直连被重置）
//   2) 结果落盘缓存（userData/discovery/*.json），并写入 fetchedAt 供 UI 展示「本次获取时间」
//   3) 网络失败时降级返回上一次缓存（stale=true），保证页面不空白

import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'
import { pathToFileURL } from 'url'
import { app } from 'electron'
import { HttpClient } from '../utils/http-client'
import { DBConnection } from '../db/connection'
import { configService } from './config-service'
import { logService } from './log-service'
import { imagePathService } from './image-path-service'
import { crawlerService } from './crawler-service'
import { downloadService } from './download-service'
import { resolveActorImage } from '../utils/path-resolver'
import { resourcePaths } from '../utils/resource-paths'
import { isActorBlacklisted } from './actor-blacklist'
import { parseActorRankingHtml, parseVideoRankingHtml, parseActorWorksHtml } from './discovery-parser'
import type { ActorRankItem, ActorWorksResult, VideoRankItem } from './discovery-parser'
import { parseVideoDetailHtml } from './discovery-detail-parser'
import type { VideoDetail } from './discovery-detail-parser'
import { fetchNetflavVideoDetail } from './netflav-browse.service'
import { fetchJavdbVideoDetail } from './javdb-browse.service'
import { fetchJavbusVideoDetail, isJavbusUrl, rebaseJavbusDetail } from './javbus-browse.service'
import { siteGateway, javbusPreferredBase } from './site-gateway.service'
import { javlibPreferredBase } from './javlib-address.service'
import { javdbPreferredBase } from './javdb-address.service'
import { javbusMirrorImageUrl, withImageSlot } from './image-fetch-core'
import type { JavdbSeed } from './javdb-browse.service'
import {
  findLibraryHit, lookupActorByName, lookupLibraryByVids, type LibraryHit,
} from './discovery-library'
import { applyLocalDetailImages, detailImageSignature } from '../utils/detail-image-cache'
import { discoveryWishlist } from './discovery-wishlist'
import { discoveryUninterested } from './discovery-uninterested'
import { discoveryViewHistory, type ViewHistorySite } from './discovery-view-history'

/** 影片榜单筛选模式：month=上个月（mode=1/空） / all=全部（mode=2） */
export type VideoRankingMode = 'month' | 'all'

/** 详情缓存最多保留的份数（按写入时间保留最近的） */
const DETAIL_CACHE_MAX = 200
/** 演员作品页缓存最多保留的份数（每位演员 × 模式 × 页码，量级比详情小） */
const WORKS_CACHE_MAX = 120

/**
 * 【详情缓存的有效期】
 * 早先是「当天有效」（isToday）：隔天再点同一部片子就要重新抓一次，
 * 而详情页内容（番号、演员、预览图）几乎不会变 —— 白白多花一次往返。
 *
 * 现在按「是不是自己收藏的」分两级：
 *   - 普通片子 7 天：够新，又不至于把过期信息留太久；
 *   - **已加入意向收藏的 15 天**：收藏的片子通常是反复回来看的（等对源、等入库），
 *     缓存长一点更贴合用法；也正因为看得勤，才更要避免每次点开都重新下载一遍预览图。
 *
 * 两个数字都只影响「点开时是否复用缓存」，任何时刻点「刷新」都会强制重抓。
 */
const DETAIL_TTL_MS = 7 * 24 * 60 * 60 * 1000
const WISHED_DETAIL_TTL_MS = 15 * 24 * 60 * 60 * 1000

/** 演员作品页筛选：comments=有评论的影片（站点默认） / all=所有的影片 */
export type ActorWorksMode = 'comments' | 'all'

/**
 * 详情 / 作品页缓存**必须落在子目录**：
 * 榜单的 pruneStale 只扫缓存根目录下的顶层 .json，子目录不受影响；
 * 若平铺进根目录，每次刷新榜单都会把它们一起清掉。
 */
const DETAIL_SUB = 'detail'
const WORKS_SUB = 'works'

/**
 * 演员作品页返回结构
 * 与榜单同构（list 复用 VideoRankItem：番号/封面/详情页地址一致，
 * 点击后就能直接走影片详情面板），额外带演员名与星级 ID 供面板头部展示。
 */
export interface ActorWorksPayload extends CacheMeta {
  /** 页面标题（如「林芽依 所演出的影片」） */
  title: string
  /** 来源页地址 */
  sourceUrl: string
  /** 当前筛选模式 */
  mode: ActorWorksMode
  modeLabel: string
  modes: { value: ActorWorksMode; label: string }[]
  /** 当前页码 / 总页数 */
  page: number
  pageCount: number
  /** 演员名 */
  actorName: string
  /** JavLibrary 星级 ID（翻页/切模式时用它拼 URL） */
  starId: string
  /** 作品列表（与影片榜单同构，可直接进详情面板） */
  list: VideoRankItem[]
}

/**
 * 影片详情返回结构
 * 【为什么要包一层】详情同样需要「获取时间 / 是否缓存 / 是否降级」这些元信息，
 * 与榜单保持一致后，UI 才能用同一套标记（实时 / 缓存 / 旧缓存）展示。
 */
export interface VideoDetailPayload extends CacheMeta {
  detail: VideoDetail
}

export type { VideoDetail }

/**
 * 缓存策略：**按自然日**。
 * 【为什么改成按天】此前是 30 分钟 TTL，而榜单本身一天才更新一次 ——
 * 结果是「关掉程序再打开就要重新抓一次」，每次进「发现」都要等网络，
 * 用户感知就是「这个页面每次都重新加载」。
 * 现在：同一天内只请求一次（打开页面直接读缓存），跨过零点后再进来才重新抓，
 * 且抓完会把旧文件顶掉，目录里始终只有一份。
 */
function todayKey(ts?: number): string {
  const d = ts ? new Date(ts) : new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/**
 * 所有「带缓存」的返回体都要有的元信息。
 * 详情 / 作品页 / 榜单三套结构本来各自声明了一遍这五个字段，
 * 统一成 CacheMeta 后 loadWithCache 才能用同一套逻辑处理缓存与降级。
 */
export interface CacheMeta {
  /** 内容获取时间（epoch ms） */
  fetchedAt: number
  /** 内容获取时间（可读文本） */
  fetchedAtText: string
  /** true=来自缓存/降级；false=本次实时抓取 */
  fromCache: boolean
  /** 网络失败后降级给出旧数据 */
  stale?: boolean
  /** 降级原因 */
  error?: string
  /** 落盘时打上的当天日期戳（YYYY-MM-DD），仅供 isToday 判定 */
  cacheDate?: string
  /**
   * SWR：本次先把缓存吐给 UI 立即展示，真实抓取在后台进行；
   * 抓完会通过 discovery:detailUpdated 推送新 payload（渲染层静默替换）。
   * 与 stale 的区别：stale=抓取失败降级（带错误提示），revalidating=抓取仍在进行（无错误）。
   */
  revalidating?: boolean
}

/** 榜单条目通用返回结构 */
export interface DiscoveryPayload<T> extends CacheMeta {
  /** 榜单标题（页面 .boxtitle，如「最受欢迎演员」） */
  title: string
  /** 本次数据来源页地址 */
  sourceUrl: string
  list: T[]
  /** 影片榜单专用：当前筛选模式（上个月 / 全部） */
  mode?: VideoRankingMode
  /** 影片榜单专用：模式显示名 */
  modeLabel?: string
  /** 影片榜单专用：可选模式列表 */
  modes?: { value: VideoRankingMode; label: string }[]
  /** 影片榜单专用：当前页码 / 总页数 */
  page?: number
  pageCount?: number
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

/** epoch ms → 'YYYY-MM-DD HH:mm:ss' */
export function formatFetchTime(ts: number): string {
  const d = new Date(ts)
  if (isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export class DiscoveryService {
  /**
   * 后台缩略图下载的取消器：详情是「基础信息先返回、图片后台补全」，
   * 用户连续点片/切 tab 时旧任务必须掐掉，否则几十个 net 下载并发把浏览器
   * 网络栈连接池打满 → 前台详情/列表请求排队 → 假死（2026-11-23 卡死根因）。
   * 只保留最新一个：新详情到来时先 abort 上一个。
   */
  private thumbCtrl: AbortController | null = null

  /**
   * SWR 后台刷新去重：同一 key 已有后台抓取在跑时，后续 force 请求直接复用缓存，
   * 不再并发重复抓（否则连点刷新会对同一 URL 打出多条 20s 超时请求）。
   * 抓取结束（成功/失败）即移除，允许下次刷新重新触发。
   */
  private revalidatingKeys = new Set<string>()

  /**
   * 缓存目录：可在设置页迁移（默认 <userData>/discovery）。
   * 【按天缓存】这里的 json 就是「发现」页的持久化缓存：同一天进来直接读，
   * 跨日后才重新抓一次，抓完旧文件被清掉，目录里始终只有一份。
   */
  private cacheDir(): string {
    try {
      return resourcePaths.getCacheDir()
    } catch {
      return path.join(process.cwd(), '.cache', 'discovery')
    }
  }

  private cacheFile(key: string): string {
    return path.join(this.cacheDir(), `${key}.json`)
  }

  private readCache<T>(key: string): DiscoveryPayload<T> | null {
    try {
      const f = this.cacheFile(key)
      if (!fs.existsSync(f)) return null
      const raw = fs.readFileSync(f, 'utf-8')
      const obj = JSON.parse(raw) as DiscoveryPayload<T>
      if (!obj || !Array.isArray(obj.list)) return null
      return obj
    } catch (e: any) {
      logService.warn('Discovery', `读取缓存失败(${key})：${e?.message || e}`)
      return null
    }
  }

  /**
   * 当日缓存判定：缓存文件的「获取日期」等于今天才算数。
   * 兼容旧数据（没有 cacheDate 字段时按 fetchedAt 推算），老缓存不会被判成永久失效。
   */
  private isToday(payload: { fetchedAt?: number; cacheDate?: string } | null): boolean {
    if (!payload) return false
    const date = String((payload as any).cacheDate || '').trim()
      || todayKey(payload.fetchedAt || 0)
    return date === todayKey()
  }

  /* ==================== 通用基建（抓取 / 缓存 / 本地库命中） ====================
     榜单、详情、作品页三类的流程完全一致：「当日缓存 → 实时抓取 → 失败降级 stale」，
     此前各写一遍（四个方法 × 三十行重复）。抽成 fetchPage + jsonCache + loadWithCache 后，
     每个业务方法只剩「拼 URL → 解析 → 组装」这一段真正有差异的逻辑。 */

  /**
   * 抓取页面 HTML：统一超时/重试/请求头，并做状态码与空响应校验。
   * @param tag 日志标识（如「影片详情」）
   */
  private async fetchPage(url: string, baseUrl: string, tag: string): Promise<string> {
    const t0 = Date.now()
    logService.info('Discovery', `抓取${tag}开始：${url}`)
    try {
      const res = await HttpClient.get(url, {
        timeout: 20,
        retries: 1,
        retryDelay: 800,
        ignoreCert: true,
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          // 【2026-11-25 referer 串域修复】Referer 必须按「目标 URL」推导，不能用调用方的
          // JavLibrary baseUrl：JavBus 详情（javsee.bond/HALT-098）此前被硬套成 c99i/cn/，
          // Chromium 判为 invalid referrer → ERR_BLOCKED_BY_CLIENT（请求根本没发出）。
          // JavLibrary 系页面仍需 /cn/，靠 pathname 识别；其余站点一律 origin + '/'。
          Referer: this.refererOf(url),
          Cookie: 'over18=18',
        },
      })
      if (!res || res.status < 200 || res.status >= 300) {
        throw new Error(`HTTP ${res?.status ?? '无响应'}`)
      }
      const html = res.data || ''
      if (!html) throw new Error('响应内容为空')
      // 成功/失败上报已上移到 HttpClient 顶层 hook（三族通用，业务零配置）——此处不再手动上报
      logService.info('Discovery', `抓取${tag}成功：${url} HTTP=${res.status} 字节=${html.length} 耗时=${Date.now() - t0}ms`)
      return html
    } catch (e) {
      logService.warn('Discovery', `抓取${tag}失败：${url} 耗时=${Date.now() - t0}ms 错误=${e instanceof Error ? e.message : String(e)}`)
      throw e
    }
  }

  /** 子缓存目录：传空串表示缓存根目录（榜单用） */
  private cacheDirOf(sub: string): string {
    return sub ? path.join(this.cacheDir(), sub) : this.cacheDir()
  }

  /** 读缓存：校验函数判定「这份数据是否还认得出」 */
  private readJsonCache<T>(sub: string, key: string, valid: (o: any) => boolean): T | null {
    try {
      const f = path.join(this.cacheDirOf(sub), `${key}.json`)
      if (!fs.existsSync(f)) return null
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8')) as T
      if (!obj || !valid(obj)) return null
      return obj
    } catch (e: any) {
      logService.warn('Discovery', `读取缓存失败(${sub}/${key})：${e?.message || e}`)
      return null
    }
  }

  /**
   * 写缓存：落盘时打上当天日期戳（供 isToday 判定），随后按需裁剪。
   * @param opts.max      子目录模式：按数量上限保留最近写入的（详情 / 作品页）
   * @param opts.keepKey  根目录模式：只保留当日这一份，清掉其它旧 key（榜单）
   */
  private writeJsonCache(
    sub: string, key: string, payload: object,
    opts: { max?: number; keepKey?: string; pruneAgeMs?: number } = {},
  ): void {
    try {
      const dir = this.cacheDirOf(sub)
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const withDate = { ...(payload as any), cacheDate: todayKey((payload as any).fetchedAt || Date.now()) }
      fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(withDate), 'utf-8')
      if (opts.max) this.pruneSubCache(dir, opts.max, opts.pruneAgeMs)
      else if (opts.keepKey) this.pruneStale(opts.keepKey)
    } catch (e: any) {
      logService.warn('Discovery', `写入缓存失败(${sub}/${key})：${e?.message || e}`)
    }
  }

  /**
   * 带缓存的取数模板（榜单 / 详情 / 作品页共用）：
   *   当日缓存直接返回 → 否则抓取并落盘 → 抓取失败且有旧缓存则降级 stale → 都没有才抛错。
   * @param onHit 命中/降级时对新旧数据做本地回填（如本地库命中、本地头像）
   */
  private async loadWithCache<P extends CacheMeta>(o: {
    key: string
    sub: string
    force?: boolean
    /**
     * 缓存有效期（毫秒）。**不传** = 沿用原来的「当天有效」（榜单 / 作品页）；
     * 传了就按 `Date.now() - fetchedAt <= maxAgeMs` 判定（详情页用）。
     * 两者都只决定「要不要复用」，force=true 时一律重新抓。
     */
    maxAgeMs?: number
    label: string
    failText: string
    read: () => (P & { cacheDate?: string }) | null
    write: (payload: P) => void
    fetch: () => Promise<P>
    onHit?: (payload: P) => void
  }): Promise<P> {
    const cached = o.read()
    const withinTtl = typeof o.maxAgeMs === 'number'
      ? Date.now() - (cached?.fetchedAt || 0) <= o.maxAgeMs
      : this.isToday(cached)
    if (!o.force && cached && withinTtl) {
      o.onHit?.(cached)
      return { ...cached, fromCache: true }
    }
    try {
      const payload = await o.fetch()
      o.write(payload)
      return payload
    } catch (e: any) {
      const msg = e?.message || String(e)
      logService.error('Discovery', `${o.label}抓取失败：${msg}`)
      if (cached) {
        // 降级：有旧缓存就先给旧的，并标记 stale，UI 提示「重新获取失败」
        o.onHit?.(cached)
        return { ...cached, fromCache: true, stale: true, error: msg }
      }
      throw new Error(`${o.failText}：${msg}`)
    }
  }

  /**
   * 本地库命中查询：番号 → { dataId, localCoverPath }。
   *
   * 实现已抽到 discovery-library.ts —— 意向收藏也要用它判断
   * 「收藏后又入库了没有」，抽出来两边才用得上同一套宽松比对口径。
   */
  private lookupLibraryByVids(vids: string[]): Map<string, LibraryHit> {
    return lookupLibraryByVids(vids)
  }

  // ==================== 影片详情（应用内查看，替代跳转浏览器） ====================

  /**
   * 【2026-11-13 入库】详情 payload 的 DB 读写（discovery_detail_cache 表）。
   * 读取不做 TTL 判定（loadWithCache 的 maxAgeMs 负责），只做结构校验。
   */
  private readDetailCacheDb(key: string): (VideoDetailPayload & { cacheDate?: string }) | null {
    try {
      const row = DBConnection.getDatasDB()
        .prepare('SELECT Payload, FetchedAt FROM discovery_detail_cache WHERE CacheKey = ?')
        .get(key) as { Payload: string; FetchedAt: number } | undefined
      if (!row) return null
      const obj = JSON.parse(row.Payload) as VideoDetailPayload
      if (!obj?.detail) return null
      return obj
    } catch (e: any) {
      logService.warn('Discovery', `读取详情缓存失败(${key})：${e?.message || e}`)
      return null
    }
  }

  /** 写入 + 裁剪：按数量保留最近 200 份，物理删除 15 天前的（与旧文件缓存口径一致） */
  private writeDetailCacheDb(key: string, payload: VideoDetailPayload): void {
    try {
      const db = DBConnection.getDatasDB()
      const fetchedAt = (payload as any).fetchedAt || Date.now()
      db.prepare('INSERT OR REPLACE INTO discovery_detail_cache (CacheKey, Payload, FetchedAt) VALUES (?, ?, ?)')
        .run(key, JSON.stringify(payload), fetchedAt)
      const cutoff = Date.now() - WISHED_DETAIL_TTL_MS
      db.prepare('DELETE FROM discovery_detail_cache WHERE FetchedAt < ?').run(cutoff)
      const cnt = (db.prepare('SELECT COUNT(*) AS n FROM discovery_detail_cache').get() as { n: number }).n
      let evicted: string[] = []
      if (cnt > DETAIL_CACHE_MAX) {
        // 先取被裁名单（用于同步删 imgcache 目录），再删行
        evicted = (db.prepare('SELECT CacheKey FROM discovery_detail_cache ORDER BY FetchedAt ASC LIMIT ?')
          .all(cnt - DETAIL_CACHE_MAX) as Array<{ CacheKey: string }>).map(r => r.CacheKey)
        db.prepare('DELETE FROM discovery_detail_cache WHERE CacheKey IN (SELECT CacheKey FROM discovery_detail_cache ORDER BY FetchedAt ASC LIMIT ?)')
          .run(cnt - DETAIL_CACHE_MAX)
      } else {
        // 过期行也要删目录：查出过期的 key
        evicted = (db.prepare('SELECT CacheKey FROM discovery_detail_cache WHERE FetchedAt < ?')
          .all(cutoff) as Array<{ CacheKey: string }>).map(r => r.CacheKey)
      }
      // imgcache 目录闭环：删行后同步删目录（缺席即跳过）
      const imgRoot = path.join(app.getPath('userData'), 'imgcache')
      for (const k of evicted) {
        try { fs.rmSync(path.join(imgRoot, k), { recursive: true, force: true }) } catch { /* ignore */ }
      }
    } catch (e: any) {
      logService.warn('Discovery', `写入详情缓存失败(${key})：${e?.message || e}`)
    }
  }

  /**
   * 封面本地化：封面属于「基础内容」，必须在详情返回前就绪 ——
   * 用户点开就要看到确定的那张封面。若丢到后台，已打开的面板收不到详情更新推送，
   * 只能拿列表封面兜底，用户会看到封面"换了一张"或一直停在列表那张。
   * 慢图床最多等 5s；超时/失败保留远程 URL，由渲染层的列表封面候选兜底。
   */
  private async cacheDetailCover(key: string, detail: VideoDetail): Promise<void> {
    const coverUrl = String(detail?.coverUrl || '')
    if (!/^https?:\/\//i.test(coverUrl)) return
    const t0 = Date.now()
    try {
      const dir = path.join(app.getPath('userData'), 'imgcache', key)
      fs.mkdirSync(dir, { recursive: true })
      const ext = (coverUrl.match(/\.(jpe?g|png|webp)(?:[?#]|$)/i)?.[1] || 'jpg').toLowerCase()
      const coverFile = path.join(dir, `cover.${ext}`)
      if (fs.existsSync(coverFile) && fs.statSync(coverFile).size > 0) {
        detail.coverUrl = pathToFileURL(coverFile).href
        logService.info('DetailCache', `封面(${key}) 命中本地 (${Date.now() - t0}ms)`)
        return
      }
      // 封面属「基础内容、详情返回前必须就绪」的关键路径：priority=true 插队取下一个空槽，
      // 不与批量缩略图 FIFO 排队（2026-11-29 复查修复）
      const okDl = await withImageSlot(() => HttpClient.download(coverUrl, coverFile, {
        timeout: 5, retries: 0, headers: { Referer: new URL(coverUrl).origin, Accept: 'image/*,*/*' },
      }), true)
      if (okDl && fs.existsSync(coverFile) && fs.statSync(coverFile).size > 0) {
        detail.coverUrl = pathToFileURL(coverFile).href
        logService.info('DetailCache', `封面(${key}) 下载成功 (${Date.now() - t0}ms)`)
      } else {
        logService.warn('DetailCache', `封面(${key}) 下载失败，保留远程 URL (${Date.now() - t0}ms) ${coverUrl}`)
      }
    } catch (e: any) {
      logService.warn('DetailCache', `封面(${key}) 缓存异常，保留远程 URL (${Date.now() - t0}ms)：${e?.message || e}`)
    }
  }

  /**
   * 【2026-11-13 新增】预览图本地磁盘缓存：把 detail.thumbs 的远程图下载到
   * userData/imgcache/{key}/ 并把 payload 里的 URL 替换为本地 file:// 路径 ——
   * 渲染层不再每次点开都向图床拉图（图床被墙时预览图全裂的老问题一并解决）。
   * 已存在的文件直接复用；单张失败保留远程 URL 兜底。
   */
  private async cacheDetailThumbs(key: string, detail: VideoDetail, signal?: AbortSignal): Promise<void> {
    // 【2026-11-26】JavBus 详情一次 10 组缩略图（thumb+full 共 21 个下载），
    // 与在线片源 17 站探测 / 磁力搜索同时跑会打满 net 连接池，前台列表排队假死。
    // 只缓存前 8 组（thumb+full 候选取舍一致），单张 5s，整批预算压到 30s。
    const isJbus = key.startsWith('jbus-')
    const jobThumbs = isJbus ? (detail?.thumbs || []).slice(0, 8) : (detail?.thumbs || [])
    const thumbs = detail?.thumbs || []
    const coverUrl = String(detail?.coverUrl || '')
    if (!thumbs.length && !/^https?:\/\//i.test(coverUrl)) return
    const dir = path.join(app.getPath('userData'), 'imgcache', key)
    try { fs.mkdirSync(dir, { recursive: true }) } catch { return }
    const t0 = Date.now()
    type Job = () => Promise<void>
    const jobs: Job[] = []
    let statLocal = 0
    let statOk = 0
    let statFail = 0
    const download = async (url: string, file: string): Promise<boolean> => {
      try {
        if (signal?.aborted) return false
        if (fs.existsSync(file) && fs.statSync(file).size > 0) { statLocal++; return true }
        const opts = {
          timeout: isJbus ? 5 : 8, retries: 0, signal,
          headers: { Referer: new URL(url).origin, Accept: 'image/*,*/*' },
        }
        let okDl = false
        let lastErr: unknown = null
        // 【2026-11-29】下载进全局图片并发池（与列表页单张代理共享预算，保住解析请求连接池）
        try { okDl = await withImageSlot(() => HttpClient.download(url, file, opts)) } catch (e) { lastErr = e }
        // 【2026-11-28→11-29】JavBus 图片（/pics/*）被网关当静态资源、不走自动 failover；
        // 镜像重试核心已下沉 image-fetch-core（javbusMirrorImageUrl：非 4xx 才上报网关 +
        // 取健康镜像），列表页封面经同一函数获得相同能力。DMM 等外部图床绝不改写。
        if (!okDl && !signal?.aborted) {
          const altUrl = javbusMirrorImageUrl(url, lastErr)
          if (altUrl) {
            try {
              okDl = await withImageSlot(() => HttpClient.download(altUrl, file, {
                ...opts, headers: { ...opts.headers, Referer: `${new URL(altUrl).origin}/` },
              }))
            } catch { /* 镜像也失败：保留首次失败结果 */ }
          }
        }
        const ok = !!okDl && fs.existsSync(file) && fs.statSync(file).size > 0
        if (ok) statOk++; else statFail++
        return ok
      } catch { statFail++; return false }
    }
    const toFileUrl = (f: string): string => pathToFileURL(f).href
    // 【封面也持久化】详情弹窗封面此前每次打开都是远程直连（被墙图床裂图）——
    // 下载后改写 coverUrl 为 file://，与缩略图同一套缓存生命周期
    if (/^https?:\/\//i.test(coverUrl)) {
      const ext = (coverUrl.match(/\.(jpe?g|png|webp)(?:[?#]|$)/i)?.[1] || 'jpg').toLowerCase()
      const coverFile = path.join(dir, `cover.${ext}`)
      jobs.push(async () => {
        const got = await download(coverUrl, coverFile)
        if (got && !signal?.aborted) detail.coverUrl = toFileUrl(coverFile)
      })
    }
    jobThumbs.forEach((t, i) => {
      const pair: Array<'thumb' | 'full'> = ['thumb', 'full']
      for (const k of pair) {
        const url = String(t[k] || '')
        if (!/^https?:\/\//i.test(url)) continue
        const ext = (url.match(/\.(jpe?g|png|webp)(?:[?#]|$)/i)?.[1] || 'jpg').toLowerCase()
        const file = path.join(dir, `${i}_${k}.${ext}`)
        jobs.push(async () => {
          const got = await download(url, file)
          if (got && !signal?.aborted) (t as any)[k] = toFileUrl(file)
        })
      }
    })
    // 【并发护栏】一次详情可达 ~25 张图（thumb+full 各一份）；旧代码 Promise.all 全部并发，
    // 83ms 内打出 24 个 net 请求打满连接池 → 前台详情/列表排队假死。
    // 改为 4 路 worker 池 + AbortSignal：换片/关面板可立即掐掉，后台不再饿死前台。
    const CONCURRENCY = 4
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (!signal?.aborted) {
        const i = cursor++
        if (i >= jobs.length) return
        try { await jobs[i]() } catch { /* 单张失败不影响其它 */ }
      }
    }
    logService.info('DetailCache', `图片缓存开始(${key})：任务=${jobs.length} 并发=${CONCURRENCY}`)
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, () => worker()))
    logService.info('DetailCache', `图片缓存结束(${key})：本地命中=${statLocal} 新下载=${statOk} 失败=${statFail} 未领=${Math.max(0, jobs.length - cursor)} 用时=${Date.now() - t0}ms${signal?.aborted ? ' [已中止]' : ''}`)
  }

  /** 缓存键：有 videoId 用它（可读），否则用 URL 的短哈希 */
  private detailCacheKey(opts: { videoId?: string; url?: string }): string {
    const id = (opts.videoId || '').trim()
    if (id) return id.replace(/[^a-z0-9_-]/gi, '_')
    return this.hashKey(opts.url || '') || 'detail'
  }

  /** 详情页地址：<base>/cn/<videoId>.html */
  private videoDetailUrl(baseUrl: string, videoId: string): string {
    return `${this.pageBase(baseUrl)}${videoId}.html`
  }

  /** 缓存里的 sourceUrl 是否属于当前站点（防止 jdb- 缓存里躺着 library 地址） */
  private sourceUrlMatchesSite(url: string, site: ViewHistorySite): boolean {
    const u = String(url || '').trim()
    if (!u) return false
    if (site === 'javdb') return /javdb\d*\.com/i.test(u)
    if (site === 'javbus') return isJavbusUrl(u)
    if (site === 'netflav') return /netflav/i.test(u)
    return !/javdb\d*\.com/i.test(u) && !isJavbusUrl(u) && !/netflav/i.test(u)
  }

  /**
   * 按站点恢复详情地址。只传 videoId（在线查看历史老行 / 刷新回调）时绝不能再
   * 拼 JavLibrary 地址去刷新 JavDB/JavBus/Netflav 缓存 —— 那会把跨站 404/串台内容
   * 写回原站点缓存。优先用缓存自带的 sourceUrl，缺失时才按站点与当前最快域名兜底。
   */
  private detailUrlOfSite(site: ViewHistorySite, videoId: string, baseUrl: string): string {
    const id = String(videoId || '').trim()
    if (!id) return ''
    if (site === 'javdb') return `${javdbPreferredBase().replace(/\/+$/, '')}/v/${id}?locale=zh-CN`
    if (site === 'javbus') return `${javbusPreferredBase().replace(/\/+$/, '')}/${id}`
    if (site === 'netflav') return `https://netflav5.com/video?id=${encodeURIComponent(id)}`
    return this.videoDetailUrl(baseUrl, id)
  }

  /** 抓取并解析详情页 */
  private async fetchVideoDetail(url: string, baseUrl: string): Promise<VideoDetail> {
    const html = await this.fetchPage(url, baseUrl, '影片详情')
    const detail = parseVideoDetailHtml(html, baseUrl, url)
    // 判定「真的解析到了」：番号/标题/封面三者至少有一个，否则多半是被反爬挡了
    if (!detail.vid && !detail.title && !detail.coverUrl) {
      throw new Error('未解析到影片信息（页面结构可能已变化，或需要验证）')
    }
    return detail
  }

  /**
   * 回填本地库命中（番号）+ 演员本地头像
   *
   * 【番号写法不一致】同一个番号可能写作 ABC-123 / ABC123（见 discovery-library.ts），
   * 命中判定统一走 `findLibraryHit`（先精确后宽松）；直接按字符串取值会把
   * 「库里其实有」判成没收录。
   */
  private enrichDetail(detail: VideoDetail): VideoDetail {
    // 是否已加入意向收藏。与 inLibrary 并列 —— 一个是「本地库里有没有这部片子」，
    // 一个是「我有没有把它收进清单」，两者互不蕴含，UI 要分开标。
    detail.wished = discoveryWishlist.has({ videoId: detail.videoId, vid: detail.vid }).has
    detail.disliked = discoveryUninterested.has({ videoId: detail.videoId, vid: detail.vid, title: detail.title }).has
    const vid = (detail.vid || '').trim()
    if (vid) {
      const hit = findLibraryHit(this.lookupLibraryByVids([vid]), vid)
      if (hit) {
        detail.inLibrary = true
        detail.dataId = hit.dataId
        detail.localCoverPath = hit.localCoverPath
      } else {
        detail.inLibrary = false
      }
    }
    for (const c of detail.cast || []) {
      const r = this.resolveLocalActorAvatar(c.name)
      c.actorId = r.actorId
      c.inLibrary = r.inLibrary
      c.localAvatarPath = r.localAvatarPath
      c.hasLocalImage = r.hasLocalImage
      // 名字写法不一致时（命中列表里的潦草写法）把库中真名回填，UI 用它做
      // 「本地库中记为 XXX」的提示，避免用户以为收录错了人。
      if (r.matchedBy === 'loose' && r.actorName && r.actorName !== c.name) c.localAlias = r.actorName
    }
    return detail
  }

  /**
   * 影片详情（带缓存）：应用内展示用，避免点击榜单卡片后跳外部浏览器
   * @param opts.videoId 站内影片 ID（优先，详情页文件名）
   * @param opts.url     详情页完整地址（videoId 为空时使用）
   * @param opts.force   true 忽略缓存强制重新抓取
   */
  async getVideoDetail(opts: {
    videoId?: string; url?: string; force?: boolean; baseUrl?: string;
    /** 列表页已知字段种子：JavDB 详情解析缺字段时兜底补齐 vid/title/cover */
    seed?: JavdbSeed;
    /** SWR 后台刷新完成回调（成功时回传缓存 key + 新 payload，供 IPC 推送渲染层静默替换） */
    onRevalidated?: (key: string, payload: VideoDetailPayload) => void;
  } = {}): Promise<VideoDetailPayload> {
    const baseUrl = (opts.baseUrl || '').trim() || this.getLibraryBaseUrl()
    const videoId = (opts.videoId || '').trim()
    // 【调用方是否自带 url】要在大 url 被默认值填充之前记录 ——
    // nf- 缓存探测只在「调用方没给 url」时才有意义
    const callerUrl = (opts.url || '').trim()
    if (!callerUrl && !videoId) throw new Error('缺少详情页地址（videoId 与 url 均为空）')

    // 【JavBus 详情】2026-11-25 由 seed-only 兜底改为真解析：javsee.bond/{vid} 结构与
    // JavLibrary 不同，走 javbus-browse 的专用解析器（dv=1 + 自身 origin Referer），
    // 与下面的 netflav/javdb 分支一样复用同一套缓存、封面落盘、预览图后台化流程。
    // 绝不能落 JavLibrary 通用抓取：Referer 会被套成 c99i/cn/ → 跨站非法 referrer。

    // Netflav 影片页（netflav5.com/video?id=xxx）分支：解析走 netflav-browse 的
    // JSON 提取，enrich/入库缓存/预览图后台化与 javdb 详情完全复用（Netflav 卡片
    // 点击直接弹发现页的 VideoDetailPanel）；key 加 nf- 前缀防与 javdb videoId 撞缓存。
    // 【键分叉防护】只传 videoId 不传 url 时（历史调用方/刷新路径可能省略 url），
    // 先探测 nf- 缓存行 —— 命中则按 netflav 处理，避免落到 javlib 默认 URL 且缓存键分裂。
    // 只传 videoId（在线查看历史老行 / SWR 刷新）时，先按缓存键探测站点。
    // 一次探测结果复用给 site / cached / sourceUrl，避免三次 DB 读取彼此打架。
    const callerSite: ViewHistorySite = /netflav/i.test(callerUrl) ? 'netflav'
      : /javdb\d*\.com/i.test(callerUrl) ? 'javdb'
        : isJavbusUrl(callerUrl) ? 'javbus' : 'javlib'
    // 探测分站缓存仅用于「调用方没带站点 URL / 带的是 JavLibrary 老 URL」的场景：
    // 旧在线查看行可能存了跨站 sourceUrl（jdb- 缓存里躺着 h103n/...），必须靠缓存键认站点；
    // 而 netflav/javdb/javbus 面板带来的 URL 已是权威来源，再探测 nf-/jdb- 缓存反而
    // 可能让同名 videoId 串台（Netflav 与 JavDB 的站内 ID 会重合）。
    const probeByKey = (k: string) => (videoId && callerSite === 'javlib' ? this.readDetailCacheDb(k) : null)
    const nfCached = probeByKey(`nf-${videoId}`)
    const jdbCached = probeByKey(`jdb-v2-${videoId}`)
    const jbusCached = probeByKey(`jbus-${videoId}`)
    const isNetflav = callerSite === 'netflav' || !!nfCached
    const isJavdb = callerSite === 'javdb' || !!jdbCached
    const isJavbus = callerSite === 'javbus' || !!jbusCached
    const site: ViewHistorySite = isNetflav ? 'netflav' : isJavdb ? 'javdb' : isJavbus ? 'javbus' : 'javlib'

    // 兜底地址必须按站点构造。此前这里无条件用 JavLibrary 默认地址，
    // 导致 jdb-v2-BzQymA 缓存后台刷新去抓 h103n/cn/BzQymA.html → 404。
    const fallbackUrl = this.detailUrlOfSite(site, videoId, baseUrl)
    const hashUrl = callerUrl || fallbackUrl
    const key = isNetflav
      ? `nf-${videoId || this.hashKey(hashUrl)}`
      : isJavdb
        ? `jdb-v2-${videoId || this.hashKey(hashUrl)}`
        : isJavbus
          ? `jbus-${videoId || this.hashKey(hashUrl)}`
          : this.detailCacheKey({ videoId, url: hashUrl })

    const cached = (isNetflav ? nfCached : isJavdb ? jdbCached : isJavbus ? jbusCached : null)
      || this.readDetailCacheDb(key)
    const cachedSource = String(cached?.detail?.sourceUrl || '')
    const sourceMismatch = !!cached && !!cachedSource && !this.sourceUrlMatchesSite(cachedSource, site)
    if (sourceMismatch) {
      logService.warn('Discovery', `详情(${key}) 缓存 sourceUrl=${cachedSource} 与站点 ${site} 不符，按站点地址重抓`)
    }
    // 权威地址：同站调用方 URL > 同站缓存 sourceUrl > 按站点兜底。
    // 调用方 URL 也要过同站校验：在线查看的历史行可能带着旧 bug 写进去的
    // library 地址，直接信任会把 jdb- 缓存抓成 h103n 404（CLUB-950 复盘）。
    const callerMismatch = !!callerUrl && !this.sourceUrlMatchesSite(callerUrl, site)
    if (callerMismatch) {
      logService.warn('Discovery', `详情(${key}) 调用方地址=${callerUrl} 与站点 ${site} 不符，改用同站地址`)
    }
    const url = (callerMismatch ? '' : callerUrl)
      || (this.sourceUrlMatchesSite(cachedSource, site) ? cachedSource : '')
      || fallbackUrl
    if (!url) throw new Error('缺少详情页地址（videoId 与 url 均为空）')
    /**
     * 应用内打开在线详情即计入「在线查看」历史。缓存命中 / 实时抓取 / stale 降级
     * 三条返回路径都要记：用户确实看到了详情，只是内容新旧不同。
     * 同片重复打开只刷新 ViewedAt，FirstViewedAt 保留（见 discovery-view-history）。
     */
    const recordView = (payload?: VideoDetailPayload): void => {
      const d = payload?.detail as any
      discoveryViewHistory.markViewed({
        videoId: String(d?.videoId || videoId),
        vid: String(d?.vid || opts.seed?.vid || ''),
        title: String(d?.title || opts.seed?.title || ''),
        coverUrl: String(d?.coverUrl || opts.seed?.cover || ''),
        detailUrl: url,
        site,
        cacheKey: key,
      })
    }
    // 收藏过的片子给更长的缓存期（15 天 vs 7 天）。这里只用 videoId 查：
    // 决定有效期发生在抓取之前，此时还没有番号 vid（要抓到才知道）。
    const wished = videoId ? discoveryWishlist.has({ videoId }).has : false

    // 缓存命中时的本地回填（rebase 旧 javbus 图片链接 + 本地库命中/收藏标记）
    const onHit = (p: VideoDetailPayload): void => {
      if (isJavbus) rebaseJavbusDetail(p.detail)
      // 【2026-11-28】缓存里的远程 javsee 图片即使 rebase 到最快镜像，图床仍可能超时。
      // imgcache 里已落盘的图同步回填，命中缓存的第一帧就显示本地图，不再灰块。
      applyLocalDetailImages(path.join(app.getPath('userData'), 'imgcache', key), p.detail)
      this.enrichDetail(p.detail)
    }
    // 真正的实时抓取（抽成局部函数，SWR 后台刷新与首次抓取共用同一套逻辑）。
    // 分站点由 site 决定，不再从 url 二次猜测 —— 否则只有 videoId 时会跑回 library 分支。
    const doFetch = (): Promise<VideoDetailPayload> => this.doFetchDetail({
      key, url, baseUrl, seed: opts.seed, site,
      // 后台图片批次完成后若 URL 变成 file://，再推一次静默更新给当前面板。
      // 与 SWR 刷新共用同一回调：渲染层按 videoId/url 比对，切片后旧推送会被丢弃。
      onImagesReady: (k, p) => opts.onRevalidated?.(k, p),
    })

    // ==================== SWR：有缓存先出缓存，后台再刷新 ====================
    // 【为什么要 SWR】此前 force/缓存过期都是阻塞式抓取：有缓存也要等 20–42s 抓完
    // （失败才降级吐出旧缓存）。这期间 payload=null → UI 只能拿种子（标题+封面），
    // 主体 section 全空，看起来就是「骨架屏 / 没信息」（2026-11-26 实测 javme33rru）。
    // 改为：有缓存就立即回填返回，不再让 UI 空等；需要刷新时后台静默重抓，
    // 抓完写缓存并通过 onRevalidated 推给渲染层替换 —— 与 Netflav 后台补全同一套路。
    //   - force=true（用户点刷新）或缓存过期 → 先出缓存 + 后台刷新（revalidating=true）
    //   - 缓存仍在 TTL 内且非 force → 直接出缓存，不刷新（保留原来的节能行为）
    //   - 完全没有缓存 → 走下方阻塞抓取（首屏确实无内容可展示）
    // sourceUrl 与站点不符说明旧缓存被跨站刷新污染过：不再拿它冒充当前站点内容，
    // 直接走首屏抓取覆盖写回。正常缓存仍保持 SWR「先出缓存 + 后台刷新」。
    const usableCached = sourceMismatch ? null : cached
    if (usableCached) {
      onHit(usableCached)
      const ttl = wished ? WISHED_DETAIL_TTL_MS : DETAIL_TTL_MS
      const withinTtl = Date.now() - (usableCached.fetchedAt || 0) <= ttl
      if (opts.force || !withinTtl) {
        this.scheduleRevalidate(key, doFetch, opts.onRevalidated)
        recordView(usableCached)
        return { ...usableCached, fromCache: true, revalidating: true }
      }
      // TTL 内、非 force：缓存够新，直接给，不发后台请求。
      recordView(usableCached)
      return { ...usableCached, fromCache: true }
    }

    // 无缓存：首屏阻塞抓取，失败降级走 loadWithCache 的 stale 分支（此时无旧缓存可给）。
    const result = await this.loadWithCache<VideoDetailPayload>({
      key,
      sub: 'detail',
      force: true, // 上面已确认无缓存，确保 loadWithCache 不做二次命中判定
      maxAgeMs: wished ? WISHED_DETAIL_TTL_MS : DETAIL_TTL_MS,
      label: `影片详情(${key})`,
      failText: '获取影片详情失败',
      read: () => null,
      write: p => this.writeDetailCacheDb(key, p),
      onHit,
      fetch: doFetch,
    })
    recordView(result)
    return result
  }

  /**
   * SWR 后台刷新调度：同 key 已有在途刷新就跳过（连点刷新不叠加请求），
   * 抓完写缓存 + 回调推送；失败也推送旧缓存（带 stale/error），让 UI 从
   * 「后台更新中」回落到「旧缓存 + 失败提示」，否则标签会永远停在更新中。
   * 用 Promise 微任务让出当前 tick，先让缓存 payload 返回给渲染层。
   */
  private scheduleRevalidate(
    key: string,
    doFetch: () => Promise<VideoDetailPayload>,
    onRevalidated?: (key: string, payload: VideoDetailPayload) => void,
  ): void {
    if (this.revalidatingKeys.has(key)) {
      logService.info('Discovery', `详情(${key}) 后台刷新已在途，跳过重复请求`)
      return
    }
    this.revalidatingKeys.add(key)
    logService.info('Discovery', `详情(${key}) 命中缓存，先出缓存 + 后台刷新`)
    void Promise.resolve()
      .then(doFetch)
      .then(payload => {
        this.writeDetailCacheDb(key, payload)
        onRevalidated?.(key, payload)
        logService.info('Discovery', `详情(${key}) 后台刷新完成，已推送更新`)
      })
      .catch((e: any) => {
        const msg = e?.message || String(e)
        logService.warn('Discovery', `详情(${key}) 后台刷新失败，保留缓存：${msg}`)
        // 推送 stale 旧缓存：UI 清掉 revalidating 标签，显示「旧缓存 + 失败原因」。
        const cached = this.readDetailCacheDb(key)
        if (cached) onRevalidated?.(key, { ...cached, fromCache: true, stale: true, error: msg })
      })
      .finally(() => this.revalidatingKeys.delete(key))
  }

  /** 实时抓取详情：解析 → 封面本地化 → 预览图后台落盘。SWR 后台刷新与首屏共用。 */
  private async doFetchDetail(o: {
    key: string; url: string; baseUrl: string; seed?: JavdbSeed; site: ViewHistorySite;
    /** 图片批次落盘并改写 URL 后回传；渲染层据此把远程灰块换成 file:// */
    onImagesReady?: (key: string, payload: VideoDetailPayload) => void;
  }): Promise<VideoDetailPayload> {
    const { key, url, baseUrl, site } = o
    const isJavbus = site === 'javbus'
    // 抓取分站点必须用 getVideoDetail 已确定的 site，不能再从 url 二次猜测：
    // 只传 videoId 时 url 是兜底地址，若按 url 猜就会把 jdb-/jbus-/nf- 缓存
    // 错误地抓成 JavLibrary 页面（实测 jdb-v2-BzQymA → h103n 404）。
    const detail = this.enrichDetail(
      site === 'netflav' ? await fetchNetflavVideoDetail(url)
        : site === 'javdb' ? await fetchJavdbVideoDetail(url, o.seed)
          : isJavbus ? await fetchJavbusVideoDetail(url, o.seed)
            : await this.fetchVideoDetail(url, baseUrl),
    )
    // 解析器统一以权威请求地址作为来源页；历史缓存里的跨站 sourceUrl 由此被修正。
    detail.sourceUrl = url
    // 【2026-11-28】新抓到的 JavBus 页面可能内嵌写死的 javsee.bond 图片绝对地址
    // （实测 ATID-712：即使页面从 busjav 镜像抓回，cover/sample 仍是 javsee.bond）。
    // 缓存命中路径已在 onHit rebase，实时抓取必须同样处理，否则 5s 超时 + 全灰。
    if (isJavbus) rebaseJavbusDetail(detail)
    // 同步复用 imgcache 里已有的图：force 刷新/后台重抓都从远程 URL 开始，
    // 不复用本地文件就会把上一帧的 file:// 图退回去（用户点「刷新」后全黑的根因）。
    applyLocalDetailImages(path.join(app.getPath('userData'), 'imgcache', key), detail)
    // 基础信息 + 封面是"初步可展示"下限，返回前就绪；其余后台铺开。
    // 封面单张超时 5s（见 cacheDetailCover）；JavBus 封面靠 seed + 后台批次落盘，
    // 此处不再同步等 5s（2026-11-26 日志实测封面超时 5007ms 拖住打开详情）。
    if (!key.startsWith('jbus-')) await this.cacheDetailCover(key, detail)
    const fetchedAt = Date.now()
    // 预览图后台落盘 + 写回 payload（下次打开即本地 file://），不阻塞本次返回。
    // 先掐掉上一部片未完成的下载批次，避免并发堆积拖垮前台（2026-11-23 卡死根因）。
    try { this.thumbCtrl?.abort() } catch { /* ignore */ }
    const ctrl = new AbortController()
    this.thumbCtrl = ctrl
    // 总超时护栏：后台批次自动收手，避免长期占用 net 连接池饿死前台列表请求。
    // 预算 ≥ 并发最坏下载时长：普通 4 路 × 8s × ~25 张 ≈ 50s（70s 兜底）；JavBus 8 组 × 5s 用 30s。
    const imageBudgetMs = isJavbus ? 30_000 : 70_000
    const hardStop = setTimeout(() => {
      logService.warn('DetailCache', `图片缓存(${key}) 达 ${imageBudgetMs / 1000}s 硬上限，中止剩余任务`)
      try { ctrl.abort() } catch { /* ignore */ }
    }, imageBudgetMs)
    const batchAt = Date.now()
    const urlsBefore = detailImageSignature(detail)
    void this.cacheDetailThumbs(key, detail, ctrl.signal)
      .finally(() => clearTimeout(hardStop))
      .then(() => {
        // 即使被 abort 也写回：detail 里已成功下载的图片已就地改写成 file://，可安全复用。
        // 仅「换片 abort」（this.thumbCtrl 已指向新 controller）才跳过——那批属于上一部片。
        if (this.thumbCtrl !== ctrl && ctrl.signal.aborted) {
          logService.info('DetailCache', `图片缓存(${key}) 被新详情顶替，跳过写回缓存`)
          return
        }
        const payload: VideoDetailPayload = {
          detail, fetchedAt, fetchedAtText: formatFetchTime(fetchedAt), fromCache: false,
        }
        this.writeDetailCacheDb(key, payload)
        logService.info('DetailCache', `图片缓存(${key}) 已写回 payload，用时=${Date.now() - batchAt}ms${ctrl.signal.aborted ? ' [硬超时中止后保留已完成部分]' : ''}`)
        // 【2026-11-28】后台图下载完才把 URL 改成 file://；此前打开着的面板拿的是
        // 抓取瞬间的副本，不推就一直显示远程灰块（点刷新又会退回远程，死循环）。
        // 只有 URL 真变了才推，避免无图可下时无意义重渲染。
        if (detailImageSignature(detail) !== urlsBefore) {
          o.onImagesReady?.(key, payload)
          logService.info('DetailCache', `图片缓存(${key}) 已推送本地图更新到详情面板`)
        }
      })
      .catch((e: any) => logService.warn('DetailCache', `图片缓存失败(${key})：${e?.message || e}`))
    return { detail, fetchedAt, fetchedAtText: formatFetchTime(fetchedAt), fromCache: false }
  }

  // ==================== 演员作品页（/cn/vl_star.php?s=xxxx） ====================

  private hashKey(s: string): string {
    try {
      return crypto.createHash('md5').update(s || '').digest('hex').slice(0, 16)
    } catch {
      return ((s || '').replace(/[^a-z0-9_-]/gi, '_') || 'k').slice(-32)
    }
  }

  /** 缓存键：星级 ID（或 URL 哈希）+ 模式 + 页码 */
  private worksCacheKey(opts: {
    starId?: string; url?: string; mode?: ActorWorksMode; page?: number;
  }): string {
    const id = (opts.starId || '').trim()
    const idPart = id ? id.replace(/[^a-z0-9_-]/gi, '_') : this.hashKey(opts.url || '')
    const mode = opts.mode === 'all' ? 'all' : 'comments'
    const page = Math.max(1, Number(opts.page) || 1)
    return `${idPart || 'works'}-${mode}-${page}`
  }

  /**
   * 子目录缓存裁剪（详情 / 作品页共用）：删掉非今天的，并按数量上限保留最近写入的。
   * 【为什么不是只按天】同一天内用户可能翻很多演员/很多页，只按天清会在单日里堆积。
   */
  /**
   * 子目录缓存裁剪（详情 / 作品页共用）：先按「TTL 截止时间」或「只保留今天」删旧文件，
   * 再按数量上限保留最近写入的。
   * 【必须和 loadWithCache 的 TTL 对齐】：详情页有 7/15 天有效期，传 `ageMs` 时以
   * `Date.now() - ageMs` 为截止线裁剪（最长 15 天）；否则沿用老的「只保留今天」语义
   * （作品页当天有效）。**绝不能一律按「今天」删** —— 否则详情页的 7/15 天 TTL 还没等到
   * 过期，文件就被物理删掉，等于 TTL 完全不生效（表现为：昨天缓存的影片今天仍实时重抓，
   * 再点一次才命中缓存）。
   */
  private pruneSubCache(dir: string, max: number, ageMs?: number): void {
    try {
      if (!fs.existsSync(dir)) return
      const startOfToday = new Date()
      startOfToday.setHours(0, 0, 0, 0)
      const ageHorizon = typeof ageMs === 'number' ? Date.now() - ageMs : null
      const entries = fs.readdirSync(dir)
        .filter(n => n.endsWith('.json'))
        .map(n => {
          const p = path.join(dir, n)
          let mtime = 0
          try { mtime = fs.statSync(p).mtimeMs || 0 } catch { /* 读不到按 0 处理 */ }
          return { p, mtime }
        })
      for (const e of entries) {
        // ageMs 给定 → 按 TTL 截止裁剪；否则 → 只保留今天
        const tooOld = ageHorizon != null
          ? (e.mtime && e.mtime < ageHorizon)
          : (e.mtime && e.mtime < startOfToday.getTime())
        if (tooOld) {
          try { fs.unlinkSync(e.p) } catch { /* 删不掉不影响其它 */ }
        }
      }
      const rest = entries.filter(e => fs.existsSync(e.p)).sort((a, b) => b.mtime - a.mtime)
      for (let i = max; i < rest.length; i++) {
        try { fs.unlinkSync(rest[i].p) } catch { /* ignore */ }
      }
    } catch (e: any) {
      logService.warn('Discovery', `清理子缓存失败(${dir})：${e?.message || e}`)
    }
  }

  /** 作品页地址：/cn/vl_star.php?s=<id>&mode=&page=N */
  private actorWorksUrl(
    baseUrl: string, starId: string, mode: ActorWorksMode, page: number,
  ): string {
    const base = this.pageBase(baseUrl)
    const p = Math.max(1, Number(page) || 1)
    const m = mode === 'all' ? '&mode=2' : '&mode='
    return `${base}vl_star.php?s=${encodeURIComponent(starId)}${m}&page=${p}`
  }

  /** 抓取并解析演员作品页 */
  private async fetchActorWorks(opts: {
    starId: string; mode: ActorWorksMode; page: number;
    baseUrl: string; fallbackName?: string;
  }): Promise<ActorWorksPayload> {
    const sourceUrl = this.actorWorksUrl(opts.baseUrl, opts.starId, opts.mode, opts.page)
    const html = await this.fetchPage(sourceUrl, opts.baseUrl, '演员作品页')

    const r: ActorWorksResult = parseActorWorksHtml(html, opts.baseUrl, sourceUrl)
    if (!r.list.length) throw new Error('未解析到作品条目（页面结构可能已变化）')

    const fetchedAt = Date.now()
    const payload: ActorWorksPayload = {
      title: r.title,
      sourceUrl,
      fetchedAt,
      fetchedAtText: formatFetchTime(fetchedAt),
      fromCache: false,
      list: r.list,
      mode: r.mode,
      modeLabel: r.modeLabel,
      modes: r.modes,
      page: r.page,
      pageCount: r.pageCount,
      actorName: r.actorName || opts.fallbackName || '',
      starId: r.starId || opts.starId,
    }
    this.enrichVideos(payload.list)
    return payload
  }

  /**
   * 演员作品页（带缓存）：榜单卡片点「全部作品」后在应用内展示，不再跳浏览器
   * @param opts.starId JavLibrary 星级 ID（vl_star.php?s=xxxx），与 url 二选一
   * @param opts.url    作品页完整地址（starId 为空时使用）
   * @param opts.name   演员名（页面标题解析不出时的兜底，也用于写回缓存）
   * @param opts.mode   comments=有评论的影片 / all=所有的影片
   * @param opts.page   页码，从 1 起
   */
  async getActorWorks(opts: {
    starId?: string; url?: string; name?: string;
    mode?: ActorWorksMode; page?: number; force?: boolean; baseUrl?: string;
  } = {}): Promise<ActorWorksPayload> {
    const mode: ActorWorksMode = opts.mode === 'all' ? 'all' : 'comments'
    const page = Math.max(1, Number(opts.page) || 1)
    let starId = (opts.starId || '').trim()
    const url = (opts.url || '').trim()
    if (!starId) {
      const sm = /[?&]s=([^&]+)/.exec(url)
      if (sm) starId = sm[1]
    }
    if (!starId && !url) throw new Error('缺少演员作品页地址（starId 与 url 均为空）')

    const key = this.worksCacheKey({ starId, url, mode, page })
    const baseUrl = (opts.baseUrl || '').trim() || this.getLibraryBaseUrl()
    const fallbackName = (opts.name || '').trim()

    const payload = await this.loadWithCache<ActorWorksPayload>({
      key,
      sub: WORKS_SUB,
      force: opts.force,
      label: `演员作品页(${key})`,
      failText: '获取演员作品失败',
      read: () => this.readJsonCache<ActorWorksPayload>(WORKS_SUB, key, o => Array.isArray(o?.list)),
      write: p => this.writeJsonCache(WORKS_SUB, key, p, { max: WORKS_CACHE_MAX }),
      onHit: p => { this.enrichVideos(p.list) },
      fetch: async () => {
        const p = await this.fetchActorWorks({ starId, mode, page, baseUrl, fallbackName })
        if (!p.actorName && fallbackName) p.actorName = fallbackName
        return p
      },
    })
    // 缓存里可能没存下演员名（老缓存）：用榜单卡片带来的名字兜底
    if (!payload.actorName && fallbackName) payload.actorName = fallbackName
    return payload
  }

  /**
   * 榜单缓存落盘：打上当天日期戳，并只保留这一份。
   * 【为什么主动清】榜单是大文件（几十 KB 的 JSON + 头像路径），
   * 跨日重新抓取后其它缓存文件就是上一版了，留着只会占空间。
   */
  private writeCache<T>(key: string, payload: DiscoveryPayload<T>): void {
    this.writeJsonCache('', key, payload, { keepKey: key })
  }

  /**
   * 清掉不是今天的缓存文件（刚写入的那份除外）。
   * 【为什么主动清】榜单是大文件（几十 KB 的 JSON + 头像路径），
   * 任由它按 key 累积，翻几页就会堆出一堆再也用不上的旧版本。
   */
  private pruneStale(keepKey: string): void {
    try {
      const dir = this.cacheDir()
      if (!fs.existsSync(dir)) return
      const today = todayKey()
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.json')) continue
        const key = name.slice(0, -5)
        if (key === keepKey) continue
        try {
          const raw = fs.readFileSync(path.join(dir, name), 'utf-8')
          const obj = JSON.parse(raw)
          const d = String(obj?.cacheDate || '').trim() || todayKey(obj?.fetchedAt || 0)
          if (d !== today) fs.unlinkSync(path.join(dir, name))
        } catch {
          // 单个文件读不出/删不掉不影响其它：最多是留了一份旧缓存
        }
      }
    } catch (e: any) {
      logService.warn('Discovery', `清理旧缓存失败：${e?.message || e}`)
    }
  }

  /**
   * 取 JavLibrary 站点根地址：
   * 优先用设置页「地址配置」里 pluginID=library 且启用、且设为默认的条目；
   * 都没有则回退内置默认镜像。
   */
  getLibraryBaseUrl(): string {
    try {
      const servers = configService.read('Servers') as any[] | undefined
      if (Array.isArray(servers)) {
        const hit = servers.find(s =>
          s && s.enabled !== false && (s.pluginID === 'library' || /javlibrary|c99i/i.test(String(s.url || ''))))
        const url = (hit?.url || '').trim()
        if (url && /^https?:\/\//i.test(url)) {
          // 用户配置作为首选交给网关：健康时原样返回（零影响），
          // 但该域名连续失败冷却后仍可回退到内置镜像（避免"用户配的镜像挂了就彻底不可用"）。
          try { return siteGateway.pick('javlib', url.replace(/\/+$/, '')); } catch { return url.replace(/\/+$/, '') }
        }
      }
    } catch { /* 配置不可用时用默认值 */ }
    // 无用户配置：先取 JavLibrary 独立发现/预热出的最快域名（未探测前恒为 c99i，零影响），
    // 再经网关选路：首选健康时原样返回，冷却后才回退到同族其它镜像。
    const fallback = javlibPreferredBase()
    try { return siteGateway.pick('javlib', fallback); } catch { return fallback }
  }

  /** 页面基地址：https://www.c99i.com/cn/ */
  private pageBase(baseUrl: string): string {
    return `${baseUrl.replace(/\/+$/, '')}/cn/`
  }

  /**
   * 请求 Referer 按「目标 URL 自己」推导，确保与目标同源（Chromium 的 referrer 校验要求）。
   * - JavLibrary 系页面（pathname 以 /cn/ 开头）：保留 /cn/ 路径，防盗链习惯不变；
   * - 其它站点（JavBus/JavDB/Netflav…）：origin + '/'，避免把 JavLibrary 的 c99i/cn/ 串过去。
   * 【2026-11-25】此前 fetchPage 无条件用 pageBase(baseUrl)，JavBus 详情被套成 c99i/cn/
   * → ERR_BLOCKED_BY_CLIENT。此处是治本点；网关 failover 换 host 时另有一处同步改写（http-client）。
   */
  private refererOf(url: string): string {
    try {
      const u = new URL(url)
      return /^\/cn\//i.test(u.pathname) ? `${u.origin}/cn/` : `${u.origin}/`
    } catch {
      return ''
    }
  }

  /** 抓取并解析 star_mostfav.php */
  private async fetchActorRanking(baseUrl: string): Promise<DiscoveryPayload<ActorRankItem>> {
    const sourceUrl = `${this.pageBase(baseUrl)}star_mostfav.php`
    const html = await this.fetchPage(sourceUrl, baseUrl, '演员排行榜')

    const { title, list } = parseActorRankingHtml(html, baseUrl, sourceUrl)
    if (!list.length) throw new Error('未解析到榜单条目（页面结构可能已变化）')

    const fetchedAt = Date.now()
    return {
      title,
      sourceUrl,
      fetchedAt,
      fetchedAtText: formatFetchTime(fetchedAt),
      fromCache: false,
      list,
    }
  }

  // ==================== 本地头像 / 封面（优先于远程） ====================

  /**
   * 解析演员的本地头像：
   * ① 本地库 actor_info.ImagePath（缺失时探测磁盘并回写）
   * ② 本地库 actor_info.ImageUrl（远程地址，兜底用）
   * ③ 不在库中：直接按「姓名」探测 Actresses 目录（此前已缓存过的头像）
   * 站点头像（i.imgur.com 等）在国内常不可达，所以本地路径优先是刚需。
   */
  resolveLocalActorAvatar(name: string): {
    actorId: number; inLibrary: boolean; localAvatarPath: string; remoteAvatarUrl: string;
    hasLocalImage: boolean; actorName: string; matchedBy: 'exact' | 'loose' | 'none';
  } {
    const empty = {
      actorId: 0, inLibrary: false, localAvatarPath: '', remoteAvatarUrl: '',
      hasLocalImage: false, actorName: '', matchedBy: 'none' as const,
    }
    const n = (name || '').trim()
    if (!n) return empty
    try {
      // 匹配逻辑统一在 discovery-library（榜单 / 详情 / 头像抓取三处共用），
      // 这里只负责「命中后如何拿到可用的本地头像文件」。
      const row = lookupActorByName(n)
      if (row) {
        // 库里有记录：优先用（必要时重新探测磁盘，兼容手动拷入的图片）
        const p = imagePathService.syncActorLocalPath(row.actorId, row.actorName).path
          || (row.imagePath && fs.existsSync(row.imagePath) ? row.imagePath : '')
        return {
          actorId: row.actorId,
          inLibrary: true,
          localAvatarPath: p,
          remoteAvatarUrl: row.imageUrl.trim(),
          hasLocalImage: !!p,
          actorName: row.actorName,
          matchedBy: row.matchedBy,
        }
      }

      // 不在库里：按姓名探测已缓存的头像文件
      // 注意：这里有本地头像但 actorId=0，既不是「已收录」也不是「完全没有」——
      // UI 侧需要第三种形态（有本地头像 / 未收录），早期版本把它当成同一种情况，
      // 于是出现过「头像显示了，标记却说没有」的自相矛盾。
      const found = resolveActorImage('', n).existing
      if (found) return { ...empty, localAvatarPath: found, hasLocalImage: true }
    } catch (e: any) {
      logService.debug('Discovery', `[本地头像] 解析失败 ${n}：${e?.message || e}`)
    }
    return empty
  }

  /** 给演员榜单条目回填本地头像 / 库中 ID */
  private enrichActors(list: ActorRankItem[]): ActorRankItem[] {
    for (const it of list || []) {
      const r = this.resolveLocalActorAvatar(it.name)
      it.actorId = r.actorId
      it.inLibrary = r.inLibrary
      it.localAvatarPath = r.localAvatarPath
      if (!it.avatarUrl && r.remoteAvatarUrl) it.avatarUrl = r.remoteAvatarUrl
    }
    return list
  }

  /**
   * 主动获取演员头像（本地缺失时）：
   * 先查本地（库 / 已缓存），都没有再走「演员数据源多源聚合」抓取并下载落盘。
   * @param name        演员名
   * @param remoteUrl   榜单页带过来的远程头像地址（最后兜底候选）
   * @param signal      取消信号
   */
  async fetchActorAvatar(opts: {
    name: string; remoteUrl?: string; signal?: AbortSignal;
  }): Promise<{ name: string; localAvatarPath: string; actorId: number; inLibrary: boolean; source: 'local' | 'fetched'; error?: string }> {
    const name = (opts.name || '').trim()
    if (!name) throw new Error('演员名为空')

    // ① 本地已存在（库里 / 已缓存文件）→ 直接返回，不发请求
    const local = this.resolveLocalActorAvatar(name)
    if (local.localAvatarPath) {
      return {
        name, localAvatarPath: local.localAvatarPath, actorId: local.actorId,
        inLibrary: local.inLibrary, source: 'local',
      }
    }

    // ② 走演员数据源（多源聚合：minnano / javdb / wikidata / gfriends / theporndb / r18）
    const header = crawlerService.buildDefaultHeader()
    const agg = await crawlerService.fetchActorAggregated(name, header, {
      cacheDir: this.actorCacheDir(),
      signal: opts.signal,
    })

    const candidates: string[] = []
    for (const u of agg?.imageUrls || []) if (u) candidates.push(u)
    if (agg?.imageUrl) candidates.push(agg.imageUrl)
    if (opts.remoteUrl) candidates.push(opts.remoteUrl)

    if (!candidates.length) {
      throw new Error('演员数据源未返回可用头像')
    }

    for (const url of candidates.slice(0, 4)) {
      if (opts.signal?.aborted) throw new Error('已取消')
      try {
        const ext = extFromUrl(url)
        const r = await downloadService.downloadActorImage({
          actorId: local.actorId || '',
          actorName: name,
          url,
          ext,
          headers: header.headers,
          proxy: header.proxy,
          onError: (m) => logService.warn('Discovery', `[头像下载] ${name}: ${m}`),
        })
        if (r.ok && r.path) {
          // 落盘后若在库中则回写 actor_info.ImagePath，让演员页也用上
          if (local.actorId) {
            try {
              const p = imagePathService.syncActorLocalPath(local.actorId, name, true)
              if (p.path) {
                return { name, localAvatarPath: p.path, actorId: local.actorId, inLibrary: true, source: 'fetched' }
              }
            } catch { /* 回写失败不影响展示 */ }
          }
          return {
            name, localAvatarPath: r.path, actorId: local.actorId,
            inLibrary: local.inLibrary, source: 'fetched',
          }
        }
      } catch (e: any) {
        logService.warn('Discovery', `[头像下载异常] ${name}: ${e?.message || e}`)
      }
    }
    throw new Error('头像下载失败（所有候选地址均不可用）')
  }

  /** 演员源索引缓存目录（gFriends Filetree 落盘）：同样跟随「发现缓存」目录 */
  private actorCacheDir(): string {
    try {
      return path.join(resourcePaths.getCacheDir(), 'actor-index')
    } catch {
      return ''
    }
  }

  /**
   * 演员排行榜屏蔽：按演员名（大小写不敏感）/ starId 命中本地黑名单者剔除。
   * 【为什么返回新数组而不是原地 splice】loadWithCache 命中缓存时 onHit 拿到的
   * 可能就是缓存对象本身，原地改会污染缓存 —— 用户后来取消屏蔽，该演员也回不来了
   * （得等 force 刷新）。返回新数组交给调用方替换 list 则每次都基于完整榜单重算。
   */
  private filterBlacklistedActors(list: ActorRankItem[]): ActorRankItem[] {
    if (!Array.isArray(list) || !list.length) return list || []
    return list.filter(a => !isActorBlacklisted(a?.name, a?.starId))
  }

  /**
   * 演员排行榜（带缓存）
   * @param opts.force  true=忽略缓存强制重新抓取（UI「刷新」按钮）
   * @param opts.baseUrl 覆盖站点地址（默认取配置/内置镜像）
   */
  async getActorRanking(opts: { force?: boolean; baseUrl?: string } = {}): Promise<DiscoveryPayload<ActorRankItem>> {
    const key = 'actor-ranking'
    const baseUrl = (opts.baseUrl || '').trim() || this.getLibraryBaseUrl()

    return this.loadWithCache<DiscoveryPayload<ActorRankItem>>({
      key,
      sub: '',
      force: opts.force,
      label: '演员排行榜',
      failText: '获取演员排行榜失败',
      read: () => this.readCache<ActorRankItem>(key),
      write: p => this.writeCache(key, p),
      // 【2026-11-13 持久化】演员排行榜信息当天内直接复用；抓取失败降级旧数据（stale）
      maxAgeMs: 7 * 24 * 60 * 60 * 1000,
      onHit: p => { this.enrichActors(p.list); p.list = this.filterBlacklistedActors(p.list) },
      fetch: async () => {
        const payload = await this.fetchActorRanking(baseUrl)
        this.enrichActors(payload.list)
        payload.list = this.filterBlacklistedActors(payload.list)
        return payload
      },
    })
  }

  // ==================== 影片榜单（高评价 / 新发行） ====================

  /** 榜单页地址：mode=2 为「全部」，不带 mode 为「上个月」；page 从 1 起 */
  private videoRankingUrl(baseUrl: string, page: string, mode: VideoRankingMode, page2: number): string {
    const base = this.pageBase(baseUrl)
    const p = Math.max(1, Number(page2) || 1)
    if (mode === 'all') return `${base}${page}?&mode=2&page=${p}`
    return `${base}${page}?&mode=&page=${p}`
  }

  /** 抓取并解析影片榜单页（vl_bestrated.php / vl_newrelease.php） */
  private async fetchVideoRanking(opts: {
    page: string; mode: VideoRankingMode; page2: number; baseUrl: string;
  }): Promise<DiscoveryPayload<VideoRankItem>> {
    const sourceUrl = this.videoRankingUrl(opts.baseUrl, opts.page, opts.mode, opts.page2)
    const html = await this.fetchPage(sourceUrl, opts.baseUrl, '影片榜单')

    const r = parseVideoRankingHtml(html, opts.baseUrl, sourceUrl)
    if (!r.list.length) throw new Error('未解析到榜单条目（页面结构可能已变化）')

    const fetchedAt = Date.now()
    const payload: DiscoveryPayload<VideoRankItem> = {
      title: r.title,
      sourceUrl,
      fetchedAt,
      fetchedAtText: formatFetchTime(fetchedAt),
      fromCache: false,
      list: r.list,
      mode: r.mode,
      modeLabel: r.modeLabel,
      modes: r.modes,
      page: r.page,
      pageCount: r.pageCount,
    }
    this.enrichVideos(payload.list)
    return payload
  }

  /**
   * 回填「本地库是否已有该番号」+ 本地封面路径
   * 用于在榜单卡片上打「已在库」标记，并让已入库的片子直接显示本地封面（远程图常被墙）
   */
  private enrichVideos(list: VideoRankItem[]): VideoRankItem[] {
    if (!list || !list.length) return list
    const hits = this.lookupLibraryByVids(list.map(x => x.vid || ''))
    // 收藏状态一次问完整批（榜单 / 作品页一页几十条，逐条查会把同一个 JSON 读几十遍）
    const inputs = list.map(x => ({ videoId: x.videoId, vid: x.vid, title: x.title }))
    const wished = discoveryWishlist.hasMany(inputs)
    const disliked = discoveryUninterested.hasMany(inputs)
    list.forEach((it, i) => { it.wished = wished[i]; it.disliked = disliked[i] })
    for (const it of list) {
      const hit = findLibraryHit(hits, it.vid || '')
      if (!hit) { it.inLibrary = false; continue }
      it.inLibrary = true
      it.dataId = hit.dataId
      if (hit.localCoverPath) it.localCoverPath = hit.localCoverPath
    }
    return list
  }

  /**
   * 影片榜单（带缓存）：高评价 vl_bestrated.php / 新发行 vl_newrelease.php
   * @param opts.kind  'bestRated' | 'newRelease'
   * @param opts.mode  'month'=上个月（默认） / 'all'=全部
   * @param opts.page  页码，从 1 起
   */
  async getVideoRanking(opts: {
    kind?: 'bestRated' | 'newRelease';
    mode?: VideoRankingMode;
    page?: number;
    force?: boolean;
    baseUrl?: string;
  } = {}): Promise<DiscoveryPayload<VideoRankItem>> {
    const kind = opts.kind === 'newRelease' ? 'newRelease' : 'bestRated'
    const pageFile = kind === 'newRelease' ? 'vl_newrelease.php' : 'vl_bestrated.php'
    const mode: VideoRankingMode = opts.mode === 'all' ? 'all' : 'month'
    const page = Math.max(1, Number(opts.page) || 1)
    const key = `${kind}-${mode}-${page}`
    const baseUrl = (opts.baseUrl || '').trim() || this.getLibraryBaseUrl()

    return this.loadWithCache<DiscoveryPayload<VideoRankItem>>({
      key,
      sub: '',
      force: opts.force,
      label: `影片榜单(${key})`,
      failText: '获取榜单失败',
      read: () => this.readCache<VideoRankItem>(key),
      write: p => this.writeCache(key, p),
      onHit: p => { this.enrichVideos(p.list) },
      fetch: async () => {
        const payload = await this.fetchVideoRanking({ page: pageFile, mode, page2: page, baseUrl })
        this.enrichVideos(payload.list)
        return payload
      },
    })
  }
}

/**
 * metadata_video.ImageUrls（JSON）→ 本地大图绝对路径。
 * 远程封面常被墙，凡是本地有落盘图的都必须优先用本地，故单独抽出来复用。
 */
/** 从 URL 取扩展名（默认 .jpg） */
function extFromUrl(url: string, fallback = '.jpg'): string {
  try {
    const m = new URL(url).pathname.match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i)
    return m ? '.' + m[1].toLowerCase() : fallback
  } catch {
    const m = url.match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i)
    return m ? '.' + m[1].toLowerCase() : fallback
  }
}

export const discoveryService = new DiscoveryService()
