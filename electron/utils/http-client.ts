// HttpClient：网络请求封装（axios + 代理/超时/UA/重试）
// 来源：Core/Net/ + CrawlerHeader.cs + CrawlerServer.cs:128-152
import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios'
// electron.net 基于 Chromium 网络栈，与渲染进程 fetch 行为一致：
// 自动复用系统/会话代理、使用浏览器级 TLS 指纹，可绕过部分站点对直连 Node 客户端的 ECONNRESET / TLS 拦截。
import { app, net, session } from 'electron'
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
  /** 取消信号：传入后，在途请求可被立即中止（用于批量刮削取消） */
  signal?: AbortSignal
  /**
   * 静默模式：不写 info/warn/error 日志。
   * 用于「在线片源探测 / 预告片多节点取源」这类批量、失败属常态的请求 ——
   * 否则一个番号几十个境外站点超时会把日志刷屏，还会拖慢主进程（见 2026-11-04 卡死排查）。
   */
  quiet?: boolean
  /**
   * 内部：是否跳过站点网关 hook。仅用于启动预热探测——探测失败属常态，
   * 绝不能计入冷却（否则启动即把域名打成冷却）。业务请求默认走 hook。
   */
  skipGateway?: boolean
}

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

// ============ 站点网关 hook（顶层拦截，可选注册）============
// 目的：让镜像选路 / 健康上报 / IP 收集对「所有」请求自动生效，业务代码零配置。
// 依赖方向：HttpClient 不 import 网关（会循环依赖）；由网关在启动时注册一个 hook。
// 【零影响红线】未注册 hook 时所有方法行为与改动前逐字节一致；hook 内部对
// 非目标域名 / 健康域名必须原样返回 URL，只有目标域名进入冷却才替换 host。
export interface HttpClientGatewayHook {
  /** 发请求前选路：非目标域名或健康时原样返回 url；仅目标域名冷却时返回替换 host 后的 URL */
  pickUrl(url: string): string
  /** 请求结算：成功后清冷却、记录 IP；失败累计冷却。原样传入「选路后」的 URL */
  onSuccess(url: string, status: number, latencyMs: number): void
  onFailure(url: string): void
}
let gatewayHook: HttpClientGatewayHook | null = null
/** 由 site-gateway 在启动时注册；传 null 可卸载（测试用） */
export function setGatewayHook(hook: HttpClientGatewayHook | null): void {
  gatewayHook = hook
}
function gwPick(url: string): string {
  if (!gatewayHook) return url
  try { return gatewayHook.pickUrl(url) || url } catch { return url }
}
function gwSuccess(url: string, status: number, latencyMs: number): void {
  if (!gatewayHook) return
  try { gatewayHook.onSuccess(url, status, latencyMs) } catch { /* ignore */ }
}
function gwFailure(url: string): void {
  if (!gatewayHook) return
  try { gatewayHook.onFailure(url) } catch { /* ignore */ }
}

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

// ============ Electron net 传输层（浏览器网络栈，与渲染进程 fetch 同源）============
// 为什么需要：Node 的 https 客户端（axios 默认）访问境外 AV 站等常被重置连接
// （ECONNRESET）或被 TLS 指纹拦截，而渲染进程 fetch 正常——两者差异就在网络栈。
// electron.net 同样基于 Chromium 网络栈，自动使用系统/会话代理、浏览器级 TLS 指纹，
// 行为与渲染进程 fetch 一致，可解决“主进程直连超时 / ECONNRESET”。
// 仅当显式配置了自定义代理（ProxyMode=2）时退回 axios（net 不走自定义代理参数）。

let certVerifyDisabled = false
function ensureCertVerifyDisabled(): void {
  if (certVerifyDisabled) return
  try {
    session.defaultSession?.setCertificateVerifyProc((_req: any, cb: (r: number) => void) => {
      try { cb(0) } catch { /* ignore */ }
    })
    certVerifyDisabled = true
    logService.debug('HttpClient', '[net] 已关闭默认会话证书校验（ignoreCert）')
  } catch (e: any) {
    logService.warn('HttpClient', `[net] 设置证书校验失败：${e?.message || e}`)
  }
}

function absUrl(loc: string, base: string): string {
  try { return new URL(loc, base).toString() } catch { return loc }
}

/** 判断是否为取消错误（AbortSignal 触发或显式中止） */
function isAbortError(e: unknown): boolean {
  if (!e) return false
  const msg = e instanceof Error ? e.message : String(e)
  return /已被取消|已取消|abort|AbortError|ERR_ABORTED/i.test(msg)
}

// ============ 主进程 net 代理配置 ============
// 关键：net.request 使用 session.defaultSession，而本应用启动时从未配置过它的代理，
// 导致主进程走直连（日本 AV 站等会被 GFW 重置 → ERR_CONNECTION_RESET）。
// 渲染进程 fetch 能通，是因为 Chromium 默认读取系统代理。这里把同样的代理规则
// 显式应用到 defaultSession，使 net 与渲染进程对齐。
let proxyConfigured = false

/**
 * 依据应用代理配置初始化 defaultSession 代理：
 * - ProxyMode 0(无)/1(系统)：统一走「系统代理」——渲染进程能通即依赖它；
 * - ProxyMode 2(自定义)：按 http/socks 规则配置，并注册代理鉴权回调。
 * 传入 force=true 可重新应用（如用户修改代理设置后）。
 */
export async function configureNetProxy(
  cfg: { ProxyMode?: number; ProxyType?: number; Server?: string | null; Port?: number; UserName?: string | null; Password?: string | null },
  force = false,
): Promise<void> {
  if (proxyConfigured && !force) return
  proxyConfigured = true
  const mode = cfg?.ProxyMode ?? 1
  try {
    if (mode === 2 && cfg.Server) {
      const type = cfg.ProxyType === 1 ? 'socks' : 'http'
      const port = cfg.Port || (type === 'socks' ? 1080 : 8080)
      const rules = `${type}=${cfg.Server}:${port}`
      await session.defaultSession.setProxy({ proxyRules: rules, proxyBypassRules: 'localhost,127.0.0.1' })
      logService.info('HttpClient', `[net] 代理已应用(自定义)：${rules}`)
      if (cfg.UserName) {
        try {
          app.removeAllListeners('login')
          app.on('login', (_event: any, _wc: any, _req: any, _authInfo: any, callback: (u: string, p: string) => void) => {
            try { callback(cfg.UserName || '', cfg.Password || '') } catch { /* ignore */ }
          })
        } catch { /* ignore */ }
      }
    } else {
      // 0=None 或 1=System：都切到系统代理。主进程默认直连会被 GFW 重置，
      // 显式用系统代理即与渲染进程 fetch 行为对齐。
      await session.defaultSession.setProxy({ mode: 'system' })
      logService.info('HttpClient', '[net] 代理已应用(系统/直连回退) mode=system')
    }
  } catch (e: any) {
    logService.warn('HttpClient', `[net] 代理配置失败：${e?.message || e}`)
  }
}

/** net 请求头（UA / 语言 + 调用方自定义头） */
function netHeaders(opts: HttpClientOptions): Record<string, string> {
  return {
    'User-Agent': opts.userAgent || DEFAULT_UA,
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8,ja;q=0.7',
    ...(opts.headers || {}),
  }
}

interface NetResp { status: number; headers: Record<string, string[]>; data: Buffer }

/** 单次 net 请求（带超时与取消信号，超时/取消则 abort 并 reject） */
function oneNetRequest(
  url: string, method: string, headers: Record<string, string>, body: string | undefined, timeoutMs: number,
  signal?: AbortSignal,
): Promise<NetResp> {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let request: any
    const finish = (fn: () => void): void => {
      if (timer) clearTimeout(timer)
      if (signal) { try { signal.removeEventListener('abort', onAbort) } catch { /* ignore */ } }
      if (settled) return
      settled = true
      fn()
    }
    const onAbort = (): void => {
      try { request?.abort() } catch { /* ignore */ }
      finish(() => reject(new Error('net 请求已被取消')))
    }
    try {
      request = net.request({ url, method })
    } catch (e: any) {
      return reject(e)
    }
    if (signal) {
      if (signal.aborted) return reject(new Error('net 请求已被取消'))
      try { signal.addEventListener('abort', onAbort) } catch { /* ignore */ }
    }
    for (const [k, v] of Object.entries(headers)) {
      try { request.setHeader(k, v) } catch { /* 跳过非法头 */ }
    }
    // Electron 的 net.request 走 POST 时不带 Content-Length 会把 body 丢掉
    // （服务端收不到参数，表现为返回空结果而不是报错）。调用方通常不会自己算字节数，
    // 这里统一补上；注意必须用 byteLength 而不是 string.length（UTF-8 中文占 3 字节）。
    if (body && !hasHeader(headers, 'Content-Length')) {
      try { request.setHeader('Content-Length', String(Buffer.byteLength(body, 'utf8'))) } catch { /* ignore */ }
    }
    timer = setTimeout(() => {
      try { request.abort() } catch { /* ignore */ }
      finish(() => reject(new Error(`net 超时 ${timeoutMs}ms`)))
    }, timeoutMs)
    request.on('response', (response: any) => {
      const chunks: Buffer[] = []
      response.on('data', (c: Buffer) => chunks.push(c))
      response.on('end', () => finish(() => resolve({ status: response.statusCode, headers: response.headers || {}, data: Buffer.concat(chunks) })))
      response.on('error', (e: any) => finish(() => reject(e)))
    })
    request.on('error', (e: any) => finish(() => reject(e)))
    if (body) request.write(body)
    request.end()
  })
}

/** 头名是否已被调用方设置过（HTTP 头不区分大小写） */
function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase()
  return Object.keys(headers).some(k => k.toLowerCase() === lower)
}

/** net 请求 + 跟随重定向（301/302/303 转 GET，307/308 保留方法） */
async function netFetch(
  url: string, method: string, headers: Record<string, string>, body: string | undefined, timeoutMs: number, redirectsLeft = 5,
  signal?: AbortSignal, skipGateway = false,
): Promise<NetResp> {
  // 【网关顶层拦截】发请求前按 URL 选路：非目标域名/健康时原样，仅目标域名冷却时换镜像 host。
  const picked = skipGateway ? url : gwPick(url)
  const t0 = Date.now()
  let res: NetResp
  try {
    res = await oneNetRequest(picked, method, headers, body, timeoutMs, signal)
  } catch (e) {
    if (!skipGateway) gwFailure(picked)   // 网络层失败（超时/Reset/DNS）：累计冷却
    throw e
  }
  const code = res.status
  if (redirectsLeft > 0 && [301, 302, 303, 307, 308].includes(code)) {
    const locHdr = res.headers['location']
    const loc = Array.isArray(locHdr) ? locHdr[0] : (locHdr as any)
    if (loc) {
      const nextMethod = (code === 303 || code === 301 || code === 302) ? 'GET' : method
      const nextBody = nextMethod === 'GET' ? undefined : body
      return netFetch(absUrl(loc, picked), nextMethod, headers, nextBody, timeoutMs, redirectsLeft - 1, signal, skipGateway)
    }
  }
  // 拿到最终响应（非重定向）：上报成功。4xx/5xx 也上报——由业务侧判定成败，
  // 网关只关心「域名能否连通」，能拿到状态码即证明 TCP/TLS 通，应清掉失败计数。
  if (!skipGateway) gwSuccess(picked, code, Date.now() - t0)
  return res
}

/** 是否走 net：仅显式自定义代理时退回 axios */
function useNet(opts: HttpClientOptions): boolean {
  const p = normalizeProxy(opts)
  return !(p && p.enabled)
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
    const retries = opts.retries ?? 2
    const timeoutMs = (opts.timeout ?? 10) * 1000

    // 走 net（浏览器栈）：自动复用系统/会话代理、浏览器级 TLS 指纹，解决直连 ECONNRESET
    if (useNet(opts)) {
      if (opts.ignoreCert) ensureCertVerifyDisabled()
      if (!opts.quiet) logService.info('HttpClient', `GET ${url} | 超时=${timeoutMs}ms 重试=${retries} 传输=net 代理=net(浏览器栈)`)
      const t0 = Date.now()
      let lastStatus = -1
      return withRetry(async () => {
        const r = await netFetch(url, 'GET', netHeaders(opts), undefined, timeoutMs, 5, opts.signal, opts.skipGateway === true)
        lastStatus = r.status
        logService.debug('HttpClient', `GET ${url} → HTTP ${r.status} (${Date.now() - t0}ms, ${r.data.length}B)`)
        return { data: r.data.toString('utf-8'), status: r.status, headers: r.headers }
      }, retries, opts.retryDelay ?? 1000, (e: unknown) => {
        if (isAbortError(e)) return false
        const msg = e instanceof Error ? e.message : String(e)
        if (!opts.quiet) logService.warn('HttpClient', `GET ${url} 重试中：${msg}`)
        return true
      }).catch((e: any) => {
        const dur = Date.now() - t0
        if (!opts.quiet) logService.error('HttpClient', `GET 失败 ${url} | 耗时=${dur}ms 最后状态=${lastStatus} 错误=${e?.message || e}`)
        throw Object.assign(new Error(`请求失败 ${url}（${e?.code || e?.message || e}），耗时 ${dur}ms`), { url, status: lastStatus, durMs: dur, error: e?.message || String(e), code: e?.code })
      })
    }

    // ---- 以下为显式自定义代理时的 axios 路径（保持原行为）----
    const cfg = buildAxiosConfig(opts)
    const proxy = normalizeProxy(opts)
    const proxyDesc = proxy && proxy.enabled ? `${proxy.type}://${proxy.host}:${proxy.port}` : '直连'
    if (!opts.quiet) logService.info('HttpClient', `GET ${url} | 超时=${describeTimeout(opts)}ms 重试=${retries} 代理=${proxyDesc}`)

    // 直连时 DNS 预检，快速定位“域名解析失败”
    if ((opts.dnsPrecheck ?? true) && !(proxy && proxy.enabled)) {
      await dnsPrecheck(url)
    }

    const t0 = Date.now()
    let lastStatus = -1
    return withRetry(async () => {
      const r: AxiosResponse = await axios.get(url, { ...cfg, responseType: 'text', transformResponse: [(d) => d], signal: opts.signal })
      lastStatus = r.status
      logService.debug('HttpClient', `GET ${url} → HTTP ${r.status} (${Date.now() - t0}ms, ${String(r.data).length}B)`)
      return { data: r.data as string, status: r.status, headers: r.headers }
    }, retries, opts.retryDelay ?? 1000, (e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e)
      if (!opts.quiet) logService.warn('HttpClient', `GET ${url} 第 ${retries} 次重试中：${msg}`)
      return true
    }).catch((e: any) => {
      const dur = Date.now() - t0
      const brief = { url, status: lastStatus, durMs: dur, error: e?.message || String(e), code: e?.code }
      if (!opts.quiet) logService.error('HttpClient', `GET 失败 ${url} | 耗时=${dur}ms 最后状态=${lastStatus} 错误=${e?.message || e}`)
      throw Object.assign(new Error(`请求失败 ${url}（${e?.code || e?.message || e}），耗时 ${dur}ms`), brief)
    })
  }

  /**
   * GET 请求（二进制）：给预告片 HLS 的 m3u8 / 分片使用。
   * 只走 net（Electron 浏览器栈）或显式代理下的 axios，均不受渲染层同源策略限制，
   * 等价于网页脚本 GM_xmlhttpRequest 的跨域能力。返回原始 Buffer，不做文本解码。
   */
  static async getBuffer(
    url: string, opts: HttpClientOptions = {},
  ): Promise<{ data: Buffer; status: number; headers: any }> {
    const timeoutMs = (opts.timeout ?? 15) * 1000
    if (useNet(opts)) {
      if (opts.ignoreCert) ensureCertVerifyDisabled()
      const r = await netFetch(url, 'GET', netHeaders(opts), undefined, timeoutMs, 5, opts.signal, opts.skipGateway === true)
      return { data: r.data, status: r.status, headers: r.headers }
    }
    const cfg: any = buildAxiosConfig(opts)
    cfg.responseType = 'arraybuffer'
    const r: AxiosResponse = await axios.get(url, { ...cfg, signal: opts.signal })
    return { data: Buffer.from(r.data), status: r.status, headers: r.headers }
  }

  /**
   * POST 请求（文本，body 由调用方自行编码）。
   * 与 get 对称：返回原始文本 + 状态码，非 2xx 交给业务侧判断（翻译端点会用 429 表达限额）。
   */
  static async post(
    url: string,
    body: string,
    opts: HttpClientOptions = {},
  ): Promise<{ data: string; status: number; headers: any }> {
    const retries = opts.retries ?? 1
    const timeoutMs = (opts.timeout ?? 10) * 1000

    if (useNet(opts)) {
      if (opts.ignoreCert) ensureCertVerifyDisabled()
      logService.info('HttpClient', `POST ${url} | 超时=${timeoutMs}ms 重试=${retries} 传输=net 代理=net(浏览器栈)`)
      const t0 = Date.now()
      let lastStatus = -1
      return withRetry(async () => {
        const r = await netFetch(url, 'POST', netHeaders(opts), body, timeoutMs, 5, opts.signal, opts.skipGateway === true)
        lastStatus = r.status
        logService.debug('HttpClient', `POST ${url} → HTTP ${r.status} (${Date.now() - t0}ms, ${r.data.length}B)`)
        return { data: r.data.toString('utf-8'), status: r.status, headers: r.headers }
      }, retries, opts.retryDelay ?? 1000, (e: unknown) => {
        if (isAbortError(e)) return false
        logService.warn('HttpClient', `POST ${url} 重试中：${e instanceof Error ? e.message : String(e)}`)
        return true
      }).catch((e: any) => {
        const dur = Date.now() - t0
        logService.error('HttpClient', `POST 失败 ${url} | 耗时=${dur}ms 最后状态=${lastStatus} 错误=${e?.message || e}`)
        throw Object.assign(new Error(`请求失败 ${url}（${e?.code || e?.message || e}），耗时 ${dur}ms`), { url, status: lastStatus, durMs: dur, error: e?.message || String(e) })
      })
    }

    const cfg = buildAxiosConfig(opts)
    const t0 = Date.now()
    let lastStatus = -1
    return withRetry(async () => {
      const r: AxiosResponse = await axios.post(url, body, {
        ...cfg,
        responseType: 'text',
        transformResponse: [(d) => d],
        signal: opts.signal,
      })
      lastStatus = r.status
      return { data: r.data as string, status: r.status, headers: r.headers }
    }, retries, opts.retryDelay ?? 1000, () => true).catch((e: any) => {
      const dur = Date.now() - t0
      logService.error('HttpClient', `POST 失败 ${url} | 耗时=${dur}ms 最后状态=${lastStatus} 错误=${e?.message || e}`)
      throw Object.assign(new Error(`请求失败 ${url}（${e?.code || e?.message || e}），耗时 ${dur}ms`), { url, status: lastStatus, durMs: dur, error: e?.message || String(e) })
    })
  }

  /**
   * POST JSON（GraphQL 等 API 调用）
   * 返回解析后的响应体；非 2xx 由业务侧判断。
   */
  static async postJson<T = any>(
    url: string,
    body: any,
    opts: HttpClientOptions = {},
  ): Promise<T> {
    const retries = opts.retries ?? 1
    const timeoutMs = (opts.timeout ?? 10) * 1000

    // 走 net（浏览器栈）
    if (useNet(opts)) {
      if (opts.ignoreCert) ensureCertVerifyDisabled()
      logService.info('HttpClient', `POST(JSON) ${url} | 超时=${timeoutMs}ms 重试=${retries} 传输=net 代理=net(浏览器栈)`)
      const t0 = Date.now()
      return withRetry(async () => {
        const headers = { ...netHeaders(opts), 'Content-Type': 'application/json' }
        const r = await netFetch(url, 'POST', headers, JSON.stringify(body), timeoutMs, 5, opts.signal, opts.skipGateway === true)
        if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
        const txt = r.data.toString('utf-8')
        logService.debug('HttpClient', `POST(JSON) ${url} → HTTP ${r.status} (${Date.now() - t0}ms)`)
        return txt ? JSON.parse(txt) as T : (undefined as unknown as T)
      }, retries, opts.retryDelay ?? 1000, (e: unknown) => {
        if (isAbortError(e)) return false
        logService.warn('HttpClient', `POST(JSON) ${url} 重试中：${e instanceof Error ? e.message : String(e)}`)
        return true
      }).catch((e: any) => {
        const dur = Date.now() - t0
        logService.error('HttpClient', `POST(JSON) 失败 ${url} | 耗时=${dur}ms 错误=${e?.message || e}`)
        throw e
      })
    }

    // ---- 以下为显式自定义代理时的 axios 路径 ----
    const cfg = buildAxiosConfig(opts)
    const proxy = normalizeProxy(opts)
    const proxyDesc = proxy && proxy.enabled ? `${proxy.type}://${proxy.host}:${proxy.port}` : '直连'
    logService.info('HttpClient', `POST(JSON) ${url} | 超时=${describeTimeout(opts)}ms 重试=${retries} 代理=${proxyDesc}`)

    if ((opts.dnsPrecheck ?? true) && !(proxy && proxy.enabled)) {
      await dnsPrecheck(url)
    }

    const t0 = Date.now()
    let lastStatus = -1
    return withRetry(async () => {
      const r: AxiosResponse = await axios.post(url, body, {
        ...cfg,
        headers: { 'Content-Type': 'application/json', ...(cfg.headers || {}) },
        signal: opts.signal,
      })
      lastStatus = r.status
      logService.debug('HttpClient', `POST(JSON) ${url} → HTTP ${r.status} (${Date.now() - t0}ms)`)
      return r.data as T
    }, retries, opts.retryDelay ?? 1000, (e: unknown) => {
      logService.warn('HttpClient', `POST(JSON) ${url} 重试中：${e instanceof Error ? e.message : String(e)}`)
      return true
    }).catch((e: any) => {
      const dur = Date.now() - t0
      logService.error('HttpClient', `POST(JSON) 失败 ${url} | 耗时=${dur}ms 最后状态=${lastStatus} 错误=${e?.message || e}`)
      throw e
    })
  }

  /**
   * GET 请求（JSON）
   */
  static async getJson<T = any>(url: string, opts: HttpClientOptions = {}): Promise<{ data: T; status: number; headers: any }> {
    const retries = opts.retries ?? 2
    const timeoutMs = (opts.timeout ?? 10) * 1000

    // 走 net（浏览器栈）
    if (useNet(opts)) {
      if (opts.ignoreCert) ensureCertVerifyDisabled()
      logService.info('HttpClient', `GET(JSON) ${url} | 超时=${timeoutMs}ms 重试=${retries} 传输=net 代理=net(浏览器栈)`)
      const t0 = Date.now()
      let lastStatus = -1
      return withRetry(async () => {
        const r = await netFetch(url, 'GET', netHeaders(opts), undefined, timeoutMs, 5, opts.signal, opts.skipGateway === true)
        lastStatus = r.status
        const txt = r.data.toString('utf-8')
        logService.debug('HttpClient', `GET(JSON) ${url} → HTTP ${r.status} (${Date.now() - t0}ms)`)
        return { data: (txt ? JSON.parse(txt) : undefined) as T, status: r.status, headers: r.headers }
      }, retries, opts.retryDelay ?? 1000, (e: unknown) => {
        if (isAbortError(e)) return false
        logService.warn('HttpClient', `GET(JSON) ${url} 重试中：${e instanceof Error ? e.message : String(e)}`)
        return true
      }).catch((e: any) => {
        const dur = Date.now() - t0
        logService.error('HttpClient', `GET(JSON) 失败 ${url} | 耗时=${dur}ms 最后状态=${lastStatus} 错误=${e?.message || e}`)
        throw e
      })
    }

    // ---- 以下为显式自定义代理时的 axios 路径 ----
    const cfg = buildAxiosConfig(opts)
    const retriesAxios = opts.retries ?? 2
    const proxy = normalizeProxy(opts)
    const proxyDesc = proxy && proxy.enabled ? `${proxy.type}://${proxy.host}:${proxy.port}` : '直连'
    logService.info('HttpClient', `GET(JSON) ${url} | 超时=${describeTimeout(opts)}ms 重试=${retriesAxios} 代理=${proxyDesc}`)

    if ((opts.dnsPrecheck ?? true) && !(proxy && proxy.enabled)) {
      await dnsPrecheck(url)
    }

    const t0 = Date.now()
    let lastStatus = -1
    return withRetry(async () => {
      const r: AxiosResponse = await axios.get(url, { ...cfg, signal: opts.signal })
      lastStatus = r.status
      logService.debug('HttpClient', `GET(JSON) ${url} → HTTP ${r.status} (${Date.now() - t0}ms)`)
      return { data: r.data as T, status: r.status, headers: r.headers }
    }, retriesAxios, opts.retryDelay ?? 1000, (e: unknown) => {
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

    // 走 net（浏览器栈）：自动系统代理 + 浏览器 TLS，避免直连被重置
    if (useNet(opts)) {
      const timeoutMs = (opts.timeout ?? 30) * 1000
      if (opts.ignoreCert) ensureCertVerifyDisabled()
      let origin = ''
      try { origin = new URL(url).origin + '/' } catch { /* ignore */ }
      const headers = {
        ...netHeaders(opts),
        // 调用方可自定义 Referer / Accept（DMM 预告片 CDN 要求 Referer 为 www.dmm.co.jp，
        // 而不是 CDN 自己的 origin；旧代码无条件覆盖成 origin，必然 403）。
        // downloadImage 会显式传入图片头，行为保持不变。
        Accept: opts.headers?.Accept || '*/*',
        Referer: opts.headers?.Referer || origin,
      }
      logService.info('HttpClient', `DOWNLOAD ${url} | 超时=${timeoutMs}ms 传输=net 代理=net(浏览器栈)`)
      return withRetry(async () => {
        const r = await netFetch(url, 'GET', headers, undefined, timeoutMs, 5, opts.signal, opts.skipGateway === true)
        if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
        fs.writeFileSync(savePath, r.data)
        return r.data.length > 0
      }, opts.retries ?? 2, opts.retryDelay ?? 1000, (e: unknown) => {
        if (isAbortError(e)) return false
        // 4xx 客户端错误（404/403 等）无需重试
        const msg = e instanceof Error ? e.message : String(e)
        return !/^HTTP 4\d\d$/.test(msg)
      })
    }

    const cfg: AxiosRequestConfig = {
      ...buildAxiosConfig(opts),
      responseType: 'stream',
    }

    return withRetry(async () => {
      const resp = await axios.get(url, {
        ...cfg,
        signal: opts.signal,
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

// 视频/图片扩展名的真源在 utils/media-extensions.ts（VIDEO_EXT / PICTURE_EXT / PICTURE_EXT_PROBE_ORDER）。
// 这里原本有一份同样的集合加 isVideoFile/isImageFile，但全项目零调用 —— 两份集合还
// 不一致（图片少了 webp/tiff/tif），留着只会让人误以为改这里就能改扫描行为，故删除。
