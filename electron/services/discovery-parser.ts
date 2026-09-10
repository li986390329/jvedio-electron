// 「发现」栏目页面解析器（纯函数，不依赖 electron，便于单独验证）
// 页面来源：JavLibrary /cn/ 榜单页
//   - 演员排行榜：star_mostfav.php → .starbox .searchitem
//   - 影片榜单 ：vl_bestrated.php / vl_newrelease.php → .videothumblist .video
import * as cheerio from 'cheerio'

/** 演员排行榜条目 */
export interface ActorRankItem {
  /** 名次，1 起 */
  rank: number
  /** JavLibrary 星级 ID（vl_star.php?s=xxxx） */
  starId: string
  /** 演员名（优先取 img@title，避免页面截断） */
  name: string
  /** 头像地址（已补全为绝对 https 地址，仅作远程兜底） */
  avatarUrl: string
  /** 该演员的 JavLibrary 详情页地址 */
  starUrl: string
  /** 排名趋势：up=上升(▲) / down=下降(▼) / flat=持平 */
  trend: 'up' | 'down' | 'flat'
  /** 本地头像绝对路径（由 discovery-service 回填：本地库 ImagePath 或已缓存文件） */
  localAvatarPath?: string
  /** 本地库演员 ID（不在库中为 0） */
  actorId?: number
  /** 是否已存在于本地演员库 */
  inLibrary?: boolean
}

/** 影片榜单条目（高评价 / 新发行通用） */
export interface VideoRankItem {
  /** 名次，1 起（按页内顺序 + 跨页累计） */
  rank: number
  /** 站内影片 ID（div@id 去掉 vid_ 前缀，详情页文件名） */
  videoId: string
  /** 番号，如 IPZZ-901 */
  vid: string
  /** 标题 */
  title: string
  /** 封面地址（远程，仅兜底用） */
  coverUrl: string
  /** 封面加载失败时的备用地址（img@onerror 里的 pixhost 等镜像） */
  coverFallbackUrl: string
  /** 详情页地址 */
  detailUrl: string
  /** 本地库中是否已存在该番号 */
  inLibrary?: boolean
  /** 命中本地库时的 DataID */
  dataId?: number
  /** 本地封面路径（回填：库里已有该片时的本地大图） */
  localCoverPath?: string
}

/** 影片榜单解析结果 */
export interface VideoRankingResult {
  title: string
  /** 当前筛选模式：month=上个月 / all=全部 */
  mode: 'month' | 'all'
  /** 模式显示名（取自页面 select option 文本） */
  modeLabel: string
  /** 可选模式（页面 select 的全部 option） */
  modes: { value: 'month' | 'all'; label: string }[]
  /** 当前页码 */
  page: number
  /** 总页数（解析不到时为 0） */
  pageCount: number
  list: VideoRankItem[]
}

/** 相对 / 协议相对地址 → 绝对地址 */
export function toAbsoluteUrl(src: string, base: string): string {
  const s = (src || '').trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) return s
  if (s.startsWith('//')) return 'https:' + s
  try {
    return new URL(s, base).toString()
  } catch {
    return s.startsWith('/') ? base.replace(/\/+$/, '') + s : s
  }
}

/**
 * 解析趋势：▲(U+25B2) 上升 / ▼(U+25BC) 下降
 * 退化路径：按 span 的 style 颜色判断（绿 #00ff00=升，红 #ff0000=降）
 */
export function parseTrend(h3: any): ActorRankItem['trend'] {
  const span = h3.find('span').first()
  if (span.length) {
    const t = span.text() || ''
    if (t.includes('\u25b2')) return 'up'
    if (t.includes('\u25bc')) return 'down'
    const style = (span.attr('style') || '').toLowerCase().replace(/\s/g, '')
    if (style.includes('#00ff00') || style.includes('00ff00')) return 'up'
    if (style.includes('#ff0000') || style.includes('ff0000')) return 'down'
  }
  const raw = h3.text() || ''
  if (raw.includes('\u25b2')) return 'up'
  if (raw.includes('\u25bc')) return 'down'
  return 'flat'
}

/**
 * 解析 star_mostfav.php（最受欢迎演员排行榜）
 * @param html      页面 HTML
 * @param baseUrl   站点根地址，如 https://www.c99i.com
 * @param sourceUrl 来源页完整地址（仅用于回填，可为空）
 */
export function parseActorRankingHtml(
  html: string,
  baseUrl: string,
  sourceUrl = '',
): { title: string; list: ActorRankItem[] } {
  const $ = cheerio.load(html || '')
  const base = `${(baseUrl || '').replace(/\/+$/, '')}/cn/`
  const title = $('.boxtitle').first().text().trim() || '最受欢迎演员'
  const list: ActorRankItem[] = []

  $('.starbox .searchitem, .searchitem').each((_, el) => {
    const item = $(el)
    const h3 = item.find('h3').first()
    const rankMatch = /#\s*(\d+)/.exec(h3.text() || '')
    const rank = rankMatch ? Number(rankMatch[1]) : list.length + 1

    const a = item.find('a[href]').first()
    const img = item.find('img').first()
    const starId = (item.attr('id') || '').trim()
    const href = (a.attr('href') || '').trim()
    const starUrl = toAbsoluteUrl(href || (starId ? `vl_star.php?s=${starId}` : ''), base)
    // 榜单里长名字会被页面截断（如「五日市芽...」），img 的 title 是全名，优先取
    const name = (img.attr('title') || '').trim() || a.text().replace(/\s+/g, ' ').trim()

    if (!name && !starId) return
    list.push({
      rank,
      starId,
      name: name || starId,
      avatarUrl: toAbsoluteUrl(img.attr('src') || '', base),
      starUrl,
      trend: parseTrend(h3),
    })
  })

  list.sort((x, y) => x.rank - y.rank)
  return { title, list }
}

/**
 * 从 img@onerror 里提取兜底图地址
 * 页面形如：onerror="ThumbError(this, 'https://t2.pixhost.to/thumbs/xxx.jpg');"
 * 主图（pics.dmm.co.jp）在国内常不可达，兜底图反而能出图，因此单独解析出来做二级回退。
 */
export function parseThumbFallback(onerror: string): string {
  const s = (onerror || '').trim()
  if (!s) return ''
  const m = /['"](https?:[^'"]+)['"]/.exec(s)
  return m ? m[1] : ''
}

/**
 * 解析影片榜单页（vl_bestrated.php / vl_newrelease.php）
 *
 * 页面结构：
 *   <div class="videothumblist">
 *     <div class="video" id="vid_javme3qjra">
 *       <a href="./javme3qjra.html" title="IPZZ-901 标题…">
 *         <div class="id">IPZZ-901</div>
 *         <img src="…" onerror="ThumbError(this, '…');">
 *         <div class="title">标题…</div>
 *       </a>
 *       …
 * 模式（上个月/全部）在 table.displaymode 的 select 里；分页在 .page_selector 里。
 */
export function parseVideoRankingHtml(
  html: string,
  baseUrl: string,
  sourceUrl = '',
): VideoRankingResult {
  const $ = cheerio.load(html || '')
  const base = `${(baseUrl || '').replace(/\/+$/, '')}/cn/`
  const title = $('.boxtitle').first().text().trim() || '影片榜单'

  // ---- 模式：1=上个月，2=全部（option[selected] 为当前值）----
  const modes: { value: 'month' | 'all'; label: string }[] = []
  $('table.displaymode select option').each((_, el) => {
    const o = $(el)
    const v = (o.attr('value') || '').trim()
    const label = o.text().trim()
    if (!v || !label) return
    modes.push({ value: v === '2' ? 'all' : 'month', label })
  })
  if (!modes.length) {
    modes.push({ value: 'month', label: '上个月' }, { value: 'all', label: '全部' })
  }
  const sel = $('table.displaymode select option[selected]').first()
  const selVal = (sel.attr('value') || '').trim()
  const mode: 'month' | 'all' = selVal === '2' ? 'all' : 'month'
  const modeLabel = modes.find(m => m.value === mode)?.label || (mode === 'all' ? '全部' : '上个月')

  // ---- 分页 ----
  const curTxt = $('.page_selector span.page.current').first().text().trim()
  let page = Number(curTxt) || 1
  let pageCount = 0
  const lastHref = $('.page_selector a.page.last').first().attr('href') || ''
  const lm = /page=(\d+)/.exec(lastHref)
  if (lm) pageCount = Number(lm[1]) || 0
  if (!pageCount) {
    // 退化：取所有数字页码的最大值
    let max = 0
    $('.page_selector a.page').each((_, el) => {
      const n = Number(($(el).text() || '').trim())
      if (Number.isFinite(n) && n > max) max = n
    })
    pageCount = max
  }
  // 来源 URL 上带了 page 参数时以它为准（页面 current 偶尔缺失）
  const sm = /[?&]page=(\d+)/.exec(sourceUrl || '')
  if (sm) page = Number(sm[1]) || page
  if (pageCount && page > pageCount) page = pageCount

  // ---- 条目 ----
  /** 每页固定 20 条，跨页累计名次 */
  const perPage = 20
  const list: VideoRankItem[] = []
  $('.videothumblist .video').each((_, el) => {
    const item = $(el)
    const videoId = (item.attr('id') || '').replace(/^vid_/i, '').trim()
    const a = item.find('a[href]').first()
    const img = item.find('img').first()
    const vid = item.find('.id').first().text().trim()
    const titleText = item.find('.title').first().text().replace(/\s+/g, ' ').trim()
    // a@title 是「番号 + 完整标题」，页面 .title 可能省略，优先用 .title、为空再拆 a@title
    const aTitle = (a.attr('title') || '').replace(/\s+/g, ' ').trim()
    const full = titleText || (vid && aTitle.startsWith(vid) ? aTitle.slice(vid.length).trim() : aTitle)
    if (!vid && !videoId) return
    list.push({
      rank: (page - 1) * perPage + list.length + 1,
      videoId,
      vid,
      title: full,
      coverUrl: toAbsoluteUrl(img.attr('src') || '', base),
      coverFallbackUrl: parseThumbFallback(img.attr('onerror') || ''),
      detailUrl: toAbsoluteUrl(a.attr('href') || (videoId ? `./${videoId}.html` : ''), base),
    })
  })

  return { title, mode, modeLabel, modes, page, pageCount, list }
}
