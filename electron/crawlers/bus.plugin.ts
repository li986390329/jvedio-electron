// JavBus 站点爬虫插件（独立文件，主服务通过 CrawlerPlugin 接口加载）
// 来源：Document/爬虫插件示例/bus/* + 旧版 crawler-service.ts 中内联实现
import * as cheerio from 'cheerio'
import type { CrawlerPlugin, CrawlerResult, CrawlerHeader, WebType } from '../services/crawler-service'
import { HttpClient } from '../utils/http-client'

export class JavBusPlugin implements CrawlerPlugin {
  webType: WebType = 'bus'
  pluginID: string = 'bus'
  baseUrl: string
  name: string = 'JavBus'
  version: string = '1.0.0'

  constructor(baseUrl = 'https://www.javbus.com') {
    this.baseUrl = baseUrl
  }

  isAvailable(dataInfo: { vid: string }): string | null {
    if (!dataInfo.vid) return 'VID is empty'
    if (/^FC2/i.test(dataInfo.vid)) return 'FC2 not supported by bus'
    return null
  }

  private detailUrl(vid: string): string {
    return `${this.baseUrl}/${encodeURIComponent(vid.toUpperCase())}`
  }

  async getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult> {
    const logs: string[] = []
    const url = this.detailUrl(dataInfo.vid)
    logs.push(`GET ${url}`)
    try {
      const resp = await HttpClient.get(url, {
        timeout: header.timeout,
        headers: header.headers,
        userAgent: header.userAgent,
        ignoreCert: header.ignoreCert,
        retries: 2
      })
      logs.push(`HTTP ${resp.status}`)
      if (resp.status !== 200) {
        return { success: false, error: `HTTP ${resp.status}`, logs, StatusCode: resp.status, WebUrl: url, WebType: this.webType }
      }
      const $ = cheerio.load(resp.data)
      const info: CrawlerResult = {
        success: true, logs,
        WebUrl: url, WebType: this.webType,
        DataCode: dataInfo.vid.toUpperCase(),
        ActorNames: [], ActressImageUrl: [],
        Genre: [], ExtraImageUrl: [],
      }

      info.Title = $('h3').first().text().trim() || undefined

      const bigImg = $('.bigImage img').attr('src') || $('a.bigImage img').attr('src')
      if (bigImg) info.BigImageUrl = bigImg

      $('.info p').each((_, p) => {
        const text = $(p).text().replace(/\s+/g, ' ').trim()
        if (/^識別碼:/i.test(text)) info.DataCode = text.split(':')[1]?.trim() || info.DataCode
        else if (/^發行日期:/i.test(text)) {
          const d = text.split(':')[1]?.trim()
          if (d) { info.ReleaseDate = d; const y = parseInt(d.slice(0, 4), 10); if (y >= 1900) info.Year = y }
        } else if (/^長度:/i.test(text)) {
          const m = text.match(/(\d+)/)
          if (m) info.Duration = parseInt(m[1], 10)
        } else if (/^導演:/i.test(text)) info.Director = text.split(':')[1]?.trim() || undefined
        else if (/^製作商:/i.test(text)) info.Studio = $('p:contains("製作商") a').text().trim() || text.split(':')[1]?.trim() || undefined
        else if (/^發行商:/i.test(text)) info.Series = $('p:contains("發行商") a').text().trim() || text.split(':')[1]?.trim() || undefined
        else if (/^系列:/i.test(text)) info.Series = info.Series || $('p:contains("系列") a').text().trim() || text.split(':')[1]?.trim() || undefined
        else if (/^評分:/i.test(text)) {
          const m = text.match(/([\d.]+)/)
          if (m) info.Rating = parseFloat(m[1])
        }
      })

      $('p .genre, span.genre').each((_, g) => {
        const t = $(g).text().trim()
        if (t && info.Genre!.indexOf(t) === -1) info.Genre!.push(t)
      })

      $('.star-name, .avatar-box a').each((_, el) => {
        const name = $(el).text().trim()
        if (name && !info.ActorNames!.includes(name)) info.ActorNames!.push(name)
      })
      $('.avatar-box img').each((_, el) => {
        const src = $(el).attr('src')
        if (src && /^https?:/.test(src) && !info.ActressImageUrl!.includes(src)) info.ActressImageUrl!.push(src)
      })

      $('#sample-waterfall img, #sample-box img').each((_, el) => {
        const src = $(el).attr('src')
        if (src && /^https?:/.test(src)) info.ExtraImageUrl!.push(src)
      })

      if (!info.Title && !info.BigImageUrl) {
        return { success: false, error: 'Page parse empty, maybe blocked or invalid VID', logs, WebUrl: url, WebType: this.webType }
      }
      return info
    } catch (e: any) {
      return { success: false, error: e?.message || String(e), logs, WebUrl: url, WebType: this.webType }
    }
  }
}

export const busPlugin = new JavBusPlugin()
