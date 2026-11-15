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
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'
import { DBConnection } from '../db/connection'
import {
  STREAMING_SITES, DEFAULT_DISABLED, SP_PREFIX, type StreamingSite,
} from './streaming-source.config'

export type StreamingStatus = 'ok' | 'miss' | 'error' | 'skipped'

export interface StreamingResult {
  name: string
  /** 本站搜索/影片页原始链接（未命中也可点开搜索页） */
  url: string
  found: boolean
  /** 明确的四态结果，UI 按它分组展示（不再靠 error 文案猜）：
   *  ok=有资源 · miss=探测过但没资源 · error=探测失败(网络) · skipped=熔断/预算未探 */
  status?: StreamingStatus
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
  /** true=重探（缓存 24h 内的成功结果仍沿用，miss/error/skipped 重新探测） */
  force?: boolean
  /** 只重探指定站点，其余全部沿用缓存结果（UI 单站重探按钮） */
  retrySites?: string[]
  /** 增量模式：缓存里已有的站点全部沿用（含 miss/error），只探缓存中没有的
   *  —— 设置里新勾选站点时用，勾一个只探那一个，不再全量重扫 */
  onlyNew?: boolean
}

const CODE_RE = /[a-zA-Z]{3,5}-\d{3,5}/
const PROBE_TIMEOUT_SEC = 6
const PROBE_CONCURRENCY = 3
const FAIL_COOLDOWN_MS = 10 * 60_000

/** 单轮探测总预算：按站点数自适应（并发 3 × 单站 6s 理论最坏耗时 + 余量）。
 *  上限 90s —— 31 站全启用时最坏约 67s，40s 会中途止损导致「部分选中站点没探到」 */
function budgetFor(siteCount: number): number {
  const worst = Math.ceil(Math.max(1, siteCount) / PROBE_CONCURRENCY) * (PROBE_TIMEOUT_SEC * 1000 + 500) + 2_000
  return Math.min(90_000, Math.max(12_000, worst))
}

/** 探测进度事件（UI 展示「一张张站点卡片逐个点亮」，完成后收拢成结果组） */
export interface StreamingProgress {
  /** 原始 vid（未规整），渲染层按它过滤本影片的事件 */
  vid: string
  /** 站点名；status='start' 时为空 */
  name?: string
  /** start=本轮开始（带 sites 名单）；probing=该站开始；终态=ok/miss/error/skipped */
  status: 'start' | 'probing' | 'ok' | 'miss' | 'error' | 'skipped'
  /** 本轮要探测的站点名单（start 时下发，渲染层按此渲染卡片网格） */
  sites?: string[]
  error?: string
  /** 已完成站点数 / 本轮总数 */
  done: number
  total: number
}

/* ------------------------------------------------------------------ */
/* 站点信誉统计：持久化 <userData>/streaming-site-stats.json             */
/*   · 可达（200/404/403/正常页面）→ ok++，成功过且 7 天内 → 排序置顶      */
/*   · 超时/重置/DNS → timeout++；其他网络错误 → fail++（降权沉底）        */
/*   · 打开详情时的自动探测只探信誉前 N 个，一直超时的站点自然排不进去，     */
/*     仍可在设置面板手动禁用彻底移出                                      */
/* ------------------------------------------------------------------ */
export interface StreamingSiteStat {
  name: string
  ok: number
  fail: number
  timeout: number
  /** 最近一次确认「站点可达」的时间戳（404 也算可达） */
  lastOk: number
}
const SITE_STATS_TTL_MS = 7 * 24 * 60 * 60 * 1000
const siteStats = new Map<string, StreamingSiteStat>()
let siteStatsLoaded = false

function siteStatsFile(): string {
  return path.join(app.getPath('userData'), 'streaming-site-stats.json')
}
function loadSiteStats(): void {
  if (siteStatsLoaded) return
  siteStatsLoaded = true
  try {
    const parsed = JSON.parse(fs.readFileSync(siteStatsFile(), 'utf8'))
    for (const [name, st] of Object.entries(parsed?.sites || {})) {
      const s = st as StreamingSiteStat
      if (s && typeof s.ok === 'number') {
        siteStats.set(String(name), {
          name: String(name), ok: s.ok, fail: s.fail || 0, timeout: s.timeout || 0, lastOk: s.lastOk || 0,
        })
      }
    }
  } catch { /* 首次运行 / 文件损坏：从空统计开始 */ }
}
function saveSiteStats(): void {
  try {
    const file = siteStatsFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const sites: Record<string, StreamingSiteStat> = {}
    for (const [k, v] of siteStats) sites[k] = v
    fs.writeFileSync(file, JSON.stringify({ version: 1, sites }, null, 2), 'utf8')
  } catch (e: any) {
    logService.warn('StreamingSource', `站点统计写入失败：${String(e?.message || e).slice(0, 120)}`)
  }
}
function noteSiteStat(name: string, kind: 'ok' | 'fail' | 'timeout'): void {
  loadSiteStats()
  const st = siteStats.get(name) || { name, ok: 0, fail: 0, timeout: 0, lastOk: 0 }
  if (kind === 'ok') { st.ok += 1; st.lastOk = Date.now() }
  else if (kind === 'fail') st.fail += 1
  else st.timeout += 1
  siteStats.set(name, st)
  saveSiteStats()
}

/** 信誉分：近期成功过的置顶；超时重罚（×3）让一直连不上的站点沉底 */
function siteScore(st: StreamingSiteStat | undefined): number {
  if (!st || (!st.ok && !st.fail && !st.timeout)) return 500 // 没探测过：中性
  let s = st.ok * 10 - st.fail * 10 - st.timeout * 30
  if (st.ok > 0 && Date.now() - st.lastOk < SITE_STATS_TTL_MS) s += 1000
  return s
}
/** 按信誉排序：同分保持配置原序（稳定排序） */
function rankSites(sites: StreamingSite[]): StreamingSite[] {
  return sites
    .map((s, i) => ({ s, i, score: siteScore(siteStats.get(s.name)) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(x => x.s)
}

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
    return { ...base, status: 'skipped', error: '连不上，暂时跳过' }
  }
  if (signal.aborted) return { ...base, status: 'skipped', error: '已停止探测' }

  try {
    if (site.fetchType === 'direct') {
      clearSiteFailure(site.name)
      // direct 站不发请求（只给链接）也算「已探测/可达」，否则永远混在
      // 设置的「未探测」组里，排序与已扫统计都对不上
      noteSiteStat(site.name, 'ok')
      return { ...base, found: true, status: 'ok', resultLink: originLink }
    }

    const { status: httpStatus, data } = await HttpClient.get(originLink, {
      timeout: PROBE_TIMEOUT_SEC,
      retries: 0,
      retryDelay: 0,
      signal,
      quiet: true,
    })
    clearSiteFailure(site.name)
    // 404/403 也说明站点可达（正常响应了），计入 ok 维持排序资格
    noteSiteStat(site.name, 'ok')
    if (httpStatus === 404 || httpStatus === 403) {
      return { ...base, found: false, status: 'miss', error: `HTTP ${httpStatus}` }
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
        status: hasVideo ? 'ok' : 'miss',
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
      return { ...base, found: false, status: 'miss', error: '未匹配番号' }
    }
    let resultLink = $(linkNode).attr('href') || originLink
    try {
      resultLink = new URL(resultLink, originLink).href
      resultLink = resultLink.replace(new URL(resultLink).hostname, site.hostname)
    } catch { /* 相对链接兜底 */ }
    return {
      ...base,
      found: true,
      status: 'ok',
      resultLink,
      multipleRes,
      tags: detectTags(titleText),
    }
  } catch (e: any) {
    if (!signal.aborted) {
      noteSiteFailure(site.name)
      // 网络错误分类统计：超时/重置/DNS 属于「站点连不上」重罚降权，其余算普通失败
      const msg = briefError(e)
      if (/连接超时|连接被重置|域名解析失败/.test(msg)) noteSiteStat(site.name, 'timeout')
      else noteSiteStat(site.name, 'fail')
      return { ...base, found: false, status: 'error', error: msg }
    }
    return { ...base, found: false, status: 'skipped', error: '已停止探测' }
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

/* ------------------------------------------------------------------ */
/* 探测缓存：按番号持久化到 datas 库 discovery_streaming_cache（TTL 24h）。  */
/*   本地优先：打开详情时库里有数据直接返回（零网络）；过期/没有才联网探测。  */
/* ------------------------------------------------------------------ */
interface CodeCache { ts: number; results: StreamingResult[] }
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
let cacheTableEnsured = false

function ensureCacheTable(): void {
  if (cacheTableEnsured) return
  cacheTableEnsured = true
  DBConnection.getDatasDB().exec(`
    CREATE TABLE IF NOT EXISTS discovery_streaming_cache (
      VID TEXT PRIMARY KEY,
      Results TEXT NOT NULL,
      UpdateDate INTEGER NOT NULL
    )
  `)
}

function pickCached(code: string): StreamingResult[] | null {
  ensureCacheTable()
  try {
    const row = DBConnection.getDatasDB()
      .prepare('SELECT Results, UpdateDate FROM discovery_streaming_cache WHERE VID = ?')
      .get(code) as { Results: string; UpdateDate: number } | undefined
    if (!row || Date.now() - row.UpdateDate >= CACHE_TTL_MS) return null
    const results = JSON.parse(row.Results) as StreamingResult[]
    return results.length ? results : null
  } catch { return null }
}

function saveCached(code: string, results: StreamingResult[]): void {
  try {
    ensureCacheTable()
    const db = DBConnection.getDatasDB()
    db.prepare('INSERT OR REPLACE INTO discovery_streaming_cache (VID, Results, UpdateDate) VALUES (?, ?, ?)')
      .run(code, JSON.stringify(results), Date.now())
    // 顺手清 7 天前的旧探测（TTL 24h 的 7 倍宽限，防表无限增长）
    db.prepare('DELETE FROM discovery_streaming_cache WHERE UpdateDate < ?')
      .run(Date.now() - 7 * 24 * 60 * 60 * 1000)
  } catch (e: any) {
    logService.warn('StreamingSource', `探测缓存写入失败：${String(e?.message || e).slice(0, 120)}`)
  }
}

export function buildStreamingConfig(defaults?: Partial<StreamingProbeOptions>): Required<Pick<StreamingProbeOptions, 'disabled' | 'hideFailed' | 'multipleNavi' | 'force' | 'onlyNew'>> {
  return {
    disabled: defaults?.disabled ?? [...DEFAULT_DISABLED],
    hideFailed: defaults?.hideFailed ?? false,
    multipleNavi: defaults?.multipleNavi ?? true,
    force: defaults?.force ?? false,
    onlyNew: defaults?.onlyNew ?? false,
  }
}

export async function probeStreaming(
  vid: string,
  opts: StreamingProbeOptions = {},
  onProgress?: (ev: StreamingProgress) => void,
): Promise<StreamingResult[]> {
  const code = normalizeVid(vid)
  if (!code) return []

  const cfg = buildStreamingConfig(opts)
  const enabled = STREAMING_SITES.filter(s => !cfg.disabled.includes(s.name))
  // 信誉排序：成功过的置顶、超时站点沉底（结果顺序即展示顺序）
  const ranked = rankSites(enabled)
  const retrySet = new Set((opts.retrySites || []).map(s => String(s || '').trim()).filter(Boolean))

  // ① 缓存 24h 内：非重探直接复用；重探/增量时按模式沿用：
  //    retrySites=除指定站全部沿用；onlyNew=全部沿用（只探缓存里没有的新站点）；
  //    force=沿用「成功过」的结果（已验证可用 24h 内不重探），其余进重探名单
  const cached = pickCached(code)
  const fresh = new Map<string, StreamingResult>()
  if (cached && (cfg.force || retrySet.size || cfg.onlyNew)) {
    for (const r of cached) {
      if (retrySet.size) {
        // 单站重探：除指定站点外全部沿用（含 miss/error，不浪费请求）
        if (!retrySet.has(r.name)) fresh.set(r.name, r)
      } else if (cfg.onlyNew) {
        // 增量：缓存里已有的全部沿用，本轮只探新增启用的站点
        fresh.set(r.name, r)
      } else if (r.status === 'ok' || r.found) {
        fresh.set(r.name, r)
      }
    }
  } else if (cached && !cfg.force && !cfg.onlyNew) {
    // 缓存有效且不是重探：直接返回（打开详情的正常路径）
    return applyView(cached, cfg)
  }

  const toProbe = ranked.filter(s => !fresh.has(s.name))
  const total = toProbe.length

  // ② 探测剩下的站点（预算按「本轮实际要探的数量」自适应，上限 90s）
  running.get(code)?.abort()
  const controller = new AbortController()
  running.set(code, controller)
  const budget = budgetFor(toProbe.length)
  const timer = setTimeout(() => controller.abort(), budget)
  const results: StreamingResult[] = new Array(toProbe.length)
  let done = 0

  // 进度事件用**原始 vid**（渲染层拿 detail.vid 原样比对，不做规整转换）
  const emit = (ev: StreamingProgress): void => {
    try { onProgress?.(ev) } catch { /* 回调异常不影响探测 */ }
  }
  emit({ vid, status: 'start', sites: toProbe.map(s => s.name), done: 0, total })
  try {
    await pool(toProbe, PROBE_CONCURRENCY, controller.signal, async (site, i) => {
      emit({ vid, name: site.name, status: 'probing', done, total })
      const r = await probeOne(site, code, controller.signal, cfg.force)
      results[i] = r
      done += 1
      emit({
        vid, name: site.name,
        status: r.status || (r.found ? 'ok' : 'miss'),
        error: r.error, done, total,
      })
    })
  } finally {
    clearTimeout(timer)
    if (running.get(code) === controller) running.delete(code)
  }

  const aborted = controller.signal.aborted
  const probedOut: StreamingResult[] = toProbe.map((site, i) => results[i] || {
    name: site.name,
    url: originLinkFor(site, code),
    found: false,
    status: 'skipped',
    error: aborted ? '本轮未探测（已到时间预算）' : '已停止探测',
  })

  // ③ 沿用结果在前（信誉排序里的位置保留），新探测结果并入 —— 按原始排序重排
  const byName = new Map<string, StreamingResult>()
  for (const r of probedOut) byName.set(r.name, r)
  const out: StreamingResult[] = ranked
    .map(s => byName.get(s.name) || fresh.get(s.name))
    .filter((r): r is StreamingResult => !!r)

  // 止损轮次不写缓存（结果不完整），且**只返回已沿用的部分** —— 被 abort 的站
  // 绝不把「已跳过」假结果交给 UI（新一轮探测顶替旧轮时旧轮的 skipped 会闪进卡片）
  if (aborted) {
    logService.info('StreamingSource', `${code} 探测被顶替/止损（${toProbe.length} 站未完成，返回已沿用的 ${fresh.size} 站）`)
    return applyView(Array.from(fresh.values()), cfg)
  }
  saveCached(code, out)
  logService.info('StreamingSource', `${code} 探测完成（重探 ${toProbe.length}/${ranked.length} 站，预算 ${budget}ms）`)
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

export function listStreamingSites(): Array<{ name: string; disabledByDefault: boolean; ok: number; fail: number; timeout: number }> {
  loadSiteStats()
  // 排序：**启用的整组在上、未勾选的整组在下**（勾选面板一眼分两段，好选）；
  // 组内未探测（无统计）优先、其余按信誉分降序，同分保持配置原序
  const probeCount = (st?: StreamingSiteStat): number => st ? (st.ok + st.fail + st.timeout) : 0
  const withStat = STREAMING_SITES.map((s, i) => ({ site: s, i, st: siteStats.get(s.name), score: siteScore(siteStats.get(s.name)) }))
    .sort((a, b) => {
      const disA = DEFAULT_DISABLED.includes(a.site.name) ? 1 : 0
      const disB = DEFAULT_DISABLED.includes(b.site.name) ? 1 : 0
      if (disA !== disB) return disA - disB
      const ua = probeCount(a.st) === 0 ? 0 : 1
      const ub = probeCount(b.st) === 0 ? 0 : 1
      return ua - ub || b.score - a.score || a.i - b.i
    })
    .map(({ site }) => site)
  return withStat.map(s => {
    const st = siteStats.get(s.name)
    return {
      name: s.name,
      disabledByDefault: DEFAULT_DISABLED.includes(s.name),
      ok: st?.ok || 0,
      fail: st?.fail || 0,
      timeout: st?.timeout || 0,
    }
  })
}
