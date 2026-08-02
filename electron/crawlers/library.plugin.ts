// JavLibrary 站点爬虫插件（骨架，🔍 后续按实际站点页面结构完善）
import * as cheerio from 'cheerio'
import type { CrawlerPlugin, CrawlerResult, CrawlerHeader, WebType } from '../services/crawler-service'
import { HttpClient } from '../utils/http-client'

export class JavLibraryPlugin implements CrawlerPlugin {
  webType: WebType = 'library'
  pluginID: string = 'library'
  baseUrl: string
  name: string = 'JavLibrary'
  version: string = '1.0.0'

  constructor(baseUrl = 'https://www.javlibrary.com') { this.baseUrl = baseUrl }

  isAvailable(dataInfo: { vid: string }): string | null {
    if (!dataInfo.vid) return 'VID is empty'
    if (/^FC2/i.test(dataInfo.vid)) return 'FC2 not supported by library'
    return null
  }

  private searchUrl(vid: string): string {
    // JavLibrary 搜索：/?s=VID&v=list&mode=1 （示例，🔍 以实际为准）
    return `${this.baseUrl}/cn/vl_searchbyid.php?keyword=${encodeURIComponent(vid.toUpperCase())}`
  }

  async getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult> {
    const logs: string[] = [`🔍 JavLibrary plugin (stub) for VID=${dataInfo.vid}`]
    try {
      const url = this.searchUrl(dataInfo.vid)
      logs.push(`GET ${url}`)
      const resp = await HttpClient.get(url, {
        timeout: header.timeout, headers: header.headers,
        userAgent: header.userAgent, ignoreCert: header.ignoreCert
      })
      logs.push(`HTTP ${resp.status}`)
      const $ = cheerio.load(resp.data)
      // 🔍 占位：实际需根据 JavLibrary 搜索结果 DOM 解析首条结果
      const first = $('.video a').first().attr('href')
      return {
        success: false,
        error: 'JavLibrary plugin: detail parsing not implemented (stub)',
        logs, WebUrl: first ? (this.baseUrl + first) : url, WebType: this.webType,
        DataCode: dataInfo.vid.toUpperCase()
      }
    } catch (e: any) {
      return { success: false, error: e?.message || String(e), logs, WebType: this.webType }
    }
  }
}

export const libraryPlugin = new JavLibraryPlugin()
