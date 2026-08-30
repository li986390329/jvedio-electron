// FC2 Adult 站点爬虫插件（骨架，🔍 后续按实际站点页面结构完善）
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

  constructor(baseUrl = 'https://adult.contents.fc2.com') { this.baseUrl = baseUrl }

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

  async getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult> {
    const logs: string[] = []
    const push = (m: string): void => { logs.push(m); logService.info('CrawlerFc2', m) }
    push(`🔍 FC2 plugin (stub) for VID=${dataInfo.vid}`)
    try {
      const url = this.detailUrl(dataInfo.vid)
      const t0 = Date.now()
      push(`GET ${url}`)
      const resp = await HttpClient.get(url, {
        timeout: header.timeout, headers: header.headers,
        userAgent: header.userAgent, ignoreCert: header.ignoreCert,
        proxy: header.proxy,          // 【修复】代理配置必须传给 HttpClient
        retries: 1
      })
      push(`HTTP ${resp.status}（${Date.now() - t0}ms）`)
      const $ = cheerio.load(resp.data)
      const title = $('h1').first().text().trim()
      if (title) push(`解析 Title=${title}`)
      else push('FC2 plugin: detail parsing not implemented (stub)')
      return {
        success: !!title,
        error: title ? undefined : 'FC2 plugin: detail parsing not implemented (stub)',
        logs, WebUrl: url, WebType: this.webType,
        Title: title || undefined,
        DataCode: this.extractContentId(dataInfo.vid)
      }
    } catch (e: any) {
      push(`异常: ${e?.message || String(e)}`)
      return { success: false, error: e?.message || String(e), logs, WebType: this.webType }
    }
  }
}

export const fc2Plugin = new FC2Plugin()
