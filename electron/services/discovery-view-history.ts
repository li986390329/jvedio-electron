/* ============================================================
   发现栏目 · 在线影片「查看过」历史
   ------------------------------------------------------------
   多个页面（高评价 / 新发行 / JavBus / 新片速递 / Netflav / 演员作品）
   共用同一个 VideoDetailPanel，用户很容易忘记哪部片子已经点开看过。
   本服务把每次在线详情查看记进 datas 库的 discovery_view_history，
   并提供「在线查看」tab 的分页列表与批量查询。

   【历史兼容】老版本没有这张表，但 detail 已经写进 discovery_detail_cache。
   首次查询时把这些缓存行按 FetchedAt 回填为查看历史（INSERT OR IGNORE，
   不会覆盖用户后来的新查看时间），所以「历史缓存到本地的在线查看都算」。

   【去重】优先按番号宽松键（ABC-123 / ABC123 同一部），没有番号才按
   site + videoId 生成的缓存键；与收藏 / 不感兴趣口径一致。

   【SQL 归属】所有语句在 db/repositories/discovery-view-history.repo.ts，
   这里只做键计算、回填解析和分页边界。
   ============================================================ */
import { DBConnection } from '../db/connection'
import {
  DiscoveryViewHistoryRepo,
  type ViewHistoryRow,
  type ViewHistorySeed,
} from '../db/repositories/discovery-view-history.repo'
import { vidLooseKey } from './discovery-library'
import type { ViewHistoryListParams } from '../../src/types'

export type ViewHistorySite = 'javlib' | 'javdb' | 'javbus' | 'netflav'

export interface ViewHistoryInput {
  videoId?: string
  vid?: string
  title?: string
  coverUrl?: string
  detailUrl?: string
  site?: ViewHistorySite
  /** 详情缓存键；给了就直接用，保证与 discovery_detail_cache 同源 */
  cacheKey?: string
}

export interface ViewHistoryItem {
  dedupeKey: string
  cacheKey: string
  videoId: string
  vid: string
  title: string
  coverUrl: string
  detailUrl: string
  site: ViewHistorySite
  viewedAt: number
  firstViewedAt: number
  /** 当前详情缓存是否仍在（列表展示用，辅助判断以前是否查看过） */
  cached: boolean
}

function str(v: unknown): string { return String(v ?? '').trim() }

/** 与 discovery-service.detailCacheKey + 各站前缀完全同口径 */
export function viewCacheKeyOf(input: ViewHistoryInput): string {
  if (input.cacheKey) return str(input.cacheKey)
  const raw = str(input.videoId)
  if (!raw) return ''
  const site = input.site || 'javlib'
  if (site === 'netflav') return `nf-${raw}`
  if (site === 'javdb') return `jdb-v2-${raw}`
  if (site === 'javbus') return `jbus-${raw}`
  return raw.replace(/[^a-z0-9_-]/gi, '_')
}

function siteOfCacheKey(key: string): ViewHistorySite {
  if (key.startsWith('nf-')) return 'netflav'
  if (key.startsWith('jdb-v2-')) return 'javdb'
  if (key.startsWith('jbus-')) return 'javbus'
  return 'javlib'
}

function dedupeOf(input: ViewHistoryInput): string {
  const vid = str(input.vid)
  if (vid) return `vid:${vidLooseKey(vid)}`
  const key = viewCacheKeyOf(input)
  return key ? `key:${key}` : ''
}

/**
 * 详情地址是否明显属于另一个站点。旧版本曾把 jdb- 缓存里的 sourceUrl 写成
 * JavLibrary 地址（CLUB-950 → h103n 404），这类脏历史行不能直接拿去调详情 IPC，
 * 否则按站点分支抓 JavDB 时会把 library 地址当权威 URL。只认明确跨站的情况，
 * 新域名/未知域名一律保留，避免误删可用地址。
 */
function crossSiteUrl(site: ViewHistorySite, url: string): boolean {
  const u = str(url)
  if (!u) return false
  const actual: ViewHistorySite | '' = /javdb\d*\.com/i.test(u) ? 'javdb'
    : /netflav/i.test(u) ? 'netflav'
      : /(javsee|javbus|buscdn|busdmm)/i.test(u) ? 'javbus'
        : /(c99i|h103n|f101w|javlibrary)/i.test(u) ? 'javlib' : ''
  return !!actual && actual !== site
}

function toItem(row: ViewHistoryRow, cached: boolean): ViewHistoryItem {
  return {
    dedupeKey: row.DedupeKey,
    cacheKey: row.CacheKey,
    videoId: row.VideoId,
    vid: row.VID,
    title: row.Title,
    coverUrl: row.CoverUrl,
    detailUrl: crossSiteUrl((row.Site as ViewHistorySite) || 'javlib', row.DetailUrl) ? '' : row.DetailUrl,
    site: (row.Site as ViewHistorySite) || 'javlib',
    viewedAt: row.ViewedAt,
    firstViewedAt: row.FirstViewedAt,
    cached,
  }
}

class DiscoveryViewHistoryStore {
  private seeded = false

  private repo(): DiscoveryViewHistoryRepo {
    return new DiscoveryViewHistoryRepo(DBConnection.getDatasDB())
  }

  /**
   * 首次查询时把已有的 detail 缓存行补成查看历史。
   * 只补一次/进程：INSERT OR IGNORE 保证重复执行也不会改用户后来的查看时间。
   */
  private seedFromDetailCache(): void {
    if (this.seeded) return
    this.seeded = true
    try {
      const seeds: ViewHistorySeed[] = []
      for (const row of this.repo().detailCacheRows()) {
        try {
          const key = str(row.CacheKey)
          const parsed = JSON.parse(row.Payload) as { detail?: Record<string, unknown> }
          const d = parsed?.detail || {}
          const prefixSite = siteOfCacheKey(key)
          const idFromKey = key.startsWith('nf-') ? key.slice(3)
            : key.startsWith('jdb-v2-') ? key.slice(7)
              : key.startsWith('jbus-') ? key.slice(5) : key
          const input: ViewHistoryInput = {
            cacheKey: key,
            videoId: str(d.videoId) || idFromKey,
            vid: str(d.vid),
            title: str(d.title),
            coverUrl: str(d.coverUrl),
            // VideoDetail 的字段名是 sourceUrl；历史代码读 d.url/d.detailUrl 永远为空，
            // 导致从「在线查看」重开详情时 url 缺失，被 getVideoDetail 误判成 JavLibrary。
            // 跨站脏 sourceUrl（jdb- 缓存里塞 library 地址）不落库，让主进程按站点重建。
            detailUrl: crossSiteUrl(prefixSite, str(d.sourceUrl || d.detailUrl || d.url))
              ? '' : str(d.sourceUrl || d.detailUrl || d.url),
            site: prefixSite,
          }
          const dedupe = dedupeOf(input)
          if (!dedupe) continue
          seeds.push({
            dedupe, cache: key, videoId: str(input.videoId), vid: str(input.vid),
            title: str(input.title), cover: str(input.coverUrl), detailUrl: str(input.detailUrl),
            site: prefixSite, at: Number(row.FetchedAt) || Date.now(),
          })
        } catch { /* 单行坏缓存不影响其它历史 */ }
      }
      this.repo().insertSeeds(seeds)
    } catch (e: any) {
      // 表还没建好（极端启动时序）时不能让详情页整体失败；
      // 下次查询再试，避免一次启动时序问题永久丢掉历史回填。
      this.seeded = false
      console.warn('[discovery-view-history] 回填历史失败：', e?.message || e)
    }
  }

  /** 记一次在线详情查看（同片再次查看只刷新 ViewedAt，保留 FirstViewedAt） */
  markViewed(input: ViewHistoryInput): ViewHistoryItem | null {
    this.seedFromDetailCache()
    const dedupe = dedupeOf(input)
    if (!dedupe) return null
    const cacheKey = viewCacheKeyOf(input)
    const at = Date.now()
    try {
      const repo = this.repo()
      repo.upsert({
        dedupe, cache: cacheKey, videoId: str(input.videoId), vid: str(input.vid),
        title: str(input.title), cover: str(input.coverUrl), detailUrl: str(input.detailUrl),
        site: input.site || 'javlib', at,
      })
      const row = repo.byDedupe(dedupe)
      const cached = !!cacheKey && repo.cacheExists(cacheKey)
      return row ? toItem(row, cached) : null
    } catch (e: any) {
      console.warn('[discovery-view-history] 记录查看失败：', e?.message || e)
      return null
    }
  }

  /**
   * 分页列表：筛选 / 搜索 / 排序在仓储层 SQL 生效，保证 total、pages
   * 与渲染层拿到的结果集严格同口径。页码越界时回落到最后一页。
   */
  list(params: ViewHistoryListParams = {}): {
    items: ViewHistoryItem[]
    total: number
    pages: number
    page: number
    pageSize: number
  } {
    this.seedFromDetailCache()
    const size = Math.max(1, Math.min(100, Number(params.pageSize) || 30))
    const requested = Math.max(1, Number(params.page) || 1)

    const site = ['javlib', 'javdb', 'javbus', 'netflav'].includes(String(params.site))
      ? String(params.site) : 'all'
    const cached: 'all' | 'cached' | 'uncached' = ['cached', 'uncached'].includes(String(params.cached))
      ? params.cached as 'cached' | 'uncached' : 'all'
    const sort: 'recent' | 'oldest' | 'first' = ['oldest', 'first'].includes(String(params.sort))
      ? params.sort as 'oldest' | 'first' : 'recent'
    const query = {
      site,
      cached,
      sort,
      keyword: String(params.keyword || '').trim().slice(0, 120),
    }

    const repo = this.repo()
    const result = repo.list(requested, size, query)
    const pages = result.pages
    const p = Math.max(1, Math.min(requested, Math.max(1, pages)))
    // 页码越界时回落到最后一页，重新取一次该页数据
    const rows = p === requested ? result.rows : repo.list(p, size, query).rows
    // 标记当前缓存是否还在：缓存被 TTL 清理后历史仍保留，但不应再显示「已缓存」。
    const cacheKeys = new Set(repo.allCacheKeys())
    return {
      items: rows.map(r => toItem(r, cacheKeys.has(r.CacheKey))),
      total: result.total, pages, page: p, pageSize: size,
    }
  }

  /** 批量判断「是否已在线查看过」 */
  hasMany(inputs: ViewHistoryInput[]): boolean[] {
    this.seedFromDetailCache()
    if (!inputs.length) return []
    const keys = new Set(this.repo().allDedupeKeys())
    return inputs.map(i => {
      const dedupe = dedupeOf(i)
      return !!dedupe && keys.has(dedupe)
    })
  }

  /** 批量判断「详情是否已经本地缓存过」（辅助判断是否查看过） */
  cachedMany(inputs: ViewHistoryInput[]): boolean[] {
    if (!inputs.length) return []
    const keys = new Set(this.repo().allCacheKeys())
    return inputs.map(i => {
      const key = viewCacheKeyOf(i)
      return !!key && keys.has(key)
    })
  }

  /** 清空历史（不影响详情缓存本身） */
  clear(): number {
    this.seedFromDetailCache()
    return this.repo().clear()
  }
}

export const discoveryViewHistory = new DiscoveryViewHistoryStore()
