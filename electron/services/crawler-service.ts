// CrawlerService：Node 原生实现爬虫（替代外部 DLL 插件）
// 来源：Core/Net/VideoDownLoader.cs + Plugins/Crawler/* + Crawler/CrawlerServer.cs
import axios, { AxiosRequestConfig } from 'axios'
import * as cheerio from 'cheerio'

export type WebType = 'bus' | 'db' | 'library' | 'fc2'

export interface CrawlerHeader {
  userAgent?: string
  cookies?: string
  headers?: Record<string, string>
  proxy?: {
    enabled: boolean
    type: 'http' | 'socks'
    host: string
    port: number
    username?: string
    password?: string
  }
  timeout?: number  // 秒
  ignoreCert?: boolean
}

export interface CrawlerResult {
  success: boolean
  error?: string
  logs?: string[]
  Title?: string
  ReleaseDate?: string
  Year?: number
  Duration?: number
  Studio?: string
  Series?: string
  Director?: string
  Genre?: string[]
  Country?: string
  Rating?: number
  ActorNames?: string[]
  ActorIds?: string[]
  ActressImageUrl?: string[]
  BigImageUrl?: string
  SmallImageUrl?: string
  ExtraImageUrl?: string[]
  WebUrl?: string
  WebType?: string
  DataCode?: string
  StatusCode?: number
  Header?: Record<string, string>
  Magnets?: { Link: string; Title: string; Size?: number }[]
}

export interface CrawlerPlugin {
  webType: WebType
  baseUrl: string
  pluginID: string
  isAvailable(dataInfo: { vid: string }): string | null
  getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult>
}

export interface BatchProgress { current: number; total: number; currentVid: string }

// ========== 默认 UA & 请求封装 ==========
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

function buildAxiosConfig(header: CrawlerHeader): AxiosRequestConfig {
  const cfg: AxiosRequestConfig = {
    timeout: (header.timeout ?? 10) * 1000,
    headers: {
      'User-Agent': header.userAgent || DEFAULT_UA,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8,ja;q=0.7',
      'Cache-Control': 'no-cache',
      ...(header.headers || {})
    } as any,
    validateStatus: () => true, // 所有 HTTP 状态都通过，自行检查
  }
  if (header.cookies) {
    (cfg.headers as any)['Cookie'] = header.cookies
  }
  if (header.ignoreCert) {
    (cfg as any).httpsAgent = new (require('https').Agent)({ rejectUnauthorized: false })
  }
  if (header.proxy?.enabled && header.proxy.host) {
    cfg.proxy = header.proxy.type === 'http' ? {
      host: header.proxy.host,
      port: header.proxy.port,
      auth: header.proxy.username ? {
        username: header.proxy.username,
        password: header.proxy.password || ''
      } : undefined
    } : undefined
    // 🔍 SOCKS 代理需要 socks-proxy-agent，此处简化，有 HTTP 时使用
  }
  return cfg
}

export function httpGet(url: string, header: CrawlerHeader = {}): Promise<{ data: string; status: number; headers: any }> {
  return axios.get(url, {
    ...buildAxiosConfig(header),
    responseType: 'text',
    transformResponse: [(d) => d]
  }).then(r => ({ data: r.data as string, status: r.status, headers: r.headers }))
}

// ========== JavBus 站实现（bus）🔍 ==========
class JavBusPlugin implements CrawlerPlugin {
  webType: WebType = 'bus'
  baseUrl: string
  pluginID: string = 'bus'
  constructor(baseUrl = 'https://www.javbus.com') { this.baseUrl = baseUrl }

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
      const resp = await httpGet(url, header)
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

      // 大封面
      const bigImg = $('.bigImage img').attr('src') || $('a.bigImage img').attr('src')
      if (bigImg) info.BigImageUrl = bigImg

      // 信息行：//div[@class="info"]/p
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

      // 类别（Genre）
      $('p .genre, span.genre').each((_, g) => {
        const t = $(g).text().trim()
        if (t && info.Genre!.indexOf(t) === -1) info.Genre!.push(t)
      })

      // 演员
      $('.star-name, .avatar-box a').each((_, el) => {
        const name = $(el).text().trim()
        if (name && !info.ActorNames!.includes(name)) info.ActorNames!.push(name)
      })
      $('.avatar-box img').each((_, el) => {
        const src = $(el).attr('src')
        if (src && /^https?:/.test(src) && !info.ActressImageUrl!.includes(src)) info.ActressImageUrl!.push(src)
      })

      // 缩略图（ExtraImage）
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

// ========== 服务层 ==========
export class CrawlerService {
  private static instance: CrawlerService | null = null
  private plugins: Map<WebType, CrawlerPlugin> = new Map()

  private constructor() {
    // 🔍 其他站点（db/library/fc2）按同样模式扩展，先实现 bus 一站
    this.registerPlugin(new JavBusPlugin())
  }

  static getInstance(): CrawlerService {
    if (!CrawlerService.instance) CrawlerService.instance = new CrawlerService()
    return CrawlerService.instance
  }

  registerPlugin(p: CrawlerPlugin): void {
    this.plugins.set(p.webType, p)
  }

  getPlugin(webType: WebType): CrawlerPlugin | undefined {
    return this.plugins.get(webType)
  }

  listSupportedSites(): { site: WebType; name: string; version: string; enabled: boolean; pluginID: string; baseUrl: string }[] {
    const map: Record<WebType, string> = { bus: 'JavBus', db: 'JavDB', library: 'JavLibrary', fc2: 'FC2' }
    const result: any[] = []
    for (const p of this.plugins.values()) {
      result.push({ site: p.webType, name: map[p.webType] || p.webType, version: '1.0.0', enabled: true, pluginID: p.pluginID, baseUrl: p.baseUrl })
    }
    return result
  }

  detectSiteByVID(vid: string): WebType | null {
    if (!vid) return null
    if (/^FC2/i.test(vid)) return 'fc2'
    return 'bus' // 🔍 默认先试 bus
  }

  async fetch(site: WebType, data: { vid: string; header?: CrawlerHeader }): Promise<CrawlerResult> {
    const plugin = this.plugins.get(site)
    if (!plugin) return { success: false, error: `Plugin ${site} not implemented` }
    const reason = plugin.isAvailable({ vid: data.vid })
    if (reason) return { success: false, error: reason }
    const header = data.header || this.buildDefaultHeader()
    return plugin.getInfo(header, { vid: data.vid })
  }

  async autoFetch(vid: string, header?: CrawlerHeader): Promise<CrawlerResult> {
    const site = this.detectSiteByVID(vid)
    if (!site) return { success: false, error: '无法识别站点' }
    return this.fetch(site, { vid, header })
  }

  async fetchBatch(items: { vid: string; webType?: WebType }[], header?: CrawlerHeader,
    onProgress?: (p: BatchProgress) => void,
    perItemDelay = [50, 3050] as [number, number]
  ): Promise<CrawlerResult[]> {
    const results: CrawlerResult[] = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      onProgress?.({ current: i + 1, total: items.length, currentVid: it.vid })
      const webType: WebType = (it.webType as WebType) || this.detectSiteByVID(it.vid) || 'bus'
      try {
        results.push(await this.fetch(webType, { vid: it.vid, header }))
      } catch (e: any) {
        results.push({ success: false, error: e?.message || String(e) })
      }
      // 防封：两项之间延迟
      if (i < items.length - 1) {
        const [lo, hi] = perItemDelay
        const delay = lo + Math.random() * (hi - lo)
        await new Promise(r => setTimeout(r, delay))
      }
    }
    return results
  }

  /**
   * 批量刮削 7 步（DownLoadTask.cs:411-498）：
   *  1.getDataInfo → 2.checkDataInfo(写video+urlcode+SaveNfo) → 3.downloadPoster(50ms) →
   *  4.downloadThumbnail(50ms) → 5.downloadActors → 6.downloadPreviews(500ms) → 7.完成(0-3000ms随机)
   * 🔍 实际调用方（IPC/UI）按需要组合调用；此处仅暴露分步原子方法 + 完整 run()
   */
  async downloadImage(url: string, savePath: string, opts?: { headers?: Record<string, string>; timeout?: number }): Promise<boolean> {
    const { downloadManager } = require('./task/download-manager')
    try {
      await new Promise<void>((resolve, reject) => {
        const taskId = downloadManager.addImageDownload(url, savePath)
        // 简化：轮询任务状态（最多 5min）
        let tries = 0
        const t = setInterval(() => {
          tries++
          const snap = downloadManager.listDownloads().find((s: any) => s.id === taskId)
          if (!snap || snap.status === 2) { clearInterval(t); resolve() }  // Completed
          else if (snap.status === 3 || snap.status === 4) { clearInterval(t); reject(new Error(snap.message || 'download failed')) }
          else if (tries > 600) { clearInterval(t); reject(new Error('timeout')) }
        }, 500)
      })
      const fs = require('fs')
      return fs.existsSync(savePath) && fs.statSync(savePath).size > 0
    } catch {
      return false
    }
  }

  buildDefaultHeader(): CrawlerHeader {
    const { ConfigService } = require('./config-service')
    try {
      const proxyCfg = ConfigService.read('ProxyConfig')
      return {
        userAgent: DEFAULT_UA,
        timeout: proxyCfg.HttpTimeout || 10,
        ignoreCert: ConfigService.get('WindowConfig.Settings.IgnoreCertVal', true),
        proxy: proxyCfg.ProxyMode === 2 && proxyCfg.Server ? {
          enabled: true,
          type: proxyCfg.ProxyType === 1 ? 'socks' : 'http',
          host: proxyCfg.Server!,
          port: proxyCfg.Port || 1080,
          username: proxyCfg.UserName || undefined,
          password: proxyCfg.Password || undefined,
        } : undefined
      }
    } catch {
      return { userAgent: DEFAULT_UA, timeout: 10, ignoreCert: true }
    }
  }
}

export const crawlerService = CrawlerService.getInstance()
