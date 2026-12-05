// 「发现」影片详情页解析器（纯函数，不依赖 electron，便于单独验证）
// 页面来源：JavLibrary /cn/<videoid>.html（样例见仓库根目录 info.html）
//
// 解析目标（对照 info.html 的实际结构，不用猜）：
//   #video_title h3.post-title a        → 标题（带番号前缀）
//   #video_id td.text                   → 识别码
//   #video_date td.text                 → 发行日期
//   #video_length span.text             → 时长（分钟）
//   #video_director td.text             → 导演（"----" 视为空）
//   #video_maker .maker a               → 制作商
//   #video_label .label a               → 发行商
//   #video_review span.score            → 评分 "(9.00)"
//   #video_genres span.genre a          → 类别
//   #video_cast span.cast span.star a   → 演员（href 带 vl_star.php?s=）
//   #video_jacket #video_jacket_img     → 封面（onerror 里是镜像兜底）
//   .previewthumbs a[href] / a img[src] → 预览图（大图 / 缩略图）
//   #video_favorite_edit                → 想要 / 看过 / 拥有 人数
//   #video_reviews table.review         → 用户评论（带评分）
//   #video_comments table.comment       → 用户文章（下载链接的主要来源）
//
// 下载链接：JavLibrary 评论区几乎都走 redirect.php?url=<encoded> 包装，
// 必须解出 query 里的 url 才是真实地址（否则点开只是站内跳转页）。
import * as cheerio from 'cheerio'
import { toAbsoluteUrl, parseThumbFallback } from './discovery-parser'

/** 预览图：thumb=列表缩略图，full=点击后的大图 */
export interface VideoDetailThumb {
  thumb: string
  full: string
}

/** 演员条目 */
export interface VideoDetailCast {
  name: string
  /** JavLibrary 星级 ID（vl_star.php?s=xxxx） */
  starId: string
  /** 演员详情页地址 */
  starUrl: string
  /** 本地头像绝对路径（由 discovery-service 回填） */
  localAvatarPath?: string
  /** 本地库演员 ID（不在库中为 0） */
  actorId?: number
  /** 是否已存在于本地演员库 */
  inLibrary?: boolean
  /**
   * 是否有本地头像文件。
   * 【与 inLibrary 不是一回事】actor_info 里查不到人、但 Actresses 目录下有历史缓存头像时，
   * inLibrary=false 而 hasLocalImage=true —— UI 要给第三种形态，否则会出现
   * 「头像显示得出来，标记却说本地没有」的自相矛盾。
   */
  hasLocalImage?: boolean
  /** 本地库中实际记录的名字（仅当与站点写法不一致时回填，用于提示） */
  localAlias?: string
}

/** 从评论区抽出的可用链接 */
export interface VideoDetailLink {
  /** 真实地址（redirect.php 已解包，magnet 保留原样） */
  url: string
  /** 页面上原始的 href（排障用） */
  rawUrl: string
  /** 链接标题（取锚文本，过长截断） */
  title: string
  /** 域名（去掉 www.） */
  host: string
  /** download=网盘/下载页 / preview=在线预览视频 / magnet=磁力链 */
  kind: 'download' | 'preview' | 'magnet'
  /** 出自哪条评论（作者名） */
  from?: string
  /** 评论时间 */
  date?: string
}

/**
 * 评论正文片段
 * 【为什么需要】评论正文是 bbcode：`[url=https://…]點擊進入下載[/url]`。
 * 此前整段 stripBbcode 后只剩纯文字「點擊進入下載」，链接信息全丢 ——
 * 现在把正文拆成 text / link 片段，UI 按片段渲染，链接才是可点的。
 */
export interface VideoDetailCommentSegment {
  /** text=普通文字；link=可点击链接 */
  type: 'text' | 'link'
  /** 显示文字（link 时为锚文本，站内包装链接已解包但文字保留原样） */
  text: string
  /** link 片段的真实地址（redirect.php 已解包） */
  url?: string
}

/** 用户评论 */
export interface VideoDetailComment {
  id: string
  user: string
  /** 评分 0~10（0=未评分） */
  rating: number
  /** 纯文本（旧字段，检索/兼容用；UI 渲染请用 segments） */
  text: string
  /** 正文片段（含可点击链接） */
  segments: VideoDetailCommentSegment[]
  date: string
  scoreUp: number
  scoreDown: number
}

/** 详情页解析结果 */
export interface VideoDetail {
  /** 站内影片 ID（详情页文件名） */
  videoId: string
  /** 番号 */
  vid: string
  /** 标题（已剥离开头的番号） */
  title: string
  /** 封面主图 */
  coverUrl: string
  /** 封面兜底图（img@onerror 的镜像 / link[rel=image_src]） */
  coverFallbackUrl: string
  /** 发行日期 YYYY-MM-DD */
  releaseDate: string
  /** 时长（分钟，0=未知） */
  duration: number
  director: string
  /** 制作商 */
  maker: string
  /** 发行商 */
  label: string
  /** 评分 0~10 */
  rating: number
  genres: string[]
  cast: VideoDetailCast[]
  /** 预览图（样本截图） */
  thumbs: VideoDetailThumb[]
  /** 下载 / 预览链接 */
  links: VideoDetailLink[]
  comments: VideoDetailComment[]
  /** 想要 / 看过 / 拥有 人数 */
  wanted: number
  watched: number
  owned: number
  /** 详情页地址 */
  sourceUrl: string
  // ↓ 由 discovery-service 回填（本地库命中情况）
  /** 本地库中是否已存在该番号 */
  inLibrary?: boolean
  /** 命中本地库时的 DataID */
  dataId?: number
  /** 本地封面路径（已入库且本地有图时回填） */
  localCoverPath?: string
  /** 是否已加入意向收藏（discovery-service 回填；与 inLibrary 互不蕴含，UI 分开标） */
  wished?: boolean
  /** 是否已标记不感兴趣（discovery-service 回填；与收藏互不排斥，UI 分开标） */
  disliked?: boolean
}

/** 明显是广告 / 追踪的域名，直接丢掉 */
const AD_HOST_RE = /(juicyads|exoclick|sng\.link|adservice|doubleclick|googlesyndication|popads|tracker|clickadu|eroadvertising)/i
/** 视频直链后缀 / DMM 预览视频路径 */
const VIDEO_RE = /\.(mp4|m3u8|webm|mov|ts)(\?|#|$)/i
const DMM_PV_RE = /\/pv\//i

/** 取域名（去掉 www.） */
export function hostOf(url: string): string {
  try {
    const h = new URL(url).hostname || ''
    return h.replace(/^www\./i, '')
  } catch {
    const m = /^(?:https?:\/\/)?([^\/:?#]+)/i.exec(url || '')
    return (m ? m[1] : '').replace(/^www\./i, '')
  }
}

/**
 * 解开 JavLibrary 的 redirect.php?url=<encoded>
 * 页面上的 href 形如：
 *   redirect.php?url=https%3A%2F%2Fwindfiles.com%2Fshare%2Fxxx&ver=1791108000
 * 只有解出 url 参数才是真实下载地址。
 */
export function unwrapRedirect(href: string): string {
  const s = (href || '').trim()
  if (!s) return ''
  const q = s.indexOf('?')
  if (q < 0) return s
  const query = s.slice(q + 1)
  for (const part of query.split('&')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim().toLowerCase() !== 'url') continue
    let raw = part.slice(eq + 1)
    try { raw = decodeURIComponent(raw) } catch { /* 已解码就保持原样 */ }
    // 存在套两层 redirect 的情况（页面里确实出现过），递归解一层
    return /redirect\.php\?/i.test(raw) ? unwrapRedirect(raw) : raw
  }
  return ''
}

/** 压缩空白：评论里的换行/全角空格统一成一个空格 */
function squeeze(s: string): string {
  return (s || '').replace(/[\r\n\t]+/g, ' ').replace(/[\u3000\s]+/g, ' ').trim()
}

/** 去掉 bbcode 残留（[url=xxx] / [color=#xxx] / [b] …） */
function stripBbcode(s: string): string {
  return (s || '')
    .replace(/\[\/?(?:url|b|i|u|color|quote|size|img)[^\]]*\]/gi, ' ')
    .replace(/\[\/[a-z]+\]/gi, ' ')
}

/** 标题过长时按字符截断（中文为主，按字符数更合适） */
function clip(s: string, max = 64): string {
  const t = squeeze(s)
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

/** 从一段文本里扫裸 URL（评论里常直接贴 mp4 / 网盘地址） */
export function extractBareUrls(text: string): string[] {
  const out: string[] = []
  if (!text) return out
  // 注意排除 [ 与 ]：评论正文是 bbcode，裸 URL 后面常紧跟 [/url]，不排除会把标签吞进来
  const re = /https?:\/\/[^\s\u3000<>"'）)】\[\]]+/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    // 去掉结尾常见的中文标点残留
    let u = m[0].replace(/[.,;:，。；：、]+$/, '')
    if (u) out.push(u)
  }
  return out
}

/** 解一层地址：redirect.php 包装 → 真实地址；非包装原样返回 */
function resolveUrl(href: string): string {
  const s = (href || '').trim()
  if (!s) return ''
  return /redirect\.php\?/i.test(s) ? (unwrapRedirect(s) || s) : s
}

/** 文本规范化：保留换行（评论是多行的），压掉多余空格与全角空格 */
function normalizeText(s: string): string {
  return (s || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\u3000]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
}

/** 合并相邻的同类型片段（解析过程会把一段话切成很多小块） */
function mergeSegments(list: VideoDetailCommentSegment[]): VideoDetailCommentSegment[] {
  const out: VideoDetailCommentSegment[] = []
  for (const s of list) {
    if (!s || !s.text) continue
    const prev = out[out.length - 1]
    if (prev && prev.type === 'text' && s.type === 'text') {
      prev.text += s.text
      continue
    }
    out.push({ ...s })
  }
  return out
}

/** 追加文本片段（其中的裸 URL 会被切成 link 片段） */
function pushTextSegments(out: VideoDetailCommentSegment[], raw: string): void {
  const t = stripBbcode(raw || '')
  // 注意排除 [ 与 ]：评论正文是 bbcode，裸 URL 后面常紧跟 [/url]，不排除会把标签吞进来
  const re = /https?:\/\/[^\s\u3000<>"'）)】\[\]]+/gi
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(t)) !== null) {
    let u = m[0].replace(/[.,;:，。；：、]+$/, '')
    if (!u) continue
    if (m.index > last) {
      const txt = normalizeText(t.slice(last, m.index))
      if (txt) out.push({ type: 'text', text: txt })
    }
    out.push({ type: 'link', text: u, url: resolveUrl(u) })
    last = m.index + u.length
  }
  if (last < t.length) {
    const txt = normalizeText(t.slice(last))
    if (txt) out.push({ type: 'text', text: txt })
  }
}

/** bbcode 里的 [url] 标签：`[url=地址]文字[/url]` / `[url]地址[/url]` */
const BB_URL_RE = /\[url(?:\s*=\s*([^\]]*))?\]([\s\S]*?)\[\/url\]/gi

/**
 * 从 bbcode 正文生成片段
 * 评论区正文是原始 bbcode（textarea 里的内容），链接以 [url=…]文字[/url] 形式存在，
 * 必须在这里解出来 —— 否则「點擊進入下載」就只剩文字，点不动。
 */
export function segmentsFromBbcode(raw: string): VideoDetailCommentSegment[] {
  const out: VideoDetailCommentSegment[] = []
  const s = raw || ''
  let last = 0
  let m: RegExpExecArray | null
  BB_URL_RE.lastIndex = 0
  while ((m = BB_URL_RE.exec(s)) !== null) {
    if (m.index > last) pushTextSegments(out, s.slice(last, m.index))
    const href = (m[1] || '').trim().replace(/^["']+|["']+$/g, '')
    const label = squeeze(stripBbcode(m[2] || ''))
    const url = resolveUrl(href || label)
    if (url && /^(https?:|magnet:)/i.test(url)) {
      out.push({ type: 'link', text: label || url, url })
    } else {
      pushTextSegments(out, m[2] || '')
    }
    last = m.index + m[0].length
  }
  if (last < s.length) pushTextSegments(out, s.slice(last))
  return mergeSegments(out)
}

/** 从评论正文的 DOM 生成片段（页面已把 bbcode 渲染成 <a> 时用这条路径） */
export function segmentsFromHtml($: any, scope: any): VideoDetailCommentSegment[] {
  const out: VideoDetailCommentSegment[] = []
  const walk = (el: any): void => {
    el.contents().each((_: unknown, node: any) => {
      if (!node) return
      if (node.type === 'text') {
        pushTextSegments(out, String(node.data || ''))
        return
      }
      if (node.type !== 'tag') return
      const name = String(node.name || '').toLowerCase()
      const n = $(node)
      if (name === 'br') {
        out.push({ type: 'text', text: '\n' })
        return
      }
      if (name === 'a') {
        const href = (n.attr('href') || '').trim()
        const url = resolveUrl(href)
        const label = squeeze(n.text())
        if (url && /^(https?:|magnet:)/i.test(url)) {
          out.push({ type: 'link', text: label || url, url })
        } else {
          pushTextSegments(out, label)
        }
        return
      }
      // textarea 里是未渲染的 bbcode 原文，避免和渲染结果重复
      if (name === 'textarea') return
      walk(n)
    })
  }
  walk(scope)
  return mergeSegments(out)
}

/**
 * 取评论正文（含片段）
 * 优先级：① textarea 里的 bbcode（有 [url] 就用它，链接最全）
 *        ② td.t 里的渲染结果（有 <a> 时走 DOM 路径）
 *        ③ 纯文本兜底
 */
function commentBody($: any, scope: any): { text: string; segments: VideoDetailCommentSegment[] } {
  const ta = scope.find('td.t textarea').first()
  const raw = ta.length ? ta.text() || '' : ''
  const td = scope.find('td.t').first()
  let segments: VideoDetailCommentSegment[]
  if (raw && /\[url[\s=\]]/i.test(raw)) segments = segmentsFromBbcode(raw)
  else if (td.find('a[href]').length) segments = segmentsFromHtml($, td)
  else segments = segmentsFromBbcode(raw || td.text() || '')
  return { text: squeeze(segments.map(s => s.text).join('')), segments }
}

/**
 * 从一条评论里抽链接
 * @param scopeHost 站点自身域名（站内链接不算下载）
 */
function collectLinks(
  $: any,
  scope: any,
  scopeHost: string,
): VideoDetailLink[] {
  const out: VideoDetailLink[] = []
  const seen = new Set<string>()
  const push = (raw: string, url: string, title: string, from?: string, date?: string): void => {
    const u = (url || '').trim()
    if (!u) return
    const isMagnet = /^magnet:/i.test(u)
    if (!isMagnet && !/^https?:\/\//i.test(u)) return
    const host = isMagnet ? 'magnet' : hostOf(u)
    if (!isMagnet) {
      if (!host) return
      if (AD_HOST_RE.test(host)) return
      // 站内链接（指向其它影片/用户页）不是下载资源
      if (scopeHost && host.toLowerCase() === scopeHost.toLowerCase()) return
    }
    const key = u.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    let kind: VideoDetailLink['kind'] = 'download'
    if (isMagnet) kind = 'magnet'
    else if (VIDEO_RE.test(u) || (DMM_PV_RE.test(u) && /\.mp4/i.test(u))) kind = 'preview'
    out.push({
      url: u,
      rawUrl: raw || u,
      title: title ? clip(title) : (isMagnet ? '磁力链接' : host),
      host,
      kind,
      from,
      date,
    })
  }

  // ① 锚文本链接（redirect.php 包装的在这里）
  scope.find('a[href]').each((_: unknown, a: unknown) => {
    const el = $(a)
    const href = (el.attr('href') || '').trim()
    if (!href || /^#|^javascript:/i.test(href)) return
    const rawTitle = stripBbcode(squeeze(el.text()))
    const url = /redirect\.php\?/i.test(href) ? unwrapRedirect(href) : href
    push(href, url, rawTitle)
  })

  // ② bbcode 链接：[url=地址]文字[/url] / [url]地址[/url]
  //    【关键】绝大多数下载链接都是 `[url=redirect.php?url=<encoded>]點擊進入下載[/url]`：
  //    地址被百分号编码过（https%3A%2F%2F…），裸 URL 正则扫不到，必须单独解这一层。
  const rawText = scope.find('textarea').first().text() || ''
  BB_URL_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = BB_URL_RE.exec(rawText)) !== null) {
    const href = (m[1] || '').trim().replace(/^["']+|["']+$/g, '')
    const label = squeeze(stripBbcode(m[2] || ''))
    const cand = resolveUrl(href || label)
    if (!cand) continue
    push(m[0], cand, href ? label : '')
  }

  // ③ 裸 URL（正文里直接贴的，扫原始文本，避免标签被 stripBbcode 抹掉）
  const body = rawText || squeeze(scope.text() || '')
  for (const u of extractBareUrls(body)) push(u, u, '')
  return out
}

/** 解析评分：#video_review span.score 形如 "(9.00)" */
function parseRating(text: string): number {
  const m = /([\d.]+)/.exec(text || '')
  if (!m) return 0
  const n = parseFloat(m[1])
  return Number.isFinite(n) ? n : 0
}

/** 解析人数：#subscribed a → "996" */
function parseCount(text: string): number {
  const m = /(\d+)/.exec((text || '').replace(/,/g, ''))
  return m ? Number(m[1]) : 0
}

/** 去掉标题开头的番号前缀（"IPZZ-916 高貴な…" → "高貴な…"） */
function stripVidPrefix(title: string, vid: string): string {
  const t = squeeze(title)
  if (!t || !vid) return t
  const esc = vid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^\\s*${esc}\\s*[\\s\u3000]*`, 'i')
  return t.replace(re, '').trim() || t
}

/**
 * 解析影片详情页
 * @param html       页面 HTML
 * @param baseUrl    站点根地址（用于补全相对地址）
 * @param sourceUrl  详情页地址（同时用于取出 videoId）
 */
export function parseVideoDetailHtml(
  html: string,
  baseUrl: string,
  sourceUrl = '',
): VideoDetail {
  const $ = cheerio.load(html || '')
  const base = `${(baseUrl || '').replace(/\/+$/, '')}/cn/`

  // ---- videoId：优先从页面脚本里取（最可靠），否则从 URL 文件名推 ----
  let videoId = ''
  const m = /var\s+\$videoid\s*=\s*["']([^"']+)["']/i.exec(html || '')
  if (m) videoId = m[1].trim()
  if (!videoId) {
    const fm = /\/([a-z0-9]+)\.html/i.exec(sourceUrl || '')
    if (fm) videoId = fm[1]
  }

  const vid = squeeze($('#video_id td.text').first().text())
  const rawTitle = squeeze(
    $('#video_title h3.post-title').first().text() || $('#video_title h3').first().text(),
  )

  // ---- 封面：主图 → onerror 镜像 → link[rel=image_src] ----
  const jacketImg = $('#video_jacket_img').first()
  let coverUrl = toAbsoluteUrl(jacketImg.attr('src') || '', base)
  let coverFallbackUrl = parseThumbFallback(jacketImg.attr('onerror') || '')
  if (!coverUrl) {
    const alt = ($('link[rel="image_src"]').attr('href') || '').trim()
    if (alt) {
      coverUrl = toAbsoluteUrl(alt, base)
      coverFallbackUrl = ''
    }
  }

  // ---- 元信息 ----
  const releaseDate = squeeze($('#video_date td.text').first().text())
  const lenText = $('#video_length span.text').first().text() || $('#video_length td.text').first().text()
  const lenMatch = /(\d+)/.exec(lenText || '')
  const duration = lenMatch ? Number(lenMatch[1]) : 0

  const directorRaw = squeeze($('#video_director td.text').first().text())
  const director = /^-+$/.test(directorRaw) ? '' : directorRaw
  const maker = squeeze($('#video_maker .maker a').first().text() || $('#video_maker td.text').first().text())
  const label = squeeze($('#video_label .label a').first().text() || $('#video_label td.text').first().text())
  const rating = parseRating($('#video_review span.score').first().text())

  // ---- 类别 ----
  const genres: string[] = []
  $('#video_genres .genre a, #video_genres td.text a').each((_, a) => {
    const t = squeeze($(a).text())
    if (t && !genres.includes(t)) genres.push(t)
  })

  // ---- 演员 ----
  const cast: VideoDetailCast[] = []
  $('#video_cast span.cast, #video_cast td.text span').each((_, el) => {
    const scope = $(el)
    const a = scope.find('span.star a').first()
    const name = squeeze(a.text() || scope.find('a').first().text())
    if (!name || cast.some(c => c.name === name)) return
    const href = (a.attr('href') || scope.find('a[href*="vl_star.php"]').first().attr('href') || '').trim()
    const sm = /[?&]s=([^&]+)/.exec(href)
    cast.push({
      name,
      starId: sm ? sm[1] : '',
      starUrl: toAbsoluteUrl(href, base),
    })
  })

  // ---- 预览图：a[href]=大图，a img[src]=缩略图 ----
  const thumbs: VideoDetailThumb[] = []
  $('.previewthumbs a[href]').each((_, a) => {
    const el = $(a)
    const full = toAbsoluteUrl(el.attr('href') || '', base)
    const thumb = toAbsoluteUrl(el.find('img').first().attr('src') || '', base)
    if (!full && !thumb) return
    thumbs.push({ thumb: thumb || full, full: full || thumb })
  })

  // ---- 想要 / 看过 / 拥有 ----
  const wanted = parseCount($('#video_favorite_edit #subscribed a').first().text())
  const watched = parseCount($('#video_favorite_edit #watched a').first().text())
  const owned = parseCount($('#video_favorite_edit #owned a').first().text())

  // ---- 下载 / 预览链接：评论区（文章）为主，评论（评分）为辅 ----
  const scopeHost = hostOf(baseUrl || sourceUrl || '')
  const links: VideoDetailLink[] = []
  const linkSeen = new Set<string>()
  const merge = (arr: VideoDetailLink[]): void => {
    for (const l of arr) {
      const key = l.url.toLowerCase()
      if (linkSeen.has(key)) continue
      linkSeen.add(key)
      links.push(l)
    }
  }
  // 用户文章（#video_comments）里几乎集中了所有网盘地址
  $('#video_comments table.comment').each((_, el) => {
    const c = $(el)
    const from = squeeze(c.find('.userid a').first().text())
    const date = squeeze(c.find('td.date').first().text())
    merge(collectLinks($, c.find('td.t').first(), scopeHost).map(l => ({ ...l, from, date })))
  })
  // 评分评论（#video_reviews）偶尔也贴直链
  $('#video_reviews table.review').each((_, el) => {
    const c = $(el)
    const from = squeeze(c.find('.userid a').first().text())
    const date = squeeze(c.find('td.date').first().text())
    merge(collectLinks($, c.find('td.t').first(), scopeHost).map(l => ({ ...l, from, date })))
  })

  // ---- 用户评论（评分评论在前，文章里带评分的不重复收录） ----
  const comments: VideoDetailComment[] = []
  $('#video_reviews table.review').each((_, el) => {
    const c = $(el)
    const id = (c.attr('id') || '').replace(/^review_/i, '')
    const ratingEl = c.find('div[class*="rating"]').first()
    const rating = Number.parseInt(ratingEl.attr('title') || '', 10) || 0
    const body = commentBody($, c)
    comments.push({
      id,
      user: squeeze(c.find('.userid a').first().text()),
      rating,
      text: body.text,
      segments: body.segments,
      date: squeeze(c.find('td.date').first().text()),
      scoreUp: Number.parseInt(squeeze(c.find('.scoreup').first().text()), 10) || 0,
      scoreDown: Number.parseInt(squeeze(c.find('.scoredown').first().text()), 10) || 0,
    })
  })
  // 文章（无评分）作为补充，最多补 8 条（里面大多是「好看」这类水评，价值低于评分评论）
  $('#video_comments table.comment').each((_, el) => {
    if (comments.length >= 14) return
    const c = $(el)
    const body = commentBody($, c)
    if (!body.text) return
    comments.push({
      id: (c.attr('id') || '').replace(/^comment_/i, ''),
      user: squeeze(c.find('.userid a').first().text()),
      rating: 0,
      text: body.text,
      segments: body.segments,
      date: squeeze(c.find('td.date').first().text()),
      scoreUp: Number.parseInt(squeeze(c.find('.scoreup').first().text()), 10) || 0,
      scoreDown: Number.parseInt(squeeze(c.find('.scoredown').first().text()), 10) || 0,
    })
  })

  return {
    videoId,
    vid,
    title: stripVidPrefix(rawTitle, vid),
    coverUrl,
    coverFallbackUrl,
    releaseDate,
    duration,
    director,
    maker,
    label,
    rating,
    genres,
    cast,
    thumbs,
    links,
    comments,
    wanted,
    watched,
    owned,
    sourceUrl,
  }
}
