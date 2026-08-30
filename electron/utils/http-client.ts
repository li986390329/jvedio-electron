// HttpClient：网络请求封装（axios + 代理/超时/UA/重试）
// 来源：Core/Net/ + CrawlerHeader.cs + CrawlerServer.cs:128-152
import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios'
import * as fs from 'fs'
import * as path from 'path'
import * as dns from 'dns'
import { logService } from '../services/log-service'

export type ProxyMode = 0 | 1 | 2  // None=0 / System=1 / Custom=2
export type ProxyType = 0 | 1     // HTTP=0 / SOCKS=1

export interface ProxyConfig {
  ProxyMode: ProxyMode
  ProxyType?: ProxyType
  Server?: string
  Port?: number
  UserName?: string
  Password?: string
}

/**
 * 统一代理描述（归一化两种传入结构后的结果）
 * - ProxyConfig 结构：{ ProxyMode, ProxyType, Server, Port, UserName, Password }
 * - CrawlerHeader.proxy 结构：{ enabled, type: 'http'|'socks', host, port, username, password }
 */
export interface NormalizedProxy {
  enabled: boolean
  type: 'http' | 'socks'
  host: string
  port: number
  username?: string
  password?: string
}

export interface HttpClientOptions {
  /** 兼容两种代理结构：ProxyConfig 或 {enabled,type,host,port,...} */
  proxy?: Partial<ProxyConfig> & Partial<NormalizedProxy> & { enabled?: boolean }
  timeout?: number          // 秒，默认 10
  headers?: Record<string, string>
  userAgent?: string
  ignoreCert?: boolean
  retries?: number          // 重试次数，默认 2
  retryDelay?: number       // 重试间隔 ms，默认 1000
  dnsPrecheck?: boolean     // 是否在直连时先做 DNS 预检，默认 true
}

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

/** 归一化代理配置：兼容 ProxyConfig 与 CrawlerHeader.proxy 两种结构 */
function normalizeProxy(opts: HttpClientOptions): NormalizedProxy | null {
  const p = opts.proxy
  if (!p) return null

  // 结构一：CrawlerHeader.proxy = { enabled, type:'http'|'socks', host, port, username, password }
  if (p.enabled === true && p.host) {
    return {
      enabled: true,
      type: p.type === 'socks' ? 'socks' : 'http',
      host: p.host,
      port: p.port || (p.type === 'socks' ? 1080 : 8080),
      username: p.username,
      password: p.password,
    }
  }

  // 结构二：ProxyConfig = { ProxyMode, ProxyType, Server, Port, UserName, Password }
  if ((p as any).ProxyMode === 2 && (p as any).Server) {
    return {
      enabled: true,
      type: (p as any).ProxyType === 1 ? 'socks' : 'http',
      host: (p as any).Server,
      port: (p as any).Port || ((p as any).ProxyType === 1 ? 1080 : 8080),
      username: (p as any).UserName,
      password: (p as any).Password,
    }
  }

  return null
}

function buildAxiosConfig(opts: HttpClientOptions): AxiosRequestConfig {
  const cfg: AxiosRequestConfig = {
    timeout: (opts.timeout ?? 10) * 1000,
    headers: {
      'User-Agent': opts.userAgent || DEFAULT_UA,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8,ja;q=0.7',
      'Cache-Control': 'no-cache',
      ...(opts.headers || {})
    } as any,
    validateStatus: () => true,
  }

  if (opts.ignoreCert) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const https = require('https')
    ;(cfg as any).httpsAgent = new https.Agent({ rejectUnauthorized: false })
  }

  const proxy = normalizeProxy(opts)
  if (proxy && proxy.enabled) {
    if (proxy.type === 'http') {
      // HTTP 代理
      cfg.proxy = {
        host: proxy.host,
        port: proxy.port,
        auth: proxy.username ? { username: proxy.username, password: proxy.password || '' } : undefined
      }
      logService.debug('HttpClient', `[proxy] HTTP ${proxy.host}:${proxy.port}`)
    } else {
      // SOCKS 代理：尝试 socks-proxy-agent
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { SocksProxyAgent } = require('socks-proxy-agent')
        const auth = proxy.username ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password || '')}@` : ''
        const socksUrl = `socks://${auth}${proxy.host}:${proxy.port}`
        const agent = new SocksProxyAgent(socksUrl)
        ;(cfg as any).httpAgent = agent
        ;(cfg as any).httpsAgent = agent
        cfg.proxy = false as any
        logService.debug('HttpClient', `[proxy] SOCKS ${proxy.host}:${proxy.port}`)
      } catch (e: any) {
        logService.error('HttpClient', `SOCKS proxy agent 初始化失败（将直连）: ${e?.message || e}`)
      }
    }
  }

  return cfg
}

/** DNS 预检：直连模式下域名无法解析时快速失败，给出明确提示 */
async function dnsPrecheck(url: string): Promise<void> {
  try {
    const host = new URL(url).hostname
    await dns.promises.lookup(host)
  } catch (e: any) {
    const host = (() => { try { return new URL(url).hostname } catch { return url } })()
    const err = new Error(`域名解析失败 ${host}（${e?.code || e?.message || e}）。请检查网络连接，或在设置中配置代理后重试`)
    ;(err as any).dnsFail = true
    throw err
  }
}

function describeTimeout(opts: HttpClientOptions): number {
  return (opts.timeout ?? 10) * 1000
}

async function withRetry<T>(
  fn: () => Promise<T>,
  retries: number,
  retryDelay: number,
  shouldRetry?: (e: unknown) => boolean
): Promise<T> {
  let lastErr: unknown = null
  const total = (retries ?? 2) + 1
  for (let i = 0; i < total; i++) {
    try {
      return await fn()
    } catch (e) {
      lastErr = e
      if (i >= total - 1) break
      if (shouldRetry && !shouldRetry(e)) break
      // 非 2xx 状态码不重试（由 validateStatus 放行，业务自行判断）
      await sleep(retryDelay ?? 1000)
    }
  }
  throw lastErr
}

export class HttpClient {
  static readonly DEFAULT_UA = DEFAULT_UA

  static create(opts: HttpClientOptions = {}): AxiosInstance {
    return axios.create(buildAxiosConfig(opts))
  }

  /**
   * GET 请求（文本）
   */
  static async get(url: string, opts: HttpClientOptions = {}): Promise<{ data: string; status: number; headers: any }> {
    const cfg = buildAxiosConfig(opts)
    const retries = opts.retries ?? 2
    const proxy = normalizeProxy(opts)
    const proxyDesc = proxy && proxy.enabled ? `${proxy.type}://${proxy.host}:${proxy.port}` : '直连'
    logService.info('HttpClient', `GET ${url} | 超时=${describeTimeout(opts)}ms 重试=${retries} 代理=${proxyDesc}`)

    // 直连时 DNS 预检，快速定位“域名解析失败”
    if ((opts.dnsPrecheck ?? true) && !(proxy && proxy.enabled)) {
      await dnsPrecheck(url)
    }

    const t0 = Date.now()
    let lastStatus = -1
    return withRetry(async () => {
      const r: AxiosResponse = await axios.get(url, { ...cfg, responseType: 'text', transformResponse: [(d) => d] })
      lastStatus = r.status
      logService.debug('HttpClient', `GET ${url} → HTTP ${r.status} (${Date.now() - t0}ms, ${String(r.data).length}B)`)
      return { data: r.data as string, status: r.status, headers: r.headers }
    }, retries, opts.retryDelay ?? 1000, (e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e)
      logService.warn('HttpClient', `GET ${url} 第 ${retries} 次重试中：${msg}`)
      return true
    }).catch((e: any) => {
      const dur = Date.now() - t0
      const brief = { url, status: lastStatus, durMs: dur, error: e?.message || String(e), code: e?.code }
      logService.error('HttpClient', `GET 失败 ${url} | 耗时=${dur}ms 最后状态=${lastStatus} 错误=${e?.message || e}`)
      throw Object.assign(new Error(`请求失败 ${url}（${e?.code || e?.message || e}），耗时 ${dur}ms`), brief)
    })
  }

  /**
   * GET 请求（JSON）
   */
  static async getJson<T = any>(url: string, opts: HttpClientOptions = {}): Promise<{ data: T; status: number; headers: any }> {
    const cfg = buildAxiosConfig(opts)
    const retries = opts.retries ?? 2
    const proxy = normalizeProxy(opts)
    const proxyDesc = proxy && proxy.enabled ? `${proxy.type}://${proxy.host}:${proxy.port}` : '直连'
    logService.info('HttpClient', `GET(JSON) ${url} | 超时=${describeTimeout(opts)}ms 重试=${retries} 代理=${proxyDesc}`)

    if ((opts.dnsPrecheck ?? true) && !(proxy && proxy.enabled)) {
      await dnsPrecheck(url)
    }

    const t0 = Date.now()
    let lastStatus = -1
    return withRetry(async () => {
      const r: AxiosResponse = await axios.get(url, cfg)
      lastStatus = r.status
      logService.debug('HttpClient', `GET(JSON) ${url} → HTTP ${r.status} (${Date.now() - t0}ms)`)
      return { data: r.data as T, status: r.status, headers: r.headers }
    }, retries, opts.retryDelay ?? 1000, (e: unknown) => {
      logService.warn('HttpClient', `GET(JSON) ${url} 重试中：${e instanceof Error ? e.message : String(e)}`)
      return true
    }).catch((e: any) => {
      const dur = Date.now() - t0
      logService.error('HttpClient', `GET(JSON) 失败 ${url} | 耗时=${dur}ms 最后状态=${lastStatus} 错误=${e?.message || e}`)
      throw e
    })
  }

  /**
   * 下载文件到本地路径
   */
  static async download(url: string, savePath: string, opts: HttpClientOptions & { onProgress?: (loaded: number, total: number) => void } = {}): Promise<boolean> {
    const dir = path.dirname(savePath)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })

    const cfg: AxiosRequestConfig = {
      ...buildAxiosConfig(opts),
      responseType: 'stream',
    }

    return withRetry(async () => {
      const resp = await axios.get(url, {
        ...cfg,
        onDownloadProgress: (pe: any) => {
          if (opts.onProgress && pe.total) opts.onProgress(pe.loaded, pe.total)
        }
      })
      const writer = fs.createWriteStream(savePath)
      resp.data.pipe(writer)
      await new Promise<void>((resolve, reject) => {
        writer.on('finish', () => resolve())
        writer.on('error', reject)
      })
      return fs.existsSync(savePath) && fs.statSync(savePath).size > 0
    }, opts.retries ?? 2, opts.retryDelay ?? 1000)
  }

  /**
   * 下载图片（带 Referer，适用于 JavBus 等防盗链站点）
   */
  static async downloadImage(url: string, savePath: string, opts: HttpClientOptions = {}): Promise<boolean> {
    let origin = ''
    try { origin = new URL(url).origin + '/' } catch {}
    return HttpClient.download(url, savePath, {
      ...opts,
      headers: {
        Referer: origin,
        Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        ...(opts.headers || {})
      }
    })
  }
}

// ========== 视频/图片扩展名（ScanTask.cs:24-25）==========
export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  '3g2','3gp','3gp2','3gpp','amr','amv','asf','avi','bdmv','bik','d2v','divx','drc','dsa','dsm','dss','dsv','evo',
  'f4v','flc','fli','flic','flv','hdmov','ifo','ivf','m1v','m2p','m2t','m2ts','m2v','m4b','m4p','m4v','mkv','mp2v',
  'mp4','mp4v','mpe','mpeg','mpg','mpls','mpv2','mpv4','mov','mts','ogm','ogv','pss','pva','qt','ram','ratdvd','rm',
  'rmm','rmvb','roq','rpm','smil','smk','swf','tp','tpr','ts','vob','vp6','webm','wm','wmp','wmv'
])

export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'png','jpg','jpeg','bmp','jpe','ico','gif','webp','tiff','tif'
])

export function isVideoFile(fileName: string): boolean {
  const ext = path.extname(fileName).slice(1).toLowerCase()
  return VIDEO_EXTENSIONS.has(ext)
}

export function isImageFile(fileName: string): boolean {
  const ext = path.extname(fileName).slice(1).toLowerCase()
  return IMAGE_EXTENSIONS.has(ext)
}
