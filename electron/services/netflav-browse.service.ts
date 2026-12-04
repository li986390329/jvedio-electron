// netflav-browse.service.ts：Netflav 浏览（发现栏同级 tab，other-func NETFLAV 解析扩展）
// ---------------------------------------------------------------
// 【2026-11-14】数据源 netflav5.com（Next.js SSR，卡片 DOM 可 cheerio 解析）。
// 主页一次抓取涵盖四类内容（对齐站点导航）：
//   推薦給你 = __NEXT_DATA__.initialState.trending.docs（16 条头条；DOM 轮播可能只给空壳）
//   熱門女優 = __NEXT_DATA__.initialState.actress.docs（30 位；DOM swiper 同理降级兜底）
//   其他影片 = 主页三分类区块（有碼 /censored、無碼 /uncensored、中文字幕 /chinese-sub）
//   年度精選 = 站点 footer 的 /2019../2025 年度精選页（直接抓 HTML 解析，不再本地按日期聚合）
// 影片页 https://netflav5.com/video?id={hash} 由观看窗口打开（站内含播放源）。
// 结果**入库持久化**（discovery_netflav_cache，TTL 7 天本地优先，只有主动刷新才重抓）。
//
// 【2026-11-15】封面只认「站点给出的真实图片直链」，绝不按番号猜 DMM 路径：
//   旧 dmmCoverFromCode() 反推对 FC2/Mgstage 无码片、带 1 前缀的中文片
//   （DLDSS-537 真实目录是 1dldss00537）会拼出不存在的路径，DMM 返回
//   HTTP 200 的 "Now Printing" 占位 JPEG —— 就是用户看到的「预览图是 Now Printing」。
//   现在按 DOM 真图 → __NEXT_DATA__ preview_hp → HTML 全文图片番号索引 →
//   影片详情页补漏 四级取源，取不到就留空（渲染层显示番号占位块）。
import * as cheerio from 'cheerio'
import { DBConnection } from '../db/connection'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'
import type { VideoDetail } from './discovery-detail-parser'

const BASE = 'https://netflav5.com'
const FETCH_TIMEOUT_SEC = 15
/** 缓存保留 7 天（用户要求）：7 天内任何本地命中都直接用，只有主动「刷新」才重新抓取。
 *  旧值 24h 导致隔天就重抓年度页（120 个详情页补封面）非常慢。 */
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** 【SWR】缓存超过 1 天视为「旧但可用」：先秒回给 UI，后台静默重抓。
 *  与 CACHE_TTL_MS 的区别：TTL 决定「缓存是否完全失效（阻塞首抓）」，
 *  STALE_AFTER_MS 决定「是否后台刷新」。保留 7 天硬 TTL 是用户要求（年度页 120 部
 *  补封面很慢），但不能让 2 天前的推荐永远停在旧内容——改为后台刷新，不阻塞秒开。 */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000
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
  /** SWR 元信息（瞬时，不写进缓存）：缓存先回、后台正在重抓 */
  revalidating?: boolean
  /** 后台重抓失败，返回的是旧缓存；error 给出原因 */
  stale?: boolean
  error?: string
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

/** 年度精選页的「热门片单」条目（/share?c={code} 分享页，站内含片单影片） */
export interface NetflavYearPlaylist {
  /** 片单分享码（05W8006K） */
  code: string
  /** 片单页地址（/share?c=xxx） */
  href: string
  /** 片单封面堆叠图（前几张影片封面） */
  covers: string[]
}

/** 年度精選页解析结果：布局不是单纯影片网格 —— 顶部是「最喜愛的演員」
 *  和「最喜愛的片單」两条横排，下面才是「愛看的有碼影片」120 部 +
 *  「愛看的中文字幕影片」120 部两个独立网格。 */
export interface NetflavYearResult {
  path: string
  title: string
  topActresses: NetflavActress[]
  playlists: NetflavYearPlaylist[]
  censored: NetflavCard[]
  chineseSub: NetflavCard[]
  fromLocal: boolean
  fetchedAt: number
}

/** 番号提取（标题 → 主码；对齐 normalizeSubCode 宽松口径）。
 *  FC2 无码片单独处理：旧正则会把 "fc2-ppv 5004146" 误截成 PPV-500414。 */
export function extractCodeFromTitle(title: string): string {
  const raw = String(title || '')
  // ① 【镜像源卡片】番号常包在方括号里（"[KWBD-316]标题"）——先在各括号组里找番号。
  //    旧逻辑先剥掉全部括号组再匹配，把括号里的番号一起剥掉了 → 番号全空（用户实测）。
  const codeRe = /([A-Z][A-Z0-9]{1,14})[-_ ]?0*(\d{2,6})/i
  for (const m of raw.matchAll(/[\[【]([^\]】]{3,40})[\]】]/g)) {
    const inner = String(m[1] || '').trim()
    const c = inner.match(codeRe)
    if (c) return `${c[1].toUpperCase()}-${c[2]}`
  }
  // ② FC2 优先（剥掉日期等噪声后匹配）
  const t = raw.replace(/\[[^\]]*\]|【[^】]*】/g, ' ')
  const fc = t.match(/fc2[-_ ]?ppv\s*0*(\d{6,8})/i)
  if (fc) return `FC2-PPV-${fc[1]}`
  // ③ 无括号兜底：剥掉括号组后的标题直接匹配
  const m = t.match(codeRe)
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

async function fetchPage(url: string, signal?: AbortSignal, timeoutSec = FETCH_TIMEOUT_SEC, retries = 1, diagnose = false): Promise<string | null> {
  try {
    // retries 0→1：用户实测 GFW 环境下主页抓取偶发失败（日志有「主页抓取失败，降级返回过期缓存」），
    // 女优列表页同样会因一次抖动就抛「列表抓取失败」且错误条无法自愈。给 1 次重试（共 2 次尝试）
    // 抵消抖动；异常仍静默返回 null 交给调用方降级/报错。
    // retries 可被调用方上调（片单 share 页首抓用 2，共 3 次尝试）——用户反馈片单跳转偶发
    // 「列表抓取失败：/share?c=...」，日志证明同链路其它片单能成功，就是抖动，多给两次机会。
    const r = await HttpClient.get(url, {
      timeout: timeoutSec, retries, signal, quiet: true,
      budgetMs: 30_000,   // 【⑭】单次调用总预算：failover×retry 最坏等待收口（详见 http-client.budgetMs）
      headers: { Accept: 'text/html,application/xhtml+xml' },
    })
    if (!r || r.status < 200 || r.status >= 400) {
      // diagnose=true 仅用于用户可见的详情抓取路径：失败原因（HTTP 状态码）必须留痕，
      // 否则「站点不可达」排查时只有一行笼统报错（2026-11-21 SNI 重置事故教训）
      if (diagnose) logService.warn('NetflavBrowse', `抓取失败：${url} → HTTP ${r?.status ?? '无响应'}`)
      return null
    }
    return String(r.data || '')
  } catch (e: any) {
    if (diagnose) logService.warn('NetflavBrowse', `抓取异常：${url} → ${e?.code || ''} ${e?.message || e}`)
    return null
  }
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
    const state = JSON.parse($('#__NEXT_DATA__').html() || '{}')?.props?.initialState || {}
    // 站点改版后 all.docs 是空对象，真数据分散在 trending / censored / uncensored / chinese。
    // 只索引 SSR 自己给出的 URL（绝不按番号拼 URL），按 videoId 与番号两路回填懒加载空壳。
    for (const key of ['all', 'trending', 'censored', 'uncensored', 'chinese', 'recent', 'related', 'search', 'randomShareList']) {
      const docs = state?.[key]?.docs
      if (!Array.isArray(docs)) continue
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

/** 影片详情页解析（https://netflav5.com/video?id={hash}）。
 *  数据源是页面内嵌的 `__NEXT_DATA__.props.initialState.video.data`（真实字段齐全：
 *  code/标题/简介/演员/标签/时长/发行日/10 张横版阅览图/观看数），比 DOM 解析稳 ——
 *  类名 hash 会随 Next.js 构建变，JSON 字段名是站点的 API 契约。
 *  输出对齐 discovery-detail-parser 的 VideoDetail，让 Netflav 卡片点击后能复用
 *  发现页的 VideoDetailPanel 弹窗（流媒体探测/磁力/预告片都按 vid 自动工作）。
 *  JSON 缺失时降级 og: meta + DOM 文本兜底，拿不到就返回 null（上层报错）。 */
export function parseNetflavVideoDetail(html: string, url: string): VideoDetail | null {
  let data: any = null
  try {
    const d = JSON.parse(cheerio.load(html)('#__NEXT_DATA__').html() || '{}')
    data = d?.props?.initialState?.video?.data || null
  } catch { /* 坏 JSON 走降级 */ }

  const $ = cheerio.load(html)
  const og = (k: string): string =>
    String($(`meta[property="og:${k}"]`).attr('content') || $(`meta[name="og:${k}"]`).attr('content') || '').trim()

  const videoId = String(data?.videoId || url.match(/[?&]id=([^&]+)/)?.[1] || '').trim()
  const vid = String(data?.code || '').trim()
  const rawTitle = String(data?.title || data?.title_zh || og('title') || '')
    .replace(/^Netflav\s*-\s*/i, '').trim()
  const coverUrl = String(data?.preview_hp || data?.preview || og('image') || '').trim()
  // 「真的解析到了」判定，与 fetchVideoDetail 同口径：三者全空视为被反爬挡住
  if (!videoId && !vid && !rawTitle && !coverUrl) return null

  // 标题剥离开头番号与「[中文字幕][中字]」类前导标记组（VideoDetail 语义：
  // vid 单独展示、title 是纯标题；标签信息已在 genres 里，不丢内容）
  let title = rawTitle.replace(/^\s*(?:\[[^\]]*\]|【[^】]*】)+\s*/, '').trim()
  if (vid) {
    const esc = vid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    title = title.replace(new RegExp(`^\\[?${esc}\\]?[\\s:：-]*`, 'i'), '').trim()
  }
  title = title || rawTitle

  // 演员："jp:天川そら" / "en:Sora Amakawa" → 去前缀 + 按名字去重
  //（同一演员常有 jp/en 两个变体条目，不去重详情页会列出重复人头）
  const actors: Array<{ name: string; starId: string; starUrl: string }> = []
  const seenActors = new Set<string>()
  if (Array.isArray(data?.actors)) {
    for (const a of data.actors) {
      const name = String(a || '').replace(/^(?:jp|en|zh):/i, '').trim()
      if (name && !seenActors.has(name)) {
        seenActors.add(name)
        actors.push({ name, starId: '', starUrl: '' })
      }
    }
  }

  const previewImages: string[] = Array.isArray(data?.previewImages)
    ? data.previewImages.filter((u: unknown) => /^https?:\/\//i.test(String(u)))
    : []

  // 时长 "124分鐘" → 124
  const durM = String(data?.duration || '').match(/(\d+)/)

  return {
    videoId,
    vid,
    title,
    coverUrl,
    coverFallbackUrl: previewImages[0] || '',
    releaseDate: String(data?.videoDate || '').slice(0, 10),
    duration: durM ? Number(durM[1]) : 0,
    director: String(data?.director || '').trim(),
    maker: String(data?.producer || '').trim(),
    label: String(data?.label || '').trim(),
    rating: 0, // Netflav 无评分数据
    genres: Array.isArray(data?.tags) ? data.tags.map((t: unknown) => String(t)).filter(Boolean) : [],
    cast: actors,
    thumbs: previewImages.map(u => ({ thumb: u, full: u })),
    links: [],
    comments: [],
    wanted: 0,
    watched: Number(data?.views) || 0,
    owned: 0,
    sourceUrl: url,
  }
}

/** 抓取 Netflav 影片详情页并解析（discovery-service 的 netflav 分支用） */
export async function fetchNetflavVideoDetail(url: string): Promise<VideoDetail> {
  // GFW 对 netflav5.com 是分钟级闪断（明文 SNI / ECH / QUIC 间歇性 RST，2026-11-21 实测）。
  // 单轮 2 连试经常整轮撞墙；两轮 × 3 次尝试 + 1.5s 轮间隔，把成功窗口跨出来的概率最大化。
  for (let round = 0; round < 2; round++) {
    const html = await fetchPage(url, undefined, FETCH_TIMEOUT_SEC, 2, true)
    if (html != null) {
      const detail = parseNetflavVideoDetail(html, url)
      if (!detail || (!detail.vid && !detail.title && !detail.coverUrl)) {
        throw new Error('未解析到影片信息（页面结构可能已变化，或需要验证）')
      }
      return detail
    }
    if (round === 0) await new Promise(r => setTimeout(r, 1500))
  }
  throw new Error('Netflav 影片页抓取失败（站点不可达，站点可能正被网络封锁，请稍后重试）')
}

/** 对缺封面的卡片补漏；每张单独超时预算、失败静默。
 *  limit 控制最多补几张（首页/分类页用小值避免拖慢首屏；年度页封面全是懒加载空壳，
 *  必须全量补）。分批并发（每批 12）避免一次打 120 个请求被站点限流。 */
async function enrichMissingCovers(cards: NetflavCard[], limit = LAZY_COVER_LIMIT): Promise<void> {
  const missing = cards.filter(c => !c.cover && c.videoId).slice(0, limit)
  if (!missing.length) return
  const BATCH = 12
  for (let i = 0; i < missing.length; i += BATCH) {
    await Promise.all(missing.slice(i, i + BATCH).map(async c => {
      const html = await fetchPage(`${BASE}/video?id=${encodeURIComponent(c.videoId)}`, undefined, LAZY_COVER_TIMEOUT_SEC)
      if (!html) return
      const u = extractCoverFromDetailPage(html)
      if (u) c.cover = u
    }))
  }
}

/** 多组卡片补漏：同一 videoId 只请求一次，补到的封面同步回所有分组
 *  （头条轮播和三分类本来就会复用同一部影片，却是不同的对象实例）。
 *  limit 透传给 enrichMissingCovers；年度页传 Infinity 表示全量补。 */
export async function enrichCovers(groups: NetflavCard[][], limit = LAZY_COVER_LIMIT): Promise<void> {
  const all = groups.flat()
  const unique = [...new Map(all.map(c => [c.videoId, c])).values()]
  await enrichMissingCovers(unique, limit)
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

/** 读取站点 SSR 真源。DOM 轮播/女優区块 2026-11-27 起改成客户端渲染空壳
 *  （<a href="/video?id=..."><div class="withRatio _3x4">，无 img / 文本 / 简介），
 *  但 __NEXT_DATA__.initialState 仍带完整字段，JSON 字段名是站点 API 契约，比 class hash 稳。 */
function readInitialState($: cheerio.CheerioAPI): any {
  try {
    return JSON.parse($('#__NEXT_DATA__').html() || '{}')?.props?.initialState || null
  } catch { return null }
}

/** 只认 SSR 给出的 http(s) 直链：不吃 1x1 base64 占位 / 空字符串 */
function ssrImage(...urls: unknown[]): string {
  return String(urls.find(u => /^https?:\/\//i.test(String(u || ''))) || '')
}

/** 推薦給你：SSR trending.docs 优先（videoId 与 DOM 轮播顺序一一对应）。
 *  站点改版后旧 DOM 解析拿到的 16 张卡片既无标题也无封面，被过滤成 0 条。 */
export function parseTrendingSSR($: cheerio.CheerioAPI, idx?: CoverIndex): NetflavCard[] {
  const docs: any[] = readInitialState($)?.trending?.docs
  if (!Array.isArray(docs)) return []
  const out: NetflavCard[] = []
  const seen = new Set<string>()
  for (const doc of docs) {
    const videoId = String(doc?.videoId || '').trim()
    if (!videoId || seen.has(videoId)) continue
    seen.add(videoId)
    const title = String(doc?.title || doc?.title_zh || doc?.title_en || '').trim()
    const code = String(doc?.code || '').trim() || extractCodeFromTitle(title)
    const desc = String(doc?.description || '').replace(/\s+/g, ' ').trim()
    out.push({
      videoId,
      title,
      date: String(doc?.sourceDate || '').slice(0, 10),
      cover: ssrImage(doc?.preview_hp, doc?.preview) || coverFromIndex(idx, videoId, title, code),
      ...(code ? { code } : {}),
      ...(desc ? { desc } : {}),
    })
  }
  return out
}

/** 熱門女優：SSR actress.docs 优先；listPath 按站点 /all?actress={enc} 约定构造。 */
export function parseActressesSSR($: cheerio.CheerioAPI): NetflavActress[] {
  const docs: any[] = readInitialState($)?.actress?.docs
  if (!Array.isArray(docs)) return []
  const out: NetflavActress[] = []
  const seen = new Set<string>()
  for (const doc of docs) {
    const name = String(doc?.name || doc?.name_en || '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const avatar = ssrImage(doc?.icon, doc?.preview)
    const videoCount = Number(doc?.videoCount) || undefined
    out.push({
      name,
      listPath: `/all?actress=${encodeURIComponent(name)}`,
      ...(avatar ? { avatar } : {}),
      ...(videoCount ? { videoCount } : {}),
    })
  }
  return out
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
  scope.find('a[href*="actress="]').each((_: unknown, a: any) => {
    const el = $(a)
    const listPath = el.attr('href') || ''
    const text = el.text().replace(/\s+/g, ' ').trim()
    let name = el.find('.actorSwiperItem_name').text().trim()
      || el.find('[class*="name"]').first().text().trim()
      || (el.find('img').attr('alt') || '').trim()
      || text.split(' ')[0].trim()
    // 名字尾部混进的影片数（页面结构把「88 影片」挤进同一文本节点时，
    // 兜底分支会把 "名字88" 当名字）—— 名字本身不会以数字结尾，剥掉。
    name = name.replace(/\d[\d,，\s]*$/, '').trim()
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
  // 区块容器有两种类名（block_container / block_container_with_max_width，
  // 站点样式表并存），只选一种会整块漏解析 —— 用户实测「演員 0」的可能根因
  $('.block_container, .block_container_with_max_width').each((_: unknown, sec: any) => {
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
  // SSR 真源优先：2026-11-27 起主页女優 swiper 被改成客户端渲染，DOM 里一个 actress 链接都没有。
  const ssrActresses = parseActressesSSR($)
  const actresses = ssrActresses.length ? ssrActresses : parseActresses($)
  const sectionIds = new Set<string>([
    ...sections.censored, ...sections.uncensored, ...sections.chineseSub,
  ].map(c => c.videoId))
  // 推薦給你 = SSR trending.docs（站点固定 16 条）。站点改版后 DOM 轮播只剩空
  //  <a href="/video?id=..."><div class="withRatio _3x4">，旧 DOM 解析必得 0 条。
  // 降级顺序：SSR → 旧 homecoverheader 带简介头条 → 不属于三分类的卡片。
  // 注意：头条和三分类本来就会复用同一部影片，不能按 videoId 排除，否则会被削短。
  const ssrTrending = parseTrendingSSR($, idx)
  const headliners = all.filter(c => c.desc)
  const recommended = (ssrTrending.length
    ? ssrTrending
    : headliners.length ? headliners : all.filter(c => !sectionIds.has(c.videoId))).slice(0, 16)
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

/** 年份上限：站点年度精選只到 2025（主页 footer 就是 25 年及之前那排），
 *  卡片日期里出现的 2026 是「未发行的预告/日期字段」而不是年度页 —— 不采信。 */
const YEAR_MAX = '2025'
/** 年份列表：站点 footer 真链接（≤2025）优先；抓不到才用兜底年份。
 *  【不再用卡片日期补集】旧逻辑把卡片 date 的 2026 也混进年份列表，切过去 404。 */
function yearsWithFallback(html: string, _cards: NetflavCard[]): string[] {
  const links = parseYearLinks(html).filter(y => y <= YEAR_MAX)
  if (links.length) return links
  return [...FALLBACK_YEARS].sort().reverse()
}

/* ---------------- 持久化（discovery_netflav_cache） ---------------- */

interface CacheEntry { kind: string; payload: string; updatedAt: number }

let tableEnsured = false
/** 缓存版本：解析逻辑变更时递增，旧版本数据自动失效。
 *  v3：三分类按区块切分 + 封面过滤 data: 占位 + 女优头像/影片数 + /actress 专页合并
 *  v4：封面改为站点真实直链（移除 DMM 番号反推，杜绝 Now Printing 占位图）+
 *      年度精選改为抓 /{year} 站点页面，旧缓存里的错误封面全部作废
 *  v5：年度精選改回真实页布局（演员/片单/有碼/中文四区块），年份上限 2025
 *  v6：年度演员回退改用 initialState.actress.docs（真机演员 0 → 30 位）+
 *      年度影片封面全量补漏（8 → 全部，解决 60 部仅 2 部有封面） */
const NF_CACHE_VERSION = 6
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
    // 顺手清 30 天前的行：TTL 已是 7 天，过期缓存仍留作「站点不可达时的降级兜底」，
    // 清理阈值必须明显大于 TTL，否则一次写入就把可降级的旧数据删光了。
    DBConnection.getDatasDB()
      .prepare('DELETE FROM discovery_netflav_cache WHERE UpdateDate < ?')
      .run(Date.now() - 30 * 24 * 60 * 60 * 1000)
  } catch (e: any) {
    logService.warn('NetflavBrowse', `缓存写入失败：${String(e?.message || e).slice(0, 120)}`)
  }
}

/** 空数据防线（2026-11-15 用户反馈「年度精選无数据且刷新无效」的根因）：
 *  站点返回反爬页/验证页时，解析得到全空结果 —— 旧逻辑把它当有效数据缓存 24h，
 *  之后每次刷新都命中空缓存，且 UI 只显示「暂无影片」毫无原因可查。
 *  ① 缓存行全空 → readCache 判为无效（自愈，下次走重抓）；
 *  ② 解析全空 → 抛错（渲染层错误提示条能看到原因），绝不写空缓存。 */
function isBlankPayload(p: any): boolean {
  if (!p) return true
  const arrs = [p.cards, p.recommended, p.censored, p.uncensored, p.chineseSub,
    p.topActresses, p.playlists, p.actresses]
  return arrs.every(a => !Array.isArray(a) || a.length === 0)
}

/** 主页后台刷新的在途标记：同 key 已有刷新时不叠加第二条网络请求
 *  （用户连点多个 Netflav tab / 连点刷新都会命中这里）。 */
let homeRevalidating = false

/** 主页 SWR 调度：缓存已够旧（>1 天）或用户 force 时，把旧缓存先吐给 UI，
 *  真正抓取放后台；抓完写缓存 + 推送新 payload，失败也推送旧缓存（带 error），
 *  否则 UI 的「后台更新中」标签永远不会消失。 */
function scheduleHomeRevalidate(
  fallback: NetflavHome,
  opts: { force?: boolean },
  onProgress?: (ev: { phase: string }) => void,
  onHomeUpdated?: (home: NetflavHome) => void,
): void {
  if (homeRevalidating) {
    logService.info('NetflavBrowse', '主页后台刷新已在途，跳过重复请求')
    return
  }
  homeRevalidating = true
  logService.info('NetflavBrowse', `主页命中缓存，先出缓存 + 后台刷新（fetchedAt=${fallback.fetchedAt}）`)
  void Promise.resolve()
    .then(() => doFetchNetflavHome(onProgress))
    .then(home => {
      onHomeUpdated?.(home)
      logService.info('NetflavBrowse', `主页后台刷新完成，已推送更新（fetchedAt=${home.fetchedAt}）`)
    })
    .catch((e: any) => {
      const msg = e?.message || String(e)
      logService.warn('NetflavBrowse', `主页后台刷新失败，保留旧缓存：${msg}`)
      onHomeUpdated?.({ ...fallback, stale: true, error: msg })
    })
    .finally(() => { homeRevalidating = false })
}

/** 主页（推荐/女優/三分类一次抓取，7 天本地优先 + 24h SWR 后台刷新） */
export async function fetchNetflavHome(
  opts: { force?: boolean } = {},
  onProgress?: (ev: { phase: string }) => void,
  onHomeUpdated?: (home: NetflavHome) => void,
): Promise<NetflavHome> {
  const local = readCache('home')
  // 【2026-11-27 脏缓存自愈】站点改版后用旧解析器缓存的 home 里 recommended=[]、
  // actresses 只剩 1 条菜单项，但三分类各 20 条 → isBlankPayload() 判为非空，
  // 7 天 TTL 内永远命中它，「推荐给你」就一直空白。推荐为空即视为无效缓存，主动重抓。
  const localHome = local?.payload as NetflavHome | undefined
  const localUsable = !!local && !isBlankPayload(local.payload)
    && Array.isArray(localHome?.recommended) && localHome.recommended.length > 0
  if (localUsable) {
    const cached: NetflavHome = { ...localHome!, fetchedAt: local!.updatedAt }
    const stale = Date.now() - local!.updatedAt >= STALE_AFTER_MS
    // 24h 内且非 force：缓存够新，直接出（与发现页详情口径一致，不做无谓网络请求）
    if (!opts.force && !stale) return cached
    // 【2026-12-01】旧缓存先秒回，后台重抓；抓完通过事件静默替换。
    // 这与发现页详情的 SWR 完全一致：用户点开「推荐给你」不再空等 40~90s，
    // 也不再因为 7 天 TTL 停在 29 号的旧数据上。
    scheduleHomeRevalidate(cached, opts, onProgress, onHomeUpdated)
    return { ...cached, revalidating: true }
  }
  return doFetchNetflavHome(onProgress)
}

/** 真正的主页抓取实体（首屏无缓存 / 后台 SWR 共用）；写缓存后才把 payload 交给调用方 */
async function doFetchNetflavHome(
  onProgress?: (ev: { phase: string }) => void,
): Promise<NetflavHome> {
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
        if (old && !isBlankPayload(old)) {
          logService.warn('NetflavBrowse', '主页抓取失败，降级返回过期缓存')
          return { ...old, fetchedAt: row.UpdateDate, stale: true, error: '主页抓取失败，已保留旧缓存' }
        }
      }
    } catch { /* ignore */ }
    throw new Error('Netflav 主页抓取失败（站点不可达）')
  }
  const parsed = parseNetflavHome(html)
  const parsedTotal = parsed.recommended.length + parsed.actresses.length
    + parsed.censored.length + parsed.uncensored.length + parsed.chineseSub.length
  if (!parsedTotal) {
    logService.warn('NetflavBrowse', `主页解析为空（可能被反爬或改版）：html=${html.length}B`)
    throw new Error('主页未解析到内容（站点可能需要验证或已改版），请稍后重试')
  }
  // 主页 actorSwiper 只渲染 30 位女優；站点 /actress 分页每页 50 位且带「N 影片」
  // 计数与头像。并发取前 3 页合并，全部失败就降级用主页的 30 位。
  try {
    const extra = await fetchActressPages()
    if (extra.length) parsed.actresses = mergeActresses(parsed.actresses, extra)
  } catch { /* 专页不可达不影响主页数据 */ }
  // SSR 懒加载卡片（img_shinner）没有 src，浏览器靠 JS 拉详情才有图；
  // 这里用详情页把缺的封面补回来，补不到就留空显示番号占位块。
  await enrichCovers([parsed.recommended, parsed.censored, parsed.uncensored, parsed.chineseSub])
  const years = yearsWithFallback(html, [
    ...parsed.recommended, ...parsed.censored, ...parsed.uncensored, ...parsed.chineseSub,
  ])
  const home: NetflavHome = { ...parsed, years, fetchedAt: Date.now() }
  writeCache('home', home)
  logService.info('NetflavBrowse', `主页解析完成：推荐 ${home.recommended.length} / 女優 ${home.actresses.length} / 有碼 ${home.censored.length} / 無碼 ${home.uncensored.length} / 中文 ${home.chineseSub.length}`)
  return home
}

/** 列表页分页上限：女优作品常是几百部而每页只有十几条；page=N 连续抓，
 *  到上限还没抓完就截断（比一次几百条请求温和，且 UI 有「加载更多」翻不了页的场景）。 */
const LIST_MAX_PAGES = 12

/** 分类页/女優影片页/片单页列表（grid 结构，7 天本地优先）。
 *  【分页合并】站点列表页每页只有十几条（女优作品外部标 200+ 部、进来只有十几条
 *  就是只抓了第一页）——分页用 page=N 查询参数（/actress 专页已验证同一约定），
 *  连续抓后续页按 videoId 去重合并：一页没有新影片 / 抓取失败 / 到上限即停。 */
/** 同一列表的在途抓取：快速连点 / 事件重拉共享同一 Promise，绝不并发打多份网络 */
const inflightLists = new Map<string, Promise<NetflavListResult>>()

export async function fetchNetflavList(
  listPath: string, title: string,
  opts: { force?: boolean; onListUpdated?: (p: string) => void } = {},
): Promise<NetflavListResult> {
  const p = String(listPath || '').trim()
  if (!p.startsWith('/')) throw new Error('非法列表路径')
  const kind = `list:${p}`
  // ① 合并缓存命中（后台合并完成后的行也走这里）→ 秒回
  const local = readCache(kind)
  if (local && !opts.force && !isBlankPayload(local.payload)) {
    return { path: p, title, cards: local.payload.cards || [], fromLocal: true, fetchedAt: local.updatedAt }
  }
  // ② 在途去重：快速连点同一女优不打多份网络
  const running = inflightLists.get(p)
  if (running) return running
  const task = doFetchNetflavList(p, kind, title, opts)
  inflightLists.set(p, task)
  try {
    return await task
  } finally {
    inflightLists.delete(p)
  }
}

/** 列表抓取实体：首页解析完成后**立即入库返回**（秒开），
 *  分页合并 + 封面补全转后台，完成后覆写缓存并回调 onListUpdated。
 *  【2026-11-22 假死治理】用户实测未缓存女优进入作品要等 12 页合并（GFW 下 40~90s）
 *  + 封面补全，全程只有骨架屏——与年度页同一套两段式方案。 */
async function doFetchNetflavList(
  p: string, kind: string, title: string,
  opts: { force?: boolean; onListUpdated?: (p: string) => void },
): Promise<NetflavListResult> {
  const url = BASE + p
  // 片单分享页（/share?c=xxx）用户反馈偶发「列表抓取失败」，日志证明同链路其它片单能成功
  // → 就是网络抖动。首抓给 3 次尝试（retries=2），别一次抖动就整屏报错。
  const isShare = /^\/share\?/i.test(p)
  const html = await fetchPage(url, undefined, FETCH_TIMEOUT_SEC, isShare ? 2 : 1)
  if (html == null) {
    // 降级：过期缓存
    try {
      ensureTable()
      const row = DBConnection.getDatasDB()
        .prepare('SELECT Payload, UpdateDate FROM discovery_netflav_cache WHERE Kind = ?')
        .get(kind) as { Payload: string; UpdateDate: number } | undefined
      if (row) {
        const old = parseCachePayload(row.Payload)
        if (old && !isBlankPayload(old)) {
          logService.warn('NetflavBrowse', `列表抓取失败，降级过期缓存：${p}`)
          return { path: p, title, cards: old.cards || [], fromLocal: true, fetchedAt: row.UpdateDate }
        }
      }
    } catch { /* ignore */ }
    // 文案保持简洁：内容名（女優名/片单码/分类名）由渲染层的上下文前缀提供，
    // 这里只给「抓取失败 + 路径」供排查，避免「片单 X：片单 X 列表抓取失败」重复。
    // 用户能一眼看到是「片单 FAU3DWU0：Netflav 列表抓取失败（/share?c=FAU3DWU0）」。
    throw new Error(`Netflav 列表抓取失败（${p}）`)
  }
  const cards = parseNetflavList(html, title)
  if (!cards.length && html.includes('/video?id=')) {
    // 页面有影片卡但解析为 0 —— 结构变化/反爬，宁可报错也不能缓存空数据
    logService.warn('NetflavBrowse', `列表解析为空但页面含影片卡（结构可能已变化）：${p}`)
    throw new Error('Netflav 列表未解析到影片（站点可能已改版），请稍后重试')
  }
  // 【首页秒回】page1 先入库返回；分页合并/封面补全转后台（后台覆写合并行）
  writeCache(kind, { cards, years: yearsFromCards(cards) })
  logService.info('NetflavBrowse', `列表首页返回：${p} → ${cards.length} 条（分页合并后台进行）`)
  void (async () => {
    try {
      const full = await mergeNetflavListPages(p, kind, title, cards, !!opts.force)
      await enrichCovers([full])
      writeCache(kind, { cards: full, years: yearsFromCards(full) })
      logService.info('NetflavBrowse', `列表解析完成：${p} → ${full.length} 条（后台合并+封面完成）`)
      opts.onListUpdated?.(p)
    } catch (e: any) {
      logService.warn('NetflavBrowse', `列表后台合并失败：${p} → ${e?.message || e}`)
    }
  })()
  return { path: p, title, cards, fromLocal: false, fetchedAt: Date.now() }
}

/** 分页合并（page=2..N）：任何一页零新影片就停。
 *  【每页独立缓存 + 失败重试】用户实测：抓到第 2 页网络抖动一下就被 break，
 *  女优 200+ 部只显示第 1 页的 20 部。加固：
 *  ① 每页独立缓存（list:{path}:p{n}，24h）——重开女优时旧页秒回，只补新页；
 *  ② 单页失败重试 1 次（间隔 600ms），仍失败才停；
 *  ③ 页间加 400ms 间隔，降低站点限流概率。 */
async function mergeNetflavListPages(
  p: string, kind: string, title: string,
  cards: NetflavCard[], force: boolean,
): Promise<NetflavCard[]> {
  const seen = new Set(cards.map(c => c.videoId))
  const sep = p.includes('?') ? '&' : '?'
  const pageUrl = (n: number): string => `${BASE}${p}${sep}page=${n}`
  for (let page = 2; page <= LIST_MAX_PAGES; page++) {
    // 每页缓存命中（非 force）：直接合并该页已抓过的卡片，不发请求。
    // 缓存页不参与「零新即停」判定（可能是已知空页/与首页重叠的页），继续尝试下一页。
    const pageCached = !force ? readCache(`list:${p}:p${page}`) : null
    if (pageCached && Array.isArray(pageCached.payload?.cards)) {
      for (const c of pageCached.payload.cards as NetflavCard[]) {
        if (seen.has(c.videoId)) continue
        seen.add(c.videoId); cards.push(c)
      }
      continue
    }
    let nextHtml = await fetchPage(pageUrl(page))
    if (!nextHtml) {
      await new Promise(r => setTimeout(r, 600))
      nextHtml = await fetchPage(pageUrl(page)) // 单页重试 1 次（网络抖动/限流）
    }
    if (!nextHtml) {
      logService.warn('NetflavBrowse', `分页抓取失败（重试后仍失败）：${p} page=${page}`)
      break
    }
    await new Promise(r => setTimeout(r, 400)) // 页间间隔，降低限流概率
    const pageCards = parseNetflavList(nextHtml, title)
    const fresh = pageCards.filter(c => !seen.has(c.videoId))
    writeCache(`list:${p}:p${page}`, { cards: pageCards })
    if (!fresh.length) break
    for (const c of fresh) { seen.add(c.videoId); cards.push(c) }
  }
  return cards
}

/** 年度精選页解析（https://netflav5.com/{year}）：
 *  布局不是单纯影片网格 —— 四个 .block_container 依次是
 *  「最喜愛的演員」（actorSwiper 30 位）→「最喜愛的片單」（/share?c=xxx 卡片堆叠封面）→
 *  「愛看的有碼影片」（120 部）→「愛看的中文字幕影片」（120 部）。按标题文本分区块，
 *  不依赖 CSS 类名 hash。 */
export function parseNetflavYearPage(html: string, url: string): {
  topActresses: NetflavActress[]; playlists: NetflavYearPlaylist[]; censored: NetflavCard[]; chineseSub: NetflavCard[];
} {
  const $ = cheerio.load(html)
  const idx = buildCoverIndex(html, $)
  const out = { topActresses: [] as NetflavActress[], playlists: [] as NetflavYearPlaylist[], censored: [] as NetflavCard[], chineseSub: [] as NetflavCard[] }
  const seenVideo = new Set<string>()
  const pushCards = (key: 'censored' | 'chineseSub', sec: any): void => {
    for (const c of parseVideoCards($, sec, idx)) {
      if (seenVideo.has(c.videoId)) continue
      seenVideo.add(c.videoId)
      out[key].push(c)
    }
  }
  $('.block_container, .block_container_with_max_width').each((_: unknown, secEl: any) => {
    const sec = $(secEl)
    const t = sec.find('.container_header_title_large').first().text().trim()
    if (/演[員员]/.test(t)) out.topActresses = parseActresses($, sec)
    else if (/片[單单]/.test(t)) {
      sec.find('a[href^="/share?c="]').each((_: unknown, a: any) => {
        const el = $(a)
        const href = el.attr('href') || ''
        const code = href.match(/[?&]c=([^&]+)/)?.[1] || ''
        if (!code) return
        const covers: string[] = []
        el.find('img').each((_: unknown, img: any) => {
          const u = String($(img).attr('src') || '').trim()
          // 【全量封面】站点片单卡把片单内影片封面全部叠进一行（样本 18~20 张不等），不设上限
          if (/^https?:\/\//i.test(u)) covers.push(u)
        })
        out.playlists.push({ code, href, covers })
      })
    } else if (/有[碼码]/.test(t)) pushCards('censored', sec)
    else if (/中文字幕/.test(t)) pushCards('chineseSub', sec)
  })
  return out
}

/** 年度精選：直接抓站点 /{year} 页面（首页 footer 2019~2025 那排按钮），7 天缓存。
 *  返回年度页的真实布局（演员/片单/有碼/中文），不再是混在一起的卡片平铺。 */
/** 年度页身份校验：演員/片單区块是年度页特有的，两个都缺 = 拿到的不是年度页 */
function hasYearOnlySections(parsed: { topActresses: unknown[]; playlists: unknown[] }): boolean {
  return parsed.topActresses.length > 0 || parsed.playlists.length > 0
}

/** 抓年度页：拿到非年度页（重定向/反爬）时带尾部斜杠重试一次。
 *  样本页 canonical 指向主页 —— 站点对 /2025 存在回主页的重定向路径，
 *  重试换个 URL 形态常能绕开。 */
async function fetchYearPage(y: string): Promise<string | null> {
  const first = await fetchPage(`${BASE}/${y}`)
  if (first == null) return null
  if (isYearPageHtml(first)) return first
  logService.warn('NetflavBrowse', `年度页首抓内容异常（疑似重定向/反爬），带尾部斜杠重试：/${y}`)
  const second = await fetchPage(`${BASE}/${y}/`)
  if (second != null && isYearPageHtml(second)) return second
  return first // 都不像年度页就返回首抓结果，由身份校验抛错并留下诊断日志
}

/** 年度页指纹：四个区块标题都以「最喜愛的」开头 —— 主页 footer 虽然也有
 *  「年度精選」字样（按钮文本），但绝没有「最喜愛的」，用后者区分才可靠 */
function isYearPageHtml(html: string): boolean {
  return html.includes('最喜愛的')
}

/** 演員区块回退链：SSR 原始 HTML 的演員 swiper 是异步水合空壳（有碼/中文/片單
 *  是 SSR 直出），DOM 解析常得 0 —— 这就是「演員 0 但其他正确」。
 *  实测（用户提供的浏览器渲染后 2025.html）：__NEXT_DATA__.props.initialState.actress.docs
 *  有完整 30 位（name/icon/videoCount），是零网络、最稳的第一数据源。旧注释误判
 *  「演員名在 __NEXT_DATA__ 里无副本」，只查 cache['actress--1']，真机该字段常空 → 演員 0。
 *  ① __NEXT_DATA__.actress.docs（SSR 内嵌，首选）
 *  ② __NEXT_DATA__.cache['actress--1'].data.docs（同上，另一处副本）
 *  ③ Next.js 数据端点 /_next/data/{buildId}/{y}.json 递归找「name+icon 数组」 */
function actressesFromDocs(docs: any, source: string): NetflavActress[] {
  if (!Array.isArray(docs)) return []
  const list: NetflavActress[] = []
  for (const doc of docs.slice(0, 30)) {
    const name = String(doc?.name || '').trim()
    if (!name) continue
    list.push({
      name,
      listPath: `/all?actress=${encodeURIComponent(name)}`,
      ...(/^https?:\/\//i.test(String(doc?.icon || '')) ? { avatar: String(doc.icon) } : {}),
      ...(Number(doc?.videoCount) > 0 ? { videoCount: Number(doc.videoCount) } : {}),
    })
  }
  if (list.length) logService.info('NetflavBrowse', `年度演員回退：${source} → ${list.length} 位`)
  return list
}

async function fallbackYearActresses(y: string, html: string): Promise<NetflavActress[]> {
  try {
    const d = JSON.parse(cheerio.load(html)('#__NEXT_DATA__').html() || '{}')
    const st = d?.props?.initialState || {}
    // ①② SSR 内嵌的两处副本，零网络，优先
    for (const [label, docs] of [
      ['initialState.actress.docs', st.actress?.docs],
      ['cache.actress--1', st.cache?.['actress--1']?.data?.docs],
    ] as Array<[string, any]>) {
      const list = actressesFromDocs(docs, label)
      if (list.length) return list
    }
  } catch { /* 坏 JSON 走数据端点 */ }
  const buildId = html.match(/"buildId":"([^"]+)"/)?.[1]
  if (buildId) {
    const raw = await fetchPage(`${BASE}/_next/data/${buildId}/${y}.json`)
    if (raw) {
      try {
        const found = findActressArray(JSON.parse(raw), 0)
        if (found.length) {
          logService.info('NetflavBrowse', `年度演員回退：_next/data 端点命中 ${found.length} 位`)
          return found
        }
      } catch { /* 坏 JSON 走下一级 */ }
    }
  }
  return []
}

/** 递归找第一个「像女优列表」的数组：≥5 项、每项都有 name 字符串 + http 图像字段 */
function findActressArray(node: any, depth: number): NetflavActress[] {
  if (depth > 6 || !node || typeof node !== 'object') return []
  if (Array.isArray(node)) {
    if (node.length < 5) return []
    const list: NetflavActress[] = []
    for (const it of node) {
      if (!it || typeof it !== 'object') return []
      const name = String(it.name || '').trim()
      if (!name) return [] // 有不像女优的项 → 整个数组不算
      const avatar = [it.icon, it.avatar, it.cover]
        .find(u => /^https?:\/\//i.test(String(u || '')))
      list.push({
        name,
        listPath: `/all?actress=${encodeURIComponent(name)}`,
        ...(avatar ? { avatar: String(avatar) } : {}),
        ...(Number(it?.videoCount) > 0 ? { videoCount: Number(it.videoCount) } : {}),
      })
    }
    return list
  }
  for (const v of Object.values(node)) {
    const r = findActressArray(v, depth + 1)
    if (r.length) return r
  }
  return []
}

export async function fetchNetflavYear(year: string, opts: { force?: boolean; onCoversEnriched?: (y: string) => void } = {}): Promise<NetflavYearResult> {
  const y = String(year || '').trim()
  if (!/^20\d{2}$/.test(y)) throw new Error('非法年份')
  const kind = `year:${y}`
  const title = `${y} 年度精選`
  const local = readCache(kind)
  // 缓存行同样要过身份校验：演員/片單全缺的行是被重定向污染的脏数据（主页伪装），
  // 不能让「演員 0」的错误数据在 7 天 TTL 里一直有效
  if (local && !opts.force && hasYearOnlySections(local.payload)) {
    return { path: `/${y}`, title, ...local.payload, fromLocal: true, fetchedAt: local.updatedAt }
  }
  const html = await fetchYearPage(y)
  if (html != null) {
    const parsed = parseNetflavYearPage(html, `${BASE}/${y}`)
    const parsedTotal = parsed.topActresses.length + parsed.playlists.length
      + parsed.censored.length + parsed.chineseSub.length
    // 【年度页身份校验】演員/片單是年度页特有区块。两个都缺说明拿到的是别的页 ——
    // 最典型的是 /2025 被重定向回主页（主页只有 熱門女優/有碼/中文字幕 区块，
    // 解析结果正好「演員 0 / 片單 0 / 有碼 20 / 中文 20」，还会被当有效数据缓存 7 天）。
    if (!parsedTotal || !hasYearOnlySections(parsed)) {
      const pageTitle = (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || '').trim()
      logService.warn('NetflavBrowse',
        `年度页校验失败：${y} title="${pageTitle.slice(0, 60)}" html=${html.length}B 演員=${parsed.topActresses.length} 片單=${parsed.playlists.length} 有碼=${parsed.censored.length} 中文=${parsed.chineseSub.length}`)
      throw new Error('年度页返回内容异常（可能被重定向到主页或需要验证），请稍后重试')
    }
    // 【2026-11-21 后台化】年度页 120+ 部影片要逐详情页补封面、演員要走回退链，
    // 串行 await 曾让切换年度阻塞数分钟（用户实测）。改两段式：
    // ① 立即以 SSR 解析结果入库并返回 → 切换秒级完成；
    // ② 后台做 演員回退 + 封面全量补，完成后覆写缓存并回调通知渲染层静默拉取。
    // 强刷时先从旧缓存行继承已补过的封面（videoId 相同直拷），后台只补真正缺的。
    if (local) {
      const oldCovers = new Map<string, string>()
      for (const c of [...(local.payload.censored || []), ...(local.payload.chineseSub || [])]) {
        if (c?.videoId && c?.cover) oldCovers.set(c.videoId, c.cover)
      }
      for (const c of [...parsed.censored, ...parsed.chineseSub]) {
        if (!c.cover && oldCovers.has(c.videoId)) c.cover = oldCovers.get(c.videoId)!
      }
    }
    writeCache(kind, { topActresses: parsed.topActresses, playlists: parsed.playlists, censored: parsed.censored, chineseSub: parsed.chineseSub })
    logService.info('NetflavBrowse', `年度精選解析完成：${y} → 演員後台補全 / 片單 ${parsed.playlists.length} / 有碼 ${parsed.censored.length} / 中文 ${parsed.chineseSub.length}`)
    void (async () => {
      try {
        const topActresses = parsed.topActresses.length ? parsed.topActresses : await fallbackYearActresses(y, html)
        await enrichCovers([parsed.censored, parsed.chineseSub], Infinity)
        writeCache(kind, { topActresses, playlists: parsed.playlists, censored: parsed.censored, chineseSub: parsed.chineseSub })
        logService.info('NetflavBrowse', `年度封面后台补全完成：${y} → 演員 ${topActresses.length} / 有碼封面 ${parsed.censored.filter(c => c.cover).length}/${parsed.censored.length} / 中文封面 ${parsed.chineseSub.filter(c => c.cover).length}/${parsed.chineseSub.length}`)
        opts.onCoversEnriched?.(y)
      } catch (e: any) {
        logService.warn('NetflavBrowse', `年度封面后台补全失败(${y})：${e?.message || e}`)
      }
    })()
    return { path: `/${y}`, title, topActresses: parsed.topActresses, playlists: parsed.playlists, censored: parsed.censored, chineseSub: parsed.chineseSub, fromLocal: false, fetchedAt: Date.now() }
  }
  // 站点不可达：先吃过期缓存（同样要过身份校验），再降级为本地聚合兜底
  if (local && !isBlankPayload(local.payload) && hasYearOnlySections(local.payload)) {
    return { path: `/${y}`, title, ...local.payload, fromLocal: true, fetchedAt: local.updatedAt }
  }
  const cards = aggregateYearFromCache(y)
  return { path: `/${y}`, title, topActresses: [], playlists: [], censored: cards, chineseSub: [], fromLocal: true, fetchedAt: Date.now() }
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
