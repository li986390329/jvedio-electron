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
import { app } from 'electron'
import { DBConnection } from '../db/connection'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'
import type { VideoDetail } from './discovery-detail-parser'

const BASE = 'https://javdb580.com'
const FETCH_TIMEOUT_SEC = 15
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
  /** 合并抓取的站点页数 */
  pages: number
  cards: JavdbCard[]
  fromLocal: boolean
  fetchedAt: number
}

/** 番号提取（video-title strong 直给；兜底从标题取，对齐 normalizeSubCode 宽松口径） */
function extractJavdbVid(title: string): string {
  const t = String(title || '').replace(/\[[^\]]*\]|【[^】]*】/g, ' ')
  const m = t.match(/([A-Z][A-Z0-9]{1,14})[-_ ]?0*(\d{2,6})/i)
  return m ? `${m[1].toUpperCase()}-${m[2]}` : ''
}

async function fetchPage(url: string): Promise<string | null> {
  try {
    const r = await HttpClient.get(url, {
      timeout: FETCH_TIMEOUT_SEC, retries: 0, quiet: true,
      headers: { Accept: 'text/html,application/xhtml+xml' },
    })
    if (!r || r.status < 200 || r.status >= 400) return null
    return String(r.data || '')
  } catch { return null }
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

/** 解析缓存行：带版本标记（{jdb, data}）返回 data，旧版/坏数据返回 null */
function parseCachePayload(raw: string): any | null {
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && parsed.jdb === JDB_CACHE_VERSION) return parsed.data
    return null // 旧版数据自动失效
  } catch { return null }
}

function readCache(kind: string): { payload: any; updatedAt: number } | null {
  try {
    ensureTable()
    const row = DBConnection.getDatasDB()
      .prepare('SELECT Payload, UpdateDate FROM discovery_javdb_cache WHERE Kind = ?')
      .get(kind) as { Payload: string; UpdateDate: number } | undefined
    if (!row || Date.now() - row.UpdateDate >= CACHE_TTL_MS) return null
    const data = parseCachePayload(row.Payload)
    if (!data) return null
    return { payload: data, updatedAt: row.UpdateDate }
  } catch { return null }
}

function writeCache(kind: string, payload: any): void {
  try {
    ensureTable()
    DBConnection.getDatasDB()
      .prepare('INSERT OR REPLACE INTO discovery_javdb_cache (Kind, Payload, UpdateDate) VALUES (?, ?, ?)')
      .run(kind, JSON.stringify({ jdb: JDB_CACHE_VERSION, data: payload }), Date.now())
    // 顺手清 7 天前
    DBConnection.getDatasDB()
      .prepare('DELETE FROM discovery_javdb_cache WHERE UpdateDate < ?')
      .run(Date.now() - 7 * 24 * 60 * 60 * 1000)
  } catch (e: any) {
    logService.warn('JavdbBrowse', `缓存写入失败：${String(e?.message || e).slice(0, 120)}`)
  }
}

/** 固定 tab 列表（24h 本地优先，分页 ?page=N 逐页抓取） */
/** 筛选档（对齐 javdb 首页 toolbar：含磁链/含字幕/含短评/可播放/中字可播放/全部） */
const FILTER_LABELS: Record<JavdbFilterKey, string> = {
  magnet: '含磁链', subtitle: '含字幕', review: '含短评',
  playable: '可播放', cnplayable: '中字可播放', all: '全部',
}

/** 每个筛选档合并抓取的站点页数（每页约 40 部，3 页 ≈ 120 部，客户端再分页/排序） */
const JAVDB_MAX_PAGES = 3

/** 抓取固定 tab + 筛选档 + 站点排序档的列表：vft/vst 参数原生筛选+排序（准确），
 *  多页合并（page=1..3，每页独立缓存 24h + 单页重试，模式同 netflav 分页合并），
 *  评分/评价排序由渲染层对合并结果客户端执行（站点首页无评分排序接口）。 */
export async function fetchJavdbTab(
  tab: string, opts: { force?: boolean; filter?: string; vst?: number } = {},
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
  const vstTag = vst ? `v${vst}` : 'v0'
  const kind = `tab:${def.key}:${filter}:${vstTag}`
  const local = readCache(kind)
  if (local && !opts.force && Array.isArray(local.payload?.cards)) {
    return {
      tab: def.key, label: def.label, path: def.path, filter, vst,
      pages: Number(local.payload.pages) || 1, cards: local.payload.cards,
      fromLocal: true, fetchedAt: local.updatedAt,
    }
  }
  const sep = def.path.includes('?') ? '&' : '?'
  // 【URL 拼接规则】对齐 javdb 真实行为（用户实测 URL）：
  //   纯全局默认态（含磁链 + 磁链更新排序）→ 全部省略，URL = ?locale=zh-CN；
  //   含磁链 + 发布日期 → ?vft=1&vst=1（vst≠默认时 vft 必须保留）；
  //   全部 = ?vft=0；含字幕 = ?vft=2（+发布日期 = &vst=1）；
  //   含短评 = ?vft=3；可播放 = ?vft=4&vst=3（+发布日期 = &vst=1）；中字可播放 = ?vft=5&vst=3。
  const isPureDefault = filter === 'magnet' && (vst === undefined || vst === 2)
  const parts = ['locale=zh-CN']
  if (!isPureDefault) parts.push(`vft=${FILTER_VFT[filter]}`)
  if (vst && vst !== 2) parts.push(`vst=${vst}`)
  const pageUrl = (n: number): string => {
    const q = [...parts, ...(n > 1 ? [`page=${n}`] : [])].join('&')
    return `${BASE}${def.path}${def.path.includes('?') ? '&' : '?'}${q}`
  }

  const fetchWithRetry = async (n: number): Promise<string | null> => {
    const html = await fetchPage(pageUrl(n))
    if (html != null) return html
    await new Promise(r => setTimeout(r, 600))
    return fetchPage(pageUrl(n)) // 单页重试 1 次（网络抖动/限流）
  }

  // 第 1 页（失败降级过期缓存）
  const html = await fetchWithRetry(1)
  if (html == null) {
    try {
      ensureTable()
      const row = DBConnection.getDatasDB()
        .prepare('SELECT Payload, UpdateDate FROM discovery_javdb_cache WHERE Kind = ?')
        .get(kind) as { Payload: string; UpdateDate: number } | undefined
      if (row) {
        const old = parseCachePayload(row.Payload)
        if (old && Array.isArray(old.cards) && old.cards.length) {
          logService.warn('JavdbBrowse', `列表抓取失败，降级过期缓存：${def.label}/${FILTER_LABELS[filter]}`)
          return { tab: def.key, label: def.label, path: def.path, filter, vst, pages: 1, cards: old.cards, fromLocal: true, fetchedAt: row.UpdateDate }
        }
      }
    } catch { /* ignore */ }
    throw new Error(`JavDB 列表抓取失败（站点不可达）：${def.label}/${FILTER_LABELS[filter]}`)
  }
  const cards = parseJavdbList(html, pageUrl(1))
  if (!cards.length && html.includes('/v/')) {
    logService.warn('JavdbBrowse', `列表解析为空但页面含影片卡（结构可能已变化）：${def.label}/${FILTER_LABELS[filter]}，html=${html.length}B`)
    throw new Error('列表未解析到影片（站点可能已改版），请稍后重试')
  }
  const pageKind = (n: number): string => `tab:${def.key}:${filter}:${vstTag}:p${n}`
  writeCache(pageKind(1), { cards })

  // 多页合并（page=2..N）：零新影片即停；每页独立缓存
  const seen = new Set(cards.map(c => c.videoId))
  let pages = 1
  for (let page = 2; page <= JAVDB_MAX_PAGES; page++) {
    const pageCached = !opts.force ? readCache(pageKind(page)) : null
    if (pageCached && Array.isArray(pageCached.payload?.cards)) {
      for (const c of pageCached.payload.cards as JavdbCard[]) {
        if (seen.has(c.videoId)) continue
        seen.add(c.videoId); cards.push(c)
      }
      pages = page
      continue
    }
    const nextHtml = await fetchWithRetry(page)
    if (!nextHtml) {
      logService.warn('JavdbBrowse', `分页抓取失败（重试后仍失败），停在 ${pages} 页：${def.label}/${filter} page=${page}`)
      break
    }
    const pageCards = parseJavdbList(nextHtml, pageUrl(page))
    writeCache(pageKind(page), { cards: pageCards })
    const fresh = pageCards.filter(c => !seen.has(c.videoId))
    if (!fresh.length) break
    for (const c of fresh) { seen.add(c.videoId); cards.push(c) }
    pages = page
  }

  writeCache(kind, { cards, pages })
  logService.info('JavdbBrowse', `${def.label}/${FILTER_LABELS[filter]}${vst ? `/vst=${vst}` : ''} 解析完成：${cards.length} 部（${pages} 页）`)
  return { tab: def.key, label: def.label, path: def.path, filter, vst, pages, cards, fromLocal: false, fetchedAt: Date.now() }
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
