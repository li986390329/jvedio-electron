// FC2 Adult 站点爬虫插件
// ------------------------------------------------------------
// 流程：/article/{contentId}/ 直接进入详情页解析（FC2 无可用搜索入口，按 ID 直取）
// 解析字段：标题 / 识别码(FC2-PPV-xxxxxxx) / 封面 / 发行日期 / 时长 / 卖家(制作商) / 标签类别 / 样图
// 说明：FC2 页面结构随站点改版变动较大，故所有字段均做「多选择器兜底」，
//       解析不到也只是留空，不会让整个刮削失败（有标题或封面即视为成功）。
import * as cheerio from 'cheerio'
import type { CrawlerPlugin, CrawlerResult, CrawlerHeader, WebType } from '../services/crawler-service'
import { HttpClient } from '../utils/http-client'
import { logService } from '../services/log-service'

export class FC2Plugin implements CrawlerPlugin {
  webType: WebType = 'fc2'
  pluginID: string = 'fc2'
  baseUrl: string
  name: string = 'FC2 Adult'
  version: string = '1.0.0'

  constructor(baseUrl = 'https://adult.contents.fc2.com') {
    this.baseUrl = (baseUrl || 'https://adult.contents.fc2.com').replace(/\/+$/, '')
  }

  isAvailable(dataInfo: { vid: string }): string | null {
    if (!dataInfo.vid) return 'VID is empty'
    if (!/^FC2[-_ ]?(PPV[-_ ]?)?\d+$/i.test(dataInfo.vid) && !/^\d{6,}[-_]\d{3,}$/.test(dataInfo.vid) && !/^\d{7,}$/.test(dataInfo.vid)) {
      // 放宽：任何数字都可能是 FC2 content id
    }
    return null
  }

  /** 从 VID 提取 FC2 content id（纯数字） */
  private extractContentId(vid: string): string {
    const m = vid.match(/(\d{6,})/)
    return m ? m[1] : vid.replace(/\D/g, '')
  }

  private detailUrl(vid: string): string {
    const id = this.extractContentId(vid)
    return `${this.baseUrl}/article/${id}/`
  }

  /** 协议相对 URL → 绝对 URL */
  private absImage(src: string, base: string): string {
    if (!src) return ''
    if (/^https?:/i.test(src)) return src
    if (/^\/\//.test(src)) return `https:${src}`
    try {
      return new URL(src, base).toString()
    } catch {
      return /^\//.test(src) ? this.baseUrl + src : src
    }
  }

  private buildHeaders(header: CrawlerHeader): Record<string, string> {
    const h: Record<string, string> = {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'ja,zh-CN;q=0.9,zh;q=0.8,en;q=0.7',
      'Referer': `${this.baseUrl}/`,
      ...(header.headers || {})
    }
    if (header.cookies) h['Cookie'] = header.cookies
    return h
  }

  /**
   * 通用信息项解析：
   * FC2 信息区常见 ul.items_info li（"販売者：xxx"）、dl 定义表、或 table 行。
   * 统一抽成 { label, text, links } 后按关键词匹配字段。
   */
  private parseInfoItems($: ReturnType<typeof cheerio.load>, info: CrawlerResult): void {
    type Item = { label: string; text: string; links: string[] }
    const items: Item[] = []

    // ul.items_info li / dl dt+dd / table tr
    $('ul.items_info li, .items_info li, .articles_movie_info li').each((_, el) => {
      const t = $(el).text().trim()
      if (!t) return
      const idx = t.search(/[：:]/)
      items.push({
        label: idx > 0 ? t.slice(0, idx).trim() : '',
        text: idx > 0 ? t.slice(idx + 1).trim() : t,
        links: $(el).find('a').map((_, a) => $(a).text().trim()).get().filter(Boolean),
      })
    })

    $('dl dt').each((_, dt) => {
      const label = $(dt).text().trim().replace(/[:：]\s*$/, '')
      const dd = $(dt).next('dd').first()
      if (!dd.length) return
      items.push({
        label, text: dd.text().trim(),
        links: dd.find('a').map((_, a) => $(a).text().trim()).get().filter(Boolean),
      })
    })

    $('table tr').each((_, tr) => {
      const tds = $(tr).find('td, th')
      if (tds.length < 2) return
      const label = $(tds[0]).text().trim().replace(/[:：]\s*$/, '')
      const last = $(tds[tds.length - 1])
      items.push({
        label, text: last.text().trim(),
        links: last.find('a').map((_, a) => $(a).text().trim()).get().filter(Boolean),
      })
    })

    for (const it of items) {
      const text = it.text
      if (!text) continue
      // 日期（公開日 / 投稿日 / 配信日）
      if (/公開日|投稿日|配信日|発売日|発行日|日期|上架|release|date/i.test(it.label)) {
        info.ReleaseDate = text.replace(/\//g, '-').trim()
        const y = parseInt(info.ReleaseDate.slice(0, 4), 10)
        if (y >= 1900) info.Year = y
        continue
      }
      // 时长（動画時間 / 再生時間 / 収録時間）
      if (/時間|时长|duration|length|収録/i.test(it.label)) {
        const m = text.match(/(\d+)/)
        if (m) info.Duration = parseInt(m[1], 10)
        continue
      }
      // 卖家 / 作者 → Studio（FC2 为个人贩卖，制作商即卖家）
      if (/販売者|販売|販売元|作者|出品者|seller|author|maker|studio/i.test(it.label)) {
        info.Studio = text
        continue
      }
      // 类别 / 标签
      if (/カテゴリ|カテゴリー|category|ジャンル|genre|tag/i.test(it.label)) {
        const arr = it.links.length ? it.links : text.split(/[,，、\s\/]+/)
        for (const t of arr) {
          const v = t.trim()
          if (v && !info.Genre!.includes(v)) info.Genre!.push(v)
        }
        continue
      }
    }
  }

  /** 解析详情页 DOM → CrawlerResult */
  private parseDetail($: ReturnType<typeof cheerio.load>, vid: string, url: string): CrawlerResult {
    const contentId = this.extractContentId(vid)
    const info: CrawlerResult = {
      success: true,
      WebUrl: url, WebType: this.webType,
      DataCode: /^FC2/i.test(vid) ? vid.toUpperCase() : `FC2-PPV-${contentId}`,
      Genre: [], ActorNames: [], ActorIds: [], ActressImageUrl: [], ExtraImageUrl: [],
      Country: 'Japan',
    }

    // ---------- 标题：FC2 常见 h1.title / #top_title h1 / .articles_head h1 ----------
    const rawTitle = (
      $('#top_title h1').text()
      || $('h1.title').text()
      || $('.articles_head h1').text()
      || $('h1').first().text()
      || $('title').text()
      || ''
    ).trim()
    // 页面 <title> 常带站点后缀，形如「标题 | FC2 コンテンツマーケット」
    info.Title = rawTitle.replace(/\s*[|｜\-–]\s*FC2.*$/i, '').trim() || undefined

    // ---------- 信息项（日期/时长/卖家/类别）----------
    this.parseInfoItems($, info)

    // ---------- 封面：优先大图容器，其次 og:image ----------
    const cover = $('.articles_picture img').first().attr('src')
      || $('#main_image img').attr('src')
      || $('.main_image img').first().attr('src')
      || $('.articles_slideshow img').first().attr('src')
      || ''
    if (cover) {
      info.BigImageUrl = this.absImage(cover, url)
    } else {
      const og = $('meta[property="og:image"]').attr('content')
      if (og) info.BigImageUrl = this.absImage(og, url)
    }
    // FC2 主图命名常带 _s（小图）/ 无后缀（大图），这里尝试推导小图
    if (info.BigImageUrl && !info.SmallImageUrl) {
      const small = info.BigImageUrl.replace(/_l\.jpg$/i, '_s.jpg')
      if (small !== info.BigImageUrl) info.SmallImageUrl = small
    }

    // ---------- 样图（缩略图列表，排除封面本身）----------
    $('.sample_image img, .articles_picture img, .thumb img, .image_list img').each((_, img) => {
      const s = $(img).attr('src') || $(img).attr('data-src')
      if (!s) return
      const abs = this.absImage(s, url)
      // 缩略图链接常带 _s，换成 _l 取大图版
      const big = abs.replace(/_s\.jpg$/i, '_l.jpg')
      if (big !== info.BigImageUrl && !info.ExtraImageUrl!.includes(big)) {
        info.ExtraImageUrl!.push(big)
      }
    })

    // ---------- 标签（页面底部标签区，作为类别补充）----------
    $('.tag a, .tags a, .articles_tag a, a[href*="/tag/"]').each((_, a) => {
      const t = $(a).text().trim()
      if (t && !info.Genre!.includes(t)) info.Genre!.push(t)
    })

    return info
  }

  async getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult> {
    const logs: string[] = []
    const push = (m: string): void => { logs.push(m); logService.info('CrawlerFc2', m) }
    const vid = (dataInfo.vid || '').trim()
    const t0 = Date.now()
    const requestHeaders = this.buildHeaders(header)

    push(`[开始] 刮削 VID=${vid} 站点=${this.baseUrl}`)
    push(`[请求配置] 超时=${header.timeout ?? 10}s 代理=${header.proxy?.enabled ? `${header.proxy.type}://${header.proxy.host}:${header.proxy.port}` : '未配置'}`)

    try {
      const url = this.detailUrl(vid)
      push(`[详情] GET ${url}`)
      const resp = await HttpClient.get(url, {
        timeout: header.timeout,
        headers: requestHeaders,
        userAgent: header.userAgent,
        ignoreCert: header.ignoreCert,
        proxy: header.proxy,
        retries: 1
      })
      push(`[详情] HTTP ${resp.status}（${Date.now() - t0}ms，${String(resp.data).length}B）`)
      if (resp.status !== 200) {
        push(`[失败] 详情页返回非 200 状态码`)
        return { success: false, error: `HTTP ${resp.status}`, logs, StatusCode: resp.status, WebUrl: url, WebType: this.webType, DataCode: this.extractContentId(vid) }
      }

      const $ = cheerio.load(resp.data)
      const info = this.parseDetail($, vid, url)
      info.logs = logs
      info.StatusCode = 200

      push(`[解析] Title=${info.Title || '-'}`)
      push(`[解析] DataCode=${info.DataCode || '-'} 日期=${info.ReleaseDate || '-'} 时长=${info.Duration ?? '-'}分`)
      push(`[解析] 卖家=${info.Studio || '-'} 大图=${info.BigImageUrl ? '有' : '无'} 样图=${info.ExtraImageUrl!.length}张`)
      push(`[解析完成] 类别=${info.Genre!.length} 总耗时=${Date.now() - t0}ms`)

      // 有效性判定：标题与封面都拿不到才认为无效（可能是 ID 不存在或被拦截）
      if (!info.Title && !info.BigImageUrl) {
        push(`[失败] 解析结果为空（可能 ID 不存在或被反爬拦截）`)
        return { success: false, error: `FC2: 未解析到 ${vid} 的内容`, logs, WebUrl: url, WebType: this.webType, DataCode: info.DataCode }
      }

      return info
    } catch (e: any) {
      const dur = Date.now() - t0
      push(`[异常] 请求失败（${dur}ms）：${e?.message || String(e)}`)
      return { success: false, error: e?.message || String(e), logs, WebType: this.webType }
    }
  }
}

export const fc2Plugin = new FC2Plugin()
