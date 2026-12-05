// JavDB 站点爬虫插件
// ------------------------------------------------------------
// 流程：/search?q=VID&f=all
//   - 命中列表 → 按识别码精确匹配（否则首条）→ 进入 /v/xxxx 详情页
//   - 直接命中 → 若已是详情页结构则直接解析
// 详情页结构（.movie-info .panel-block 形式的信息表 + .cover-image 封面）
//   番號 / 日期 / 時長 / 導演 / 製作商 / 發行商 / 系列 / 類別 / 演員
// 注意：JavDB 评分为 5 分制，本插件统一折算为 10 分制（与 JavLibrary 一致）
import * as cheerio from 'cheerio'
import type { CrawlerPlugin, CrawlerResult, CrawlerHeader, WebType } from './contract'
import { HttpClient } from '../utils/http-client'
import { logService } from '../services/log-service'
// JavDB 最新域名由独立发现模块维护；未预热完成时返回内置 primary（javdb580）。
import { javdbPreferredBase } from '../services/javdb-address.service'

/** 归一化识别码：去掉所有非字母数字，用于比较 "ABC-123" / "abc123" / "ABC 123" */
function normalizeId(s: string): string {
  return (s || '').replace(/[^0-9a-z]/gi, '').toLowerCase()
}

export class JavDbPlugin implements CrawlerPlugin {
  webType: WebType = 'db'
  pluginID: string = 'db'
  baseUrl: string
  name: string = 'JavDB'
  version: string = '1.0.0'

  /** 用户在设置页显式指定的地址；为空则跟随独立发现模块的最新域名 */
  private readonly explicitBase: string

  constructor(baseUrl?: string) {
    this.explicitBase = (baseUrl || '').replace(/\/+$/, '')
    this.baseUrl = this.currentBase()
  }

  /** 每次请求都重新取：预热在后台完成也能立刻生效，不必重启/重建插件实例 */
  private currentBase(): string {
    const base = this.explicitBase || javdbPreferredBase()
    if (this.baseUrl !== base) this.baseUrl = base
    return base
  }

  isAvailable(dataInfo: { vid: string }): string | null {
    if (!dataInfo.vid) return 'VID is empty'
    if (/^FC2/i.test(dataInfo.vid)) return 'FC2 not supported by db'
    return null
  }

  private searchUrl(vid: string): string {
    return `${this.currentBase()}/search?q=${encodeURIComponent(vid.toUpperCase())}&f=all`
  }

  /** 相对链接 → 绝对链接 */
  private absUrl(href: string, base: string): string {
    if (!href) return ''
    if (/^https?:\/\//i.test(href)) return href
    try {
      return new URL(href, base).toString()
    } catch {
      return /^\//.test(href) ? this.currentBase() + href : href
    }
  }

  /** 协议相对 URL（//img.xxx/a.jpg）→ https: 开头 */
  private absImage(src: string): string {
    if (!src) return ''
    if (/^https?:/i.test(src)) return src
    if (/^\/\//.test(src)) return `https:${src}`
    return /^\//.test(src) ? this.currentBase() + src : src
  }

  /** 构造请求头：带 Cookie / Referer，避免被当作爬虫直接拒绝 */
  private buildHeaders(header: CrawlerHeader): Record<string, string> {
    const h: Record<string, string> = {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7',
      'Referer': `${this.currentBase()}/`,
      ...(header.headers || {})
    }
    if (header.cookies) h['Cookie'] = header.cookies
    return h
  }

  /** 详情页判定：存在 .movie-info（信息表）或 h2.title（标题区） */
  private isDetailPage($: ReturnType<typeof cheerio.load>): boolean {
    return $('.movie-info').length > 0 || $('h2.title').length > 0
  }

  /** 从搜索结果列表页挑选最佳匹配项的链接（JavDB 结果项 .movie-list .item > a[href^="/v/"]） */
  private pickBestResult($: ReturnType<typeof cheerio.load>, vid: string): string | null {
    const items = $('.movie-list .item, .video-list .item, div.item')
    if (items.length === 0) return null
    const target = normalizeId(vid)
    let fallback: string | null = null

    items.each((_, el) => {
      const a = $(el).find('a[href^="/v/"], a[href*="/v/"]').first()
      const href = a.attr('href')
      if (!href) return
      if (!fallback) fallback = href
      // JavDB 列表项用 .video-title / .uid 显示识别码
      const idText = $(el).find('.video-title, .uid, .title').first().text().trim()
        || a.attr('title') || ''
      if (idText && normalizeId(idText) === target) {
        fallback = href
        return false // 精确命中，立即停止遍历
      }
    })
    return fallback
  }

  /**
   * 解析 .movie-info .panel-block 信息表。
   * 每行形如：<div class="panel-block"><strong>番號:</strong><span class="value">ABC-123</span></div>
   * 類別 / 演員 两行的 value 里是 <a> 链接列表，需单独收集。
   */
  private parseInfoBlocks($: ReturnType<typeof cheerio.load>, info: CrawlerResult): void {
    const blocks = $('.movie-info .panel-block, .panel .panel-block, div.panel-block')
    blocks.each((_, el) => {
      const label = $(el).find('strong, .label').first().text().trim().replace(/[:：]\s*$/, '')
      if (!label) return
      const valueEl = $(el).find('.value').first()
      const links = valueEl.length ? valueEl.find('a') : $(el).find('a')
      const rawText = (valueEl.length ? valueEl.text() : $(el).find('span').last().text()).trim()

      // ---- 类别（可能为空链接列表，用 label 判定）----
      if (/類別|类别|類型|类型|genre|tag/i.test(label)) {
        if (links.length) {
          links.each((_, a) => {
            const t = $(a).text().trim()
            if (t && !info.Genre!.includes(t)) info.Genre!.push(t)
          })
        } else if (rawText) {
          for (const t of rawText.split(/[,，、\/]/)) {
            const v = t.trim()
            if (v && !info.Genre!.includes(v)) info.Genre!.push(v)
          }
        }
        return
      }

      // ---- 演员（value 里是 /actors/xx 链接）----
      if (/演員|演员|actress|actor|star/i.test(label)) {
        if (links.length) {
          links.each((_, a) => {
            const name = $(a).text().trim()
            if (!name || info.ActorNames!.includes(name)) return
            info.ActorNames!.push(name)
            const href = $(a).attr('href') || ''
            const idMatch = href.match(/\/actors?\/([^/?#]+)/)
            info.ActorIds!.push(idMatch ? idMatch[1] : '')
          })
        } else if (rawText) {
          for (const t of rawText.split(/[,，、]/)) {
            const v = t.trim()
            if (v && !info.ActorNames!.includes(v)) info.ActorNames!.push(v)
          }
        }
        return
      }

      if (!rawText) return

      // ---- 识别码 ----
      if (/番[號号]|番号|识别码|識別碼|^id$/i.test(label)) {
        info.DataCode = rawText.toUpperCase()
        return
      }
      // ---- 时长（分鐘）----
      if (/時[長长]|时长|片[長长]|片长|時[間间]|时间|duration|长度/i.test(label)) {
        const m = rawText.match(/(\d+)/)
        if (m) info.Duration = parseInt(m[1], 10)
        return
      }
      // ---- 发行日期 ----
      if (/日期|發行|发行|release|date/i.test(label)) {
        info.ReleaseDate = rawText
        const y = parseInt(rawText.slice(0, 4), 10)
        if (y >= 1900) info.Year = y
        return
      }
      // ---- 导演 ----
      if (/導演|导演|director/i.test(label)) {
        info.Director = rawText
        return
      }
      // ---- 制作商 ----
      if (/製作商|制作商|廠商|厂商|maker|studio/i.test(label)) {
        info.Studio = rawText
        return
      }
      // ---- 发行商 ----
      if (/發行商|发行商|publisher|label/i.test(label)) {
        info.Publisher = rawText
        // JavDB 有「系列」时才填 Series，这里发行商不占用 Series
        return
      }
      // ---- 系列 ----
      if (/系列|series/i.test(label)) {
        info.Series = rawText
        return
      }
    })
  }

  /** 解析详情页 DOM → CrawlerResult */
  private parseDetail($: ReturnType<typeof cheerio.load>, vid: string, url: string): CrawlerResult {
    const info: CrawlerResult = {
      success: true,
      WebUrl: url, WebType: this.webType, DataCode: vid,
      Genre: [], ActorNames: [], ActorIds: [], ActressImageUrl: [], ExtraImageUrl: [],
    }

    // ---------- 标题：h2.title strong.current-title 形如 "ABC-123 标题" ----------
    const rawTitle = (
      $('h2.title strong.current-title').text()
      || $('h2.title strong').first().text()
      || $('h2.title').first().text()
      || ''
    ).trim()
    info.Title = this.stripIdPrefix(rawTitle, vid) || undefined

    // ---------- 信息表（识别码/日期/时长/导演/制作商/类别/演员…）----------
    this.parseInfoBlocks($, info)

    // ---------- 评分：JavDB 为 5 分制（.score-bar .value / span.score），折算成 10 分制 ----------
    const scoreText = $('.score-bar .value').first().text().trim()
      || $('span.score').first().text().trim()
      || $('.movie-info .score').first().text().trim()
    const scoreMatch = scoreText.match(/([\d.]+)/)
    if (scoreMatch) {
      const r = parseFloat(scoreMatch[1])
      if (!isNaN(r)) {
        // 5 分制（<=5）折算为 10 分制；已是 10 分制则原样保留
        info.Rating = r <= 5 ? Math.round(r * 2 * 100) / 100 : r
      }
    }

    // ---------- 封面大图 / 小图 ----------
    const cover = $('.cover-image img').attr('src')
      || $('img.cover').attr('src')
      || $('.movie-header img').attr('src')
      || $('a[href$=".jpg"] img').attr('src')
      || ''
    if (cover) {
      info.BigImageUrl = this.absImage(cover)
      // JavDB 封面常用 /covers/xx.jpg；小图多为同域缩略图，这里不再推导，交给下载端缩放
    }
    if (!info.BigImageUrl) {
      const og = $('meta[property="og:image"]').attr('content') || $('link[rel="image_src"]').attr('href')
      if (og) info.BigImageUrl = this.absImage(og)
    }

    // ---------- 演员头像（可选，不影响主流程）----------
    $('.actor-section .avatar img, #movie-actors img, .actor-box img').each((_, img) => {
      const s = $(img).attr('src') || $(img).attr('data-src')
      if (s && !info.ActressImageUrl!.includes(this.absImage(s))) {
        info.ActressImageUrl!.push(this.absImage(s))
      }
    })

    // ---------- 预览样图（.preview-images / .image-gallery 里的原图链接）----------
    $('.preview-images a, #preview-images a, .image-gallery a, .tile-item a').each((_, a) => {
      const href = $(a).attr('href')
      if (!href) return
      const abs = /^https?:\/\//i.test(href) ? href : this.absImage(href)
      if (/^https?:\/\//i.test(abs) && !info.ExtraImageUrl!.includes(abs)) {
        info.ExtraImageUrl!.push(abs)
      }
    })

    // ---------- 磁链（部分页面需登录才可见，取不到不影响其它字段）----------
    const magnets: { Link: string; Title: string; Size?: number }[] = []
    $('.magnet-links .item, #magnets-content .item, .magnet-item').each((_, el) => {
      const link = $(el).find('a[href^="magnet:"]').first().attr('href')
      if (!link) return
      const title = $(el).find('.name').first().text().trim()
        || $(el).find('a[href^="magnet:"]').first().text().trim()
      const sizeText = $(el).find('.meta, .size').first().text().trim()
      let size: number | undefined
      const sm = sizeText.match(/([\d.]+)\s*(GB|MB|GiB|MiB)/i)
      if (sm) {
        const n = parseFloat(sm[1])
        size = /G/i.test(sm[2]) ? Math.round(n * 1024 * 1024 * 1024) : Math.round(n * 1024 * 1024)
      }
      magnets.push({ Link: link, Title: title || info.DataCode || vid, Size: size })
    })
    if (magnets.length) info.Magnets = magnets

    // ---------- 详情页自身链接（优先 canonical）----------
    const canonical = $('link[rel="canonical"]').attr('href')
    if (canonical) info.WebUrl = this.absUrl(canonical, url)

    return info
  }

  /** 去掉标题开头的识别码前缀 */
  private stripIdPrefix(title: string, dataCode: string): string {
    if (!title) return ''
    if (!dataCode) return title.trim()
    const escaped = dataCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return title.replace(new RegExp(`^\\s*${escaped}\\s*[\\s\\u3000]*`, 'i'), '').trim() || title.trim()
  }

  async getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult> {
    const logs: string[] = []
    const push = (m: string): void => { logs.push(m); logService.info('CrawlerDb', m) }
    const vid = (dataInfo.vid || '').trim().toUpperCase()
    const t0 = Date.now()
    const requestHeaders = this.buildHeaders(header)

    push(`[开始] 刮削 VID=${vid} 站点=${this.currentBase()}`)
    push(`[请求配置] 超时=${header.timeout ?? 10}s 代理=${header.proxy?.enabled ? `${header.proxy.type}://${header.proxy.host}:${header.proxy.port}` : '未配置'}`)

    try {
      // ========== 第一步：搜索 ==========
      const search = this.searchUrl(vid)
      push(`[搜索] GET ${search}`)
      const resp = await HttpClient.get(search, {
        timeout: header.timeout,
        headers: requestHeaders,
        userAgent: header.userAgent,
        ignoreCert: header.ignoreCert,
        proxy: header.proxy,
        retries: 1
      })
      push(`[搜索] HTTP ${resp.status}（${Date.now() - t0}ms，${String(resp.data).length}B）`)
      if (resp.status !== 200) {
        push(`[失败] 搜索返回非 200 状态码`)
        return { success: false, error: `HTTP ${resp.status}`, logs, StatusCode: resp.status, WebUrl: search, WebType: this.webType, DataCode: vid }
      }

      let $ = cheerio.load(resp.data)
      let detailUrl = search

      if (this.isDetailPage($)) {
        push(`[搜索] 直接命中详情页`)
      } else {
        const firstHref = this.pickBestResult($, vid)
        if (!firstHref) {
          push(`[失败] 未找到匹配结果（可能 VID 无效或被反爬拦截）`)
          return { success: false, error: `JavDB: 未找到 ${vid} 的匹配结果`, logs, WebUrl: search, WebType: this.webType, DataCode: vid }
        }
        detailUrl = this.absUrl(firstHref, search)
        push(`[搜索] 命中列表，进入详情：${detailUrl}`)
        const t1 = Date.now()
        const d = await HttpClient.get(detailUrl, {
          timeout: header.timeout,
          headers: requestHeaders,
          userAgent: header.userAgent,
          ignoreCert: header.ignoreCert,
          proxy: header.proxy,
          retries: 1
        })
        push(`[详情] HTTP ${d.status}（${Date.now() - t1}ms，${String(d.data).length}B）`)
        if (d.status !== 200) {
          push(`[失败] 详情页返回非 200 状态码`)
          return { success: false, error: `HTTP ${d.status}`, logs, StatusCode: d.status, WebUrl: detailUrl, WebType: this.webType, DataCode: vid }
        }
        $ = cheerio.load(d.data)
        if (!this.isDetailPage($)) {
          push(`[失败] 详情页结构异常：未找到 .movie-info / h2.title`)
          return { success: false, error: 'JavDB: 详情页结构异常（未找到 .movie-info）', logs, WebUrl: detailUrl, WebType: this.webType, DataCode: vid }
        }
      }

      // ========== 第二步：解析详情页 ==========
      const info = this.parseDetail($, vid, detailUrl)
      info.logs = logs
      info.StatusCode = 200

      push(`[解析] Title=${info.Title || '-'}`)
      push(`[解析] DataCode=${info.DataCode || '-'} 日期=${info.ReleaseDate || '-'} 时长=${info.Duration ?? '-'}分 评分=${info.Rating ?? '-'}`)
      push(`[解析] 制作商=${info.Studio || '-'} 发行商=${info.Publisher || '-'} 系列=${info.Series || '-'} 导演=${info.Director || '-'}`)
      push(`[解析] 大图=${info.BigImageUrl ? '有' : '无'} 样图=${info.ExtraImageUrl!.length}张 磁链=${info.Magnets?.length ?? 0}条`)
      push(`[解析完成] 演员=${info.ActorNames!.length} 类别=${info.Genre!.length} 总耗时=${Date.now() - t0}ms`)

      // ========== 有效性判定：标题与封面都拿不到才认为被拦截/无效 ==========
      if (!info.Title && !info.BigImageUrl) {
        push(`[失败] 解析结果为空（可能被反爬拦截或 VID 无效）`)
        return { success: false, error: 'Page parse empty, maybe blocked or invalid VID', logs, WebUrl: detailUrl, WebType: this.webType, DataCode: vid }
      }

      return info
    } catch (e: any) {
      const dur = Date.now() - t0
      push(`[异常] 请求失败（${dur}ms）：${e?.message || String(e)}`)
      return { success: false, error: e?.message || String(e), logs, WebType: this.webType, DataCode: vid }
    }
  }
}

export const dbPlugin = new JavDbPlugin()
