// netflav-browse.service.ts：Netflav 浏览（发现栏同级 tab，other-func NETFLAV 解析扩展）
// ---------------------------------------------------------------
// 【2026-11-14】数据源 netflav5.com（Next.js SSR，卡片 DOM 可 cheerio 解析）。
// 主页一次抓取涵盖四类内容（对齐站点导航）：
//   推薦給你 = 主页顶部 homecoverheader 轮播（16 条头条：标题/日期/简介/封面）
//   熱門女優 = 主页 actorSwiper 女優列表（名字 + /all?actress={enc} 影片页链接）
//   其他影片 = 主页三分类区块（有碼 /censored、無碼 /uncensored、中文字幕 /chinese-sub）
//   年度精選 = 站点 footer 的 /2019../2025 年度精選页（直接抓 HTML 解析，不再本地按日期聚合）
// 影片页 https://netflav5.com/video?id={hash} 由观看窗口打开（站内含播放源）。
// 结果**入库持久化**（discovery_netflav_cache，TTL 24h 本地优先 + 增量更新语义同磁力）。
//
// 【2026-11-15】封面只认「站点给出的真实图片直链」，绝不按番号猜 DMM 路径：
//   旧 dmmCoverFromCode() 反推对 FC2/Mgstage 无码片、带 1 前缀的中文片
//   （DLDSS-537 真实目录是 1dldss00537）会拼出不存在的路径，DMM 返回
//   HTTP 200 的 "Now Printing" 占位 JPEG —— 就是用户看到的「预览图是 Now Printing」。
//   现在按 DOM 真图 → __NEXT_DATA__ preview_hp → HTML 全文图片番号索引 →
//   影片详情页补漏 四级取源，取不到就留空（渲染层显示番号占位块）。
import * as cheerio from 'cheerio'
import { app } from 'electron'
import { DBConnection } from '../db/connection'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'

const BASE = 'https://netflav5.com'
const FETCH_TIMEOUT_SEC = 15
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
/** /actress 专页分页：每页 50 位，第 1 页是熱門女優（与主页 swiper 前 30 位重合）。
 *  主页 actorSwiper 只有 30 位，用户反馈「女优太少」；并发取前 3 页 ≈ 150 位。 */
const ACTRESS_PAGES = 3
/** 站点 footer 年度精選按钮的兜底年份（首页 HTML 抓不到链接时使用） */
const FALLBACK_YEARS = ['2025', '2024', '2023', '2022', '2021', '2020', '2019']
/** 懒加载占位卡片最多补几张详情页封面（避免一次发起几十个请求拖慢首屏） */
const LAZY_COVER_LIMIT = 8
/** 补漏详情页的超时（秒）；整批并发，最坏也就这么久 */
const LAZY_COVER_TIMEOUT_SEC = 5

export interface NetflavCard {
  /** 站内影片 id（/video?id={hash}） */
  videoId: string
  title: string
  date: string
  cover: string
  /** 简介（仅推薦給你轮播条目带） */
  desc?: string
  /** MissAV 可播标记（站点 grid_0_missav_tag） */
  missav?: boolean
  /** 标题提取的番号（应用详情/搜索联动用） */
  code?: string
}

export interface NetflavActress {
  name: string
  /** 影片列表页路径（/all?actress={encoded}） */
  listPath: string
  /** 站点头像（i.imgur.com / pics.dmm.co.jp）；SSR 里部分条目是 1x1 占位 → 不返回 */
  avatar?: string
  /** 该女优的影片数（/actress 专页卡片带） */
  videoCount?: number
}

export interface NetflavHome {
  /** 推薦給你：主页头条轮播 */
  recommended: NetflavCard[]
  /** 熱門女優 */
  actresses: NetflavActress[]
  /** 三分类影片 */
  censored: NetflavCard[]
  uncensored: NetflavCard[]
  chineseSub: NetflavCard[]
  /** 年份列表（footer 年度精選按钮 + 卡片日期归纳） */
  years: string[]
  fetchedAt: number
}

export interface NetflavListResult {
  /** 页面路径（分类页 / 女優影片页） */
  path: string
  /** 页面标题（女優名 / 分类名） */
  title: string
  cards: NetflavCard[]
  fromLocal: boolean
  fetchedAt: number
}

/** 番号提取（标题 → 主码；对齐 normalizeSubCode 宽松口径）。
 *  FC2 无码片单独处理：旧正则会把 "fc2-ppv 5004146" 误截成 PPV-500414。 */
export function extractCodeFromTitle(title: string): string {
  const t = String(title || '').replace(/\[[^\]]*\]|【[^】]*】/g, ' ')
  const fc = t.match(/fc2[-_ ]?ppv\s*0*(\d{6,8})/i)
  if (fc) return `FC2-PPV-${fc[1]}`
  const m = t.match(/([A-Z][A-Z0-9]{1,14})[-_ ]?0*(\d{2,6})/i)
  return m ? `${m[1].toUpperCase()}-${m[2]}` : ''
}

/** 番号归一化：MIDA-839 / mida00839 / 1dldss00537 → MIDA839 / DLDSS537。
 *  用来把「标题番号」与「站点真实图片 URL 里的目录名」对上，而不是拿番号猜 URL。 */
export function normCode(s: string): string {
  let t = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  t = t.replace(/^1(?=[A-Z])/, '') // DMM 部分厂商目录带 1 前缀
  const m = t.match(/^([A-Z]+?)0*(\d+)$/)
  return m ? m[1] + String(Number(m[2])) : t
}

async function fetchPage(url: string, signal?: AbortSignal, timeoutSec = FETCH_TIMEOUT_SEC): Promise<string | null> {
  try {
    const r = await HttpClient.get(url, {
      timeout: timeoutSec, retries: 0, signal, quiet: true,
      headers: { Accept: 'text/html,application/xhtml+xml' },
    })
    if (!r || r.status < 200 || r.status >= 400) return null
    return String(r.data || '')
  } catch { return null }
}

export interface CoverIndex {
  /** 归一化番号 → 站点真实封面直链 */
  byCode: Map<string, string>
  /** 站内 videoId → 站点真实封面直链 */
  byVideoId: Map<string, string>
}

/** 搜集 SSR 里所有「站点自己给出的」真实封面，供懒加载占位卡片回填。
 *  来源：__NEXT_DATA__.initialState.all.docs[].preview_hp / preview、
 *        HTML 全文的图片直链（DMM / 无码 CDN / Mgstage）。
 *  只建立「番号 → 已有 URL」映射，不会凭番号拼任何新 URL。 */
export function buildCoverIndex(html: string, $: cheerio.CheerioAPI): CoverIndex {
  const byCode = new Map<string, string>()
  const byVideoId = new Map<string, string>()
  const add = (code: string, url: string): void => {
    const k = normCode(code)
    if (k && url && !byCode.has(k)) byCode.set(k, url)
  }
  try {
    const d = JSON.parse($('#__NEXT_DATA__').html() || '{}')
    const docs = d?.props?.initialState?.all?.docs
    if (Array.isArray(docs)) {
      for (const doc of docs) {
        const u = [doc?.preview_hp, doc?.preview]
          .find(x => /^https?:\/\//i.test(String(x || '')))
        if (!u) continue
        const url = String(u)
        add(doc?.code || doc?.uCode || '', url)
        if (doc?.videoId && !byVideoId.has(String(doc.videoId))) byVideoId.set(String(doc.videoId), url)
      }
    }
  } catch { /* 坏 JSON 跳过 */ }

  const re = /https?:\/\/[^"'\s<>]+\.(?:jpe?g|png|webp)(?:\?[^"'\s<>]*)?/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const u = m[0]
    const fc = u.match(/fc2-ppv(?:%20|\+|[ _-]?)(\d{6,8})/i)
    if (fc) add('FC2PPV' + fc[1], u)
    const dmm = u.match(/\/([a-z0-9]{4,20})\/\1pl\.jpe?g/i)
    if (dmm) add(dmm[1], u)
  }
  return { byCode, byVideoId }
}

/** 从索引查封面：先 videoId，再归一化番号（含 FC2 特例） */
function coverFromIndex(idx: CoverIndex | undefined, videoId: string, title: string, code: string): string {
  if (!idx) return ''
  const direct = idx.byVideoId.get(videoId)
  if (direct) return direct
  const k = normCode(code || extractCodeFromTitle(title))
  if (k && idx.byCode.has(k)) return idx.byCode.get(k)!
  const fc = String(title || '').match(/fc2[-_ ]?ppv\s*0*(\d{6,8})/i)
  if (fc) {
    const k2 = 'FC2PPV' + fc[1]
    if (idx.byCode.has(k2)) return idx.byCode.get(k2)!
  }
  return ''
}

/** 影片详情页补漏：SSR 里懒加载卡片（class=img_shinner）没有 src，
 *  浏览器靠 JS 拉详情才有图。这里按 og:image / __NEXT_DATA__ / 首个图床直链取回。 */
export function extractCoverFromDetailPage(html: string): string {
  const $ = cheerio.load(html)
  const og = $('meta[property="og:image"]').attr('content')
    || $('meta[name="twitter:image"]').attr('content')
  if (/^https?:\/\//i.test(String(og || ''))) return String(og)
  try {
    const d = JSON.parse($('#__NEXT_DATA__').html() || '{}')
    const v = d?.props?.initialState?.video || {}
    const u = [v?.preview_hp, v?.preview, v?.doc?.preview_hp, v?.doc?.preview]
      .find(x => /^https?:\/\//i.test(String(x || '')))
    if (u) return String(u)
  } catch { /* ignore */ }
  const re = /https?:\/\/[^"'\s<>]+\.(?:jpe?g|png|webp)(?:\?[^"'\s<>]*)?/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const u = m[0]
    if (/dmm|cdn\.sx|mgstage|imgur|cloudfront|thumbnail/i.test(u)
      && !/logo|icon|avatar|flag/i.test(u)) return u
  }
  return ''
}

/** 对缺封面的卡片整批并发补漏；每张单独超时预算、失败静默，不阻塞主流程太久 */
async function enrichMissingCovers(cards: NetflavCard[]): Promise<void> {
  const missing = cards.filter(c => !c.cover && c.videoId).slice(0, LAZY_COVER_LIMIT)
  if (!missing.length) return
  await Promise.all(missing.map(async c => {
    const html = await fetchPage(`${BASE}/video?id=${encodeURIComponent(c.videoId)}`, undefined, LAZY_COVER_TIMEOUT_SEC)
    if (!html) return
    const u = extractCoverFromDetailPage(html)
    if (u) c.cover = u
  }))
}

/** 多组卡片补漏：同一 videoId 只请求一次，补到的封面同步回所有分组
 *  （头条轮播和三分类本来就会复用同一部影片，却是不同的对象实例）。 */
export async function enrichCovers(...groups: NetflavCard[][]): Promise<void> {
  const all = groups.flat()
  const unique = [...new Map(all.map(c => [c.videoId, c])).values()]
  await enrichMissingCovers(unique)
  const byId = new Map(unique.filter(c => c.cover).map(c => [c.videoId, c.cover]))
  for (const c of all) {
    if (!c.cover && byId.has(c.videoId)) c.cover = byId.get(c.videoId)!
  }
}

/**
 * 只认真实图片 URL。SSR 的懒加载卡片 / 女优头像会先放
 * `src="data:image/png;base64,...1x1..."`（class=img_shinner），
 * 旧解析把它当封面 src 返回，渲染层就显示成空白/灰块 —— 用户反馈的「图片都不对」。
 */
function realImageSrc($: cheerio.CheerioAPI, el: any): string {
  let found = ''
  el.find('img').each((_: unknown, img: any) => {
    if (found) return
    const s = String($(img).attr('src') || '').trim()
    if (/^https?:\/\//i.test(s)) found = s
  })
  return found
}

/**
 * 【结构无关提取】遍历全部 a[href^="/video?id="]，同 href 的多个 <a> 合并：
 *  封面来自带 img 的 a、标题/日期来自带文本的 a（grid 卡片是两个同 href 的 a）。
 *  不依赖任何 CSS 类名 —— Next.js 构建的类名 hash（homecoverheader_1_x 之类）
 *  会随站点构建变化，之前按类名解析在实时页面上失效（推荐/女優为空的根因）。
 *  root 传入时可只解析某个 .block_container 区块（三分类归属用）。
 *  idx 传入时可用站点真实封面索引回填懒加载占位卡片（绝不猜 URL）。
 */
function parseVideoCards($: cheerio.CheerioAPI, root?: any, idx?: CoverIndex): NetflavCard[] {
  const byHref = new Map<string, NetflavCard & { _realCover: boolean }>()
  const order: string[] = []
  const scope: any = root ?? $.root()
  // 年度精選页 / 分类页可能给绝对 URL，也可能用不同的类名 hash；
  // 用 `*=` 同时兼容 /video?id= 与 https://netflav5.com/video?id=。
  scope.find('a[href*="/video?id="]').each((_: unknown, a: any) => {
    const el = $(a)
    const href = el.attr('href') || ''
    const videoId = href.match(/[?&]id=([^&]+)/)?.[1] || ''
    if (!videoId) return
    const img = realImageSrc($, el)
    const rawText = el.text().replace(/\s+/g, ' ').trim()
    const dateFromText = rawText.match(/20\d{2}-\d{2}-\d{2}/)?.[0] || ''
    // 类名兜底：站点改版后标题可能不带 grid_0_title，直接从整段文本里去掉日期取标题。
    const title = el.find('.grid_0_title').text().trim()
      || el.find('.homecoverheader_1_title').text().trim()
      || (el.find('img').attr('alt') || '').trim()
      || rawText.replace(/20\d{2}-\d{2}-\d{2}[\s\S]*$/, '').trim()
    const date = el.find('.grid_0_date').text().trim()
      || el.find('.homecoverheader_1_date').text().trim()
      || dateFromText
    const desc = el.find('.homecoverheader_1_description').text().trim()
    const missav = el.find('.grid_0_missav_tag').length > 0
    const cur = byHref.get(videoId)
    if (!cur) {
      const code = extractCodeFromTitle(title)
      const cover = img || coverFromIndex(idx, videoId, title, code)
      byHref.set(videoId, {
        videoId, title, date,
        cover,
        desc: desc || undefined, missav,
        code: code || undefined,
        _realCover: !!cover,
      })
      order.push(videoId)
      return
    }
    // 同 href 合并：封面从带 img 的 a 补、标题从带文本的 a 补。
    // DOM 真图 > 站点封面索引；索引也查不到就留空，渲染层显示番号占位块，
    // 绝不按番号拼 DMM 路径（会拿到 "Now Printing" 占位 JPEG）。
    if (img && !cur._realCover) { cur.cover = img; cur._realCover = true }
    if (title && (!cur.title || cur.title.startsWith('magnet'))) {
      cur.title = title
      const code2 = extractCodeFromTitle(title)
      if (code2 && !cur.code) cur.code = code2
      if (!cur._realCover) {
        const fromIdx = coverFromIndex(idx, videoId, title, cur.code || '')
        if (fromIdx) { cur.cover = fromIdx; cur._realCover = true }
      }
    }
    if (date && !cur.date) cur.date = date
    if (missav) cur.missav = true
    if (desc && !cur.desc) cur.desc = desc
  })
  return order.map(id => {
    const { _realCover, ...card } = byHref.get(id)!
    return card
  }).filter(c => c.title || c.cover)
}

/**
 * 女優提取：a[href^="/all?actress="] → 名字 + 真实头像 + 影片数。
 * 主页 actorSwiper 的 img 有 27/30 是真头像（i.imgur.com / pics.dmm.co.jp），
 * 其余是 1x1 占位；旧解析完全没取 img，所以前端只能显示名字首字。
 */
export function parseActresses($: cheerio.CheerioAPI, root?: any): NetflavActress[] {
  const out: NetflavActress[] = []
  const seen = new Set<string>()
  const scope: any = root ?? $.root()
  scope.find('a[href^="/all?actress="]').each((_: unknown, a: any) => {
    const el = $(a)
    const listPath = el.attr('href') || ''
    const text = el.text().replace(/\s+/g, ' ').trim()
    const name = el.find('.actorSwiperItem_name').text().trim()
      || el.find('[class*="name"]').first().text().trim()
      || (el.find('img').attr('alt') || '').trim()
      || text.split(' ')[0].trim()
    if (!name || !listPath) return
    const avatar = realImageSrc($, el)
    const countM = text.match(/(\d[\d,]*)\s*影片/)
    const videoCount = countM ? Number(countM[1].replace(/,/g, '')) : undefined
    if (!seen.has(listPath)) {
      seen.add(listPath)
      out.push({
        name, listPath,
        ...(avatar ? { avatar } : {}),
        ...(videoCount ? { videoCount } : {}),
      })
    }
  })
  return out
}

/** 并发抓 /actress 前 N 页；单页失败不影响其它页（fetchPage 内部已吞异常返回 null） */
async function fetchActressPages(): Promise<NetflavActress[]> {
  const pages = await Promise.all(
    Array.from({ length: ACTRESS_PAGES }, (_, i) =>
      fetchPage(i === 0 ? BASE + '/actress' : `${BASE}/actress?page=${i + 1}`)),
  )
  const out: NetflavActress[] = []
  for (const h of pages) {
    if (!h) continue
    try { out.push(...parseActresses(cheerio.load(h))) } catch { /* 坏页跳过 */ }
  }
  return out
}

/** 主页 + /actress 专页女優合并：按 listPath 去重，缺的头像/影片数互补 */
export function mergeActresses(primary: NetflavActress[], extra: NetflavActress[]): NetflavActress[] {
  const map = new Map<string, NetflavActress>()
  for (const a of [...primary, ...extra]) {
    const cur = map.get(a.listPath)
    if (!cur) { map.set(a.listPath, { ...a }); continue }
    if (!cur.avatar && a.avatar) cur.avatar = a.avatar
    if (!cur.videoCount && a.videoCount) cur.videoCount = a.videoCount
    if (!cur.name && a.name) cur.name = a.name
  }
  return [...map.values()]
}

/** 三分类区块切分：主页 DOM 是 4 个 .block_container（熱門女優/有碼/無碼/中文字幕），
 *  旧解析把 60 张卡片全塞进 censored，导致「有码」tab 显示三类混合影片，
 *  且 ensureCat() 见 censored 非空就跳过分类页抓取，错误数据永远不被纠正。 */
function parseSections($: cheerio.CheerioAPI, idx?: CoverIndex): Pick<NetflavHome, 'censored' | 'uncensored' | 'chineseSub'> {
  const out: Pick<NetflavHome, 'censored' | 'uncensored' | 'chineseSub'> = {
    censored: [], uncensored: [], chineseSub: [],
  }
  $('.block_container').each((_: unknown, sec: any) => {
    const el = $(sec)
    const t = el.find('.container_header_title_large').first().text().trim()
    const key = /有[碼码]/.test(t) ? 'censored'
      : /無[碼码]|无码/.test(t) ? 'uncensored'
        : /中文字幕/.test(t) ? 'chineseSub' : null
    if (!key) return
    out[key] = parseVideoCards($, el, idx)
  })
  return out
}

/** 主页解析：一次抓取涵蓋全部四类内容（头条/女優/三分类同页） */
export function parseNetflavHome(html: string): Omit<NetflavHome, 'fetchedAt' | 'years'> {
  const $ = cheerio.load(html)
  const idx = buildCoverIndex(html, $)
  const all = parseVideoCards($, undefined, idx)
  const sections = parseSections($, idx)
  const actresses = parseActresses($)
  const sectionIds = new Set<string>([
    ...sections.censored, ...sections.uncensored, ...sections.chineseSub,
  ].map(c => c.videoId))
  // 推薦給你 = homecoverheader 头条轮播（带简介），站点固定 16 条。
  // 旧写法用「无简介的卡片补足 16」，会把三分类影片混进推荐位。
  // 注意：头条和三分类本来就会复用同一部影片（样本里重叠 7 部），
  // 不能按 videoId 排除，否则 16 条会被削成 9 条。
  const headliners = all.filter(c => c.desc)
  const recommended = (headliners.length
    ? headliners
    : all.filter(c => !sectionIds.has(c.videoId))).slice(0, 16)
  return { recommended, actresses, ...sections }
}

/** 分类页 / 女優影片页 / 年度精選页解析：该页全部卡片（归属由 URL 决定） */
export function parseNetflavList(html: string, title: string): NetflavCard[] {
  const $ = cheerio.load(html)
  const idx = buildCoverIndex(html, $)
  return parseVideoCards($, undefined, idx)
    .map(r => ({ ...r, code: r.code || extractCodeFromTitle(r.title) }))
}

/** 卡片日期归纳（年度页不可达时的降级数据源） */
function yearsFromCards(cards: NetflavCard[]): string[] {
  const set = new Set<string>()
  for (const c of cards) {
    const y = (c.date || '').match(/(\d{4})/)?.[1]
    if (y) set.add(y)
  }
  return [...set].sort().reverse()
}

/** 站点 footer 的年度精選链接：href="/2025" 或 href="https://netflav5.com/2025"。
 *  用户反馈首页底部有 2019~2025 一排精选，点进去就是 /{year} 页面。 */
export function parseYearLinks(html: string): string[] {
  const set = new Set<string>()
  const re = /href\s*=\s*["'](?:https?:\/\/[^"']*?\/)?\/?(20\d{2})\/?["']/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) set.add(m[1])
  return [...set].sort().reverse()
}

/** 年份列表优先用站点 footer 真链接；抓不到才用兜底 + 卡片日期补集 */
function yearsWithFallback(html: string, cards: NetflavCard[]): string[] {
  const links = parseYearLinks(html)
  if (links.length) return links
  return [...new Set([...FALLBACK_YEARS, ...yearsFromCards(cards)])]
    .filter(y => /^20\d{2}$/.test(y)).sort().reverse()
}

/* ---------------- 持久化（discovery_netflav_cache） ---------------- */

interface CacheEntry { kind: string; payload: string; updatedAt: number }

let tableEnsured = false
/** 缓存版本：解析逻辑变更时递增，旧版本数据自动失效。
 *  v3：三分类按区块切分 + 封面过滤 data: 占位 + 女优头像/影片数 + /actress 专页合并
 *  v4：封面改为站点真实直链（移除 DMM 番号反推，杜绝 Now Printing 占位图）+
 *      年度精選改为抓 /{year} 站点页面，旧缓存里的错误封面全部作废 */
const NF_CACHE_VERSION = 4
function ensureTable(): void {
  if (tableEnsured) return
  tableEnsured = true
  DBConnection.getDatasDB().exec(`
    CREATE TABLE IF NOT EXISTS discovery_netflav_cache (
      Kind TEXT PRIMARY KEY,
      Payload TEXT NOT NULL,
      UpdateDate INTEGER NOT NULL
    )
  `)
}

/** 解析缓存行：带版本标记（{nfv, data}）返回 data，旧版/坏数据返回 null */
function parseCachePayload(raw: string): any | null {
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && parsed.nfv === NF_CACHE_VERSION) return parsed.data
    return null // 旧版数据自动失效
  } catch { return null }
}

function readCache(kind: string): { payload: any; updatedAt: number } | null {
  try {
    ensureTable()
    const row = DBConnection.getDatasDB()
      .prepare('SELECT Payload, UpdateDate FROM discovery_netflav_cache WHERE Kind = ?')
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
      .prepare('INSERT OR REPLACE INTO discovery_netflav_cache (Kind, Payload, UpdateDate) VALUES (?, ?, ?)')
      .run(kind, JSON.stringify({ nfv: NF_CACHE_VERSION, data: payload }), Date.now())
    // 顺手清 7 天前（TTL 24h 的 7 倍宽限）
    DBConnection.getDatasDB()
      .prepare('DELETE FROM discovery_netflav_cache WHERE UpdateDate < ?')
      .run(Date.now() - 7 * 24 * 60 * 60 * 1000)
  } catch (e: any) {
    logService.warn('NetflavBrowse', `缓存写入失败：${String(e?.message || e).slice(0, 120)}`)
  }
}

/** 主页（推荐/女優/三分类一次抓取，24h 本地优先） */
export async function fetchNetflavHome(opts: { force?: boolean } = {}, onProgress?: (ev: { phase: string }) => void): Promise<NetflavHome> {
  const local = readCache('home')
  if (local && !opts.force) {
    return { ...local.payload as NetflavHome, fetchedAt: local.updatedAt }
  }
  onProgress?.({ phase: 'fetch' })
  const html = await fetchPage(BASE + '/')
  if (html == null) {
    // 本地有旧数据（过期）→ 降级返回旧数据
    try {
      ensureTable()
      const row = DBConnection.getDatasDB()
        .prepare('SELECT Payload, UpdateDate FROM discovery_netflav_cache WHERE Kind = ?')
        .get('home') as { Payload: string; UpdateDate: number } | undefined
      if (row) {
        const old = parseCachePayload(row.Payload)
        if (old) {
          logService.warn('NetflavBrowse', '主页抓取失败，降级返回过期缓存')
          return { ...old, fetchedAt: row.UpdateDate }
        }
      }
    } catch { /* ignore */ }
    throw new Error('Netflav 主页抓取失败（站点不可达）')
  }
  const parsed = parseNetflavHome(html)
  // 主页 actorSwiper 只渲染 30 位女優；站点 /actress 分页每页 50 位且带「N 影片」
  // 计数与头像。并发取前 3 页合并，全部失败就降级用主页的 30 位。
  try {
    const extra = await fetchActressPages()
    if (extra.length) parsed.actresses = mergeActresses(parsed.actresses, extra)
  } catch { /* 专页不可达不影响主页数据 */ }
  // SSR 懒加载卡片（img_shinner）没有 src，浏览器靠 JS 拉详情才有图；
  // 这里用详情页把缺的封面补回来，补不到就留空显示番号占位块。
  await enrichCovers(parsed.recommended, parsed.censored, parsed.uncensored, parsed.chineseSub)
  const years = yearsWithFallback(html, [
    ...parsed.recommended, ...parsed.censored, ...parsed.uncensored, ...parsed.chineseSub,
  ])
  const home: NetflavHome = { ...parsed, years, fetchedAt: Date.now() }
  writeCache('home', home)
  logService.info('NetflavBrowse', `主页解析完成：推荐 ${home.recommended.length} / 女優 ${home.actresses.length} / 有碼 ${home.censored.length} / 無碼 ${home.uncensored.length} / 中文 ${home.chineseSub.length}`)
  return home
}

/** 分类页/女優影片页列表（grid 结构，24h 本地优先） */
export async function fetchNetflavList(
  listPath: string, title: string,
  opts: { force?: boolean } = {},
): Promise<NetflavListResult> {
  const p = String(listPath || '').trim()
  if (!p.startsWith('/')) throw new Error('非法列表路径')
  const kind = `list:${p}`
  const local = readCache(kind)
  if (local && !opts.force) {
    return { path: p, title, cards: local.payload.cards || [], fromLocal: true, fetchedAt: local.updatedAt }
  }
  const url = BASE + p
  const html = await fetchPage(url)
  if (html == null) {
    // 降级：过期缓存
    try {
      ensureTable()
      const row = DBConnection.getDatasDB()
        .prepare('SELECT Payload, UpdateDate FROM discovery_netflav_cache WHERE Kind = ?')
        .get(kind) as { Payload: string; UpdateDate: number } | undefined
      if (row) {
        const old = parseCachePayload(row.Payload)
        if (old) {
          logService.warn('NetflavBrowse', `列表抓取失败，降级过期缓存：${p}`)
          return { path: p, title, cards: old.cards || [], fromLocal: true, fetchedAt: row.UpdateDate }
        }
      }
    } catch { /* ignore */ }
    throw new Error(`Netflav 列表抓取失败：${p}`)
  }
  const cards = parseNetflavList(html, title)
  await enrichCovers(cards)
  writeCache(kind, { cards, years: yearsFromCards(cards) })
  logService.info('NetflavBrowse', `列表解析完成：${p} → ${cards.length} 条`)
  return { path: p, title, cards, fromLocal: false, fetchedAt: Date.now() }
}

/** 年度精選：直接抓站点 /{year} 页面（首页 footer 2019~2025 那排按钮），24h 缓存。
 *  旧实现只从本地缓存按 date 聚合，卡片多半没封面 → 年度 tab 全是首字占位「F」。 */
export async function fetchNetflavYear(year: string, opts: { force?: boolean } = {}): Promise<NetflavListResult> {
  const y = String(year || '').trim()
  if (!/^20\d{2}$/.test(y)) throw new Error('非法年份')
  const kind = `year:${y}`
  const title = `${y} 年度精選`
  const local = readCache(kind)
  if (local && !opts.force) {
    return { path: `/${y}`, title, cards: local.payload.cards || [], fromLocal: true, fetchedAt: local.updatedAt }
  }
  const html = await fetchPage(`${BASE}/${y}`)
  if (html != null) {
    const cards = parseNetflavList(html, title)
    await enrichCovers(cards)
    writeCache(kind, { cards })
    logService.info('NetflavBrowse', `年度精選解析完成：${y} → ${cards.length} 条`)
    return { path: `/${y}`, title, cards, fromLocal: false, fetchedAt: Date.now() }
  }
  // 站点不可达：先吃该年份的过期缓存，再降级为本地聚合（至少不空白）
  try {
    ensureTable()
    const row = DBConnection.getDatasDB()
      .prepare('SELECT Payload, UpdateDate FROM discovery_netflav_cache WHERE Kind = ?')
      .get(kind) as { Payload: string; UpdateDate: number } | undefined
    if (row) {
      const old = parseCachePayload(row.Payload)
      if (old?.cards?.length) {
        logService.warn('NetflavBrowse', `年度页抓取失败，降级过期缓存：${y}`)
        return { path: `/${y}`, title, cards: old.cards, fromLocal: true, fetchedAt: row.UpdateDate }
      }
    }
  } catch { /* ignore */ }
  return { path: `/${y}`, title, cards: aggregateYearFromCache(y), fromLocal: true, fetchedAt: Date.now() }
}

/** 离线降级：从本地所有缓存行里按日期聚合（旧逻辑保留，仅年度页不可达时使用） */
function aggregateYearFromCache(year: string): NetflavCard[] {
  try {
    ensureTable()
    const rows = DBConnection.getDatasDB()
      .prepare('SELECT Payload FROM discovery_netflav_cache').all() as Array<{ Payload: string }>
    const byHash = new Map<string, NetflavCard>()
    for (const row of rows) {
      const payload = parseCachePayload(row.Payload)
      if (!payload) continue
      const cards: NetflavCard[] = payload.cards || [
        ...(payload.recommended || []), ...(payload.censored || []),
        ...(payload.uncensored || []), ...(payload.chineseSub || []),
      ]
      for (const c of cards) {
        if (!(c.date || '').startsWith(year)) continue
        const h = c.videoId + '|' + c.title
        if (!byHash.has(h)) byHash.set(h, c)
      }
    }
    return [...byHash.values()].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  } catch { return [] }
}

// 常量暴露（渲染层显示用）
export { BASE as NETFLAV_BASE }
