/* ============================================================
   发现栏目 · 预告片取源 + 另存（T1b）
   ------------------------------------------------------------
   【2026-11-05 第四次重写：完全照搬 Tampermonkey/other-func.js】

   之前三版都在「自己设计」：按域名预判可直连、跳过 m3u8、把 API 响应
   平铺成一堆候选 URL、六路并发。结果网页能播的 `Javxy | JavTrailers`
   始终拿不到或播不起来。脚本的真实架构是：

     TrailerResolver.get(code)
       ① 本地缓存 trailer_cache_v17_{code}
       ② resolverChain() 只有 fromJavxyCcCd：
          Ge.endpoints() → 主站 javxy.cc.cd（带 X-Javxy-Token）优先，
          失败才 worker.javxy.cc.cd；每个节点 8s 超时、串行
       ③ 参数：client=laosiji-new [+ skip/prefer/source/purpose/request_id]
       ④ 响应必须有 trailer 字段；qualities 是画质 map，
          url = qualities[p.quality] || p.trailer，
          type 直接取 p.type（JavTrailers 返回 "hls"）
       ⑤ showTrailerOverlay({ url,type,source,qualities,quality,urls,
                              javxySource,fallbackResolver })
    播放失败 → fallbackResolver([已失败来源])
        → fallbackJavxyResult → fromJavxyCcCd({
              skip:[DMM,...], source:['JavTrailers','JavDB'],
              playbackFallback:true, requestID })
        → 同时 markJpSourceTemporarilyFailed('DMM')（30 分钟内首查也带 skip）

   网页上 `Javxy | JavTrailers` + hhb/hmb/mmb 画质条，就是默认 DMM 播放
   失败后走这条回落拿到的 HLS 源；hls.js 通过 MSE 把 <video>.src 变成
   blob:https://… （用户提供的成功页面状态）。

   【本文件职责】只还原 ② ③ ④ 与回落查询参数，返回脚本同款的**单个
   result 对象**（而不是一堆平铺 URL）。播放、画质切换、失败回落由渲染层
   VideoDetailPanel.vue 按 showTrailerOverlay / handlePlaybackFailure 实现。
   ============================================================ */
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'

/** other-func.js Ge.token() 的公开值；主站节点需要，worker 节点不需要 */
const JAVXY_TOKEN = '73G-hqpdQmSKnRr8G87ry0ufXh7ruQn1dUZlA2uWOR8'
/** 脚本 Ge.principalID() 是持久化匿名 ID；这里进程内固定，避免每次请求都变 */
const JAVXY_PRINCIPAL = `anon_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
/** 脚本 Ge.endpoints()：主站优先，worker 兜底（顺序不能反） */
const JAVXY_ENDPOINTS = [
  { base: 'https://javxy.cc.cd', label: 'Javxy', auth: true },
  { base: 'https://worker.javxy.cc.cd', label: 'Javxy Worker', auth: false },
] as const

/** 脚本 TrailerResolver.qualityOptions 的顺序（sortQualityKeys 用） */
const QUALITY_ORDER = [
  '4k', 'hhb', '1080p', 'hmb', '720p', 'mhb', '540p', 'mmb', '480p',
  '396p', 'dmb_w', 'dmb', '360p', 'dm_w', 'dm', 'sm_w', 'sm', '240p',
]
/** 脚本 javxySourceLabels 的常用子集，展示名与网页保持一致 */
const SOURCE_LABELS: Record<string, string> = {
  'Tokyo-Hot': 'Javxy | Tokyo-Hot', FC2: 'Javxy | FC2', Direct: 'Javxy | Direct',
  DMM: 'Javxy | dmm', MGStage: 'Javxy | MGStage', DUGA: 'Javxy | DUGA',
  MYWIFE: 'Javxy | MyWife', JavTrailers: 'Javxy | JavTrailers', JavDB: 'Javxy | Javdb',
  AVWikiDB: 'Javxy | AVWikiDB', JAVDatabase: 'Javxy | JAVDatabase', HEYZO: 'Javxy | Heyzo',
  HeyDouga: 'Javxy | HeyDouga', PACO: 'Javxy | Paco', '10MU': 'Javxy | 10mu',
  Caribbean: 'Javxy | 加勒比', '1Pondo': 'Javxy | 一本道',
}

const QUERY_TIMEOUT_SEC = 8
const CACHE_TTL_MS = 30 * 60 * 1000
const JP_SOURCE_FAIL_TTL_MS = 30 * 60 * 1000
const MIN_BYTES = 32 * 1024

const cache = new Map<string, { ts: number; result: TrailerResult; diagnostics: string[] }>()
const jpFailed = new Map<string, number>()

/* ------------------------------------------------------------------ */
/* 成功源记忆：渲染层确认起播后回报，落盘 <userData>/trailer-success.json  */
/*   · 同一番号下次直接复用，零网络请求，不再「每次重新搜一遍」            */
/*   · 记忆里的地址排到 urls 第一位，并作为本次播放的默认画质              */
/*   · 记忆源播放失败时由渲染层带 staleUrl 请求，主进程清除后重新查询      */
/* ------------------------------------------------------------------ */
export interface TrailerSuccessRecord {
  vid: string
  /** 实际播放成功的地址（用户手切画质后可能与 result.url 不同） */
  url: string
  result: TrailerResult
  ts: number
  plays: number
}
const successMap = new Map<string, TrailerSuccessRecord>()
let successLoaded = false

function successFile(): string {
  return path.join(app.getPath('userData'), 'trailer-success.json')
}
function loadSuccess(): void {
  if (successLoaded) return
  successLoaded = true
  try {
    const parsed = JSON.parse(fs.readFileSync(successFile(), 'utf8'))
    for (const [vid, rec] of Object.entries(parsed?.records || {})) {
      const r = rec as TrailerSuccessRecord
      if (r && /^https?:\/\//i.test(String(r.url || '')) && r.result) {
        successMap.set(String(vid).toLowerCase(), r)
      }
    }
  } catch { /* 首次运行 / 文件损坏：从空记忆开始 */ }
}
function saveSuccess(): void {
  try {
    const file = successFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const records: Record<string, TrailerSuccessRecord> = {}
    for (const [k, v] of successMap) records[k] = v
    fs.writeFileSync(file, JSON.stringify({ version: 1, records }, null, 2), 'utf8')
  } catch (e: any) {
    logService.warn('TrailerSource', `成功源记忆写入失败：${String(e?.message || e).slice(0, 120)}`)
  }
}
function resultFromSuccess(rec: TrailerSuccessRecord): TrailerResult {
  const base = rec.result || ({} as TrailerResult)
  const url = rec.url
  const qualities: Record<string, string> = { ...(base.qualities || {}) }
  const hit = Object.keys(qualities).find(k => qualities[k] === url)
  const urls = Array.from(new Set([url, ...(base.urls || []), ...Object.values(qualities)]))
  return {
    ...base,
    url, qualities, urls,
    quality: hit || base.quality || null,
    directUrl: url,
    requestID: base.requestID || `remembered_${rec.ts}`,
    endpoint: base.endpoint || '记忆源',
  }
}
/** 起播成功后由渲染层回报；同一地址重复成功只累加次数 */
export function reportTrailerSuccess(vid: string, url: string, result: TrailerResult): void {
  const key = String(vid || '').trim().toLowerCase()
  const u = String(url || '').trim()
  if (!key || !/^https?:\/\//i.test(u) || !result) return
  loadSuccess()
  const old = successMap.get(key)
  const rec: TrailerSuccessRecord = {
    vid: key, url: u, result, ts: Date.now(), plays: (old?.plays || 0) + 1,
  }
  successMap.set(key, rec)
  saveSuccess()
  // 同会话内也走缓存，避免记忆刚写入又被一次普通查询覆盖
  cache.set(key, {
    ts: Date.now(), result: resultFromSuccess(rec), diagnostics: ['来自成功源记忆'],
  })
}
/** 清除记忆；传 url 时只有地址匹配才清（避免旧请求误清新记忆） */
export function forgetTrailerSuccess(vid: string, url?: string): boolean {
  const key = String(vid || '').trim().toLowerCase()
  if (!key) return false
  loadSuccess()
  const rec = successMap.get(key)
  if (!rec) return false
  if (url && String(url).trim() !== rec.url) return false
  successMap.delete(key)
  cache.delete(key)
  saveSuccess()
  logService.info('TrailerSource', `${vid} 成功源记忆已清除${url ? '（该地址播放失败）' : ''}`)
  return true
}

/* ------------------------------------------------------------------ */
/* 类型：与脚本 result() / showTrailerOverlay 参数一一对应                */
/* ------------------------------------------------------------------ */

export interface TrailerResult {
  /** 当前播放地址：qualities[quality] || trailer */
  url: string
  /** 展示名，如 "Javxy | JavTrailers" */
  source: string
  /** 原始来源名，如 "JavTrailers"（回落时用来判定 skip） */
  javxySource: string
  /** 脚本 p.type；'hls' 必须交给 hls.js */
  type: 'hls' | 'video'
  /** 画质 map：{ hhb: url, hmb: url, mmb: url } */
  qualities: Record<string, string>
  quality: string | null
  /** 备用画质/线路（脚本 Ae），播放失败时先在这里换 */
  urls: string[]
  directUrl: string
  proxied: boolean
  requiresJP: boolean
  /** 脚本 p.fallback：备用来源名数组（不是 URL） */
  fallbackSources: string[]
  requestID: string
  endpoint: string
}

export interface TrailerResolveParams {
  vid: string
  force?: boolean
  /** 评论区贴出的预告片直链（保留旧能力，作为 result.urls 末尾的兜底线路） */
  links?: Array<{ url: string; kind?: string }>
  /** 回落查询：已失败的来源名 */
  skip?: string[]
  /** 回落查询：指定备用来源 */
  source?: string[]
  playbackFallback?: boolean
  proxyPlayback?: boolean
  requestID?: string
}

export interface TrailerResolveResult {
  result: TrailerResult | null
  diagnostics: string[]
  /** 本次结果来自「上次播放成功」记忆，未访问网络 */
  fromSuccess?: boolean
}

export interface PrepareTrailerResult {
  ok: boolean
  filePath?: string
  label?: string
  source?: string
  reason?: string
}

/* ------------------------------------------------------------------ */
/* 脚本等价工具                                                        */
/* ------------------------------------------------------------------ */

function sourceLabel(raw: unknown): string {
  const s = String(raw || '').trim()
  return SOURCE_LABELS[s] || (s ? `Javxy | ${s}` : 'Javxy')
}

function sortQualityKeys(map: Record<string, string>): string[] {
  return Object.keys(map || {})
    .filter(k => !!map[k])
    .sort((a, b) => {
      const ia = QUALITY_ORDER.indexOf(a.toLowerCase())
      const ib = QUALITY_ORDER.indexOf(b.toLowerCase())
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
    })
}

function isHlsType(url: string, type: unknown): boolean {
  return String(type || '').toLowerCase() === 'hls' || /\.m3u8(?:[?#]|$)/i.test(String(url || ''))
}

function createQueryRequestID(): string {
  return `jr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

function apiHeaders(ep: { auth: boolean }): Record<string, string> {
  const h: Record<string, string> = {
    Accept: 'application/json,text/plain,*/*',
    'X-Javxy-Principal': JAVXY_PRINCIPAL,
  }
  if (ep.auth) h['X-Javxy-Token'] = JAVXY_TOKEN
  return h
}

/** 脚本 markJpSourceTemporarilyFailed / isJpSourceTemporarilyFailed */
export function markJpSourceTemporarilyFailed(source: string): void {
  jpFailed.set(String(source || '').trim().toUpperCase(), Date.now())
}
function isJpSourceTemporarilyFailed(source: string): boolean {
  const ts = jpFailed.get(String(source || '').trim().toUpperCase())
  if (!ts) return false
  if (Date.now() - ts > JP_SOURCE_FAIL_TTL_MS) { jpFailed.delete(String(source).toUpperCase()); return false }
  return true
}

/** 脚本 normalizeJavxySource：把展示名归一成 API 认识的来源名 */
export function normalizeJavxySource(raw: unknown): string {
  const s = String(raw || '').trim().toLowerCase()
  if (s.includes('fc2')) return 'FC2'
  if (s.includes('mgstage')) return 'MGStage'
  if (s.includes('heydouga')) return 'Direct'
  if (s.includes('mywife')) return 'MYWIFE'
  if (s.includes('duga')) return 'DUGA'
  if (s.includes('javtrailers')) return 'JavTrailers'
  if (s.includes('javdb')) return 'JavDB'
  if (s.includes('avwikidb')) return 'AVWikiDB'
  if (s.includes('javdatabase')) return 'JAVDatabase'
  if (s.includes('dmm')) return 'DMM'
  return ''
}

/* ------------------------------------------------------------------ */
/* 脚本 fromJavxyCcCd：主站优先串行查询，返回单个 result                  */
/* ------------------------------------------------------------------ */

function parsePayload(p: any, ep: string, proxiedByMode: boolean, requestID: string): TrailerResult | null {
  const trailer = String(p?.trailer || '').trim()
  if (!trailer) return null
  const rawMap = p?.qualities && typeof p.qualities === 'object' ? p.qualities : {}
  const qualities: Record<string, string> = {}
  for (const [k, v] of Object.entries(rawMap)) {
    const u = String(v || '').trim()
    if (u && /^https?:\/\//i.test(u)) qualities[k] = u
  }
  const keys = sortQualityKeys(qualities)
  const quality = p?.quality && qualities[p.quality]
    ? String(p.quality)
    : (keys[0] || null)
  const url = (quality && qualities[quality]) || trailer
  const rawSource = String(p?.source || '').trim()
  const baseLabel = sourceLabel(rawSource)
  const proxied = !!p?.proxy || proxiedByMode
  const source = proxied ? `${baseLabel} | 代理` : baseLabel
  const apiUrls: string[] = Array.isArray(p?.urls)
    ? p.urls.map((u: unknown) => String(u || '').trim()).filter((u: string) => /^https?:\/\//i.test(u))
    : []
  const urls = apiUrls.length ? Array.from(new Set(apiUrls)) : keys.map(k => qualities[k])
  const ordered = Array.from(new Set([url, ...urls].filter(Boolean)))
  const type: 'hls' | 'video' = isHlsType(url, p?.type) ? 'hls' : 'video'
  return {
    url, source, javxySource: rawSource, type, qualities, quality,
    urls: ordered, directUrl: url, proxied, requiresJP: !!p?.requiresJP,
    fallbackSources: Array.isArray(p?.fallback)
      ? p.fallback.map((s: unknown) => String(s || '').trim()).filter(Boolean) : [],
    requestID, endpoint: ep,
  }
}

async function fromJavxyCcCd(
  vid: string, opts: TrailerResolveParams, diagnostics: string[],
): Promise<TrailerResult | null> {
  const q = new URLSearchParams({ client: 'laosiji-new' })
  const skip = Array.from(new Set((opts.skip || []).map(normalizeJavxySource).filter(Boolean)))
  const prefer = Array.from(new Set((opts.source || []).map(s => String(s || '').trim()).filter(Boolean)))
  if (skip.length) q.set('skip', skip.join(','))
  if (prefer.length) q.set('source', prefer.join(','))
  if (opts.playbackFallback) q.set('purpose', 'playback-fallback')
  else if (opts.proxyPlayback) q.set('purpose', 'proxy-playback')
  const requestID = opts.requestID || createQueryRequestID()
  q.set('request_id', requestID)

  let rateLimited = false
  for (const ep of JAVXY_ENDPOINTS) {
    const url = `${ep.base}/api/trailers/${encodeURIComponent(vid)}?${q.toString()}`
    let r: { status: number; data: string }
    try {
      r = await HttpClient.get(url, {
        timeout: QUERY_TIMEOUT_SEC, retries: 0, headers: apiHeaders(ep), quiet: true,
      })
    } catch (e: any) {
      diagnostics.push(`${ep.label}：网络失败（${String(e?.message || e).slice(0, 80)}），尝试下一节点`)
      continue
    }
    if (!r || r.status >= 500 || r.status === 0) {
      diagnostics.push(`${ep.label}：服务异常 HTTP ${r?.status ?? 0}，尝试下一节点`)
      continue
    }
    if (r.status === 429) {
      rateLimited = true
      diagnostics.push(`${ep.label}：限流 429，尝试下一节点`)
      continue
    }
    if (r.status === 401 || r.status === 403) {
      diagnostics.push(`${ep.label}：鉴权被拒 HTTP ${r.status}，尝试下一节点`)
      continue
    }
    if (r.status < 200 || r.status >= 400) {
      diagnostics.push(`${ep.label}：无结果 HTTP ${r.status}`)
      return null
    }
    let p: any
    try { p = JSON.parse(String(r.data || '')) } catch {
      diagnostics.push(`${ep.label}：JSON 解析失败，尝试下一节点`)
      continue
    }
    const result = parsePayload(p, ep.label, !!opts.proxyPlayback, requestID)
    if (!result) {
      diagnostics.push(`${ep.label}：响应无 trailer 字段（字段：${Object.keys(p || {}).slice(0, 8).join(',')}）`)
      return null
    }
    diagnostics.push(
      `${ep.label}：${result.source} · ${result.type.toUpperCase()} · ${result.quality || '默认画质'}` +
      ` · ${Object.keys(result.qualities).length} 个画质 / ${result.urls.length} 个地址`,
    )
    return result
  }
  if (rateLimited) diagnostics.push('接口触发限流，可稍后点「重新解析」')
  return null
}

/**
 * 脚本 TrailerResolver.get() 的等价入口。
 * - 首次查询（无 skip/source/purpose）走 30min 缓存；DMM 曾被标记失败时自动带 skip。
 * - 回落查询不读也不写缓存，避免一次失败污染后续解析。
 */
export async function resolveTrailer(opts: TrailerResolveParams): Promise<TrailerResolveResult> {
  const vid = String(opts?.vid || '').trim()
  if (!vid) return { result: null, diagnostics: ['缺少番号'] }
  const key = vid.toLowerCase()
  const isFallback = !!(opts.skip?.length || opts.source?.length || opts.playbackFallback || opts.proxyPlayback)
  const diagnostics: string[] = []

  if (!isFallback) {
    // ① 成功源记忆优先于 30min 缓存：URL 可能已经换过，且完全不需要网络请求
    if (!opts.force) {
      loadSuccess()
      const rec = successMap.get(key)
      if (rec) {
        const remembered = resultFromSuccess(rec)
        return {
          result: remembered,
          fromSuccess: true,
          diagnostics: [
            `使用上次播放成功的源（${remembered.source} · 已成功 ${rec.plays} 次），本次未重新查询`,
            '点「重新解析」可强制换源；该地址播放失败会自动清除记忆并重新查找',
          ],
        }
      }
    }
    const cached = cache.get(key)
    if (cached && !opts.force && Date.now() - cached.ts < CACHE_TTL_MS) {
      return { result: cached.result, diagnostics: [`命中本地缓存（${cached.result.source}）`] }
    }
  }

  const autoSkip = Array.from(new Set(opts.skip || []))
  if (!isFallback && isJpSourceTemporarilyFailed('DMM') && !autoSkip.some(s => normalizeJavxySource(s) === 'DMM')) {
    autoSkip.push('DMM')
    diagnostics.push('DMM 近期播放失败，本次查询自动跳过（与脚本 30 分钟标记一致）')
  }

  const result = await fromJavxyCcCd(vid, { ...opts, skip: autoSkip }, diagnostics)
  if (!result) {
    diagnostics.push('预告片接口暂未返回可用地址（可点「重新解析」重试）')
    return { result: null, diagnostics }
  }
  // 评论区直链沿用旧能力：只作为 result.urls 末尾的兜底线路，不改变脚本主取源
  let extra = 0
  for (const l of opts.links || []) {
    const u = String(l?.url || '').trim()
    if (!u || (l.kind && l.kind !== 'preview') || !/^https?:\/\//i.test(u)) continue
    if (result.urls.includes(u)) continue
    result.urls.push(u)
    extra++
  }
  if (extra) diagnostics.push(`评论区直链 ${extra} 条已加入备选线路`)
  if (!isFallback) cache.set(key, { ts: Date.now(), result, diagnostics })
  logService.info('TrailerSource', `${vid} → ${result.source} / ${result.type} / ${result.quality || '-'} @ ${result.endpoint}`)
  return { result, diagnostics }
}

/**
 * 脚本 fallbackResolver：播放失败后按「已失败来源」重新查询。
 * skip 里含 JavDB 时脚本返回 null（没有更多备用来源可换）。
 */
export async function resolveTrailerFallback(
  vid: string, failedSources: string[], requestID?: string,
): Promise<TrailerResolveResult> {
  const normalized = Array.from(new Set(failedSources.map(normalizeJavxySource).filter(Boolean)))
  if (normalized.includes('JavDB')) {
    return { result: null, diagnostics: ['备用来源已全部尝试（JavDB 为最后一档）'] }
  }
  if (normalized.includes('DMM')) markJpSourceTemporarilyFailed('DMM')
  const source = normalized.includes('JavTrailers') ? ['JavDB'] : ['JavTrailers', 'JavDB']
  const diagnostics = [`播放失败回落：skip=${normalized.join(',') || '-'} → source=${source.join(',')}`]
  const r = await resolveTrailer({
    vid, skip: normalized, source, playbackFallback: true, requestID, force: true,
  })
  return { result: r.result, diagnostics: [...diagnostics, ...r.diagnostics] }
}

/* ------------------------------------------------------------------ */
/* HLS 分片 / 播放列表代理请求                                           */
/* ------------------------------------------------------------------ */

export interface TrailerSegmentResult {
  ok: boolean
  status?: number
  url?: string
  text?: string
  /** 二进制分片；Electron IPC 支持 Uint8Array 结构化克隆 */
  bytes?: Uint8Array
  error?: string
}

/**
 * 脚本 GM_xmlhttpRequest 在 Electron 里的等价兜底：主进程发请求，不受渲染层
 * 同源策略约束。渲染层自定义 Hls loader 先试 fetch（更快），失败才落到这里。
 */
export async function fetchTrailerSegment(opts: {
  url: string
  binary?: boolean
  timeout?: number
  headers?: Record<string, string>
}): Promise<TrailerSegmentResult> {
  const url = String(opts?.url || '').trim()
  if (!/^https?:\/\//i.test(url)) return { ok: false, url, error: '非法 URL' }
  try {
    const r = await HttpClient.getBuffer(url, {
      timeout: Math.max(3, Math.min(30, Number(opts.timeout) || 15)),
      retries: 0,
      quiet: true,
      headers: {
        Accept: opts.binary ? '*/*' : 'application/vnd.apple.mpegurl, application/x-mpegURL, */*',
        ...(opts.headers || {}),
      },
    })
    if (r.status < 200 || r.status >= 300) {
      return { ok: false, status: r.status, url, error: `HTTP ${r.status}` }
    }
    return opts.binary
      ? { ok: true, status: r.status, url, bytes: new Uint8Array(r.data) }
      : { ok: true, status: r.status, url, text: r.data.toString('utf-8') }
  } catch (e: any) {
    return { ok: false, url, error: String(e?.message || e).slice(0, 160) }
  }
}

/* ------------------------------------------------------------------ */
/* 另存：只下载渲染层传来的「当前可播放地址」，与播放通道解耦             */
/* ------------------------------------------------------------------ */

function looksLikeHtml(file: string): boolean {
  try {
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(64)
    fs.readSync(fd, buf, 0, 64, 0)
    fs.closeSync(fd)
    const head = buf.toString('utf-8', 0, 64).trimStart().toLowerCase()
    return head.startsWith('<!doctype') || head.startsWith('<html')
      || head.startsWith('<?xml') || head.startsWith('<error')
  } catch { return true }
}

function usableFile(file: string): boolean {
  try {
    return fs.existsSync(file) && fs.statSync(file).size >= MIN_BYTES && !looksLikeHtml(file)
  } catch { return false }
}

function urlKey(url: string): string {
  let h = 0;
  for (let i = 0; i < url.length; i++) h = ((h << 5) - h + url.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36).slice(0, 8);
}

export async function prepareTrailer(opts: {
  vid: string
  url?: string
  force?: boolean
}): Promise<PrepareTrailerResult> {
  const url = String(opts?.url || '').trim()
  if (!/^https?:\/\//i.test(url)) return { ok: false, reason: '没有可用的预告片地址' }
  if (/\.m3u8(?:[?#]|$)/i.test(url)) {
    return { ok: false, reason: 'HLS 是播放列表分片，请用播放器内「打开」在浏览器另存，或先切换到 MP4 画质' }
  }
  const dir = path.join(app.getPath('userData'), 'web-downloads', 'trailers')
  try { fs.mkdirSync(dir, { recursive: true }) } catch { /* 下面自然失败 */ }
  const vidSafe = String(opts.vid || 'misc').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40)
  const ext = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url)?.[1] || 'mp4'
  const savePath = path.join(dir, `${vidSafe}_${urlKey(url)}.${ext}`)
  if (!opts.force && usableFile(savePath)) return { ok: true, filePath: savePath }
  try {
    const ok = await HttpClient.download(url, savePath, {
      timeout: 60, retries: 0,
      headers: { Referer: new URL(url).origin, Accept: '*/*' },
    })
    if (ok && usableFile(savePath)) return { ok: true, filePath: savePath }
    try { if (fs.existsSync(savePath)) fs.unlinkSync(savePath) } catch { /* ignore */ }
    return { ok: false, reason: '另存失败（该地址可能只允许浏览器播放）' }
  } catch (e: any) {
    try { if (fs.existsSync(savePath)) fs.unlinkSync(savePath) } catch { /* ignore */ }
    return { ok: false, reason: `另存失败：${e?.message || e}` }
  }
}
