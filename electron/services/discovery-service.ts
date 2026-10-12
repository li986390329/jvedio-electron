// 「发现」栏目数据服务
// 数据来源：JavLibrary 榜单页（默认镜像 https://www.c99i.com/cn/）
//   - 演员排行榜：/cn/star_mostfav.php → .starbox .searchitem
// 设计要点：
//   1) 抓取走 HttpClient（electron.net 浏览器网络栈，复用系统/会话代理，避免直连被重置）
//   2) 结果落盘缓存（userData/discovery/*.json），并写入 fetchedAt 供 UI 展示「本次获取时间」
//   3) 网络失败时降级返回上一次缓存（stale=true），保证页面不空白

import * as fs from 'fs'
import * as path from 'path'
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
import { parseActorRankingHtml, parseVideoRankingHtml } from './discovery-parser'
import type { ActorRankItem, VideoRankItem } from './discovery-parser'

/** 影片榜单筛选模式：month=上个月（mode=1/空） / all=全部（mode=2） */
export type VideoRankingMode = 'month' | 'all'

/** JavLibrary 默认镜像（library.plugin.ts 中同名常量） */
const DEFAULT_BASE_URL = 'https://www.c99i.com'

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
  private isToday<T>(payload: DiscoveryPayload<T> | null): boolean {
    if (!payload) return false
    const date = String((payload as any).cacheDate || '').trim()
      || todayKey(payload.fetchedAt || 0)
    return date === todayKey()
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
