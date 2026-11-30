// javbus-browse.service.ts：JavBus 列表浏览（发现栏 JavBus tab，javsee.bond 固定分类列表）
// ---------------------------------------------------------------------------------
// 【2026-11-24】数据源 https://www.javsee.bond（JavBus 系镜像，与 bus.plugin.ts 的
//  www.javbus.com 同构）。年龄验证走 Cookie: dv=1 跳过（2026-11-24 实测有效）。
// 站点是 Bootstrap 老页面，卡片结构稳定：
//   卡片 a.movie-box → href 末段=番号 / .photo-frame img[src,title] 封面+标题 /
//                      .photo-info date×2（第一个=番号，第二个=发行日期）/ .item-tag 标签。
// 四个固定分类（真源：首页导航 href，2026-11-24 实测）：
//   有码   /        → 第 N 页 /page/N
//   无码   /uncensored → 第 N 页 /uncensored/page/N
//   高清   /genre/hd   → 第 N 页 /genre/hd/N
//   字幕   /genre/sub  → 第 N 页 /genre/sub/N
// 每页 30 部，按会话增量抓页（首屏 1 页 → 触底续下一页，最多 MAX_SITE_PAGES 页安全阀），
// 24h 本地优先 + 单页重试，模式同 javdb-browse。
// 网关：HttpClient.get 顶层 hook 自动按 hostname 归到 site-gateway 的 javbus 族，业务零配置。
import * as cheerio from 'cheerio'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'
import { javbusHosts, javbusPreferredBase, siteGateway } from './site-gateway.service'
import { readBrowseCache, writeBrowseCache, type JavdbSeed } from './javdb-browse.service'
import type { VideoDetail, VideoDetailCast, VideoDetailThumb } from './discovery-detail-parser'

/** 永久兜底域名：预热未出结果时才用；正常运行时一律走 javbusPreferredBase() */
const BASE = 'https://www.javsee.bond'
/**
 * 【2026-11-28】业务拼 URL 的公共基准：健康时与 javbusPreferredBase() 逐字节一致；
 * 首选域名被网关冷却时直接取同族可用镜像。
 * 关键：图片请求（/pics/*）被 siteGateway 视作静态资源**不走 failover**，
 * 旧实现即使页面已改路 buscdn.casa，详情里的 javsee 绝对地址仍原样发给图床 →
 * 8 张封面/缩略图全部 5s 超时，而同页 DMM 原图全部成功。这里在构造/rebase 阶段就换健康域名。
 */
function baseUrl(): string {
  const preferred = javbusPreferredBase() || BASE
  return siteGateway.pick('javbus', preferred, true) || preferred
}
const FETCH_TIMEOUT_SEC = 15
/** 缓存版本：解析逻辑/分类路径变更时递增，旧数据自动失效（复用 javdb 通用缓存表） */
const JB_CACHE_VERSION = 1

export type JavbusTabKey = 'censored' | 'uncensored' | 'hd' | 'sub'

interface JavbusTabDef {
  key: JavbusTabKey
  label: string
  /** 首页路径 */
  path: string
  /** 第 page 页路径（page>=1；page=1 用 path，其余用模板） */
  pagePath: (page: number) => string
}

/** 四个固定分类，路径来自 javsee.bond 首页导航实测（2026-11-24） */
const JAVBUS_TABS: JavbusTabDef[] = [
  { key: 'censored',   label: '有码', path: '/',            pagePath: p => (p <= 1 ? '/' : `/page/${p}`) },
  { key: 'uncensored', label: '无码', path: '/uncensored',  pagePath: p => (p <= 1 ? '/uncensored' : `/uncensored/page/${p}`) },
  { key: 'hd',         label: '高清', path: '/genre/hd',    pagePath: p => (p <= 1 ? '/genre/hd' : `/genre/hd/${p}`) },
  { key: 'sub',        label: '字幕', path: '/genre/sub',   pagePath: p => (p <= 1 ? '/genre/sub' : `/genre/sub/${p}`) },
]

/** 单分类最多抓多少站点页（30 部/页 → 3000 部安全阀，防止极端情况无限抓爆内存）。
 *  正常滚动由 hasMore 驱动；只有站点确实一直有新片才会逼近这个上限。 */
const MAX_SITE_PAGES = 100

interface JavbusCard {
  /** 站内影片路径码（href 末段，与番号一致） */
  videoId: string
  /** 番号 */
  vid: string
  /** 标题 */
  title: string
  /** 封面直链（站点相对路径 → 拼绝对，交图片代理落盘） */
  cover: string
  /** 日期 YYYY-MM-DD */
  date: string
  /** 新种标记（上週新種/今日新種 等 item-tag） */
  freshTag?: string
  /** 抓取该卡片时使用的域名，详情 URL 必须沿用（老缓存缺省 → 运行时补当前最快域名） */
  baseUrl?: string
}

interface JavbusTabResult {
  tab: JavbusTabKey
  label: string
  path: string
  /** 已抓取的站点页数 */
  pages: number
  cards: JavbusCard[]
  fromLocal: boolean
  fetchedAt: number
  /** 站点是否还有下一页（前端触底据此决定是否再发请求） */
  hasMore: boolean
  /** 本次数据来自哪个 JavBus 镜像（渲染层据此拼详情 URL） */
  baseUrl: string
}

/** 年龄验证绕过 Cookie：2026-11-24 实测 dv=1 可跳过 javsee.bond 的 Age Verification。 */
const REQUEST_HEADERS: Record<string, string> = {
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8',
  'Cookie': 'dv=1; over18=18',
}

async function fetchPage(url: string): Promise<string | null> {
  try {
    const r = await HttpClient.get(url, {
      timeout: FETCH_TIMEOUT_SEC, retries: 1, retryDelay: 600, quiet: true,
      budgetMs: 30_000,   // 【⑭】镜像池可扩到 5-8 个：15s×failover3×retry2 最坏 ~99s → 收口 30s
      headers: REQUEST_HEADERS,
    })
    if (!r || r.status < 200 || r.status >= 400) return null
    const html = String(r.data || '')
    // 年龄验证页特征：拿不到任何 movie-box 且标题含 Age Verification → 视为失败，不缓存
    if (!html || /Age Verification/i.test(html.slice(0, 4000))) return null
    return html
  } catch { return null }
}

/** 相对 URL → 绝对（封面 /imgs/thumbs/xx.jpg），base 默认当前最快镜像 */
function absUrl(u: string, base: string = baseUrl()): string {
  if (!u) return ''
  if (/^https?:\/\//i.test(u)) return u
  if (u.startsWith('//')) return `https:${u}`
  return `${base.replace(/\/+$/, '')}${u.startsWith('/') ? '' : '/'}${u}`
}

/**
 * 【2026-11-26】把缓存里写死的 javsee.bond 链接改到当前最快镜像，避免：
 *   探测出 buscdn.casa 最快 → 列表/详情图片仍然全打 javsee.bond（已实测 6s 超时）。
 * 只对 JavBus 族域名生效；DMM / mgstage 等外部图床逐字节原样保留。
 * 不递增缓存版本：老缓存秒开的同时把图片链接就地修正。
 */
export function rebaseJavbusUrl(url: string, base: string = baseUrl()): string {
  if (!/^https?:\/\//i.test(url)) return url   // file:// 本地缓存等原样
  try {
    const u = new URL(url)
    if (!javbusHosts().has(u.hostname.toLowerCase())) return url
    const b = new URL(base)
    u.protocol = b.protocol
    u.host = b.host
    return u.toString()
  } catch { return url }
}

/** 把一份详情里的 JavBus 图片/来源链接统一到当前最快镜像（详情缓存命中时也走） */
export function rebaseJavbusDetail(detail: VideoDetail | null | undefined): void {
  if (!detail) return
  const base = baseUrl()
  detail.coverUrl = rebaseJavbusUrl(detail.coverUrl, base)
  detail.coverFallbackUrl = rebaseJavbusUrl(detail.coverFallbackUrl, base)
  detail.sourceUrl = rebaseJavbusUrl(detail.sourceUrl, base)
  for (const t of detail.thumbs || []) {
    t.thumb = rebaseJavbusUrl(t.thumb, base)
    t.full = rebaseJavbusUrl(t.full, base)
  }
}

/** URL 是否属于 JavBus 族（含用户镜像）——不能用 javsee|javbus 字面量，
 *  buscdn.casa / seedmm.casa 等检测到的域名根本不含 "javbus"，会被误判成 JavLibrary。 */
export function isJavbusUrl(url: string): boolean {
  if (!url) return false
  try { return javbusHosts().has(new URL(url).hostname.toLowerCase()) }
  catch { return /(javsee\.bond|javbus)/i.test(url) }
}

/** 列表解析：遍历 a.movie-box（不绑其它类名），取番号/标题/封面/日期/标签。 */
function parseJavbusList(html: string, base: string = baseUrl()): JavbusCard[] {
  const $ = cheerio.load(html)
  const cards: JavbusCard[] = []
  const seen = new Set<string>()
  $('a.movie-box').each((_i, el) => {
    const a = $(el)
    const href = String(a.attr('href') || '')
    const mm = href.match(/([A-Za-z0-9_-]+)\/?$/)
    const vid = mm ? mm[1] : ''
    if (!vid || seen.has(vid)) return
    seen.add(vid)

    const img = a.find('.photo-frame img').first()
    const cover = absUrl(String(img.attr('src') || img.attr('data-src') || ''), base)
    const title = String(img.attr('title') || '').trim()

    // .photo-info span 内有两个 <date>：第一个=番号，第二个=发行日期
    const dates = a.find('.photo-info date').map((_j, d) => $(d).text().trim()).get()
    const date = dates.find(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) || ''

    const tags = a.find('.photo-info .item-tag, .photo-info button').map((_j, t) => $(t).text().trim()).get()
    const freshTag = tags.find(t => /新種|新种|New/i.test(t)) || ''

    cards.push({ videoId: vid, vid, title: title || vid, cover, date, freshTag: freshTag || undefined, baseUrl: base })
  })
  return cards
}

/* ---------------- 持久化（复用 javdb 浏览缓存表，Kind 前缀 javbus: 隔离） ----------------
 * 不另建表/不写新 SQL：check:rawsql 棘轮只许降不许升，且两张缓存表结构完全相同。 */

const cacheKind = (tab: string) => `javbus:${tab}`

function readCache(kind: string): { payload: JavbusTabResult; updatedAt: number } | null {
  const r = readBrowseCache(cacheKind(kind), JB_CACHE_VERSION)
  return r ? { payload: r.payload as JavbusTabResult, updatedAt: r.updatedAt } : null
}

function writeCache(kind: string, payload: JavbusTabResult): void {
  writeBrowseCache(cacheKind(kind), JB_CACHE_VERSION, payload)
}

/** 首屏/刷新只抓 1 页（30 部）立即返回展示，避免后续页超时/镜像切换把骨架屏拖到 30s+。
 *  其余页由前端触底发 `more:true` 逐页续抓，直到站点无新片或达 MAX_SITE_PAGES。 */
const INITIAL_PAGES = 1

/** 会话状态：按 tab 记住已抓页数与去重集合，续页时只请求下一页，不重头抓。 */
interface JavbusSession {
  cards: JavbusCard[]
  seen: Set<string>
  /** 已成功抓取的站点页数 */
  pages: number
  /** 站点是否还有下一页（连续失败过多/连续零新增/达上限时置 false） */
  hasMore: boolean
  fetchedAt: number
  /** 连续抓取失败次数（超时/限流/镜像抖动——滚动时封面代理并发抢带宽很常见，
   *  【2026-11-29】此前失败 1 次就永久关 hasMore，用户滚到 5 页就「已全部加载」；
   *  现在容忍连续 2 次失败，第 3 次才关，成功即清零。失败页不推进 pages，下次重试同页 */
  consecFail: number
  /** 连续零新增次数（整页内容都已在 seen 里）：真末页信号，但站点内容漂移也可能
   *  偶发重叠一页 —— 连续 2 次才关；每次有新增即清零 */
  consecDup: number
}

const sessions = new Map<string, JavbusSession>()

function sessionFromPayload(p: JavbusTabResult | null | undefined): JavbusSession {
  const base = baseUrl()
  // 老缓存的 cover 写死 javsee.bond，这里就地改到当前最快域名：不增缓存版本、不重抓列表
  const cards = (Array.isArray(p?.cards) ? [...p!.cards] : []).map(c => ({
    ...c,
    cover: rebaseJavbusUrl(c.cover, base),
    baseUrl: base,
  }))
  return {
    cards,
    seen: new Set(cards.map(c => c.vid)),
    pages: Number(p?.pages) || 0,
    // 旧缓存没有 hasMore 字段（当时写死 3 页）→ 视为还有，允许继续往下翻
    hasMore: p?.hasMore !== false,
    fetchedAt: Number(p?.fetchedAt) || 0,
    consecFail: 0,
    consecDup: 0,
  }
}

function toResult(def: JavbusTabDef, s: JavbusSession, fromLocal: boolean): JavbusTabResult {
  // 预热在启动 6s 后才出结果：预热前抓的卡片仍指向 javsee.bond，
  // 每次出结果都把整个会话的封面/域名对齐到当前最快镜像。
  const base = baseUrl()
  s.cards = s.cards.map(c => c.baseUrl === base ? c
    : { ...c, cover: rebaseJavbusUrl(c.cover, base), baseUrl: base })
  return {
    tab: def.key, label: def.label, path: def.path,
    pages: s.pages, cards: s.cards,
    fromLocal, fetchedAt: s.fetchedAt || Date.now(),
    hasMore: s.hasMore && s.pages < MAX_SITE_PAGES,
    baseUrl: baseUrl(),
  }
}

/** 抓一页并入会话；返回是否有新片。
 *  【失败容忍】瞬时失败（超时/限流/镜像抖动——滚动时封面代理并发抢带宽很常见）
 *  不再一次就永久关 hasMore：连续 3 次失败才关，失败页不推进 pages 下次重试同页。
 *  零新增（整页内容都见过）是更可靠的末页信号，但内容漂移偶发重叠一页也存在，
 *  连续 2 次零新增才关。任一成功即清零计数。 */
async function loadOnePage(def: JavbusTabDef, s: JavbusSession, t0: number): Promise<boolean> {
  const page = s.pages + 1
  // 每页都取当前最快域名：预热完成前后可能不同，且网关 failover 也会按域名族处理
  const url = `${baseUrl()}${def.pagePath(page)}`
  const html = await fetchPage(url)
  if (!html) {
    s.consecFail++
    s.hasMore = s.consecFail < 3
    logService.warn('JavbusBrowse', `分类=${def.label} 第 ${page} 页抓取失败（连续第 ${s.consecFail} 次）` +
      `${s.hasMore ? `，保留续页资格，已保留 ${s.cards.length} 部` : `，停止续页（已保留 ${s.cards.length} 部）`}`)
    return false
  }
  const batch = parseJavbusList(html)
  let fresh = 0
  for (const c of batch) {
    if (s.seen.has(c.vid)) continue
    s.seen.add(c.vid); s.cards.push(c); fresh++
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
  logService.info('JavbusBrowse',
    `分类=${def.label} 页=${page} 解析=${batch.length} 新增=${fresh} 累计=${s.cards.length} ` +
    `耗时=${Date.now() - t0}ms hasMore=${s.hasMore}`)
  return fresh > 0
}

/** 在途去重：同 tab 并发请求合并为一个 Promise（防连滚/连点击穿缓存） */
const inflight = new Map<string, Promise<JavbusTabResult>>()

/**
 * 固定分类列表：首屏只抓 1 页快速出数据 → 前端触底传 more:true 逐页续抓（真正无限滚动）。
 * 24h 本地优先、force 重抓、按 vid 去重；任一页失败保留已抓数据并关闭 hasMore。
 */
export function fetchJavbusTab(
  tab: string, opts: { force?: boolean; more?: boolean } = {},
): Promise<JavbusTabResult> {
  const def = JAVBUS_TABS.find(t => t.key === tab) || JAVBUS_TABS[0]
  const key = def.key
  const existing = inflight.get(key)
  if (existing) return existing

  const task = (async (): Promise<JavbusTabResult> => {
    const t0 = Date.now()
    let session = sessions.get(key)
    let stale: JavbusTabResult | null = null
    let staleTail: JavbusCard[] = []
    let fetchedNow = false

    if (!session || opts.force) {
      // 刷新重抓首页，但旧缓存只留作失败降级 + 尾部保留，绝不整体恢复成命中。
      try { stale = readCache(key)?.payload || null } catch { /* ignore */ }
      if (opts.force) {
        // 【2026-11-26】此前 force 把 3 页 90 部缓存直接覆盖成 1 页 30 部，
        // 用户表现为「刷新一次缓存就没了，每次都重新请求」。现在首页重抓，
        // 旧缓存第 2 页起的卡片按 vid 去重后作为尾部接回，页数上限也保留。
        staleTail = Array.isArray(stale?.cards) ? stale!.cards : []
        session = { cards: [], seen: new Set(), pages: 0, hasMore: true, fetchedAt: 0, consecFail: 0, consecDup: 0 }
      } else {
        // 首次加载：24h 缓存命中则恢复会话，零网络秒开，续页仍从 pages+1 开始
        const cached = readCache(key)
        session = cached ? sessionFromPayload(cached.payload)
          : { cards: [], seen: new Set(), pages: 0, hasMore: true, fetchedAt: 0, consecFail: 0, consecDup: 0 }
      }
      sessions.set(key, session)

      if (!session.cards.length) {
        for (let i = 0; i < INITIAL_PAGES && session.hasMore; i++) {
          await loadOnePage(def, session, t0)
          fetchedNow = true
        }
        if (staleTail.length && session.cards.length) {
          const base = baseUrl()
          for (const c of staleTail) {
            if (session.seen.has(c.vid)) continue
            session.seen.add(c.vid)
            session.cards.push({ ...c, cover: rebaseJavbusUrl(c.cover, base), baseUrl: base })
          }
          session.pages = Math.max(session.pages, Number(stale?.pages) || 0)
        }
      }
    } else if (opts.more && session.hasMore && session.pages < MAX_SITE_PAGES) {
      await loadOnePage(def, session, t0)
      fetchedNow = true
    }

    if (!session.cards.length) {
      const fallback = stale || readCache(key)?.payload || null
      logService.warn('JavbusBrowse', `分类=${def.label} 无数据，降级${fallback ? '缓存' : '空列表'}`)
      const base = baseUrl()
      if (fallback) return {
        ...fallback,
        cards: (fallback.cards || []).map(c => ({ ...c, cover: rebaseJavbusUrl(c.cover, base), baseUrl: base })),
        fromLocal: true, hasMore: fallback.hasMore !== false, baseUrl: base,
      }
      return { tab: def.key, label: def.label, path: def.path, pages: 0, cards: [], fromLocal: false, fetchedAt: 0, hasMore: false, baseUrl: base }
    }

    if (fetchedNow) writeCache(key, toResult(def, session, true))
    logService.info('JavbusBrowse',
      `分类=${def.label} ${opts.more ? '续页' : '首屏'} 完成 共=${session.cards.length} ` +
      `页=${session.pages} 总耗时=${Date.now() - t0}ms hasMore=${session.hasMore}`)
    return toResult(def, session, !fetchedNow)
  })().finally(() => inflight.delete(key))

  inflight.set(key, task)
  return task
}

/* ==================== JavBus 影片详情（2026-11-25） ====================
 * 真源：https://www.javsee.bond/LUCY-033 实抓页面（Cookie dv=1 过年龄验证）。
 * 结构与 JavLibrary 完全不同，绝不能落 JavLibrary 通用解析器：
 *   .container > h3                             标题（番号前缀 + 片名）
 *   .row.movie .col-md-9.screencap a.bigImage   封面大图（img[src] 兜底）
 *   .row.movie .col-md-3.info p                  每行一个字段，span.header = 字段名：
 *       識別碼 / 發行日期 / 長度 / 導演 / 製作商 / 發行商 / 類別 / 演員
 *   .info span.genre label a                    类别标签（演员那组 span.genre 无 label，天然排除）
 *   .info .star-name a                          演员（名字 + /star/xxx 主页）
 *   #sample-waterfall a.sample-box              预览图：img[src]=站内缩略图，@href=DMM 大图
 * 站点没有评分/评论/想要人数，这些字段一律留 0/空；列表已知字段由 seed 兜底。
 */

/** 从 info 区块按「字段名」认领值；字段缺失时整行不渲染，用正则逐个匹配（繁/简/英兼容）。 */
function infoField($: cheerio.CheerioAPI, re: RegExp): string {
  let out = ''
  $('.row.movie .col-md-3.info p').each((_i, el) => {
    if (out) return
    const p = $(el)
    const header = p.find('> span.header').first().text().trim()
      || (p.hasClass('header') ? p.text().trim() : '')
    if (!header || !re.test(header)) return
    const copy = p.clone()
    copy.find('span.header, button, input').remove()
    out = copy.text().replace(/\s+/g, ' ').trim()
  })
  return out
}

/** 纯函数解析：给同一份 HTML 能稳定复现，便于探针验证；不依赖 electron / 网络。 */
export function parseJavbusDetail(html: string, pageUrl: string, seed?: JavdbSeed, base?: string): VideoDetail {
  const $ = cheerio.load(html)
  // 详情页里相对路径必须拼「实际请求的那个镜像」，不能用写死的 javsee.bond
  let detailBase = base || ''
  if (!detailBase) {
    try { detailBase = new URL(pageUrl).origin } catch { detailBase = baseUrl() }
  }
  const code = infoField($, /識別碼|识别码|^id$|code/i)
    || (seed?.vid || '').trim()
    || (String(pageUrl).split('/').filter(Boolean).pop() || '')

  const heading = $('.container h3').first().text().replace(/\s+/g, ' ').trim()
  const title = (code && heading.startsWith(code) ? heading.slice(code.length) : heading).trim()
    || seed?.title || code

  const coverSmall = absUrl(String($('.row.movie .screencap img').first().attr('src') || ''), detailBase)
  const coverBig = absUrl(String($('.row.movie .screencap a.bigImage').attr('href') || ''), detailBase)
  const coverUrl = coverBig || coverSmall || seed?.cover || ''
  const coverFallbackUrl = coverSmall && coverSmall !== coverUrl ? coverSmall : ''

  const durationRaw = infoField($, /長度|长度|length|runtime/i)
  const duration = Number((durationRaw.match(/\d+/) || [])[0] || 0) || 0

  const genres = $('.row.movie .col-md-3.info span.genre label a')
    .map((_i, a) => $(a).text().replace(/\s+/g, ' ').trim()).get().filter(Boolean)

  const cast: VideoDetailCast[] = []
  const seenCast = new Set<string>()
  $('.row.movie .col-md-3.info .star-name a').each((_i, a) => {
    const name = $(a).text().replace(/\s+/g, ' ').trim()
    if (!name || seenCast.has(name)) return
    seenCast.add(name)
    // starId 刻意留空：JavBus 的 /star/xxx 与 JavLibrary 的 vl_star.php?s=xxx 不同体系，
    // 填进去会被 discovery-service 的本地演员头像匹配误认成 JavLibrary ID。
    cast.push({ name, starId: '', starUrl: absUrl(String($(a).attr('href') || ''), detailBase) })
  })

  const thumbs: VideoDetailThumb[] = []
  $('#sample-waterfall a.sample-box').each((_i, a) => {
    const full = absUrl(String($(a).attr('href') || ''), detailBase)
    const thumb = absUrl(String($(a).find('img').first().attr('src') || ''), detailBase)
    if (full || thumb) thumbs.push({ thumb, full })
  })

  return {
    videoId: code,
    vid: code,
    title,
    coverUrl,
    coverFallbackUrl,
    releaseDate: infoField($, /發行日期|发行日期|released?\s*date/i) || seed?.date || '',
    duration,
    director: infoField($, /導演|导演|director/i),
    maker: infoField($, /製作商|制作商|maker|studio/i),
    label: infoField($, /發行商|发行商|publisher|label/i),
    rating: 0,
    genres,
    cast,
    thumbs,
    links: [],
    comments: [],
    wanted: 0,
    watched: 0,
    owned: 0,
    sourceUrl: pageUrl,
  }
}

/** 抓 JavBus 详情页并解析；Referer 用目标自身 origin，Cookie dv=1 过年龄验证。 */
export async function fetchJavbusVideoDetail(url: string, seed?: JavdbSeed): Promise<VideoDetail> {
  let origin = baseUrl()
  try { origin = new URL(url).origin } catch { /* 用当前最快镜像 */ }
  const r = await HttpClient.get(url, {
    timeout: FETCH_TIMEOUT_SEC, retries: 1, retryDelay: 600, quiet: true,
    budgetMs: 30_000,   // 【⑭】同 fetchPage：封顶 failover×retry 的最坏等待
    headers: {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8',
      Referer: `${origin}/`,
      Cookie: 'dv=1; over18=18',
    },
  })
  const html = String(r?.data || '')
  if (!html || /Age Verification/i.test(html.slice(0, 4000))) {
    throw new Error('JavBus 详情返回年龄验证页或空内容')
  }
  return parseJavbusDetail(html, url, seed, origin)
}
