// JavDB 站点爬虫插件（骨架，🔍 后续按实际站点页面结构完善）
import * as cheerio from 'cheerio'
import type { CrawlerPlugin, CrawlerResult, CrawlerHeader, WebType } from '../services/crawler-service'
import { HttpClient } from '../utils/http-client'

export class JavDbPlugin implements CrawlerPlugin {
  webType: WebType = 'db'
  pluginID: string = 'db'
  baseUrl: string
  name: string = 'JavDB'
  version: string = '1.0.0'

  constructor(baseUrl = 'https://javdb.com') { this.baseUrl = baseUrl }

  isAvailable(dataInfo: { vid: string }): string | null {
    if (!dataInfo.vid) return 'VID is empty'
    if (/^FC2/i.test(dataInfo.vid)) return 'FC2 not supported by db'
    return null
  }

  private searchUrl(vid: string): string {
    return `${this.baseUrl}/search?q=${encodeURIComponent(vid.toUpperCase())}&f=all`
  }

  async getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult> {
    const logs: string[] = [`🔍 JavDB plugin (stub) for VID=${dataInfo.vid}`]
    try {
      // 🔍 步骤：搜索 → 跳转详情页 → 解析字段
      const search = this.searchUrl(dataInfo.vid)
      logs.push(`GET ${search}`)
      const resp = await HttpClient.get(search, {
        timeout: header.timeout, headers: header.headers,
        userAgent: header.userAgent, ignoreCert: header.ignoreCert
      })
      logs.push(`HTTP ${resp.status}`)
      // 🔍 以下占位：实际需根据 JavDB 搜索页 DOM 结构解析首条结果链接并跳转
      const $ = cheerio.load(resp.data)
      const firstResult = $('a[href*="/v/"]').first().attr('href')
      if (!firstResult) {
        return { success: false, error: 'JavDB: No search result (stub)', logs, WebType: this.webType }
      }
      return {
        success: false,
        error: 'JavDB plugin: detail parsing not implemented (stub)',
        logs, WebUrl: this.baseUrl + firstResult, WebType: this.webType,
        DataCode: dataInfo.vid.toUpperCase()
      }
    } catch (e: any) {
      return { success: false, error: e?.message || String(e), logs, WebType: this.webType }
    }
  }
}

export const dbPlugin = new JavDbPlugin()
