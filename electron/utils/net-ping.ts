// net-ping.ts：连通性检测（对标 C# Jvedio CrawlerServer.Available 的「测试」动作）
// C# 中 Available = -1 不可用 / 1 可用 / 2 测试中；本模块返回结构化结果供上层映射为同一套枚举。
import { HttpClient } from './http-client'
import type { CrawlerHeader } from '../services/crawler-service'

export interface PingResult {
  /** 是否「主机可达」：拿到任意 HTTP 响应即视为可达（含 4xx/5xx 接口异常）；网络层失败为 false */
  ok: boolean
  /** 是否「健康可用」：仅 2xx/3xx 视为健康；4xx/5xx 为可达但接口异常（路径/鉴权问题，非网络问题） */
  healthy?: boolean
  /** HTTP 状态码（0 表示请求未发出或网络层失败） */
  status: number
  /** 耗时（毫秒） */
  latencyMs: number
  /** 错误信息（ok=false 时填充） */
  error?: string
}

/**
 * 对给定 URL 做一次轻量连通性探测。
 * - 走统一 HttpClient（自动复用代理 / UA / 超时 / 忽略证书，与爬虫请求一致）；
 * - 仅关心状态码，不解析响应体；
 * - 非 http(s) 地址直接判失败，避免无意义的 DNS/连接等待。
 */
export async function httpPing(
  url: string,
  opts: { cookies?: string; header?: CrawlerHeader; timeout?: number; maxBytes?: number } = {},
): Promise<PingResult> {
  const t0 = Date.now()
  const u = (url || '').trim()
  if (!/^https?:\/\//i.test(u)) {
    return { ok: false, healthy: false, status: 0, latencyMs: Date.now() - t0, error: '地址不是合法的 http(s) URL' }
  }
  try {
    const res = await HttpClient.get(u, {
      timeout: opts.timeout || 10,
      headers: opts.cookies ? { Cookie: opts.cookies } : undefined,
      userAgent: opts.header?.userAgent,
      ignoreCert: opts.header?.ignoreCert,
      proxy: opts.header?.proxy,
      retries: 0,
    })
    const status = res.status
    // 拿到任意 HTTP 响应（status>0）即说明主机可达；2xx/3xx 视为健康，
    // 4xx/5xx 为「可达但接口异常」（例如 gfriends 目录 404、theporndb 需 POST 的 500）。
    const reachable = status > 0
    return { ok: reachable, healthy: status >= 200 && status < 400, status, latencyMs: Date.now() - t0 }
  } catch (e: any) {
    return {
      ok: false,
      healthy: false,
      status: Number(e?.status || 0) || 0,
      latencyMs: Date.now() - t0,
      error: e?.message || String(e),
    }
  }
}
