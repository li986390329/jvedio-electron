// javdb-browse.service.ts：JavDB 列表浏览（发现栏 DB tab，解析 javdb580.com 固定 tab 列表）
// ---------------------------------------------------------------------------------
// 【2026-11-18】数据源 https://javdb580.com/?locale=zh-CN（Rails/Bulma 页面，
// .movie-list 卡片结构多年稳定，仍按 a[href^="/v/"] 遍历解析不绑类名）。
// 只解析站点固定 tab 的列表内容：全部(/)、有码(/censored)、欧美(/western)。
// 每张卡片：番号(.video-title strong) / 标题(a[title]) / 封面(c0.jdbstatic.com) /
//           评分(.score .value「3.33分, 由N人评价」) / 日期(.meta) /
//           标签(.tags：可播放/中字可播放/含磁链/今日新种/今日首种)。
// 分页：站点 ?page=N（每页约 40 部，总页数未知 → 逐页抓取）。
// 入库 discovery_javdb_cache（24h 本地优先 + 空数据防线，模式同 netflav-browse）。
import * as cheerio from 'cheerio'
import { DBConnection } from '../db/connection'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'
import type { VideoDetail } from './discovery-detail-parser'
// 与发现栏 JavDB 内嵌网页共用同一会话身份（单一真源）：
// persist:javdb 里有用户配置/站点下发的 over18 与风控 Cookie，UA 也与浏览器一致。
import { JAVDB_PARTITION, DESKTOP_UA, javDbSessionService } from './javdb-view.service'
// 最新域名由独立发现模块维护；未预热完成时恒为 javdb580，行为与改动前一致。
import { javdbPreferredBase } from './javdb-address.service'
const FETCH_TIMEOUT_SEC = 15
/** 续页单独放宽超时：javdb580 经浏览器代理实测第 2 页需 18~26s（curl 25.7s/18.3s），
 *  15s 会被误判「站点没有更多」，结果永远停在首屏 40 部（11-26/27 实测）。 */
const MORE_TIMEOUT_SEC = 45
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
/** 缓存版本：解析逻辑/筛选档语义变更时递增，旧版本数据自动失效
 *  v2：筛选(vft)与站点排序(vst)拆成独立维度，新增「含短评」档，缓存键纳入 vst */
const JDB_CACHE_VERSION = 2

interface JavdbTabDef {
  key: 'all' | 'censored' | 'western'
  label: string
  /** 站点路径（/、/censored、/western） */
  path: string
}

/** 固定 tab（用户指定：全部/有码/欧美；要扩 FC2/无码等往这里加一行即可） */
const JAVDB_TABS: JavdbTabDef[] = [
  { key: 'all', label: '全部', path: '/' },
  { key: 'censored', label: '有码', path: '/censored' },
  { key: 'western', label: '欧美', path: '/western' },
]

interface JavdbCard {
  /** 站内影片路径码（/v/{code}） */
  videoId: string
  /** 番号（video-title strong） */
  vid: string
  /** 标题（a[title]，不含番号前缀） */
  title: string
  /** 封面直链（c0.jdbstatic.com，竖版 147:200） */
  cover: string
  /** 评分 0~5（0=无评分） */
  score: number
  /** 评价人数（「由 16 人评价」，0=无）—— 评价排序用 */
  votes: number
  /** 日期 YYYY-MM-DD */
  date: string
  /** 可播放（tag-can-play） */
  canPlay?: boolean
  /** 中字可播放 */
  cnSub?: boolean
  /** 含磁链 */
  hasMagnet?: boolean
  /** 新种标记（今日新种/今日首种） */
  freshTag?: string
}

/** 筛选键 → 站点 vft 值。对齐 javdb580 首页 toolbar 的真实链接（样本 580.html）：
 *   含磁链     → vft=1  （站点默认选中档）
 *   含字幕     → vft=2
 *   含短评     → vft=3  （按首次短评时间排序，站点无独立排序按钮）
 *   可播放     → vft=4
 *   中字可播放 → vft=5
 *   全部       → vft=0  （按影片发布时间排序，站点无独立排序按钮）
 *  完整 URL：{BASE}{path}?locale=zh-CN&vft={vft}[&vst={vst}][&page={n}]。 */
export type JavdbFilterKey = 'magnet' | 'subtitle' | 'review' | 'playable' | 'cnplayable' | 'all'
const FILTER_VFT: Record<JavdbFilterKey, number> = {
  magnet: 1, subtitle: 2, review: 3, playable: 4, cnplayable: 5, all: 0,
}

/** 站点原生排序档（vst）——仅这几个筛选档有排序按钮，且选项随筛选档变化（样本 580.html）：
 *   含磁链(vft=1)          → 磁链更新排序 vst=2（默认）/ 发布日期排序 vst=1
 *   可播放(vft=4)          → 更新时间排序 vst=3（默认）/ 发布日期排序 vst=1
 *   中字可播放(vft=5)      → 更新时间排序 vst=3（默认）/ 发布日期排序 vst=1
 *   全部/含字幕/含短评     → 无排序按钮（固定排序），站点 URL 不带 vst。 */
export interface JavdbSiteSort { vst: number; label: string }
const SITE_SORTS: Partial<Record<JavdbFilterKey, JavdbSiteSort[]>> = {
  magnet: [{ vst: 2, label: '磁链更新排序' }, { vst: 1, label: '发布日期排序' }],
  subtitle: [{ vst: 2, label: '磁链更新排序' }, { vst: 1, label: '发布日期排序' }],
  playable: [{ vst: 3, label: '更新时间排序' }, { vst: 1, label: '发布日期排序' }],
  cnplayable: [{ vst: 3, label: '更新时间排序' }, { vst: 1, label: '发布日期排序' }],
}
/** 某筛选档可用的站点排序档；无则返回空数组 */
export function siteSortsOf(filter: JavdbFilterKey): JavdbSiteSort[] {
  return SITE_SORTS[filter] || []
}
/** 某筛选档的站点排序默认值（含磁链=2、可播放/中字可播放=3，其余无） */
export function defaultVstOf(filter: JavdbFilterKey): number | undefined {
  return SITE_SORTS[filter]?.[0]?.vst
}

/** 站点默认筛选档（对齐 580.html：默认选中「含磁链」+「磁链更新排序」） */
export const DEFAULT_JAVDB_FILTER: JavdbFilterKey = 'magnet'

interface JavdbTabResult {
  tab: string
  label: string
  path: string
  filter: JavdbFilterKey
  /** 生效的站点排序档（无排序按钮的档为 undefined） */
  vst?: number
  /** 已成功抓取的站点页数（首屏 1 页，触底逐页 +1） */
  pages: number
  cards: JavdbCard[]
  fromLocal: boolean
  fetchedAt: number
  /** 是否还有下一页可抓：触底续页的唯一判据 */
  hasMore: boolean
}

/** 番号提取（video-title strong 直给；兜底从标题取，对齐 normalizeSubCode 宽松口径） */
function extractJavdbVid(title: string): string {
  const t = String(title || '').replace(/\[[^\]]*\]|【[^】]*】/g, ' ')
  const m = t.match(/([A-Z][A-Z0-9]{1,14})[-_ ]?0*(\d{2,6})/i)
  return m ? `${m[1].toUpperCase()}-${m[2]}` : ''
}

async function fetchPage(url: string, timeoutSec = FETCH_TIMEOUT_SEC): Promise<string | null> {
  try {
    // 即使本次会话没打开过 JavDB 内嵌网页，也要先把 persist:javdb 的代理/UA/Cookie
    // 注入好（ensure 幂等，与视图共用一次准备）；失败不阻断请求，仍能走原网络栈。
    await javDbSessionService.ensure().catch(e =>
      logService.warn('JavdbBrowse', `JavDB 会话准备失败：${String(e?.message || e).slice(0, 120)}`))
    const r = await HttpClient.get(url, {
      timeout: timeoutSec, retries: 0,
      // 【⑭ 盘点补接】原「retries=0 无镜像不接」的前提已被 ⑪ 递增号镜像自救打破：
      // javdb 命中后族内可有镜像，failover 最多 3 跳 × 15s ≈ 60s 最坏，预算收口 30s
      budgetMs: 30_000,
      // 【2026-11-27】根因对齐：旧代码走默认空 partition、useSessionCookies=false，
      // 与「网页里能正常访问」的 JavDbView（persist:javdb + over18/风控 Cookie + Chrome UA）
      // 根本不是同一个请求身份。站点对无 Cookie 请求挂起 → 每页 15s 超时、续页直接停抓。
      // 现在显式复用内嵌视图的会话与 UA，行为与用户在网页中看到的一致。
      partition: JAVDB_PARTITION,
      useSessionCookies: true,
      userAgent: DESKTOP_UA,
      // 不再 quiet：列表页请求失败必须在日志里能看到，否则用户只会看到「无影片」
      // 却查不到任何原因（2026-11-26 排查难点）。单页重试仅 1 次，日志量可控。
      headers: { Accept: 'text/html,application/xhtml+xml' },
    })
    if (!r || r.status < 200 || r.status >= 400) {
      logService.warn('JavdbBrowse', `页面请求失败 status=${r?.status ?? 'no-response'}：${url}`)
      return null
    }
    return String(r.data || '')
  } catch (e: any) {
    logService.warn('JavdbBrowse', `页面请求异常：${url} ${e?.message || e}`)
    return null
  }
}

/** tab 列表解析：遍历全部 a[href^="/v/"]（不绑 .movie-list 类名）。
 *  同 href 只有一张卡（javdb 不像 netflav 拆两个 a），直接从 a 里取全部字段。 */
function parseJavdbList(html: string, url: string): JavdbCard[] {
  const $ = cheerio.load(html)
  const out: JavdbCard[] = []
  const seen = new Set<string>()
  $('a[href^="/v/"]').each((_, a) => {
    const el = $(a)
    const href = el.attr('href') || ''
    const videoId = href.match(/^\/v\/([^/?#]+)/)?.[1] || ''
    if (!videoId || seen.has(videoId)) return
    const box = el.find('.box').length ? el.find('.box').first() : el
    const title = String(box.attr('title') || '').trim()
      || box.find('.video-title').text().replace(/\s+/g, ' ').trim()
    if (!title && !box.find('img').length) return
    // 番号：video-title 的 strong 直给；缺失时从标题兜底提取
    const vid = box.find('.video-title strong').first().text().trim()
      || extractJavdbVid(title)
    const cover = String(box.find('img').attr('src') || '').trim()
    const scoreText = box.find('.score .value').first().text() || ''
    const scoreM = scoreText.match(/([\d.]+)\s*分/)
    // 评价人数：「3.33分, 由16人评价」—— 评价排序用
    const votesM = scoreText.match(/由\s*([\d,]+)\s*人评价/)
    const date = (box.find('.meta').first().text() || '').match(/\d{4}-\d{2}-\d{2}/)?.[0] || ''
    const tags: string[] = []
    box.find('.tags span.tag').each((__, t) => { tags.push($(t).text().trim()) })
    const canPlay = box.find('.tag-can-play').length > 0
      || tags.some(t => /可播放/.test(t))
    const cnSub = box.find('.tag-can-play.cnsub').length > 0
      || tags.some(t => /中字/.test(t))
    const hasMagnet = tags.some(t => /磁链/.test(t))
    const freshTag = tags.find(t => /今日(新种|首种)/.test(t))
    seen.add(videoId)
    out.push({
      videoId, vid, title, cover,
      score: scoreM ? Number(scoreM[1]) : 0,
      votes: votesM ? Number(votesM[1].replace(/,/g, '')) : 0,
      date,
      ...(canPlay ? { canPlay: true } : {}),
      ...(cnSub ? { cnSub: true } : {}),
      ...(hasMagnet ? { hasMagnet: true } : {}),
      ...(freshTag ? { freshTag } : {}),
    })
  })
  void url
  return out
}

/* ---------------- 持久化（discovery_javdb_cache） ---------------- */

let tableEnsured = false
function ensureTable(): void {
  if (tableEnsured) return
  tableEnsured = true
  DBConnection.getDatasDB().exec(`
    CREATE TABLE IF NOT EXISTS discovery_javdb_cache (
      Kind TEXT PRIMARY KEY,
      Payload TEXT NOT NULL,
      UpdateDate INTEGER NOT NULL
    )
  `)
}

/* -------------------------------------------------------------------------------
 * 通用浏览缓存：JavDB / JavBus 共用的 KV 表 discovery_javdb_cache（Kind 前缀区分）。
 * 参数化版本标记，避免为 JavBus 新增一组裸 SQL（check:rawsql 棘轮只许降不许升）。
 * ------------------------------------------------------------------------------- */
/** 解析缓存行：带版本标记（{v, data}）返回 data，版本不符/坏数据返回 null。
 *  兼容旧格式 {jdb: 2, data}：javdb 历史缓存的标记字段是 jdb，别让它一次性失效。 */
function parseCachePayload(raw: string, version: number): any | null {
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const v = parsed.v !== undefined ? parsed.v : parsed.jdb
    if (v === version) return parsed.data
    return null // 旧版数据自动失效
  } catch { return null }
}

/** 通用读：供 JavDB 自身与 JavBus 列表共用（kind 需带族前缀，如 javbus:censored） */
export function readBrowseCache(kind: string, version: number): { payload: any; updatedAt: number } | null {
  try {
    ensureTable()
    const row = DBConnection.getDatasDB()
      .prepare('SELECT Payload, UpdateDate FROM discovery_javdb_cache WHERE Kind = ?')
      .get(kind) as { Payload: string; UpdateDate: number } | undefined
    if (!row || Date.now() - row.UpdateDate >= CACHE_TTL_MS) return null
    const data = parseCachePayload(row.Payload, version)
    if (!data) return null
    return { payload: data, updatedAt: row.UpdateDate }
  } catch { return null }
}

/** 通用读（忽略 TTL）：站点不可达时降级用过期缓存。与 readBrowseCache 同表。 */
export function readBrowseCacheRaw(kind: string, version: number): { payload: any; updatedAt: number } | null {
  try {
    ensureTable()
    const row = DBConnection.getDatasDB()
      .prepare('SELECT Payload, UpdateDate FROM discovery_javdb_cache WHERE Kind = ?')
      .get(kind) as { Payload: string; UpdateDate: number } | undefined
    if (!row) return null
    const data = parseCachePayload(row.Payload, version)
    if (!data) return null
    return { payload: data, updatedAt: row.UpdateDate }
  } catch { return null }
}

/** 通用写：与 readBrowseCache 配套，版本标记写入 {v, data} */
export function writeBrowseCache(kind: string, version: number, payload: any): void {
  try {
    ensureTable()
    DBConnection.getDatasDB()
      .prepare('INSERT OR REPLACE INTO discovery_javdb_cache (Kind, Payload, UpdateDate) VALUES (?, ?, ?)')
      .run(kind, JSON.stringify({ v: version, data: payload }), Date.now())
    // 顺手清 7 天前
    DBConnection.getDatasDB()
      .prepare('DELETE FROM discovery_javdb_cache WHERE UpdateDate < ?')
      .run(Date.now() - 7 * 24 * 60 * 60 * 1000)
  } catch (e: any) {
    logService.warn('JavdbBrowse', `缓存写入失败：${String(e?.message || e).slice(0, 120)}`)
  }
}

/** JavDB 自身缓存读写（薄封装：保持原 Kind 与版本标记，旧缓存不失效） */
function readCache(kind: string): { payload: any; updatedAt: number } | null {
  return readBrowseCache(kind, JDB_CACHE_VERSION)
}
function writeCache(kind: string, payload: any): void {
  writeBrowseCache(kind, JDB_CACHE_VERSION, payload)
}

/** 固定 tab 列表（24h 本地优先，分页 ?page=N 逐页抓取） */
/** 筛选档（对齐 javdb 首页 toolbar：含磁链/含字幕/含短评/可播放/中字可播放/全部） */
const FILTER_LABELS: Record<JavdbFilterKey, string> = {
  magnet: '含磁链', subtitle: '含字幕', review: '含短评',
  playable: '可播放', cnplayable: '中字可播放', all: '全部',
}

/** 首屏只抓 1 页（约 40 部）立即返回，避免第 2 页超时把整个骨架拖到 30s+；
 *  其余页由前端触底发 more:true 逐页续抓（真正无限滚动）。
 *  MAX_SITE_PAGES 只是安全阀，防止站点分页异常时无限抓下去。 */
const INITIAL_PAGES = 1
const MAX_SITE_PAGES = 100

/** 会话状态：按 tab+筛选+排序记住已抓页数与去重集合，续页只请求 pages+1。 */
interface JavdbSession {
  cards: JavdbCard[]
  seen: Set<string>
  pages: number
  hasMore: boolean
  fetchedAt: number
  /** 连续抓取失败/解析 0 部次数：javdb580 限流敏感，滚动拉页时封面代理并发抢带宽
   *  常有单页超时 ——【2026-11-29】此前失败 1 次就永久关 hasMore（实测滚 3 页停在 119 部），
   *  现在容忍连续 2 次失败，第 3 次才关；失败页不推进 pages，下次重试同页 */
  consecFail: number
  /** 连续零新增次数：真末页信号，但站点内容漂移偶发重叠一页 —— 连续 2 次才关 */
  consecDup: number
}
const sessions = new Map<string, JavdbSession>()
/** 同档并发请求合并为一个 Promise（防连续触底/连点击穿同一页） */
const inflight = new Map<string, Promise<JavdbTabResult>>()

function kindOf(def: JavdbTabDef, filter: JavdbFilterKey, vst?: number): string {
  return `tab:${def.key}:${filter}:${vst ? `v${vst}` : 'v0'}`
}
function pageKindOf(kind: string, page: number): string {
  return `${kind}:p${page}`
}

/** 从缓存恢复会话。缓存只是「已抓到的卡片快照」，不能表达站点是否还有下一页：
 *  11-27 20:46 续页 15s 超时后把 hasMore=false 写进缓存，11-28 首屏直接读成
 *  「站点已到末页」，触底再也不发请求——用户永远只看到 40 部。
 *  因此这里一律允许继续往下翻，只有本次会话真实抓页失败/零新增才关闭 hasMore。
 *  空数组缓存一律不当有效会话（11-25/26 空壳毒化教训）。 */
function sessionFromPayload(p: JavdbTabResult | null | undefined): JavdbSession {
  const cards = (Array.isArray(p?.cards) ? p!.cards : []).filter(c => c && c.videoId) as JavdbCard[]
  const pages = Number(p?.pages) || (cards.length ? 1 : 0)
  return {
    cards: [...cards],
    seen: new Set(cards.map(c => c.videoId)),
    pages,
    hasMore: pages < MAX_SITE_PAGES,
    fetchedAt: Number(p?.fetchedAt) || 0,
    consecFail: 0,
    consecDup: 0,
  }
}

function toResult(
  def: JavdbTabDef, filter: JavdbFilterKey, vst: number | undefined,
  s: JavdbSession, fromLocal: boolean,
): JavdbTabResult {
  return {
    tab: def.key, label: def.label, path: def.path, filter, vst,
    pages: s.pages, cards: s.cards, fromLocal,
    fetchedAt: s.fetchedAt || Date.now(),
    hasMore: s.hasMore && s.pages < MAX_SITE_PAGES,
  }
}

/** URL 拼接规则对齐 javdb 真实行为（用户实测 URL）：
 *  纯全局默认态（含磁链 + 磁链更新排序）→ 全部省略，URL = ?locale=zh-CN；
 *  含磁链 + 发布日期 → ?vft=1&vst=1（vst≠默认时 vft 必须保留）；
 *  全部 = ?vft=0；含字幕 = ?vft=2（+发布日期 = &vst=1）；
 *  含短评 = ?vft=3；可播放 = ?vft=4&vst=3（+发布日期 = &vst=1）；中字可播放 = ?vft=5&vst=3。 */
function pageUrlOf(def: JavdbTabDef, filter: JavdbFilterKey, vst: number | undefined, n: number): string {
  const isPureDefault = filter === 'magnet' && (vst === undefined || vst === 2)
  const parts = ['locale=zh-CN']
  if (!isPureDefault) parts.push(`vft=${FILTER_VFT[filter]}`)
  if (vst && vst !== 2) parts.push(`vst=${vst}`)
  const q = [...parts, ...(n > 1 ? [`page=${n}`] : [])].join('&')
  return `${javdbPreferredBase()}${def.path}${def.path.includes('?') ? '&' : '?'}${q}`
}

async function fetchWithRetry(url: string, timeoutSec = FETCH_TIMEOUT_SEC): Promise<string | null> {
  const html = await fetchPage(url, timeoutSec)
  if (html != null) return html
  await new Promise(r => setTimeout(r, 600))
  return fetchPage(url, timeoutSec) // 单页重试 1 次（网络抖动/限流）
}

/** 抓一页并入会话：每页独立缓存 24h。
 *  【失败容忍】瞬时失败（超时/限流/验证页抖动）不再一次就永久关 hasMore——
 *  连续 3 次失败才关，失败页不推进 pages 下次重试同页；连续 2 次零新增才视为真末页。
 *  任一页成功即清零计数。（11-26 的「只显示 40 部」与 11-29 的「停在 119 部」同根因：
 *  单次失败被当成末页。） */
async function loadOnePage(
  def: JavdbTabDef, filter: JavdbFilterKey, vst: number | undefined,
  kind: string, s: JavdbSession, t0: number, force = false,
): Promise<boolean> {
  const page = s.pages + 1
  if (page > MAX_SITE_PAGES) { s.hasMore = false; return false }
  const url = pageUrlOf(def, filter, vst, page)
  const pKind = pageKindOf(kind, page)
  // force 必须真重抓首页：否则点「刷新」仍吃 p1 缓存，用户拿不到新片
  const cached = force ? null : readCache(pKind)
  let batch: JavdbCard[] = []
  if (cached && Array.isArray(cached.payload?.cards) && cached.payload.cards.length) {
    batch = cached.payload.cards as JavdbCard[]
  } else {
    const html = await fetchWithRetry(url, MORE_TIMEOUT_SEC)
    if (!html) {
      s.consecFail++
      s.hasMore = s.consecFail < 3
      logService.warn('JavdbBrowse', `第 ${page} 页抓取失败（连续第 ${s.consecFail} 次）：${def.label}/${FILTER_LABELS[filter]}` +
        `${s.hasMore ? `，保留续页资格，已保留 ${s.cards.length} 部` : `，停止续页（已保留 ${s.cards.length} 部）`}`)
      return false
    }
    batch = parseJavdbList(html, url)
    // 解析 0 部 = 限流/验证页/改版，绝不写空缓存（11-25/26 空壳毒化教训）
    if (!batch.length) {
      s.consecFail++
      s.hasMore = s.consecFail < 3
      logService.warn('JavdbBrowse', `第 ${page} 页解析为 0 部（不写缓存，连续第 ${s.consecFail} 次）：${def.label}/${FILTER_LABELS[filter]}，html=${html.length}B`)
      return false
    }
    writeCache(pKind, { cards: batch })
  }
  let fresh = 0
  for (const c of batch) {
    if (!c || !c.videoId || s.seen.has(c.videoId)) continue
    s.seen.add(c.videoId); s.cards.push(c); fresh++
  }
  s.pages = page
  s.fetchedAt = Date.now()
  if (fresh > 0) {
    s.consecFail = 0
    s.consecDup = 0
    s.hasMore = page < MAX_SITE_PAGES
  } else {
    s.consecDup++
    s.hasMore = s.consecDup < 2
  }
  logService.info('JavdbBrowse',
    `${def.label}/${FILTER_LABELS[filter]} 页=${page} 解析=${batch.length} 新增=${fresh} 累计=${s.cards.length} ` +
    `耗时=${Date.now() - t0}ms hasMore=${s.hasMore}`)
  return fresh > 0
}

/**
 * 固定 tab 列表：首屏 1 页秒回 → 前端触底传 more:true 逐页续抓（真正无限滚动）。
 * 24h 本地优先、force 重抓首页且保留旧缓存尾部（防刷新后 120→40 缩水）、按 videoId 去重。
 */
export function fetchJavdbTab(
  tab: string, opts: { force?: boolean; filter?: string; vst?: number; more?: boolean } = {},
): Promise<JavdbTabResult> {
  const def = JAVDB_TABS.find(t => t.key === tab) || JAVDB_TABS[0]
  const rawFilter = String(opts.filter || DEFAULT_JAVDB_FILTER) as JavdbFilterKey
  const filter = rawFilter in FILTER_VFT ? rawFilter : DEFAULT_JAVDB_FILTER
  // 站点排序：仅该筛选档允许的 vst 生效；未指定时取该档默认值；无排序按钮的档忽略 vst
  const allowed = siteSortsOf(filter)
  const requested = Number(opts.vst)
  const vst = allowed.length
    ? (allowed.some(s => s.vst === requested) ? requested : (defaultVstOf(filter) as number))
    : undefined
  const kind = kindOf(def, filter, vst)
  const existing = inflight.get(kind)
  if (existing) return existing

  const task = (async (): Promise<JavdbTabResult> => {
    const t0 = Date.now()
    let session = sessions.get(kind)
    let stale: JavdbTabResult | null = null
    let staleTail: JavdbCard[] = []
    let fetchedNow = false

    if (!session || opts.force) {
      try { stale = readCache(kind)?.payload || null } catch { /* ignore */ }
      if (opts.force) {
        // 刷新只重抓首页；旧缓存第 2 页起按 videoId 去重后接回尾部，页数上限也保留。
        staleTail = Array.isArray(stale?.cards) ? stale!.cards : []
        session = { cards: [], seen: new Set(), pages: 0, hasMore: true, fetchedAt: 0, consecFail: 0, consecDup: 0 }
      } else if (stale && Array.isArray(stale.cards) && stale.cards.length) {
        session = sessionFromPayload(stale)
      } else {
        // 降级读过期缓存：24h TTL 已过但站点不可达时仍要给旧数据
        const old = readBrowseCacheRaw(kind, JDB_CACHE_VERSION)?.payload
        if (old && Array.isArray(old.cards) && old.cards.length) {
          logService.warn('JavdbBrowse', `列表缓存过期，降级旧缓存：${def.label}/${FILTER_LABELS[filter]}`)
          session = sessionFromPayload(old)
        } else {
          session = { cards: [], seen: new Set(), pages: 0, hasMore: true, fetchedAt: 0, consecFail: 0, consecDup: 0 }
        }
      }
      sessions.set(kind, session)

      if (!session.cards.length) {
        for (let i = 0; i < INITIAL_PAGES && session.hasMore; i++) {
          await loadOnePage(def, filter, vst, kind, session, t0, opts.force)
          fetchedNow = true
        }
        if (staleTail.length && session.cards.length) {
          for (const c of staleTail) {
            if (!c || !c.videoId || session.seen.has(c.videoId)) continue
            session.seen.add(c.videoId); session.cards.push(c)
          }
          session.pages = Math.max(session.pages, Number(stale?.pages) || 0)
        }
      }
    } else if (opts.more && session.hasMore && session.pages < MAX_SITE_PAGES) {
      await loadOnePage(def, filter, vst, kind, session, t0)
      fetchedNow = true
    }

    if (!session.cards.length) {
      // 首页抓取失败/解析 0 部：有旧缓存就降级旧数据，否则明确抛错让 UI 显示失败原因。
      // 绝不返回空数组并写盘（11-25/26 「无影片 + 零日志」空壳毒化教训）。
      const fallback = stale || readBrowseCacheRaw(kind, JDB_CACHE_VERSION)?.payload || null
      if (fallback && Array.isArray(fallback.cards) && fallback.cards.length) {
        logService.warn('JavdbBrowse', `首页抓取失败，降级旧缓存：${def.label}/${FILTER_LABELS[filter]}`)
        const s = sessionFromPayload(fallback)
        s.hasMore = false
        return toResult(def, filter, vst, s, true)
      }
      throw new Error('列表未解析到影片（站点可能限流或改版），请稍后重试')
    }
    // 写盘只存「已抓卡片快照」，不落 hasMore：它是本次网络尝试的结论，
    // 不是站点的事实。落盘后下次启动会被误读成「没有下一页」（11-28 bug）。
    if (fetchedNow) writeCache(kind, {
      tab: def.key, label: def.label, path: def.path, filter, vst,
      pages: session.pages, cards: session.cards, fetchedAt: session.fetchedAt,
    })
    logService.info('JavdbBrowse',
      `${def.label}/${FILTER_LABELS[filter]}${vst ? `/vst=${vst}` : ''} ${opts.more ? '续页' : '首屏'}完成：` +
      `${session.cards.length} 部（${session.pages} 页）hasMore=${session.hasMore} 耗时=${Date.now() - t0}ms`)
    return toResult(def, filter, vst, session, !fetchedNow)
  })().finally(() => inflight.delete(kind))

  inflight.set(kind, task)
  return task
}

// 筛选标签暴露（渲染层 tab 计数/下拉用）
export { FILTER_LABELS }




/* ---------------- 影片详情（/v/{code} 页，DB 卡片点击弹在线详情） ---------------- */

/** 列表页已知字段种子：JavDB 详情页解析缺字段时兜底（vid/title/cover 一定有） */
export interface JavdbSeed {
  vid?: string
  title?: string
  cover?: string
  score?: number
  date?: string
}

/** JavDB 影片详情页解析（样本 detail.html：/v/Rkp1np，MOGK-011）。
 *  页面结构（Rails/Bulma，多年稳定）：
 *   h2.title：strong = 番号、strong.current-title = 标题
 *   nav.panel.movie-panel-info .panel-block：strong 标签 + span.value 值
 *     （ID / Released Date / Duration / Director / Maker / Publisher / Rating /
 *      Tags / Actor(s)…，字段缺失时整个 block 不渲染，按标签名逐个认领）
 *   封面 .column-video-cover img.video-cover
 *   预览图 .tile-images.preview-images a.tile-item（href=大图 _l_N、img=小图 _s_N；
 *     a.preview-video-container 是预告片占位，不收）
 *   want/watched：meta 末尾「94 want to watch it , 18 have seen it」
 *  【⚠ 预览图绝不用 img[src*="/thumbs/"] 全文匹配】——页面底部「You may also like」
 *  推荐区的缩略图也是 /thumbs/ 路径，会混进别的影片的图（用户实测踩坑）。
 *  og:meta 只作兜底；种子（列表页已知字段）补缺 —— vid/title/cover 一定不丢。 */
function parseJavdbVideoDetail(html: string, url: string, seed?: JavdbSeed): VideoDetail | null {
  const $ = cheerio.load(html)
  const videoId = url.match(/\/v\/([^/?#]+)/)?.[1] || ''
  // 页面身份诊断：没有 .video-detail 结构（反爬/验证页）时留下排查线索
  if (!$('.video-detail').length) {
    const pageTitle = (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || '').trim()
    logService.warn('JavdbBrowse', `影片页解析缺 .video-detail（可能被反爬/重定向）：html=${html.length}B title="${pageTitle.slice(0, 60)}"`)
  }

  // 标题区：h2 strong = 番号、strong.current-title = 标题
  const h2 = $('.video-detail h2.title').first()
  const vidFromH2 = h2.find('strong').first().text().trim()
  const titleFromH2 = h2.find('strong.current-title').first().text().trim()
  const coverFromDom = $('.column-video-cover img').first().attr('src')
    || $('meta[property="og:image"]').attr('content') || ''

  // 信息面板：按 strong 标签名逐个认领（字段缺失时 block 整个不渲染）。
  // 【双语标签】应用直抓不带 locale 时站点按 IP 返回 zh-CN 页（标签是中文），
  // 只匹配英文标签会导致「发行日期/时长/片商全空」—— 中英文都要认（用户实测踩坑）
  let vidFromPanel = '', releaseDate = '', director = '', maker = '', labelField = ''
  let duration = 0, ratingFromPanel = 0
  const genres: string[] = []
  const cast: Array<{ name: string; starId: string; starUrl: string }> = []
  $('.movie-panel-info .panel-block').each((_, block) => {
    const el = $(block)
    const key = el.find('strong').first().text().replace(/[:：]\s*$/, '').trim()
    const valueEl = el.find('span.value').first()
    const value = valueEl.text().replace(/\s+/g, ' ').trim()
    if (!key || !value) return
    if (/^(ID|识别码)$/i.test(key)) {
      vidFromPanel = vidFromPanel || value
    } else if (/Released Date|发行日期/i.test(key)) {
      releaseDate = releaseDate || value.match(/\d{4}-\d{2}-\d{2}/)?.[0] || ''
    } else if (/^Duration|^时长/i.test(key)) {
      const m = value.match(/(\d+)\s*(minute|分钟)/)
      if (m) duration = Number(m[1])
    } else if (/^Director|^导演/i.test(key)) {
      director = value
    } else if (/^Maker|^片商/i.test(key)) {
      maker = value
    } else if (/^Publisher|^发行商/i.test(key)) {
      labelField = value
    } else if (/^Rating|^评分/i.test(key)) {
      // javdb 5 星制（"3.25, by 18 users"）→ 详情面板是满分 10，×2 对齐
      const m = value.match(/([\d.]+)/)
      if (m) ratingFromPanel = Number(m[1]) * 2
    } else if (/^Tags|^类别/i.test(key)) {
      valueEl.find('a').each((__, t) => {
        const g = $(t).text().trim()
        if (g && !genres.includes(g)) genres.push(g)
      })
    } else if (/Actor|^演员/i.test(key)) {
      valueEl.find('a[href*="/actors/"]').each((__, a) => {
        const n = $(a).text().trim()
        if (n && !cast.some(c => c.name === n)) {
          cast.push({ name: n, starId: '', starUrl: String($(a).attr('href') || '') })
        }
      })
    }
  })

  // want/watched：「94 want to watch it , 18 have seen it」
  const metaText = $('.video-meta-panel').last().text().replace(/\s+/g, ' ')
  const wanted = Number(metaText.match(/([\d,]+)\s*want to watch/)?.[1]?.replace(/,/g, '')) || 0
  const watched = Number(metaText.match(/([\d,]+)\s*have seen/)?.[1]?.replace(/,/g, '')) || 0

  // 优先级：页面解析 > og 兜底 > 种子
  const vid = vidFromPanel || vidFromH2 || String(seed?.vid || '')
    .replace(/^\s*(?:\[[^\]]*\]|【[^】]*】)+\s*/, '').trim()
  let rawTitle = titleFromH2 || String($('meta[property="og:title"]').attr('content') || '')
    .replace(/^JavDB\s*[-·]?\s*/i, '').trim()
    || String(seed?.title || '').trim()
  if (!vid && !rawTitle && !coverFromDom) return null

  // 标题剥离开头番号/标记组（同 netflav/javlib 语义：vid 单独展示）
  let title = rawTitle.replace(/^\s*(?:\[[^\]]*\]|【[^】]*】)+\s*/, '').trim()
  if (vid) {
    const esc = vid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    title = title.replace(new RegExp(`^\\[?${esc}\\]?[\\s:：-]*`, 'i'), '').trim()
  }
  title = title || rawTitle

  // 预览图：只认 .tile-images.preview-images 容器里的 a.tile-item（当前影片的截图），
  // href = 大图（_l_N）、img = 小图（_s_N）；预告片占位（a.preview-video-container）不在其中
  const thumbs: Array<{ thumb: string; full: string }> = []
  $('.tile-images.preview-images a.tile-item').each((_, a) => {
    const full = String($(a).attr('href') || '').trim()
    const thumb = String($(a).find('img').first().attr('src') || full).trim()
    if (/^https?:\/\//i.test(full)) thumbs.push({ thumb, full })
  })

  return {
    videoId: videoId || (seed?.vid || '').replace(/[^a-z0-9_-]/gi, '_'),
    vid,
    title,
    coverUrl: String(coverFromDom || seed?.cover || '').trim(),
    coverFallbackUrl: '',
    releaseDate,
    duration,
    director,
    maker,
    label: labelField,
    // 种子的 score 是列表卡片 5 星制值 → 面板满分 10，同样 ×2
    rating: ratingFromPanel || (Number(seed?.score) > 0 ? Number(seed!.score) * 2 : 0),
    genres,
    cast,
    thumbs,
    links: [],
    comments: [],
    wanted,
    watched,
    owned: 0,
    sourceUrl: url,
  }
}

/** 抓取 JavDB 影片详情页并解析（discovery-service 的 javdb 分支用） */
export async function fetchJavdbVideoDetail(url: string, seed?: JavdbSeed): Promise<VideoDetail> {
  const html = await fetchPage(url)
  const parsed = html != null ? parseJavdbVideoDetail(html, url, seed) : null
  if (!parsed) {
    // 页面不可达：种子兜底仍可给出基础信息（番号/标题/封面），详情弹窗功能照常
    const detail: VideoDetail = {
      videoId: url.match(/\/v\/([^/?#]+)/)?.[1] || '',
      vid: String(seed?.vid || ''),
      title: String(seed?.title || ''),
      coverUrl: String(seed?.cover || ''),
      coverFallbackUrl: '',
      releaseDate: String(seed?.date || ''),
      duration: 0,
      director: '',
      maker: '',
      label: '',
      rating: Number(seed?.score) > 0 ? Number(seed!.score) * 2 : 0,
      genres: [],
      cast: [],
      thumbs: [],
      links: [],
      comments: [],
      wanted: 0,
      watched: 0,
      owned: 0,
      sourceUrl: url,
    }
    if (!detail.vid && !detail.title && !detail.coverUrl) {
      throw new Error('未解析到影片信息（页面结构可能已变化，或需要验证）')
    }
    return detail
  }
  // 种子补缺（页面字段缺失时列表页已知字段顶上；评分同样 ×2 对齐满分 10）
  if (!parsed.vid && seed?.vid) parsed.vid = seed.vid
  if (!parsed.title && seed?.title) parsed.title = seed.title
  if (!parsed.coverUrl && seed?.cover) parsed.coverUrl = seed.cover
  if (!parsed.releaseDate && seed?.date) parsed.releaseDate = seed.date
  if (!parsed.rating && Number(seed?.score) > 0) parsed.rating = Number(seed!.score) * 2
  return parsed
}
