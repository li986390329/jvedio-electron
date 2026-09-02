// CrawlerService：Node 原生实现爬虫（替代外部 DLL 插件）
// 来源：Core/Net/VideoDownLoader.cs + Plugins/Crawler/* + Crawler/CrawlerServer.cs
import { builtinPlugins } from '../crawlers'
import { downloadService as _downloadService } from './download-service'
import { ConfigService as _ConfigService } from './config-service'
import { logService } from './log-service'
import { HttpClient } from '../utils/http-client'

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

export interface ActorCrawlResult {
  success: boolean
  error?: string
  logs?: string[]
  /** 演员名（站点侧标准化后的名字） */
  name?: string
  /** 头像远程地址 */
  imageUrl?: string
  /** 生日，形如 1990-01-01 */
  birthday?: string
  /** 年龄 */
  age?: number
  /** 身高 cm */
  height?: number
  /** 体重 kg */
  weight?: number
  /** 血型，如 A/B/O/AB */
  bloodType?: string
  /** 罩杯，单字母 A~Z */
  cup?: string
  /** 国家 */
  country?: string
  /** 民族 */
  nation?: string
  /** 出生地 */
  birthplace?: string
  /** 爱好 */
  hobby?: string
  /** 性别：1 女 2 男 0 未知（与数据库 Gender 枚举对齐） */
  gender?: number
  /** 三围，形如 "B-W-H" */
  measurements?: string
  /** 站点演员页 URL */
  webUrl?: string
  /** 来源站点 */
  webType?: string
}

export interface CrawlerPlugin {
  webType: WebType
  baseUrl: string
  pluginID: string
  isAvailable(dataInfo: { vid: string }): string | null
  getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult>
  /**
   * 按演员名抓取演员资料（头像 + 生平字段）。
   * 可选实现：未实现的站点不会入选 autoFetch 的演员抓取候选。
   */
  getActorInfo?(header: CrawlerHeader, data: { name: string }): Promise<ActorCrawlResult>
}

export interface BatchProgress { current: number; total: number; currentVid: string }

// ========== 默认 UA & 请求封装（兼容导出，供插件使用）==========
export const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export function httpGet(url: string, header: CrawlerHeader = {}): Promise<{ data: string; status: number; headers: any }> {
  // 统一走 HttpClient（保证代理/超时/重试/日志一致）
  return HttpClient.get(url, {
    timeout: header.timeout,
    headers: header.cookies ? { Cookie: header.cookies, ...(header.headers || {}) } : header.headers,
    userAgent: header.userAgent,
    ignoreCert: header.ignoreCert,
    proxy: header.proxy,
    retries: 2
  })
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
    return 'library'
  }

  async fetch(site: WebType, data: { vid: string; header?: CrawlerHeader }): Promise<CrawlerResult> {
    const t0 = Date.now()
    const plugin = this.plugins.get(site)
    logService.info('CrawlerService', `[fetch] site=${site} vid=${data.vid}`)
    if (!plugin) {
      logService.error('CrawlerService', `[fetch] Plugin ${site} not implemented`)
      return { success: false, error: `Plugin ${site} not implemented` }
    }
    const reason = plugin.isAvailable({ vid: data.vid })
    if (reason) {
      logService.warn('CrawlerService', `[fetch] ${site} 不可用：${reason}`)
      return { success: false, error: reason }
    }
    const header = data.header || this.buildDefaultHeader()
    const r = await plugin.getInfo(header, { vid: data.vid })
    logService.info('CrawlerService', `[fetch] ${site} vid=${data.vid} 结果=${r.success ? '成功' : '失败'} 耗时=${Date.now() - t0}ms${r.error ? ` 错误=${r.error}` : ''}`)
    return r
  }

  async autoFetch(vid: string, header?: CrawlerHeader): Promise<CrawlerResult> {
    // 对每个 enabled 的插件按顺序尝试，成功一个立即返回
    const order: WebType[] = ['library','db','bus','fc2']
    const detected = this.detectSiteByVID(vid)
    const tries: WebType[] = detected
      ? [detected, ...order.filter(o => o !== detected)]
      : order
    const hdr = header || this.buildDefaultHeader()
    logService.info('CrawlerService', `[autoFetch] vid=${vid} 尝试顺序=${tries.join(',')}`)
    let lastErr: CrawlerResult | null = null
    for (const site of tries) {
      const p = this.plugins.get(site)
      if (!p) continue
      const reason = p.isAvailable({ vid })
      if (reason) { logService.debug('CrawlerService', `[autoFetch] ${site} 跳过：${reason}`); continue }
      const t0 = Date.now()
      logService.info('CrawlerService', `[autoFetch] 尝试 ${site} vid=${vid}`)
      const r = await p.getInfo(hdr, { vid })
      logService.info('CrawlerService', `[autoFetch] ${site} 结果=${r.success ? '成功' : '失败'} 耗时=${Date.now() - t0}ms${r.error ? ` 错误=${r.error}` : ''}`)
      if (r.success) return r
      lastErr = r
    }
    logService.error('CrawlerService', `[autoFetch] 所有站点均未能抓取 VID=${vid}，最后错误=${lastErr?.error || '未知'}`)
    return lastErr || { success: false, error: `所有站点均未能抓取 VID=${vid}` }
  }

  async fetchActor(site: WebType | 'auto', name: string, header?: CrawlerHeader): Promise<ActorCrawlResult> {
    const hdr = header || this.buildDefaultHeader()
    const t0 = Date.now()
    const tries: WebType[] = site === 'auto'
      ? (['library', 'db', 'bus', 'fc2'] as WebType[])
      : [site]
    logService.info('CrawlerService', `[fetchActor] name=${name} 尝试顺序=${tries.join(',')}`)
    let lastErr: ActorCrawlResult | null = null
    for (const s of tries) {
      const p = this.plugins.get(s)
      if (!p || typeof p.getActorInfo !== 'function') {
        logService.debug('CrawlerService', `[fetchActor] ${s} 不支持演员抓取，跳过`)
        continue
      }
      const t1 = Date.now()
      logService.info('CrawlerService', `[fetchActor] 尝试 ${s} name=${name}`)
      try {
        const r = await p.getActorInfo(hdr, { name })
        if (r.success) {
          logService.info('CrawlerService', `[fetchActor] ${s} 成功 name=${name} 耗时=${Date.now() - t1}ms`)
          return r
        }
        lastErr = r
      } catch (e: any) {
        lastErr = { success: false, error: e?.message || String(e) }
      }
    }
    logService.error('CrawlerService', `[fetchActor] 所有站点均未能抓取演员=${name}，最后错误=${lastErr?.error || '未知'}`)
    return lastErr || { success: false, error: `所有站点均未能抓取演员=${name}` }
  }

  async fetchBatch(items: { vid: string; webType?: WebType }[], header?: CrawlerHeader,
    onProgress?: (p: BatchProgress) => void,
    perItemDelay = [50, 3050] as [number, number]
  ): Promise<CrawlerResult[]> {
    const results: CrawlerResult[] = []
    logService.info('CrawlerService', `[fetchBatch] 开始，共 ${items.length} 条`)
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
      logService.info('CrawlerService', `[fetchBatch] ${i + 1}/${items.length} vid=${it.vid} => ${results[i].success ? '成功' : '失败: ' + (results[i].error || '')}`)
      if (i < items.length - 1) {
        const [lo, hi] = perItemDelay
        const delay = lo + Math.random() * (hi - lo)
        await new Promise(r => setTimeout(r, delay))
      }
    }
    return results
  }

  async downloadImage(url: string, savePath: string, opts?: { headers?: Record<string, string>; timeout?: number }): Promise<boolean> {
    // 复用 download-service（静态 import，Vite 打包时会被分析）
    try {
      return await _downloadService.downloadImage({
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
      const proxyCfg = (_ConfigService as any).read?.('ProxyConfig') ?? (_ConfigService as any).get?.('ProxyConfig', {}) ?? {}
      const ignoreCert = (_ConfigService as any).get?.('WindowConfig.Settings.IgnoreCertVal', true)
      const proxyEnabled = proxyCfg.ProxyMode === 2 && proxyCfg.Server
      const modeDesc = proxyCfg.ProxyMode === 2 ? '自定义' : proxyCfg.ProxyMode === 1 ? '系统（未实现自动转发，将直连）' : '关闭'
      logService.info('CrawlerService', `[header] 代理模式=${proxyCfg.ProxyMode ?? 0}(${modeDesc}) Server=${proxyCfg.Server || '无'} HttpTimeout=${proxyCfg.HttpTimeout ?? '默认10'} => 代理${proxyEnabled ? '启用' : '未启用（直连）'}`)
      return {
        userAgent: DEFAULT_UA,
        timeout: proxyCfg.HttpTimeout || 10,
        ignoreCert: ignoreCert === undefined ? true : !!ignoreCert,
        proxy: proxyEnabled ? {
          enabled: true,
          type: proxyCfg.ProxyType === 1 ? 'socks' : 'http',
          host: proxyCfg.Server!,
          port: proxyCfg.Port || (proxyCfg.ProxyType === 1 ? 1080 : 8080),
          username: proxyCfg.UserName || undefined,
          password: proxyCfg.Password || undefined,
        } : undefined
      }
    } catch (e: any) {
      logService.warn('CrawlerService', `[header] 读取配置失败，使用默认：${e?.message || e}`)
      return { userAgent: DEFAULT_UA, timeout: 10, ignoreCert: true }
    }
  }
}

export const crawlerService = CrawlerService.getInstance()
