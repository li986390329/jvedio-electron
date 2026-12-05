// discovery-view-history.repo：发现栏在线影片查看历史
// SQL 合法住所（electron/db/**）；服务层只做去重键 / 缓存键业务计算。
import type Database from 'better-sqlite3'

export interface ViewHistoryRow {
  DedupeKey: string
  CacheKey: string
  VideoId: string
  VID: string
  Title: string
  CoverUrl: string
  DetailUrl: string
  Site: string
  ViewedAt: number
  FirstViewedAt: number
}

export interface ViewHistorySeed {
  dedupe: string
  cache: string
  videoId: string
  vid: string
  title: string
  cover: string
  detailUrl: string
  site: string
  at: number
}

export interface ViewHistoryPage {
  rows: ViewHistoryRow[]
  total: number
  pages: number
}

/** 列表查询条件（值全部来自渲染层白名单，SQL 在仓储层拼装） */
export interface ViewHistoryQuery {
  site?: string
  cached?: 'all' | 'cached' | 'uncached'
  keyword?: string
  sort?: 'recent' | 'oldest' | 'first'
}

/** LIKE 通配符转义：用户搜 "100%" 时按字面量匹配，不被当成通配符 */
function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, ch => '\\' + ch)}%`
}

export class DiscoveryViewHistoryRepo {
  constructor(private db: Database.Database) {}

  /** 老版本详情缓存行：首次运行时回填为查看历史 */
  detailCacheRows(): Array<{ CacheKey: string; Payload: string; FetchedAt: number }> {
    return this.db.prepare('SELECT CacheKey, Payload, FetchedAt FROM discovery_detail_cache')
      .all() as Array<{ CacheKey: string; Payload: string; FetchedAt: number }>
  }

  /** INSERT OR IGNORE：回填不会覆盖用户后来的新查看时间 */
  insertSeeds(rows: ViewHistorySeed[]): void {
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO discovery_view_history
        (DedupeKey, CacheKey, VideoId, VID, Title, CoverUrl, DetailUrl, Site, ViewedAt, FirstViewedAt)
      VALUES (@dedupe, @cache, @videoId, @vid, @title, @cover, @detailUrl, @site, @at, @at)
    `)
    for (const row of rows) insert.run(row)
  }

  /** 同片再次查看只刷新 ViewedAt，FirstViewedAt 保留 */
  upsert(row: ViewHistorySeed): void {
    this.db.prepare(`
      INSERT INTO discovery_view_history
        (DedupeKey, CacheKey, VideoId, VID, Title, CoverUrl, DetailUrl, Site, ViewedAt, FirstViewedAt)
      VALUES (@dedupe, @cache, @videoId, @vid, @title, @cover, @detailUrl, @site, @at, @at)
      ON CONFLICT(DedupeKey) DO UPDATE SET
        CacheKey = excluded.CacheKey,
        VideoId  = excluded.VideoId,
        VID      = CASE WHEN excluded.VID <> '' THEN excluded.VID ELSE discovery_view_history.VID END,
        Title    = CASE WHEN excluded.Title <> '' THEN excluded.Title ELSE discovery_view_history.Title END,
        CoverUrl = CASE WHEN excluded.CoverUrl <> '' THEN excluded.CoverUrl ELSE discovery_view_history.CoverUrl END,
        DetailUrl= CASE WHEN excluded.DetailUrl <> '' THEN excluded.DetailUrl ELSE discovery_view_history.DetailUrl END,
        Site     = excluded.Site,
        ViewedAt = excluded.ViewedAt
    `).run(row)
  }

  byDedupe(dedupe: string): ViewHistoryRow | undefined {
    return this.db.prepare('SELECT * FROM discovery_view_history WHERE DedupeKey = ?')
      .get(dedupe) as ViewHistoryRow | undefined
  }

  /**
   * 分页列表：来源 / 缓存 / 关键词 / 排序都在 SQL 层生效，
   * 因此 total、pages 与渲染层看到的结果集严格同口径。
   */
  list(page: number, size: number, query: ViewHistoryQuery = {}): ViewHistoryPage {
    const where: string[] = []
    const binds: Record<string, unknown> = {}

    const site = String(query.site || 'all')
    if (site !== 'all') {
      where.push('h.Site = @site')
      binds.site = site
    }

    // 缓存状态以 detail 缓存表为准，与 toItem() 的 cached 标记同源
    if (query.cached === 'cached') {
      where.push('EXISTS (SELECT 1 FROM discovery_detail_cache d WHERE d.CacheKey = h.CacheKey)')
    } else if (query.cached === 'uncached') {
      where.push('NOT EXISTS (SELECT 1 FROM discovery_detail_cache d WHERE d.CacheKey = h.CacheKey)')
    }

    const keyword = String(query.keyword || '').trim()
    if (keyword) {
      where.push(`(h.VID LIKE @kw ESCAPE '\\' OR h.Title LIKE @kw ESCAPE '\\' OR h.VideoId LIKE @kw ESCAPE '\\' OR h.CacheKey LIKE @kw ESCAPE '\\')`)
      binds.kw = likePattern(keyword)
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const orderSql = query.sort === 'oldest'
      ? 'h.ViewedAt ASC'
      : query.sort === 'first'
        ? 'h.FirstViewedAt DESC, h.ViewedAt DESC'
        : 'h.ViewedAt DESC'

    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM discovery_view_history h ${whereSql}`)
      .get(binds) as { n: number }).n
    const pages = Math.ceil(total / size)
    const rows = this.db.prepare(
      `SELECT h.* FROM discovery_view_history h ${whereSql} ORDER BY ${orderSql} LIMIT @limit OFFSET @offset`,
    ).all({ ...binds, limit: size, offset: (page - 1) * size }) as ViewHistoryRow[]
    return { rows, total, pages }
  }

  allDedupeKeys(): string[] {
    return (this.db.prepare('SELECT DedupeKey FROM discovery_view_history').all() as Array<{ DedupeKey: string }>)
      .map(r => r.DedupeKey)
  }

  allCacheKeys(): string[] {
    return (this.db.prepare('SELECT CacheKey FROM discovery_detail_cache').all() as Array<{ CacheKey: string }>)
      .map(r => r.CacheKey)
  }

  cacheExists(key: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM discovery_detail_cache WHERE CacheKey = ?').get(key)
  }

  clear(): number {
    return this.db.prepare('DELETE FROM discovery_view_history').run().changes
  }
}
