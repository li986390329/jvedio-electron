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
import * as javxyAccount from './javxy-account.service'
import { javDbSessionService, JAVDB_PARTITION, DESKTOP_UA } from './javdb-view.service'

/* 【2026-12-05：3.4.0 鉴权换代】
 * 脚本 3.1.2 的 X-Javxy-Token 内置 token 已废弃；3.4 改为用户在账号中心签发的
 * 个人口令（jxk_xxx.xxx），请求头 Authorization: Bearer <口令>。鉴权全部收敛到
 * javxy-account.service.ts：口令持久化 / 校验 / 错误分类 / 代理探测 / 429 退避。
 * 取源请求头统一走 javxyAccount.authHeaders()，不要再硬编码任何 token。 */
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
/*   · 【源级记忆】除番号→URL 外，还统计每个来源（JavTrailers/DMM/…）的     */
/*     成功/失败次数：其他影片验证可播的源，后续所有影片都优先使用          */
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

/** 源级成功统计：跨影片全局，某个源在其他影片成功过就值得优先尝试 */
export interface TrailerSourceStat {
  source: string
  successes: number
  fails: number
  lastSuccess: number
}
/** 源级成功记录的时效：超过 7 天不再作为偏好（站点改版/地址规则变化太久的源不可信） */
const SOURCE_TRUST_TTL_MS = 7 * 24 * 60 * 60 * 1000
const sourceStats = new Map<string, TrailerSourceStat>()

function sourceFileData(): { version: number; records: Record<string, TrailerSuccessRecord>; sources: Record<string, TrailerSourceStat> } {
  const records: Record<string, TrailerSuccessRecord> = {}
  for (const [k, v] of successMap) records[k] = v
  const sources: Record<string, TrailerSourceStat> = {}
  for (const [k, v] of sourceStats) sources[k] = v
  return { version: 1, records, sources }
}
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
    for (const [src, st] of Object.entries(parsed?.sources || {})) {
      const s = st as TrailerSourceStat
      if (s && typeof s.successes === 'number' && s.successes > 0) {
        sourceStats.set(String(src), { source: String(src), successes: s.successes, fails: s.fails || 0, lastSuccess: s.lastSuccess || 0 })
      }
    }
    // 旧版本文件只有 records 没有 sources：从历史成功记录回填源级统计，
    // 否则升级后第一次查询时偏好为空，又从随机源开始试错
    for (const rec of Object.values(parsed?.records || {}) as TrailerSuccessRecord[]) {
      const src = String(rec?.result?.javxySource || '').trim()
      if (!src || sourceStats.has(src)) continue
      if (Date.now() - (rec.ts || 0) > SOURCE_TRUST_TTL_MS) continue
      sourceStats.set(src, { source: src, successes: 1, fails: 0, lastSuccess: rec.ts || 0 })
    }
  } catch { /* 首次运行 / 文件损坏：从空记忆开始 */ }
}
function saveSuccess(): void {
  try {
    const file = successFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(sourceFileData(), null, 2), 'utf8')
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
/** 起播成功后由渲染层回报；同一地址重复成功只累加次数，并同步累加源级成功 */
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
  // 源级统计：该来源又验证可播一次（跨影片共享，驱动后续影片的取源偏好）
  const src = String(result.javxySource || '').trim()
  if (src) {
    const st = sourceStats.get(src) || { source: src, successes: 0, fails: 0, lastSuccess: 0 }
    st.successes += 1
    st.lastSuccess = Date.now()
    sourceStats.set(src, st)
  }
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
/**
 * 【修复3】源级失败回报：某来源在当前影片彻底弃用（重查 3 次仍不可播）时累加失败。
 * URL 失效 ≠ 源失效（签名过期是常态），所以只有真正弃源时才计失败。
 * 传 vid 时同时清该番号的 30min 缓存 —— 弃用说明缓存里那份数据播不了，
 * 不清的话用户重开预览会先命中缓存、再次撞同一个死地址。
 */
export function markTrailerSourceFailed(source: string, vid?: string): void {
  const s = String(source || '').trim()
  if (!s) return
  loadSuccess()
  const st = sourceStats.get(s) || { source: s, successes: 0, fails: 0, lastSuccess: 0 }
  st.fails += 1
  sourceStats.set(s, st)
  const v = String(vid || '').trim().toLowerCase()
  if (v) cache.delete(v)
  saveSuccess()
  logService.info('TrailerSource', `来源 ${s} 播放失败被弃用（累计失败 ${st.fails} 次）${v ? `，已清除 ${v} 的查询缓存` : ''}`)
}
/**
 * 【修复2】其他影片成功过的最佳来源：成功过且 7 天内成功过就保持优先资格。
 * 失败不能一票否决 —— 渲染层对信任源本来就校验 3 次才弃用，弃用累计
 * 3 次且成功没有反超才取消优先资格，否则「唯一成功过的源」一次失败
 * 就永远轮不上，偏好形同虚设。
 */
function preferredSource(): string | null {
  let best: TrailerSourceStat | null = null
  for (const st of sourceStats.values()) {
    if (st.successes <= 0) continue
    if (Date.now() - st.lastSuccess > SOURCE_TRUST_TTL_MS) continue
    // 弃用 3 次（每次弃用前已经历至少 3 轮同源校验）且无成功反超 → 不再优先
    if (st.fails >= 3 && st.fails >= st.successes) continue
    if (!best || st.successes - st.fails > best.successes - best.fails
      || (st.successes - st.fails === best.successes - best.fails && st.lastSuccess > best.lastSuccess)) {
      best = st
    }
  }
  return best?.source || null
}
/** 来源名是否是「其他影片成功过」的信任源（渲染层据此至少校验 3 次才弃用） */
function isTrustedSource(raw: string): boolean {
  const s = String(raw || '').trim()
  if (!s) return false
  const st = sourceStats.get(s)
  if (!st || st.successes <= 0) return false
  return Date.now() - st.lastSuccess <= SOURCE_TRUST_TTL_MS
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
  /** 【对齐 other-func2】偏好来源：服务端在可用范围内优先返回（fallback 查询用） */
  prefer?: string[]
  /** 回落查询：指定备用来源 */
  source?: string[]
  playbackFallback?: boolean
  proxyPlayback?: boolean
  requestID?: string
  /** 3.4 JavDB 兜底源：当前详情若来自 JavDB，传详情页 URL 供 preview_url 解析 */
  javdbUrl?: string
}

/** 从可选线索里找出 JavDB 影片详情页地址（/v/{id}） */
function findJavdbDetailUrl(opts: TrailerResolveParams): string {
  const candidates: string[] = [opts.javdbUrl || '']
  for (const l of opts.links || []) {
    const u = String(l?.url || '').trim()
    if (u) candidates.push(u)
  }
  for (const raw of candidates) {
    try {
      const u = new URL(raw)
      if (!/(?:^|\.)javdb\d*\.com$/i.test(u.hostname)) continue
      if (!/^\/v\/[^/]+/i.test(u.pathname)) continue
      return u.toString()
    } catch { /* 非法 URL 跳过 */ }
  }
  return ''
}

/** 3.4 javdbWebPreview：详情页解析 preview 端点 + csrf → 请求 /preview_url 拿 HLS */
async function tryJavdbPreview(
  vid: string, detailUrl: string, diagnostics: string[],
): Promise<TrailerResult | null> {
  // 直接取详情页原始 HTML 解析 preview 元数据（与 fetchJavdbVideoDetail 共用 JavDB 会话）
  let html: string | null = null
  try {
    await javDbSessionService.ensure().catch(() => {})
    const r = await HttpClient.get(detailUrl, {
      timeout: 10, retries: 0, quiet: true,
      partition: JAVDB_PARTITION, useSessionCookies: true, userAgent: DESKTOP_UA,
      headers: { Accept: 'text/html,application/xhtml+xml' },
    })
    if (r && r.status >= 200 && r.status < 400) html = String(r.data || '')
  } catch { /* ignore */ }
  if (!html) {
    diagnostics.push('JavDB 兜底：详情页不可读（需登录且原站可播放）')
    return null
  }
  // video#preview-video / video[data-movie-detail-target=previewVideo]：src + data-url + csrf
  const srcMatch = html.match(/<video[^>]*\bid=["']preview-video["'][^>]*>/i)
    || html.match(/<video[^>]*data-movie-detail-target=["']previewVideo["'][^>]*>/i)
  const tag = srcMatch?.[0] || ''
  const rawSrc = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1]
    || html.match(/<video[^>]*preview-video[\s\S]{0,300}?<source[^>]*src=["']([^"']+)["']/i)?.[1] || ''
  const endpoint = tag.match(/\bdata-url=["']([^"']+)["']/i)?.[1] || ''
  const csrf = html.match(/<meta[^>]*name=["']csrf-token["'][^>]*content=["']([^"']+)["']/i)?.[1]
    || html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']csrf-token["']/i)?.[1] || ''
  // 直链 m3u8 直接可用
  if (rawSrc && /\.m3u8(?:[?#]|$)/i.test(rawSrc)) {
    diagnostics.push('JavDB 兜底：原站页面已给出预告直链')
    return makeJavdbResult(vid, rawSrc, detailUrl)
  }
  if (!endpoint || !csrf) {
    diagnostics.push('JavDB 兜底：页面未含 preview 端点/csrf（可能未登录或该片无预告）')
    return null
  }
  try {
    const detail = new URL(detailUrl)
    const epUrl = new URL(endpoint.replace(/&amp;/g, '&'), detail)
    if (epUrl.origin !== detail.origin || !/\/_?preview_url$|\/preview_url$/i.test(epUrl.pathname)) {
      diagnostics.push('JavDB 兜底：preview 端点地址异常，已跳过')
      return null
    }
    const r = await HttpClient.get(epUrl.toString(), {
      timeout: 10, retries: 0, quiet: true,
      partition: JAVDB_PARTITION, useSessionCookies: true, userAgent: DESKTOP_UA,
      headers: { Accept: 'application/json', 'X-CSRF-Token': csrf },
    })
    if (!r || r.status < 200 || r.status >= 400) {
      diagnostics.push(`JavDB 兜底：preview_url HTTP ${r?.status ?? 0}`)
      return null
    }
    const p = JSON.parse(String(r.data || ''))
    const m3u8 = String(p?.url || '').trim()
    if (!/\.m3u8(?:[?#]|$)/i.test(m3u8)) {
      diagnostics.push('JavDB 兜底：未返回预告地址（请确认已登录且原站可播放）')
      return null
    }
    diagnostics.push('JavDB 兜底：从原站 preview_url 拿到 HLS')
    return makeJavdbResult(vid, m3u8, detailUrl)
  } catch (e: any) {
    diagnostics.push(`JavDB 兜底失败：${String(e?.message || e).slice(0, 80)}`)
    return null
  }
}

function makeJavdbResult(vid: string, url: string, detailUrl: string): TrailerResult {
  const requestID = createQueryRequestID()
  return {
    url, source: 'Javxy | Javdb', javxySource: 'JavDB', type: 'hls',
    qualities: {}, quality: null, urls: [url], directUrl: url,
    proxied: false, requiresJP: false, fallbackSources: [],
    requestID, endpoint: detailUrl,
  }
}

export interface TrailerResolveResult {
  result: TrailerResult | null
  diagnostics: string[]
  /** 本次结果来自「上次播放成功」记忆，未访问网络 */
  fromSuccess?: boolean
  /** 【修复2】本次结果来源在其他影片上成功过：渲染层播放失败时对它至少校验 3 次才弃用 */
  trustedSource?: string
  /** 【修复3】记忆来源的原始名：记忆 URL 失效重查时带 source 偏好，直接拿同源新地址 */
  rememberedSource?: string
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

/** 【对齐 other-func2 parseError】解析 Javxy 错误响应体里的错误码（如 ip_banned） */
function parseJavxyError(body: string): string | null {
  const t = String(body || '').trim()
  if (!t) return null
  try {
    const parsed = JSON.parse(t)
    return String(parsed?.code || '').trim() || null
  } catch {
    return null
  }
}

/** 401/403/错误响应体摘要：JSON 取 code/message，HTML 取可见前缀，避免刷屏 */
function errorSnippet(body: string, max = 90): string {
  const t = String(body || '').trim()
  if (!t) return '空响应'
  try {
    const p = JSON.parse(t)
    const code = String(p?.code || '').trim()
    const msg = String(p?.message || p?.error || '').trim()
    return [code, msg].filter(Boolean).join(' / ').slice(0, max) || t.slice(0, max)
  } catch {
    return t.replace(/\s+/g, ' ').slice(0, max)
  }
}

function apiHeaders(_ep: { auth: boolean }): Record<string, string> {
  // 3.4：Bearer 个人口令（有口令时）+ X-Javxy-Principal，内置 token 已移除
  return javxyAccount.authHeaders()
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
  const prefer = Array.from(new Set((opts.prefer || []).map(s => String(s || '').trim()).filter(Boolean)))
  const src = Array.from(new Set((opts.source || []).map(s => String(s || '').trim()).filter(Boolean)))
  if (skip.length) q.set('skip', skip.join(','))
  // 【对齐 other-func2】prefer = 偏好来源（服务端优先但不强制）；source = 指定来源
  if (prefer.length) q.set('prefer', prefer.join(','))
  if (src.length) q.set('source', src.join(','))
  if (opts.playbackFallback) q.set('purpose', 'playback-fallback')
  else if (opts.proxyPlayback) q.set('purpose', 'proxy-playback')
  const requestID = opts.requestID || createQueryRequestID()
  q.set('request_id', requestID)
  // 【可观测性】把协议版本/节点链/查询参数写进 diagnostics，
  // 让弹窗里不只是一句「暂未返回可用地址」，能直接看出是哪个节点、哪种鉴权失败。
  const hasPersonalToken = javxyAccount.hasToken()
  diagnostics.push(
    `Javxy 取源：${JAVXY_ENDPOINTS.length} 节点串行（主站 ${hasPersonalToken ? '个人口令' : '匿名'} → Worker 兜底）` +
    ` · 番号 ${vid}` +
    (skip.length ? ` · skip=${skip.join('|')}` : '') +
    (src.length ? ` · source=${src.join('|')}` : '') +
    (prefer.length ? ` · prefer=${prefer.join('|')}` : ''),
  )
  if (!hasPersonalToken) {
    diagnostics.push('未设置 Javxy 个人口令：匿名查询额度受限，部分预告片可能取不到（设置→影片预告可填）')
  }

  let rateLimited = false
  for (const ep of JAVXY_ENDPOINTS) {
    // 【3.4 rememberBackoff】该端点仍在 429 退避窗口内：直接跳过，不再打请求
    const scope = `endpoint:${ep.label}`
    if (javxyAccount.isBackedOff(scope)) {
      diagnostics.push(`${ep.label}：限流退避中，本次跳过（稍后自动恢复）`)
      rateLimited = true
      continue
    }
    const url = `${ep.base}/api/trailers/${encodeURIComponent(vid)}?${q.toString()}`
    let r: { status: number; data: string; headers?: any }
    try {
      r = await HttpClient.get(url, {
        timeout: QUERY_TIMEOUT_SEC, retries: 0, headers: apiHeaders(ep), quiet: true,
      })
    } catch (e: any) {
      diagnostics.push(`${ep.label}：网络失败（${String(e?.message || e).slice(0, 140)}），尝试下一节点`)
      continue
    }
    if (!r || r.status >= 500 || r.status === 0) {
      diagnostics.push(`${ep.label}：服务异常 HTTP ${r?.status ?? 0}，尝试下一节点`)
      continue
    }
    if (r.status === 429) {
      rateLimited = true
      const failure = javxyAccount.accessFailure(429, r.data)
      const retryAfter = String(r.headers?.['retry-after']?.[0] || r.headers?.['Retry-After'] || '')
      javxyAccount.rememberBackoff(`endpoint:${ep.label}`, 429, retryAfter ? `retry-after: ${retryAfter}` : '', r.data)
      diagnostics.push(`${ep.label}：${javxyAccount.accessMessage(failure) || '限流 429'}，尝试下一节点`)
      continue
    }
    if (r.status === 401 || r.status === 403) {
      // 【对齐 3.4 accessFailure】不可恢复的账号类错误直接终止，避免逐节点刷同样的提示
      const failure = javxyAccount.accessFailure(r.status, r.data)
      if (failure === 'ip_banned') {
        diagnostics.push(`${ep.label}：Javxy 返回 IP 封禁，已停止本次查询`)
        return null
      }
      if (failure === 'invalid_token' || failure === 'account_blocked'
        || failure === 'permission_required' || failure === 'account_required') {
        diagnostics.push(`${ep.label}：${javxyAccount.accessMessage(failure)}（响应 ${errorSnippet(r.data)}）`)
        return null
      }
      diagnostics.push(`${ep.label}：鉴权被拒 HTTP ${r.status}（${failure || errorSnippet(r.data)}），尝试下一节点`)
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
 * - 【修复2】首查无显式来源偏好时，自动填「其他影片成功过的最佳来源」，
 *   后续所有影片都优先用被验证过的源，不再从随机源开始试错。
 * - 回落查询不读也不写缓存，避免一次失败污染后续解析。
 *   注意：仅带 source 偏好（skip/purpose 均无）仍算首查，可正常读写缓存。
 */
export async function resolveTrailer(opts: TrailerResolveParams): Promise<TrailerResolveResult> {
  const vid = String(opts?.vid || '').trim()
  if (!vid) return { result: null, diagnostics: ['缺少番号'] }
  const key = vid.toLowerCase()
  const isFallback = !!(opts.skip?.length || opts.playbackFallback || opts.proxyPlayback)
  const diagnostics: string[] = []

  if (!isFallback) {
    // ① 成功源记忆优先于 30min 缓存：URL 可能已经换过，且完全不需要网络请求
    if (!opts.force) {
      loadSuccess()
      const rec = successMap.get(key)
      if (rec) {
        const remembered = resultFromSuccess(rec)
        const memSrc = String(rec.result?.javxySource || '').trim()
        return {
          result: remembered,
          fromSuccess: true,
          // 记忆源本身就是验证过可播的源
          trustedSource: memSrc || undefined,
          rememberedSource: memSrc || undefined,
          diagnostics: [
            `使用上次播放成功的源（${remembered.source} · 已成功 ${rec.plays} 次），本次未重新查询`,
            '点「重新解析」可强制换源；该地址播放失败会按同源优先重新查找，不会盲目换源',
          ],
        }
      }
    }
    const cached = cache.get(key)
    if (cached && !opts.force && Date.now() - cached.ts < CACHE_TTL_MS) {
      const csrc = String(cached.result?.javxySource || '').trim()
      return {
        result: cached.result,
        diagnostics: [`命中本地缓存（${cached.result.source}）`],
        trustedSource: isTrustedSource(csrc) ? csrc : undefined,
      }
    }
    // ② 【修复2】无显式偏好时填入跨影片信任源（其他影片验证可播的来源）。
    //    用 prefer（服务端优先但不强制）而非 source（强制指定）——信任源没有
    //    当前影片时仍能拿到其他可用来源
    if (!opts.source?.length && !opts.prefer?.length) {
      const best = preferredSource()
      if (best) {
        opts.prefer = [best]
        diagnostics.push(`优先使用近期验证可播的来源 ${best}（其他影片成功过）`)
      }
    }
  }

  const autoSkip = Array.from(new Set(opts.skip || []))
  if (!isFallback && isJpSourceTemporarilyFailed('DMM') && !autoSkip.some(s => normalizeJavxySource(s) === 'DMM')) {
    autoSkip.push('DMM')
    diagnostics.push('DMM 近期播放失败，本次查询自动跳过（与脚本 30 分钟标记一致）')
  }

  let result = await fromJavxyCcCd(vid, { ...opts, skip: autoSkip }, diagnostics)
  if (!result) {
    // 【首查失败自动重试】用信任源（其他影片成功过的来源）硬指定再试一轮：
    // 首查的 prefer 是软偏好（服务端可能仍返回无预告的源），且主站/worker 存在
    // 网络抖动 —— 一次 source 硬指定的重试能救回大多数「点了三次才成功」的场景
    const best = preferredSource()
    if (best && !autoSkip.some(s => normalizeJavxySource(s) === normalizeJavxySource(best))) {
      diagnostics.push(`本次查询未命中，自动用上次成功的来源 ${best} 重试`)
      result = await fromJavxyCcCd(
        vid, { ...opts, skip: autoSkip, source: [best], prefer: undefined, force: true },
        diagnostics,
      )
    }
  }
  // 【3.4 代理中转兜底】普通取源全空时，探测服务端中转开关；开启且有口令则走中转再取一次。
  // 中转关闭/无权限时静默跳过，只留一句诊断，不影响普通播放。
  if (!result && !opts.proxyPlayback && !opts.playbackFallback && javxyAccount.hasToken()) {
    const st = await javxyAccount.proxyStatus()
    if (st.available) {
      diagnostics.push('服务端预告中转已开启，尝试中转播放')
      result = await fromJavxyCcCd(vid, { ...opts, skip: autoSkip, proxyPlayback: true, force: true }, diagnostics)
      if (!result) diagnostics.push('中转没有返回可播放结果，已回退普通播放')
    } else if (st.closed) {
      diagnostics.push('服务端已关闭预告中转，本次使用普通播放')
    } else if (st.accessFailure) {
      diagnostics.push(`${javxyAccount.accessMessage(st.accessFailure)}（中转探测）`)
    }
  }
  // 【3.4 JavDB 原站 preview_url 兜底】各源全空时，从 JavDB 详情页解析预览接口拿 HLS。
  // 仅当评论/详情里带 JavDB 影片地址时尝试（seed / links 里的 /v/ 链接）。
  if (!result) {
    const javdbUrl = findJavdbDetailUrl(opts)
    if (javdbUrl) {
      const fallback = await tryJavdbPreview(vid, javdbUrl, diagnostics)
      if (fallback) result = fallback
    }
  }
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
  const resultSrc = String(result.javxySource || '').trim()
  return {
    result, diagnostics,
    trustedSource: isTrustedSource(resultSrc) ? resultSrc : undefined,
  }
}

/**
 * 【对齐 other-func2 fallbackJavxyResult】播放失败后按「已失败来源」重新查询：
 *   · **只传 skip + purpose=playback-fallback**，后续来源顺序由服务端后台决定
 *     （新版脚本注释「仅跳过失败来源，后续顺序按服务端后台设置」——不再写死
 *     source=JavTrailers,JavDB，也移除了旧版「skip 含 JavDB 判死」的限制）
 *   · 【结合应用的源级记忆】其他影片成功过的信任源作为 prefer 传给服务端，
 *     服务端在可用范围内优先返回它
 */
export async function resolveTrailerFallback(
  vid: string, failedSources: string[], requestID?: string,
): Promise<TrailerResolveResult> {
  const normalized = Array.from(new Set(failedSources.map(normalizeJavxySource).filter(Boolean)))
  if (normalized.includes('DMM')) markJpSourceTemporarilyFailed('DMM')
  const prefer: string[] = []
  const best = preferredSource()
  if (best && !normalized.includes(normalizeJavxySource(best))) {
    prefer.push(best)
  }
  const diagnostics = [
    `播放失败回落：skip=${normalized.join(',') || '-'}${prefer.length ? ` · prefer=${prefer.join(',')}` : ''}（来源顺序由服务端决定）`,
  ]
  const r = await resolveTrailer({
    vid, skip: normalized, prefer: prefer.length ? prefer : undefined,
    playbackFallback: true, requestID, force: true,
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
