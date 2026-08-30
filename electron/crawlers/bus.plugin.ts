// JavBus 站点爬虫插件（独立文件，主服务通过 CrawlerPlugin 接口加载）
// 来源：Document/爬虫插件示例/bus/* + 旧版 crawler-service.ts 中内联实现
import * as cheerio from 'cheerio'
import type { CrawlerPlugin, CrawlerResult, CrawlerHeader, WebType } from '../services/crawler-service'
import { HttpClient } from '../utils/http-client'
import { logService } from '../services/log-service'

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
    const t0 = Date.now()
    const push = (m: string): void => { logs.push(m); logService.info('CrawlerBus', m) }
    push(`[开始] 刮削 VID=${dataInfo.vid} URL=${url}`)
    push(`[请求配置] 超时=${header.timeout ?? 10}s 代理=${header.proxy?.enabled ? `${header.proxy.type}://${header.proxy.host}:${header.proxy.port}` : '未配置'}`)
    try {
      const resp = await HttpClient.get(url, {
        timeout: header.timeout,
        headers: header.headers,
        userAgent: header.userAgent,
        ignoreCert: header.ignoreCert,
        proxy: header.proxy,          // 【修复】此前遗漏：代理配置未传给 HttpClient → 直连被墙站点导致挂起
        retries: 2
      })
      push(`[响应] HTTP ${resp.status}（${Date.now() - t0}ms，${String(resp.data).length}B）`)
      if (resp.status !== 200) {
        push(`[失败] 非 200 状态码，跳过解析`)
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
      if (info.Title) push(`[解析] Title=${info.Title}`)
      else push('[解析] 未找到 h3 Title')

      const bigImg = $('.bigImage img').attr('src') || $('a.bigImage img').attr('src')
      if (bigImg) { info.BigImageUrl = bigImg; push(`[解析] BigImageUrl=${bigImg}`) }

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

      push(`[解析完成] 字段数: Title=${info.Title ? 1 : 0} BigImg=${info.BigImageUrl ? 1 : 0} Date=${info.ReleaseDate || '-'} 演员=${info.ActorNames!.length} 类型=${info.Genre!.length} 样图=${info.ExtraImageUrl!.length} 总耗时=${Date.now() - t0}ms`)
      if (!info.Title && !info.BigImageUrl) {
        push('[失败] 页面解析为空（可能被拦截/封禁或 VID 无效），仅 Title/BigImageUrl 均为空时判定')
        return { success: false, error: 'Page parse empty, maybe blocked or invalid VID', logs, WebUrl: url, WebType: this.webType }
      }
      return info
    } catch (e: any) {
      const dur = Date.now() - t0
      push(`[异常] 请求失败（${dur}ms）：${e?.message || String(e)}`)
      return { success: false, error: e?.message || String(e), logs, WebUrl: url, WebType: this.webType }
    }
  }
}

export const busPlugin = new JavBusPlugin()
