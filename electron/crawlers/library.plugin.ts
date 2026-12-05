// JavLibrary 站点爬虫插件
// 页面结构参考 content.html（/cn/ 版详情页）
// 流程：/cn/vl_searchbyid.php?keyword=VID
//   - 唯一命中 → 服务端直接返回详情页（含 #video_title）
//   - 多命中   → 返回 .videothumblist 列表页，取识别码精确匹配（否则首条）后再抓详情页
import * as cheerio from 'cheerio'
import type { CrawlerPlugin, CrawlerResult, CrawlerHeader, WebType, ActorCrawlResult } from './contract'
import { HttpClient } from '../utils/http-client'
import { logService } from '../services/log-service'
// JavLibrary 防屏蔽地址由独立发现模块维护；未预热完成时返回永久域名，行为与改动前一致。
import { javlibPreferredBase } from '../services/javlib-address.service'

/** 归一化识别码：去掉所有非字母数字，用于比较 "IPZZ-882" / "ipzz882" / "IPZZ 882" */
function normalizeId(s: string): string {
  return (s || '').replace(/[^0-9a-z]/gi, '').toLowerCase()
}

export class JavLibraryPlugin implements CrawlerPlugin {
  webType: WebType = 'library'
  pluginID: string = 'library'
  baseUrl: string
  name: string = 'JavLibrary'
  version: string = '1.0.0'

  /** 用户在设置页显式指定的地址；为空则跟随独立发现模块的最新结果 */
  private readonly explicitBase: string

  constructor(baseUrl?: string) {
    this.explicitBase = (baseUrl || '').replace(/\/+$/, '')
    this.baseUrl = this.currentBase()
  }

  /** 每次请求都重新取一次：预热在后台完成也能立刻生效，不必重启/重建插件实例 */
  private currentBase(): string {
    const base = this.explicitBase || javlibPreferredBase()
    if (this.baseUrl !== base) this.baseUrl = base
    return base
  }

  isAvailable(dataInfo: { vid: string }): string | null {
    if (!dataInfo.vid) return 'VID is empty'
    if (/^FC2/i.test(dataInfo.vid)) return 'FC2 not supported by library'
    return null
  }

  private searchUrl(vid: string): string {
    return `${this.currentBase()}/cn/vl_searchbyid.php?keyword=${encodeURIComponent(vid.toUpperCase())}`
  }

  /** 相对链接 → 绝对链接（JavLibrary 列表项 href 形如 "./?v=javme3tr4i"） */
  private absUrl(href: string, base: string): string {
    if (!href) return ''
    if (/^https?:\/\//i.test(href)) return href
    try {
      return new URL(href, base).toString()
    } catch {
      return /^\//.test(href) ? this.currentBase() + href : href
    }
  }

  /** 构造请求头：带 Cookie / Referer，避免被当作爬虫直接拒绝 */
  private buildHeaders(header: CrawlerHeader): Record<string, string> {
    const h: Record<string, string> = {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7',
      'Referer': `${this.currentBase()}/cn/`,
      ...(header.headers || {})
    }
    if (header.cookies) h['Cookie'] = header.cookies
    return h
  }

  /** 详情页判定：同时存在 #video_title 与 #video_id 即为详情页 */
  private isDetailPage($: ReturnType<typeof cheerio.load>): boolean {
    return $('#video_title').length > 0 && $('#video_id').length > 0
  }

  /** 从搜索结果列表页挑选最佳匹配项的链接 */
  private pickBestResult($: ReturnType<typeof cheerio.load>, vid: string): string | null {
    const items = $('.videothumblist .video, .videos .video, div.video')
    if (items.length === 0) return null
    const target = normalizeId(vid)
    let fallback: string | null = null

    items.each((_, el) => {
      const a = $(el).find('a[href]').first()
      const href = a.attr('href')
      if (!href) return
      if (!fallback) fallback = href
      const idText = $(el).find('.id').first().text().trim() || a.attr('title') || ''
      if (idText && normalizeId(idText) === target) {
        fallback = href
        return false // 精确命中，立即停止遍历
      }
    })
    return fallback
  }

  /** 解析详情页 DOM → CrawlerResult */
  private parseDetail($: ReturnType<typeof cheerio.load>, vid: string, url: string): CrawlerResult {
    const info: CrawlerResult = {
      success: true,
      WebUrl: url, WebType: this.webType, DataCode: vid,
      Genre: [], ActorNames: [], ActorIds: [], ActressImageUrl: [], ExtraImageUrl: [],
    }

    // ---------- 识别码 ----------
    const code = $('#video_id td.text').text().trim()
    if (code) info.DataCode = code.toUpperCase()

    // ---------- 标题（剥离开头的识别码，如 "IPZZ-882 電車内で…"）----------
    const rawTitle = ($('#video_title h3.post-title').text() || $('#video_title h3').first().text() || '').trim()
    info.Title = this.stripIdPrefix(rawTitle, info.DataCode || vid) || undefined

    // ---------- 发行日期 / 年份 ----------
    const date = $('#video_date td.text').text().trim()
    if (date) {
      info.ReleaseDate = date
      const y = parseInt(date.slice(0, 4), 10)
      if (y >= 1900) info.Year = y
    }

    // ---------- 时长（分钟）----------
    const lenText = $('#video_length span.text').text().trim() || $('#video_length td.text').text().trim()
    const lenMatch = lenText.match(/(\d+)/)
    if (lenMatch) info.Duration = parseInt(lenMatch[1], 10)

    // ---------- 导演 ----------
    info.Director = $('#video_director .director a').first().text().trim()
      || $('#video_director td.text a').first().text().trim()
      || undefined

    // ---------- 制作商 → Studio ----------
    info.Studio = $('#video_maker .maker a').first().text().trim()
      || $('#video_maker td.text a').first().text().trim()
      || undefined

    // ---------- 发行商 → Series ----------
    info.Series = $('#video_label .label a').first().text().trim()
      || $('#video_label td.text a').first().text().trim()
      || undefined

    // ---------- 评分：#video_review span.score 形如 "(8.10)" ----------
    const scoreText = $('#video_review span.score').first().text().trim()
    const scoreMatch = scoreText.match(/([\d.]+)/)
    if (scoreMatch) {
      const r = parseFloat(scoreMatch[1])
      if (!isNaN(r)) info.Rating = r
    }

    // ---------- 类别 ----------
    $('#video_genres span.genre a, #video_genres td.text a').each((_, a) => {
      const t = $(a).text().trim()
      if (t && !info.Genre!.includes(t)) info.Genre!.push(t)
    })

    // ---------- 演员 + 演员 ID（vl_star.php?s=aaqu2）----------
    $('#video_cast span.cast').each((_, el) => {
      const nameEl = $(el).find('span.star a, a').first()
      const name = nameEl.text().trim()
      if (!name || info.ActorNames!.includes(name)) return
      info.ActorNames!.push(name)
      const href = $(el).find('a[href*="vl_star.php"]').first().attr('href') || nameEl.attr('href') || ''
      const idMatch = href.match(/[?&]s=([^&]+)/)
      info.ActorIds!.push(idMatch ? idMatch[1] : '')
    })

    // ---------- 封面大图 / 小图 ----------
    const jacket = $('#video_jacket_img').attr('src')
    if (jacket) {
      info.BigImageUrl = jacket
      // DMM 命名约定：pl=大图，ps=小图。仅在确实命中约定时才推导小图
      const small = jacket.replace(/pl\.jpg$/i, 'ps.jpg')
      if (small !== jacket) info.SmallImageUrl = small
    } else {
      // 兜底：<link rel="image_src" href="//img2.pixhost.to/...">
      const imageSrc = $('link[rel="image_src"]').attr('href')
      if (imageSrc) info.BigImageUrl = /^https?:/i.test(imageSrc) ? imageSrc : `https:${imageSrc}`
    }

    // ---------- 预览图（样本截图，取 a[href] 的大图版）----------
    $('.previewthumbs a[href]').each((_, a) => {
      const href = $(a).attr('href')
      if (href && /^https?:\/\//i.test(href) && !info.ExtraImageUrl!.includes(href)) {
        info.ExtraImageUrl!.push(href)
      }
    })

    // ---------- 详情页自身链接（优先使用页面内的 canonical/标题链接）----------
    const selfHref = $('#video_title h3.post-title a').attr('href') || $('#video_title h3 a').first().attr('href')
    if (selfHref) info.WebUrl = this.absUrl(selfHref, url)

    return info
  }

  /** 去掉标题开头的识别码前缀 */
  private stripIdPrefix(title: string, dataCode: string): string {
    if (!title) return ''
    if (!dataCode) return title.trim()
    // "IPZZ-882 标题" / "IPZZ-882　标题"（全角空格）
    const escaped = dataCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return title.replace(new RegExp(`^\\s*${escaped}\\s*[\\s\\u3000]*`, 'i'), '').trim() || title.trim()
  }

  async getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult> {
    const logs: string[] = []
    const push = (m: string): void => { logs.push(m); logService.info('CrawlerLibrary', m) }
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
        proxy: header.proxy,          // 【修复】代理配置必须传给 HttpClient
        retries: 1
      })
      push(`[搜索] HTTP ${resp.status}（${Date.now() - t0}ms，${String(resp.data).length}B）`)
      if (resp.status !== 200) {
        push(`[失败] 搜索返回非 200 状态码，跳过解析`)
        return { success: false, error: `HTTP ${resp.status}`, logs, StatusCode: resp.status, WebUrl: search, WebType: this.webType, DataCode: vid }
      }

      let $ = cheerio.load(resp.data)
      let detailUrl = search

      if (this.isDetailPage($)) {
        // ========== 唯一命中：vl_searchbyid 直接返回详情页 ==========
        push(`[搜索] 唯一命中，直接解析详情页`)
      } else {
        // ========== 多命中：解析列表页取最佳结果 ==========
        const firstHref = this.pickBestResult($, vid)
        if (!firstHref) {
          push(`[失败] 未找到匹配结果：页面既不是详情页，也没有结果列表（可能 VID 无效或被反爬拦截）`)
          return { success: false, error: `JavLibrary: 未找到 ${vid} 的匹配结果`, logs, WebUrl: search, WebType: this.webType, DataCode: vid }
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
          push(`[失败] 详情页结构异常：未找到 #video_title / #video_id`)
          return { success: false, error: 'JavLibrary: 详情页结构异常（未找到 #video_title）', logs, WebUrl: detailUrl, WebType: this.webType, DataCode: vid }
        }
      }

      // ========== 第二步：解析详情页 ==========
      const info = this.parseDetail($, vid, detailUrl)
      info.logs = logs
      info.StatusCode = 200

      push(`[解析] Title=${info.Title || '-'}`)
      push(`[解析] DataCode=${info.DataCode || '-'} 日期=${info.ReleaseDate || '-'} 时长=${info.Duration ?? '-'}分 评分=${info.Rating ?? '-'}`)
      push(`[解析] 制作商=${info.Studio || '-'} 发行商=${info.Series || '-'} 导演=${info.Director || '-'}`)
      push(`[解析] 大图=${info.BigImageUrl ? '有' : '无'} 小图=${info.SmallImageUrl ? '有' : '无'} 样图=${info.ExtraImageUrl!.length}张`)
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

  // ========== 演员资料抓取（同步演员信息功能，对标 C# ActorInfo 字段）==========
  private starSearchUrl(name: string): string {
    return `${this.currentBase()}/cn/vl_searchbyid.php?keyword=${encodeURIComponent(name)}`
  }

  /** 解析 vl_star.php 演员详情页：头像 + 生平字段（.person_info 表格） */
  private parseStarPage($: ReturnType<typeof cheerio.load>, url: string): ActorCrawlResult {
    const result: ActorCrawlResult = { success: true, webUrl: url, webType: this.webType }
    const img = $('.person_img img').first().attr('src') || $('#video_jacket_img').attr('src')
    if (img) result.imageUrl = /^https?:/i.test(img) ? img : `https:${img}`

    // .person_info 表格形如：<tr><td>生日</td><td>1990-01-01</td></tr>
    $('.person_info tr, table.person_info tr, .person_info_box tr').each((_, tr) => {
      const label = $(tr).find('td').first().text().trim()
      const val = $(tr).find('td').last().text().trim()
      if (!label || !val) return
      if (/生日|誕生日|birth/i.test(label)) result.birthday = val.replace(/[年月]/g, '-').replace(/\//g, '-').trim()
      else if (/血型|blood/i.test(label)) result.bloodType = val.replace(/[^ABO]/gi, '').toUpperCase().trim()
      else if (/身[長长]|height/i.test(label)) {
        const m = val.match(/(\d{2,3})/); if (m) result.height = parseInt(m[1], 10)
      } else if (/体[重裏]|weight/i.test(label)) {
        const m = val.match(/(\d{2,3})/); if (m) result.weight = parseInt(m[1], 10)
      } else if (/罩杯|cup/i.test(label)) result.cup = val.replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1)
      else if (/国籍|country/i.test(label)) result.country = val.trim()
      else if (/出生地|birthplace/i.test(label)) result.birthplace = val.trim()
      else if (/爱好|hobby/i.test(label)) result.hobby = val.trim()
    })
    return result
  }

  async getActorInfo(header: CrawlerHeader, data: { name: string }): Promise<ActorCrawlResult> {
    const logs: string[] = []
    const name = (data.name || '').trim()
    const t0 = Date.now()
    const push = (m: string): void => { logs.push(m); logService.info('CrawlerLibrary', m) }
    const requestHeaders = this.buildHeaders(header)

    if (!name) return { success: false, error: '演员名为空', logs, webType: this.webType }
    push(`[演员] 开始抓取 name=${name} 站点=${this.currentBase()}`)

    try {
      // 第一步：搜索，尝试从结果里定位该演员的 star 链接
      const searchUrl = this.starSearchUrl(name)
      push(`[演员] 搜索 GET ${searchUrl}`)
      const resp = await HttpClient.get(searchUrl, {
        timeout: header.timeout, headers: requestHeaders,
        userAgent: header.userAgent, ignoreCert: header.ignoreCert, proxy: header.proxy, retries: 1,
      })
      if (resp.status !== 200) {
        return { success: false, error: `HTTP ${resp.status}`, logs, webUrl: searchUrl, webType: this.webType }
      }
      const $ = cheerio.load(resp.data)
      let starHref: string | null = null
      let bestScore = 0
      $('a[href*="vl_star.php"]').each((_, a) => {
        const t = $(a).text().trim()
        const href = $(a).attr('href') || ''
        if (!/vl_star\.php/.test(href)) return
        if (t === name) { starHref = href; bestScore = 3; return false }
        if (t && t.toLowerCase().includes(name.toLowerCase())) { if (bestScore < 2) { starHref = href; bestScore = 2 } }
        if (bestScore < 1) starHref = href
      })
      if (!starHref) {
        push(`[演员] 未找到匹配的演员链接（站点可能无该演员或被反爬）`)
        return { success: false, error: `JavLibrary: 未找到演员 ${name}`, logs, webUrl: searchUrl, webType: this.webType }
      }
      const starUrl = this.absUrl(starHref, searchUrl)
      push(`[演员] 命中演员详情：${starUrl}`)
      const d = await HttpClient.get(starUrl, {
        timeout: header.timeout, headers: requestHeaders,
        userAgent: header.userAgent, ignoreCert: header.ignoreCert, proxy: header.proxy, retries: 1,
      })
      if (d.status !== 200) {
        return { success: false, error: `HTTP ${d.status}`, logs, webUrl: starUrl, webType: this.webType }
      }
      const result = this.parseStarPage(cheerio.load(d.data), starUrl)
      result.logs = logs
      result.name = name
      push(`[演员] 抓取完成：头像=${result.imageUrl ? '有' : '无'} 身高=${result.height ?? '-'} 生日=${result.birthday ?? '-'} 耗时=${Date.now() - t0}ms`)
      return result
    } catch (e: any) {
      const dur = Date.now() - t0
      push(`[演员异常] ${dur}ms：${e?.message || String(e)}`)
      return { success: false, error: e?.message || String(e), logs, webType: this.webType }
    }
  }
}

export const libraryPlugin = new JavLibraryPlugin()
