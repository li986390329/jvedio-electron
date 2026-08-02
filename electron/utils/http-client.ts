// HttpClient：网络请求封装（axios + 代理/超时/UA/重试）
// 来源：Core/Net/ + CrawlerHeader.cs + CrawlerServer.cs:128-152
import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios'
import * as fs from 'fs'
import * as path from 'path'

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

export interface HttpClientOptions {
  proxy?: ProxyConfig
  timeout?: number          // 秒，默认 10
  headers?: Record<string, string>
  userAgent?: string
  ignoreCert?: boolean
  retries?: number          // 重试次数，默认 2
  retryDelay?: number       // 重试间隔 ms，默认 1000
}

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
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

  if (opts.proxy?.ProxyMode === 2 && opts.proxy.Server) {
    const p = opts.proxy
    if ((p.ProxyType ?? 0) === 0) {
      // HTTP 代理
      cfg.proxy = {
        host: p.Server!,
        port: p.Port ?? 8080,
        auth: p.UserName ? { username: p.UserName, password: p.Password || '' } : undefined
      }
    } else {
      // SOCKS 代理：尝试 socks-proxy-agent
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { SocksProxyAgent } = require('socks-proxy-agent')
        const auth = p.UserName ? `${encodeURIComponent(p.UserName)}:${encodeURIComponent(p.Password || '')}@` : ''
        const socksUrl = `socks://${auth}${p.Server}:${p.Port ?? 1080}`
        const agent = new SocksProxyAgent(socksUrl)
        ;(cfg as any).httpAgent = agent
        ;(cfg as any).httpsAgent = agent
        cfg.proxy = false as any
      } catch {
        // socks-proxy-agent 不可用时 fallback 到不设置代理
      }
    }
  }

  return cfg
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
    return withRetry(async () => {
      const r: AxiosResponse = await axios.get(url, { ...cfg, responseType: 'text', transformResponse: [(d) => d] })
      return { data: r.data as string, status: r.status, headers: r.headers }
    }, opts.retries ?? 2, opts.retryDelay ?? 1000)
  }

  /**
   * GET 请求（JSON）
   */
  static async getJson<T = any>(url: string, opts: HttpClientOptions = {}): Promise<{ data: T; status: number; headers: any }> {
    const cfg = buildAxiosConfig(opts)
    return withRetry(async () => {
      const r: AxiosResponse = await axios.get(url, cfg)
      return { data: r.data as T, status: r.status, headers: r.headers }
    }, opts.retries ?? 2, opts.retryDelay ?? 1000)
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
