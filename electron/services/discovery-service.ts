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
import { app } from 'electron'
import { HttpClient } from '../utils/http-client'
import { DBConnection } from '../db/connection'
import { configService } from './config-service'
import { logService } from './log-service'
import { imagePathService } from './image-path-service'
import { crawlerService } from './crawler-service'
import { downloadService } from './download-service'
import { resolveActorImage } from '../utils/path-resolver'
import { resourcePaths } from './resource-paths'
import { parseActorRankingHtml, parseVideoRankingHtml, parseActorWorksHtml } from './discovery-parser'
import type { ActorRankItem, ActorWorksResult, VideoRankItem } from './discovery-parser'
import { parseVideoDetailHtml } from './discovery-detail-parser'
import type { VideoDetail } from './discovery-detail-parser'

/** 影片榜单筛选模式：month=上个月（mode=1/空） / all=全部（mode=2） */
export type VideoRankingMode = 'month' | 'all'

/** JavLibrary 默认镜像（library.plugin.ts 中同名常量） */
const DEFAULT_BASE_URL = 'https://www.c99i.com'

/** 详情缓存最多保留的份数（按写入时间保留最近的） */
const DETAIL_CACHE_MAX = 200
/** 演员作品页缓存最多保留的份数（每位演员 × 模式 × 页码，量级比详情小） */
const WORKS_CACHE_MAX = 120

/** 演员作品页筛选：comments=有评论的影片（站点默认） / all=所有的影片 */
export type ActorWorksMode = 'comments' | 'all'

/**
 * 演员作品页返回结构
 * 与榜单同构（list 复用 VideoRankItem：番号/封面/详情页地址一致，
 * 点击后就能直接走影片详情面板），额外带演员名与星级 ID 供面板头部展示。
 */
export interface ActorWorksPayload {
  /** 页面标题（如「林芽依 所演出的影片」） */
  title: string
  /** 来源页地址 */
  sourceUrl: string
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
export interface VideoDetailPayload {
  detail: VideoDetail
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

/** 榜单条目通用返回结构 */
export interface DiscoveryPayload<T> {
  /** 榜单标题（页面 .boxtitle，如「最受欢迎演员」） */
  title: string
  /** 本次数据来源页地址 */
  sourceUrl: string
  /** 内容获取时间（epoch ms）——UI 用来标记「本次内容获取时间」 */
  fetchedAt: number
  /** 内容获取时间（可读文本 YYYY-MM-DD HH:mm:ss） */
  fetchedAtText: string
  /** true=来自缓存/网络失败降级；false=本次实时抓取 */
  fromCache: boolean
  /** 网络失败后降级给出旧数据 */
  stale?: boolean
  /** 降级原因（stale 时才有） */
  error?: string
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

  // ==================== 影片详情（应用内查看，替代跳转浏览器） ====================

  /**
   * 详情缓存目录：**必须是独立子目录**。
   * 榜单的 pruneStale 只扫缓存根目录下的顶层 .json，子目录不受影响；
   * 若把详情平铺进根目录，每次刷新榜单都会把详情缓存一起清掉。
   */
  private detailCacheDir(): string {
    return path.join(this.cacheDir(), 'detail')
  }

  private detailCacheFile(key: string): string {
    return path.join(this.detailCacheDir(), `${key}.json`)
  }

  /** 缓存键：有 videoId 用它（可读），否则用 URL 的短哈希 */
  private detailCacheKey(opts: { videoId?: string; url?: string }): string {
    const id = (opts.videoId || '').trim()
    if (id) return id.replace(/[^a-z0-9_-]/gi, '_')
    try {
      return crypto.createHash('md5').update((opts.url || '').trim()).digest('hex').slice(0, 16)
    } catch {
      return ((opts.url || '').replace(/[^a-z0-9_-]/gi, '_') || 'detail').slice(-48)
    }
  }

  private readDetailCache(key: string): VideoDetailPayload | null {
    try {
      const f = this.detailCacheFile(key)
      if (!fs.existsSync(f)) return null
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8')) as VideoDetailPayload
      if (!obj || !obj.detail) return null
      return obj
    } catch (e: any) {
      logService.warn('Discovery', `读取详情缓存失败(${key})：${e?.message || e}`)
      return null
    }
  }

  private writeDetailCache(key: string, payload: VideoDetailPayload): void {
    try {
      const dir = this.detailCacheDir()
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const withDate = { ...(payload as any), cacheDate: todayKey(payload.fetchedAt || Date.now()) }
      fs.writeFileSync(this.detailCacheFile(key), JSON.stringify(withDate), 'utf-8')
      this.pruneDetailCache()
    } catch (e: any) {
      logService.warn('Discovery', `写入详情缓存失败(${key})：${e?.message || e}`)
    }
  }

  /**
   * 详情缓存裁剪：清掉「不是今天」的，并按数量上限保底。
   * 【为什么单独一套】详情是按 videoId 存的，用户一天内可能点开几十部，
   * 只按天清会在单日里堆很多；补一个数量上限（保留最近的 N 份）兜住磁盘占用。
   */
  private pruneDetailCache(): void {
    try {
      const dir = this.detailCacheDir()
      if (!fs.existsSync(dir)) return
      const startOfToday = new Date()
      startOfToday.setHours(0, 0, 0, 0)
      const entries = fs.readdirSync(dir)
        .filter(n => n.endsWith('.json'))
        .map(n => {
          const p = path.join(dir, n)
          let mtime = 0
          try { mtime = fs.statSync(p).mtimeMs || 0 } catch { /* 读不到就按 0 处理 */ }
          return { p, mtime }
        })
      for (const e of entries) {
        if (e.mtime && e.mtime < startOfToday.getTime()) {
          try { fs.unlinkSync(e.p) } catch { /* 删不掉不影响其它 */ }
        }
      }
      // 数量上限：保留最近写入的 N 份
      const rest = entries.filter(e => fs.existsSync(e.p)).sort((a, b) => b.mtime - a.mtime)
      for (let i = DETAIL_CACHE_MAX; i < rest.length; i++) {
        try { fs.unlinkSync(rest[i].p) } catch { /* ignore */ }
      }
    } catch (e: any) {
      logService.warn('Discovery', `清理详情缓存失败：${e?.message || e}`)
    }
  }

  /** 详情页地址：<base>/cn/<videoId>.html */
  private videoDetailUrl(baseUrl: string, videoId: string): string {
    return `${this.pageBase(baseUrl)}${videoId}.html`
  }

  /** 抓取并解析详情页 */
  private async fetchVideoDetail(url: string, baseUrl: string): Promise<VideoDetail> {
    logService.info('Discovery', `抓取影片详情：${url}`)
    const res = await HttpClient.get(url, {
      timeout: 20,
      retries: 1,
      retryDelay: 800,
      ignoreCert: true,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: `${this.pageBase(baseUrl)}`,
        Cookie: 'over18=18',
      },
    })
    if (!res || res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res?.status ?? '无响应'}`)
    }
    const html = res.data || ''
    if (!html) throw new Error('响应内容为空')
    const detail = parseVideoDetailHtml(html, baseUrl, url)
    // 判定「真的解析到了」：番号/标题/封面三者至少有一个，否则多半是被反爬挡了
    if (!detail.vid && !detail.title && !detail.coverUrl) {
      throw new Error('未解析到影片信息（页面结构可能已变化，或需要验证）')
    }
    return detail
  }

  /** 回填本地库命中（番号）+ 演员本地头像 */
  private enrichDetail(detail: VideoDetail): VideoDetail {
    const vid = (detail.vid || '').trim()
    if (vid) {
      try {
        const db = DBConnection.getDatasDB()
        const row = db.prepare(`
          SELECT v.VID AS VID, m.DataID AS DataID, v.ImageUrls AS ImageUrls
          FROM metadata_video v INNER JOIN metadata m ON m.DataID=v.DataID
          WHERE m.DataType=0 AND UPPER(v.VID)=? LIMIT 1
        `).get(vid.toUpperCase()) as { VID: string; DataID: number; ImageUrls?: string } | undefined
        if (row) {
          detail.inLibrary = true
          detail.dataId = Number(row.DataID) || 0
          try {
            const o = JSON.parse(row.ImageUrls || '{}')
            const local = String(o?.bigimage_local || '').trim()
            if (local && fs.existsSync(local)) detail.localCoverPath = local
          } catch { /* ImageUrls 非法 JSON 忽略 */ }
        } else {
          detail.inLibrary = false
        }
      } catch (e: any) {
        logService.warn('Discovery', `[详情·本地命中] 查询失败：${e?.message || e}`)
      }
    }
    for (const c of detail.cast || []) {
      const r = this.resolveLocalActorAvatar(c.name)
      c.actorId = r.actorId
      c.inLibrary = r.inLibrary
      c.localAvatarPath = r.localAvatarPath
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
  } = {}): Promise<VideoDetailPayload> {
    const baseUrl = (opts.baseUrl || '').trim() || this.getLibraryBaseUrl()
    const videoId = (opts.videoId || '').trim()
    const url = (opts.url || '').trim() || (videoId ? this.videoDetailUrl(baseUrl, videoId) : '')
    if (!url) throw new Error('缺少详情页地址（videoId 与 url 均为空）')

    const key = this.detailCacheKey({ videoId, url })
    const cached = this.readDetailCache(key)

    if (!opts.force && this.isToday(cached) && cached) {
      this.enrichDetail(cached.detail)
      return { ...cached, fromCache: true }
    }

    try {
      const detail = this.enrichDetail(await this.fetchVideoDetail(url, baseUrl))
      const fetchedAt = Date.now()
      const payload: VideoDetailPayload = {
        detail,
        fetchedAt,
        fetchedAtText: formatFetchTime(fetchedAt),
        fromCache: false,
      }
      this.writeDetailCache(key, payload)
      return payload
    } catch (e: any) {
      const msg = e?.message || String(e)
      logService.error('Discovery', `影片详情(${key})抓取失败：${msg}`)
      if (cached) {
        // 降级：有旧缓存就先给旧的，并标记 stale，UI 提示「重新获取失败」
        this.enrichDetail(cached.detail)
        return { ...cached, fromCache: true, stale: true, error: msg }
      }
      throw new Error(`获取影片详情失败：${msg}`)
    }
  }

  // ==================== 演员作品页（/cn/vl_star.php?s=xxxx） ====================

  /**
   * 作品页缓存目录：**独立子目录**（与详情同理）。
   * 榜单的 pruneStale 只扫缓存根目录下的顶层 .json，子目录不受影响。
   */
  private worksCacheDir(): string {
    return path.join(this.cacheDir(), 'works')
  }

  private worksCacheFile(key: string): string {
    return path.join(this.worksCacheDir(), `${key}.json`)
  }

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

  private readWorksCache(key: string): ActorWorksPayload | null {
    try {
      const f = this.worksCacheFile(key)
      if (!fs.existsSync(f)) return null
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8')) as ActorWorksPayload
      if (!obj || !Array.isArray(obj.list)) return null
      return obj
    } catch (e: any) {
      logService.warn('Discovery', `读取作品页缓存失败(${key})：${e?.message || e}`)
      return null
    }
  }

  private writeWorksCache(key: string, payload: ActorWorksPayload): void {
    try {
      const dir = this.worksCacheDir()
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const withDate = { ...(payload as any), cacheDate: todayKey(payload.fetchedAt || Date.now()) }
      fs.writeFileSync(this.worksCacheFile(key), JSON.stringify(withDate), 'utf-8')
      this.pruneSubCache(dir, WORKS_CACHE_MAX)
    } catch (e: any) {
      logService.warn('Discovery', `写入作品页缓存失败(${key})：${e?.message || e}`)
    }
  }

  /**
   * 子目录缓存裁剪（详情 / 作品页共用）：删掉非今天的，并按数量上限保留最近写入的。
   * 【为什么不是只按天】同一天内用户可能翻很多演员/很多页，只按天清会在单日里堆积。
   */
  private pruneSubCache(dir: string, max: number): void {
    try {
      if (!fs.existsSync(dir)) return
      const startOfToday = new Date()
      startOfToday.setHours(0, 0, 0, 0)
      const entries = fs.readdirSync(dir)
        .filter(n => n.endsWith('.json'))
        .map(n => {
          const p = path.join(dir, n)
          let mtime = 0
          try { mtime = fs.statSync(p).mtimeMs || 0 } catch { /* 读不到按 0 处理 */ }
          return { p, mtime }
        })
      for (const e of entries) {
        if (e.mtime && e.mtime < startOfToday.getTime()) {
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
    logService.info('Discovery', `抓取演员作品页：${sourceUrl}`)
    const res = await HttpClient.get(sourceUrl, {
      timeout: 20,
      retries: 1,
      retryDelay: 800,
      ignoreCert: true,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: `${this.pageBase(opts.baseUrl)}`,
        Cookie: 'over18=18',
      },
    })
    if (!res || res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res?.status ?? '无响应'}`)
    }
    const html = res.data || ''
    if (!html) throw new Error('响应内容为空')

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
    const cached = this.readWorksCache(key)

    if (!opts.force && this.isToday(cached) && cached) {
      this.enrichVideos(cached.list)
      return { ...cached, fromCache: true, actorName: cached.actorName || (opts.name || '') }
    }

    const baseUrl = (opts.baseUrl || '').trim() || this.getLibraryBaseUrl()
    try {
      const payload = await this.fetchActorWorks({
        starId, mode, page, baseUrl, fallbackName: opts.name,
      })
      if (!payload.actorName && opts.name) payload.actorName = opts.name
      this.writeWorksCache(key, payload)
      return payload
    } catch (e: any) {
      const msg = e?.message || String(e)
      logService.error('Discovery', `演员作品页(${key})抓取失败：${msg}`)
      if (cached) {
        this.enrichVideos(cached.list)
        return { ...cached, fromCache: true, stale: true, error: msg }
      }
      throw new Error(`获取演员作品失败：${msg}`)
    }
  }

  private writeCache<T>(key: string, payload: DiscoveryPayload<T>): void {
    try {
      const dir = this.cacheDir()
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      // 落盘时打上当天的日期戳，供 isToday 判定
      const withDate = { ...(payload as any), cacheDate: todayKey(payload.fetchedAt || Date.now()) }
      fs.writeFileSync(this.cacheFile(key), JSON.stringify(withDate), 'utf-8')
      // 「只保留一份」：跨日重新抓取后，其它缓存文件就是上一版了，
      // 留着只会占空间并在清缓存时让人分不清哪份是新的 —— 直接清掉。
      this.pruneStale(key)
    } catch (e: any) {
      logService.warn('Discovery', `写入缓存失败(${key})：${e?.message || e}`)
    }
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
        if (url && /^https?:\/\//i.test(url)) return url.replace(/\/+$/, '')
      }
    } catch { /* 配置不可用时用默认值 */ }
    return DEFAULT_BASE_URL
  }

  /** 页面基地址：https://www.c99i.com/cn/ */
  private pageBase(baseUrl: string): string {
    return `${baseUrl.replace(/\/+$/, '')}/cn/`
  }

  /** 抓取并解析 star_mostfav.php */
  private async fetchActorRanking(baseUrl: string): Promise<DiscoveryPayload<ActorRankItem>> {
    const sourceUrl = `${this.pageBase(baseUrl)}star_mostfav.php`
    logService.info('Discovery', `抓取演员排行榜：${sourceUrl}`)
    const res = await HttpClient.get(sourceUrl, {
      timeout: 20,
      retries: 1,
      retryDelay: 800,
      ignoreCert: true,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: `${this.pageBase(baseUrl)}`,
        Cookie: 'over18=18',
      },
    })
    if (!res || res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res?.status ?? '无响应'}`)
    }
    const html = res.data || ''
    if (!html) throw new Error('响应内容为空')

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
  } {
    const empty = { actorId: 0, inLibrary: false, localAvatarPath: '', remoteAvatarUrl: '' }
    const n = (name || '').trim()
    if (!n) return empty
    try {
      const db = DBConnection.getDatasDB()
      const row = db.prepare(
        `SELECT ActorID, ActorName, ImagePath, ImageUrl FROM actor_info WHERE ActorName=? COLLATE NOCASE LIMIT 1`,
      ).get(n) as { ActorID: number; ActorName: string; ImagePath?: string; ImageUrl?: string } | undefined

      if (row) {
        // 库里有记录：优先用（必要时重新探测磁盘，兼容手动拷入的图片）
        const p = imagePathService.syncActorLocalPath(row.ActorID, row.ActorName).path
          || (row.ImagePath && fs.existsSync(row.ImagePath) ? row.ImagePath : '')
        return {
          actorId: Number(row.ActorID) || 0,
          inLibrary: true,
          localAvatarPath: p,
          remoteAvatarUrl: (row.ImageUrl || '').trim(),
        }
      }

      // 不在库里：按姓名探测已缓存的头像文件
      const found = resolveActorImage('', n).existing
      if (found) return { actorId: 0, inLibrary: false, localAvatarPath: found, remoteAvatarUrl: '' }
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
   * 演员排行榜（带缓存）
   * @param opts.force  true=忽略缓存强制重新抓取（UI「刷新」按钮）
   * @param opts.baseUrl 覆盖站点地址（默认取配置/内置镜像）
   */
  async getActorRanking(opts: { force?: boolean; baseUrl?: string } = {}): Promise<DiscoveryPayload<ActorRankItem>> {
    const key = 'actor-ranking'
    const cached = this.readCache<ActorRankItem>(key)
    const isFresh = this.isToday(cached)

    if (!opts.force && isFresh && cached) {
      const p = { ...cached, fromCache: true }
      this.enrichActors(p.list)
      return p
    }

    const baseUrl = (opts.baseUrl || '').trim() || this.getLibraryBaseUrl()
    try {
      const payload = await this.fetchActorRanking(baseUrl)
      this.enrichActors(payload.list)
      this.writeCache(key, payload)
      return payload
    } catch (e: any) {
      const msg = e?.message || String(e)
      logService.error('Discovery', `演员排行榜抓取失败：${msg}`)
      // 降级：有旧缓存就先给旧的，并标记 stale
      if (cached) {
        const p = { ...cached, fromCache: true, stale: true, error: msg }
        this.enrichActors(p.list)
        return p
      }
      throw new Error(`获取演员排行榜失败：${msg}`)
    }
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
    logService.info('Discovery', `抓取影片榜单：${sourceUrl}`)
    const res = await HttpClient.get(sourceUrl, {
      timeout: 20,
      retries: 1,
      retryDelay: 800,
      ignoreCert: true,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: `${this.pageBase(opts.baseUrl)}`,
        Cookie: 'over18=18',
      },
    })
    if (!res || res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res?.status ?? '无响应'}`)
    }
    const html = res.data || ''
    if (!html) throw new Error('响应内容为空')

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
    const vids = (list || []).map(x => (x.vid || '').trim()).filter(Boolean)
    if (!vids.length) return list
    try {
      const db = DBConnection.getDatasDB()
      const ph = vids.map(() => '?').join(',')
      const rows = db.prepare(`
        SELECT v.VID AS VID, m.DataID AS DataID, v.ImageUrls AS ImageUrls
        FROM metadata_video v INNER JOIN metadata m ON m.DataID=v.DataID
        WHERE m.DataType=0 AND UPPER(v.VID) IN (${ph})
      `).all(...vids.map(v => v.toUpperCase())) as { VID: string; DataID: number; ImageUrls?: string }[]
      const map = new Map<string, { DataID: number; ImageUrls?: string }>()
      for (const r of rows) map.set(String(r.VID || '').toUpperCase(), r)

      for (const it of list) {
        const hit = map.get((it.vid || '').toUpperCase())
        if (!hit) { it.inLibrary = false; continue }
        it.inLibrary = true
        it.dataId = Number(hit.DataID) || 0
        try {
          const o = JSON.parse(hit.ImageUrls || '{}')
          const local = String(o?.bigimage_local || '').trim()
          if (local && fs.existsSync(local)) it.localCoverPath = local
        } catch { /* ImageUrls 非法 JSON 忽略 */ }
      }
    } catch (e: any) {
      logService.warn('Discovery', `[本地命中] 查询失败：${e?.message || e}`)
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

    const cached = this.readCache<VideoRankItem>(key)
    const isFresh = this.isToday(cached)

    if (!opts.force && isFresh && cached) {
      this.enrichVideos(cached.list)
      return { ...cached, fromCache: true }
    }

    const baseUrl = (opts.baseUrl || '').trim() || this.getLibraryBaseUrl()
    try {
      const payload = await this.fetchVideoRanking({ page: pageFile, mode, page2: page, baseUrl })
      this.writeCache(key, payload)
      return payload
    } catch (e: any) {
      const msg = e?.message || String(e)
      logService.error('Discovery', `影片榜单(${key})抓取失败：${msg}`)
      if (cached) {
        this.enrichVideos(cached.list)
        return { ...cached, fromCache: true, stale: true, error: msg }
      }
      throw new Error(`获取榜单失败：${msg}`)
    }
  }
}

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
