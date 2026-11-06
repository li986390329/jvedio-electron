// streaming-source.service.ts：在线片源探测（T2）
// 给定番号，对配置站点表构建 URL → 抓取 → 按番号匹配判「有/无资源」→ 检测字幕/无码标签。
// 复用 HttpClient（net 浏览器栈）+ cheerio 解析。
//
// 【2026-11-04 卡死修复】旧实现在打开详情时自动对 20+ 个境外站点并发 6、
// 每站 15s 超时 × 默认 2 次重试，GFW 环境下会同时挂起几十条 TLS 连接，
// 日志被 ERR_CONNECTION_TIMED_OUT / ERR_CONNECTION_RESET 刷屏并拖慢整个应用。
// 现在：单次 6s 超时 + 0 重试 + 并发 3 + 12s 总预算（到点 AbortController 中止
// 全部在途请求）+ 连续失败的站点 10 分钟熔断 + 静默日志；且渲染层改为手动触发。
import * as cheerio from 'cheerio'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'
import {
  STREAMING_SITES, DEFAULT_DISABLED, SP_PREFIX, type StreamingSite,
} from './streaming-source.config'

export interface StreamingResult {
  name: string
  /** 本站搜索/影片页原始链接（未命中也可点开搜索页） */
  url: string
  found: boolean
  /** 命中后的实际影片链接（parser 类才填） */
  resultLink?: string
  /** 字幕 / 无码 标签，空格分隔 */
  tags?: string
  error?: string
  multipleRes?: boolean
}

export interface StreamingProbeOptions {
  /** 关闭的站点名（其余启用） */
  disabled?: string[]
  hideFailed?: boolean
  /** 多结果时回退到搜索页 */
  multipleNavi?: boolean
  force?: boolean
  /** 本轮总预算 ms，默认 12s；用户手动重探可放宽到 20s */
  budgetMs?: number
}

const CODE_RE = /[a-zA-Z]{3,5}-\d{3,5}/
const PROBE_TIMEOUT_SEC = 6
const PROBE_CONCURRENCY = 3
const DEFAULT_BUDGET_MS = 12_000
const FAIL_COOLDOWN_MS = 10 * 60_000
const CACHE_TTL_MS = 30 * 60_000

/** 连续超时/重置的站点暂时跳过，避免每次探测都重打一遍必失败的域名 */
const siteState = new Map<string, { fails: number; until: number }>()
/** 同一 VID 的新探测会取消旧的，避免换片/连点堆积连接 */
const running = new Map<string, AbortController>()

function noteSiteFailure(name: string): void {
  const s = siteState.get(name) || { fails: 0, until: 0 }
  s.fails += 1
  if (s.fails >= 2) s.until = Date.now() + FAIL_COOLDOWN_MS
  siteState.set(name, s)
}
function clearSiteFailure(name: string): void {
  siteState.delete(name)
}
function isCoolingDown(name: string): boolean {
  const s = siteState.get(name)
  return !!s && s.until > Date.now()
}
/** 网络错误收敛成短文案，别把整串 net::ERR_* 塞进 UI */
function briefError(e: any): string {
  const msg = String(e?.message || e || '')
  if (/ERR_CONNECTION_TIMED_OUT|超时|timeout/i.test(msg)) return '连接超时'
  if (/ERR_CONNECTION_RESET|ECONNRESET/i.test(msg)) return '连接被重置'
  if (/已被取消|abort/i.test(msg)) return '已停止'
  if (/ENOTFOUND|域名解析失败/i.test(msg)) return '域名解析失败'
  return '请求失败'
}

function detectTags(text: string): string {
  const sub = /(中文|字幕|subtitle)/i.test(text)
  const leak = /(无码|無碼|泄漏|泄露|Uncensored)/i.test(text)
  const tags: string[] = []
  if (sub) tags.push('字幕')
  if (leak) tags.push('无码')
  return tags.join(' ')
}

/** 把番号规整成「基础码」：剥离 FC2 / SP(300) 前缀、处理 DMM start- 写法、MIUM 前缀 */
export function normalizeVid(raw: string): string {
  if (!raw) return ''
  let c = raw.trim()
  if (/fc2/i.test(c)) {
    const parts = c.split('-')
    return parts[parts.length - 1] || c
  }
  const m = c.match(/^([a-z]+)-(\d+)$/i)
  if (m && m[1].toLowerCase().startsWith('start')) {
    return `1${m[1].toLowerCase()}${m[2].padStart(5, '0')}`
  }
  if (c.toUpperCase().startsWith('MIUM')) return `${SP_PREFIX}${c}`
  if (c.startsWith(SP_PREFIX)) return c.slice(SP_PREFIX.length)
  return c
}

function matchCode(titleText: string, code: string, strict: boolean): boolean {
  if (!titleText || !code) return false
  if (strict) {
    const nodes = titleText.match(CODE_RE) || []
    return nodes.some(n => n.toUpperCase() === code.toUpperCase())
  }
  return titleText.toUpperCase().includes(code.toUpperCase())
}

function originLinkFor(site: StreamingSite, code: string): string {
  const fmt = site.codeFormater ? site.codeFormater(code) : code
  return site.url.replace('{{code}}', encodeURIComponent(fmt))
}

async function probeOne(
  site: StreamingSite, code: string, signal: AbortSignal, force: boolean,
): Promise<StreamingResult> {
  const originLink = originLinkFor(site, code)
  const base: StreamingResult = { name: site.name, url: originLink, found: false }

  if (isCoolingDown(site.name) && !force) {
    return { ...base, error: '连不上，暂时跳过' }
  }
  if (signal.aborted) return { ...base, error: '已停止探测' }

  try {
    if (site.fetchType === 'direct') {
      clearSiteFailure(site.name)
      return { ...base, found: true, resultLink: originLink }
    }

    const { status, data } = await HttpClient.get(originLink, {
      timeout: PROBE_TIMEOUT_SEC,
      retries: 0,
      retryDelay: 0,
      signal,
      quiet: true,
    })
    clearSiteFailure(site.name)
    if (status === 404 || status === 403) {
      return { ...base, found: false, error: `HTTP ${status}` }
    }

    const $ = cheerio.load(data)
    if (site.fetchType === 'get') {
      const dq = site.domQuery || {}
      const subText = dq.subQuery ? $(dq.subQuery).text() : ''
      const leakText = dq.leakQuery ? $(dq.leakQuery).text() : ''
      const hasVideo = dq.videoQuery ? $(dq.videoQuery).length > 0 : true
      return {
        ...base,
        found: hasVideo,
        resultLink: originLink,
        tags: hasVideo ? detectTags(`${subText} ${leakText}`) : '',
        error: hasVideo ? undefined : '页面无影片节点',
      }
    }

    // parser：搜索页按番号匹配
    const dq = site.domQuery || {}
    const idx = dq.listIndex ?? 0
    // cheerio v1.0 导出的是命名空间（load 等），不能当函数调用；
    // 用 $() 构造空集合，长度 0、索引取不到，语义与「无选择器」一致。
    const titleNodes = dq.titleQuery ? $(dq.titleQuery) : $()
    const linkNodes = dq.linkQuery ? $(dq.linkQuery) : $()
    const titleNode = titleNodes[idx]
    const linkNode = linkNodes[idx]
    const titleText = titleNode ? $(titleNode).text() : ''
    const matched = matchCode(titleText, code, !!dq.strictParser)
    const multipleRes = titleNodes.length > 1
    if (!matched || !linkNode) {
      return { ...base, found: false, error: '未匹配番号' }
    }
    let resultLink = $(linkNode).attr('href') || originLink
    try {
      resultLink = new URL(resultLink, originLink).href
      resultLink = resultLink.replace(new URL(resultLink).hostname, site.hostname)
    } catch { /* 相对链接兜底 */ }
    return {
      ...base,
      found: true,
      resultLink,
      multipleRes,
      tags: detectTags(titleText),
    }
  } catch (e: any) {
    if (!signal.aborted) noteSiteFailure(site.name)
    return { ...base, found: false, error: signal.aborted ? '已停止探测' : briefError(e) }
  }
}

/** 并发池：限制同时请求数；预算到点被 abort 后立即停止取新任务 */
async function pool<T>(
  items: T[], limit: number, signal: AbortSignal,
  worker: (t: T, i: number) => Promise<void>,
): Promise<void> {
  let i = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && !signal.aborted) {
      const cur = i++
      await worker(items[cur], cur)
    }
  })
  await Promise.all(runners)
}

const cache = new Map<string, { ts: number; results: StreamingResult[] }>()

export function buildStreamingConfig(defaults?: Partial<StreamingProbeOptions>): Required<Pick<StreamingProbeOptions, 'disabled' | 'hideFailed' | 'multipleNavi' | 'force'>> {
  return {
    disabled: defaults?.disabled ?? [...DEFAULT_DISABLED],
    hideFailed: defaults?.hideFailed ?? false,
    multipleNavi: defaults?.multipleNavi ?? true,
    force: defaults?.force ?? false,
  }
}

export async function probeStreaming(
  vid: string,
  opts: StreamingProbeOptions = {},
): Promise<StreamingResult[]> {
  const code = normalizeVid(vid)
  if (!code) return []

  const cfg = buildStreamingConfig(opts)
  const enabled = STREAMING_SITES.filter(s => !cfg.disabled.includes(s.name))
  const cacheKey = `${code}|${enabled.map(s => s.name).join(',')}|${cfg.multipleNavi}`

  const hit = cache.get(cacheKey)
  if (hit && !cfg.force && Date.now() - hit.ts < CACHE_TTL_MS) {
    return applyView(hit.results, cfg)
  }

  running.get(code)?.abort()
  const controller = new AbortController()
  running.set(code, controller)
  const budget = Math.max(3_000, Math.min(opts.budgetMs ?? DEFAULT_BUDGET_MS, 30_000))
  const timer = setTimeout(() => controller.abort(), budget)
  const results: StreamingResult[] = new Array(enabled.length)

  try {
    await pool(enabled, PROBE_CONCURRENCY, controller.signal, async (site, i) => {
      results[i] = await probeOne(site, code, controller.signal, cfg.force)
    })
  } finally {
    clearTimeout(timer)
    if (running.get(code) === controller) running.delete(code)
  }

  const aborted = controller.signal.aborted
  const out: StreamingResult[] = enabled.map((site, i) => results[i] || {
    name: site.name,
    url: originLinkFor(site, code),
    found: false,
    error: aborted ? '本轮未探测（已到时间预算）' : '已停止探测',
  })
  // 被预算掐断的轮次结果不完整，不写 30 分钟缓存，避免下次一直看到「未探测」
  if (!aborted) cache.set(cacheKey, { ts: Date.now(), results: out })
  logService.info('StreamingSource', `${code} 探测完成 ${out.length} 站（预算 ${budget}ms${aborted ? '，已触发止损' : ''}）`)
  return applyView(out, cfg)
}

/** 按视图选项过滤：隐藏失败项；多结果回退搜索页 */
function applyView(
  results: StreamingResult[],
  cfg: ReturnType<typeof buildStreamingConfig>,
): StreamingResult[] {
  let out = results
  if (cfg.hideFailed) out = out.filter(r => r.found)
  out = out.map(r => {
    if (r.found && r.multipleRes && cfg.multipleNavi && r.url) {
      return { ...r, resultLink: r.url }
    }
    return r
  })
  return out
}

export function listStreamingSites(): { name: string; disabledByDefault: boolean }[] {
  return STREAMING_SITES.map(s => ({ name: s.name, disabledByDefault: DEFAULT_DISABLED.includes(s.name) }))
}
