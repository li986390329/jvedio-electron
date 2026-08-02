// CrawlerService：Node 原生实现爬虫（替代外部 DLL 插件）
// 来源：Core/Net/VideoDownLoader.cs + Plugins/Crawler/* + Crawler/CrawlerServer.cs
import axios, { AxiosRequestConfig } from 'axios'
import { builtinPlugins } from '../crawlers'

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

// ========== 默认 UA & 请求封装（兼容导出，供插件使用）==========
export const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export function buildAxiosConfig(header: CrawlerHeader): AxiosRequestConfig {
  const cfg: AxiosRequestConfig = {
    timeout: (header.timeout ?? 10) * 1000,
    headers: {
      'User-Agent': header.userAgent || DEFAULT_UA,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8,ja;q=0.7',
      'Cache-Control': 'no-cache',
      ...(header.headers || {})
    } as any,
    validateStatus: () => true,
  }
  if (header.cookies) {
    (cfg.headers as any)['Cookie'] = header.cookies
  }
  if (header.ignoreCert) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const https = require('https')
    ;(cfg as any).httpsAgent = new https.Agent({ rejectUnauthorized: false })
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

// ========== 服务层 ==========
export class CrawlerService {
  private static instance: CrawlerService | null = null
  private plugins: Map<WebType, CrawlerPlugin> = new Map()

  private constructor() {
    // 从独立目录 crawlers/ 加载内置插件
    for (const p of builtinPlugins) {
      this.registerPlugin(p)
    }
  }

  static getInstance(): CrawlerService {
    if (!CrawlerService.instance) CrawlerService.instance = new CrawlerService()
    return CrawlerService.instance
  }

  registerPlugin(p: CrawlerPlugin): void {
    this.plugins.set(p.webType, p)
  }

  unregisterPlugin(webType: WebType): boolean {
    return this.plugins.delete(webType)
  }

  getPlugin(webType: WebType): CrawlerPlugin | undefined {
    return this.plugins.get(webType)
  }

  listPlugins(): CrawlerPlugin[] {
    return Array.from(this.plugins.values())
  }

  listSupportedSites(): { site: WebType; name: string; version: string; enabled: boolean; pluginID: string; baseUrl: string }[] {
    const map: Record<WebType, string> = { bus: 'JavBus', db: 'JavDB', library: 'JavLibrary', fc2: 'FC2' }
    const result: any[] = []
    for (const p of this.plugins.values()) {
      const anyP = p as any
      result.push({
        site: p.webType,
        name: map[p.webType] || anyP.name || p.webType,
        version: anyP.version || '1.0.0',
        enabled: true,
        pluginID: p.pluginID,
        baseUrl: p.baseUrl
      })
    }
    return result
  }

  detectSiteByVID(vid: string): WebType | null {
    if (!vid) return null
    if (/^FC2/i.test(vid)) return 'fc2'
    return 'bus'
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
    // 对每个 enabled 的插件按顺序尝试，成功一个立即返回
    const order: WebType[] = ['bus', 'db', 'library', 'fc2']
    const detected = this.detectSiteByVID(vid)
    const tries: WebType[] = detected
      ? [detected, ...order.filter(o => o !== detected)]
      : order
    const hdr = header || this.buildDefaultHeader()
    let lastErr: CrawlerResult | null = null
    for (const site of tries) {
      const p = this.plugins.get(site)
      if (!p) continue
      const reason = p.isAvailable({ vid })
      if (reason) continue
      const r = await p.getInfo(hdr, { vid })
      if (r.success) return r
      lastErr = r
    }
    return lastErr || { success: false, error: `所有站点均未能抓取 VID=${vid}` }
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
        const r = webType && it.webType
          ? await this.fetch(webType, { vid: it.vid, header })
          : await this.autoFetch(it.vid, header)
        results.push(r)
      } catch (e: any) {
        results.push({ success: false, error: e?.message || String(e) })
      }
      if (i < items.length - 1) {
        const [lo, hi] = perItemDelay
        const delay = lo + Math.random() * (hi - lo)
        await new Promise(r => setTimeout(r, delay))
      }
    }
    return results
  }

  async downloadImage(url: string, savePath: string, opts?: { headers?: Record<string, string>; timeout?: number }): Promise<boolean> {
    // 复用 download-service（避免循环依赖：运行时 require）
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { downloadService } = require('./download-service')
      return await downloadService.downloadImage({
        url, savePath,
        headers: opts?.headers,
        timeout: opts?.timeout,
        skipExist: false
      })
    } catch {
      return false
    }
  }

  buildDefaultHeader(): CrawlerHeader {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { ConfigService } = require('./config-service')
      const proxyCfg = ConfigService.read?.('ProxyConfig') ?? ConfigService.get?.('ProxyConfig', {}) ?? {}
      return {
        userAgent: DEFAULT_UA,
        timeout: proxyCfg.HttpTimeout || 10,
        ignoreCert: ConfigService.get?.('WindowConfig.Settings.IgnoreCertVal', true) ?? true,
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
