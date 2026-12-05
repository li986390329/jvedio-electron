// site-gateway.service.ts：站点访问网关（加速 / 可用性收口层）
// ---------------------------------------------------------------------------------
// 目标：在不改动业务抓取/缓存/解析逻辑的前提下，统一提供两件事：
//   ① 启动预连接：把握手/DNS 成本从「用户点击时」挪到「应用启动时」；
//   ② 镜像健康选路：主域名真实连续失败后，自动切到同站备用域名（逐站独立，熔断冷却）。
//
// 【设计红线 —— 保证不影响已有功能】
//   1. 默认（健康）时 pick() 恒返回 primary，业务拼出的 URL 与改动前逐字节一致；
//   2. 只在业务请求「网络层失败」时记录一次 failure，不在预热探测里记（探测失败属常态）；
//   3. 切换是逐站独立 + 冷却，不做全局改路（用户实测：强制 DoH 反而更差，见 main.ts:974）；
//   4. 任何异常都吞掉只记日志，网关绝不抛错、绝不阻塞启动或业务请求。
//
// 依赖方向：只依赖 HttpClient / logService，不反向依赖任何 discovery service，避免循环引用。
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { HttpClient, setGatewayHook, type HttpClientGatewayHook, type HttpClientOptions } from '../utils/http-client'
import { logService } from './log-service'
import { siteAccelConfig } from './site-accel-config.service'
// JavDB 探测要与业务用同一会话身份；该模块不反向依赖网关，静态 import 无循环。
import { JAVDB_PARTITION, DESKTOP_UA } from './javdb-view.service'
// JavLibrary 独立地址发现：网关只消费结果（入池/预热/排序），发现模块不反向依赖网关。
import { discoverJavlibAddresses, isJavlibPage, setJavlibFastOrder, javlibPreferredBase, javlibHasFastOrder } from './javlib-address.service'
// JavDB 独立最新域名发现：公告栏解析由独立模块负责，网关只消费结果。
import { discoverJavdbAddresses, isJavdbPage, setJavdbFastOrder, javdbPreferredBase, javdbHasFastOrder } from './javdb-address.service'
// 地址配置同步：把预热选出的最快地址写回 Servers（只改 url，保留 Cookie/启用/默认）。
import { syncPreferredServerBases, peekPreferredBases, syncPreferredActorBase, type PreferredBases } from './server-address-sync.service'

export type SiteFamily = 'javlib' | 'javdb' | 'netflav' | 'javbus'

/** 站点族：primary 必须与业务代码里的默认值逐字相同，确保零影响 */
interface FamilyDef {
  id: SiteFamily
  label: string
  primary: string
  /** 同站备用域名（仅同构镜像才列入；路径不同的不列，避免切过去解析不出东西） */
  alternates: string[]
  /** 预热探测路径：轻量 GET，只关心是否拿到 HTTP 响应 */
  probePath: string
  /**
   * 【⑪ 递增号镜像自救】主域名连续失败且族内无第二镜像时，探测末段数字 +1..+3 的
   * 同族域名（javdb580 → javdb581/582/583）。**仅对有编号规律实证的族配置**——
   * javdb 实证：本仓 Tampermonkey 脚本以 javdb\d*\.com 通配（jumpvideo.js:9 等）；
   * netflav 无编号证据，不配置（盲探有撞抢注域名的风险）。
   * validate 用页面内容锚点判定「真的是本站」，锚点与解析器同源：
   * javdb 列表页 a[href^="/v/"]（javdb-browse.service.ts:165）+ 标题含 JavDB。
   */
  numberedMirror?: { validate(html: string): boolean }
}

// 【谨慎】JavLibrary 确认有 2 个同构镜像（c99i / h103n，均 /cn/ 路径）；
// ⚠ javsee.bond 属于 JavBus 而非 JavLibrary，切勿列入本族——切过去页面结构不同会解析失败。
// javdb / netflav 目前各只有一个可用域名，alternates 留空 —— 保留框架，将来加域名只需在此登记。
// 注意 h103n 的规范入口带 /cn/main.php，但榜单页 /cn/star_mostfav.php 同构，故列入。
// 【2026-11-25】javbus 族 primary 由 www.javbus.com 改为 www.javsee.bond：
// 用户实测 www.javbus.com 在本环境不可能成功，留在候选里只会让 failover 每次白撞
// 15s 超时再切下一站，把整族域名依次打穿。移除后它也不再被 familyOfUrl 识别，
// bus.plugin 对 www.javbus.com 的原有请求完全不经网关（零影响）。
// javsee.bond 是发现栏 JavBus tab 的数据源（dv=1 cookie 跳过年龄验证，列表页同构）；
// 用户在设置页追加的 cdnbus/busfan/busjav 等域名接在后面，供列表页 failover 使用。
// 【方案A】用户配置优先级见 mirrorsOf：内置项始终保留在候选内，用户新增的镜像
// **追加**在后面，不会因「只填了备用域名」而覆盖内置项。
const FAMILIES: FamilyDef[] = [
  { id: 'javlib', label: 'JavLibrary', primary: 'https://www.c99i.com', alternates: ['https://www.h103n.com'], probePath: '/cn/' },
  {
    id: 'javdb', label: 'JavDB', primary: 'https://javdb580.com', alternates: [], probePath: '/',
    numberedMirror: { validate: javdbMirrorPageValid },
  },
  { id: 'netflav', label: 'Netflav', primary: 'https://netflav5.com', alternates: [], probePath: '/' },
  { id: 'javbus', label: 'JavBus', primary: 'https://www.javsee.bond', alternates: [], probePath: '/' },
]

/**
 * 合并内置镜像与用户新增镜像：内置（primary + alternates）始终在前且不会被覆盖，
 * 用户在设置页追加的域名接在后面并去重。这样「新增备用域名」绝不会顶掉内置项。
 */
function mergedMirrors(def: FamilyDef): string[] {
  const builtIn = [def.primary, ...def.alternates]
  const out: string[] = []
  const seen = new Set<string>()
  const add = (s: unknown): void => {
    const v = String(s || '').trim().replace(/\/+$/, '')
    if (!/^https?:\/\//i.test(v)) return
    const k = hostKey(v)
    if (seen.has(k)) return
    seen.add(k)
    out.push(v)
  }
  builtIn.forEach(add)
  try {
    const configured = siteAccelConfig.read().mirrors[def.id]
    if (Array.isArray(configured)) configured.forEach(add)
  } catch { /* 配置不可用时仅用内置 */ }
  return out
}

/** 域名归一到 hostname（模块级，供 mirrorsOf 与 SiteGateway 共用） */
function hostKey(host: string): string {
  try { return new URL(host).hostname.toLowerCase() } catch { return String(host).toLowerCase() }
}

/**
 * javbus 按预热延迟排好的镜像完整 origin（https://host），最快有效域名在首位。
 * 由 warmupJavbus 在后台发现流程结束后写入；未探测前为空，行为与改动前完全一致。
 * 【2026-11-26】不再只当 failover 排序用：业务（列表/详情/封面/预览图）直接取
 * javbusPreferredBase() 构造 URL，否则探测出 buscdn.casa 最快却永远只用 javsee.bond。
 */
let javbusFastOrder: string[] = []

/** JavBus 永久兜底域名（预热未出结果时用；与 FAMILIES 的 primary 一致） */
const JAVBUS_FALLBACK_BASE = 'https://www.javsee.bond'

/** 当前 JavBus 首选域名（预热完成前为永久域名，完成后为探测到的最快有效域名） */
export function javbusPreferredBase(): string {
  return javbusFastOrder[0] || JAVBUS_FALLBACK_BASE
}

/** JavBus 族全部域名 hostname（含用户配置镜像）——用于识别/改写缓存里的旧站链接 */
export function javbusHosts(): Set<string> {
  const def = FAMILIES.find(f => f.id === 'javbus')
  return new Set(def ? mirrorsOf(def).map(h => hostKey(h)) : [])
}

/**
 * 预热实测延迟（hostname → ms）：只由启动预热写入，未探测/探测失败的域名不进表。
 * mirrorsOf 据此把候选按「快→慢」排，使 failover 顺序与日志里的预热排名一致。
 * 【2026-11-28 修复】旧实现只给 javbus 排序，且 rank 用完整 origin 作 key、
 * 查找却传 hostname → rank.has() 恒 false，排序完全失效；primary 还恒定首位，
 * 于是探测出 buscdn.casa 最快，failover 仍先切 javsee.bond，看起来像「随机顺序」。
 */
const probeLatency = new Map<string, number>()

/**
 * 业务请求实测延迟 EWMA（hostname → ms）：reportSuccess 每次成功滚动更新。
 * 业务请求是最真实的探针（含页面大小/拥堵差异），与启动探测值互为补充；
 * 排序优先 EWMA，其次启动探测值，都没有排末尾。【2026-11-29】
 */
const ewmaLatency = new Map<string, number>()

/** 未探测域名排末尾；Array.sort 稳定，同档保持配置原顺序 */
function rankOf(host: string): number {
  const k = hostKey(host)
  const v = ewmaLatency.get(k) ?? probeLatency.get(k)
  return typeof v === 'number' && Number.isFinite(v) ? v : Number.MAX_SAFE_INTEGER
}

/** 取某族的有效镜像列表（内置 + 用户新增），按预热实测延迟快→慢。健康域名的首选仍由 pick() 独立决定，零影响红线不变。
 *  【2026-11-29 复查修复】headersTimeoutMsFor 已进入每请求热路径（netFetch 每次询问），
 *  mergedMirrors 每次都读 SQLite 配置——加 30s TTL 缓存（与 familyIndex 同款策略），
 *  用户改镜像配置最多 30s 生效的语义不变。 */
const mirrorsCache = new Map<SiteFamily, { list: string[]; at: number }>()
const MIRRORS_TTL_MS = 30_000

function mirrorsOf(def: FamilyDef): string[] {
  const now = Date.now()
  const cached = mirrorsCache.get(def.id)
  if (cached && now - cached.at < MIRRORS_TTL_MS) return cached.list
  const list = mergedMirrors(def)
  const sorted = probeLatency.size === 0 && ewmaLatency.size === 0 ? list : list.slice().sort((a, b) => rankOf(a) - rankOf(b))
  mirrorsCache.set(def.id, { list: sorted, at: now })
  return sorted
}

/** 从 javbus 首页 HTML 提取站点公布的「防屏蔽地址」（严格锚定该标签，避免误抓导航/头像链接）。 */
const AVOID_BLOCK_LINK_RE = /防屏蔽地址\s*[：:]\s*(?:<\/strong>\s*)?<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi

export function extractJavbusMirrorUrls(html: string): string[] {
  const out: string[] = []
  if (!html || typeof html !== 'string') return out
  AVOID_BLOCK_LINK_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = AVOID_BLOCK_LINK_RE.exec(html))) {
    const raw = String(m[1] || '').trim()
    if (!raw) continue
    try {
      const u = new URL(raw)
      if (!/^https?:$/i.test(u.protocol) || !u.hostname) continue
      // 规范到 origin+'/'：丢 query/hash，避免带参数的推广链接被当镜像；按 hostname 去重
      const norm = `${u.protocol}//${u.hostname.toLowerCase()}/`
      if (!out.some(x => hostKey(x) === hostKey(norm))) out.push(norm)
    } catch { /* ignore */ }
  }
  return out
}

/** 连续失败多少次才判定域名不健康并切换（避免单次数抖动误切） */
const FAIL_THRESHOLD = 2
/** 【⑪】递增号镜像发现的防抖间隔：每族 10min 最多一轮（失败触发式，站点已不可达才探测） */
const NUMBERED_DISCOVERY_INTERVAL_MS = 10 * 60 * 1000

/**
 * 【⑪】由主域名末段数字生成递增号候选：javdb580.com → javdb581/582/583.com。
 * 域名无数字后缀返回 []。纯函数（导出供探针直测）。
 */
export function numberedMirrorCandidates(primary: string, count = 3): string[] {
  try {
    const u = new URL(primary)
    const hm = /^(.*?)(\d+)((?:\.[a-z0-9-]+)+)$/i.exec(u.hostname)
    if (!hm) return []
    const n = parseInt(hm[2], 10)
    if (!Number.isFinite(n)) return []
    const out: string[] = []
    for (let i = 1; i <= count; i++) {
      out.push(`${u.protocol}//${hm[1]}${n + i}${hm[3]}/`)
    }
    return out
  } catch {
    return []
  }
}

/**
 * 【⑪】javdb 递增号镜像页面校验（导出供探针直测）：业务锚点 /v/ 链接
 * （与 javdb-browse.service.ts:165 解析同源）+ 前 2000 字符含 JavDB（标题区）。
 * Cloudflare 验证页 / 抢注域名页两者皆无 → false。
 */
export function javdbMirrorPageValid(html: string): boolean {
  return /href="\/v\/[a-z0-9]+/i.test(html) && /javdb/i.test(html.slice(0, 2000))
}
/**
 * 熔断冷却时长：冷却期内不再选它，到期后半开探测。
 * ⚠ 仅对「有 ≥2 个候选域名」的族生效——单域名族冷却没有任何镜像可切，
 * 只会让唯一域名白白不可用（2026-11-24 javdb580 实测问题）。
 * 【2026-11-28】10min → 3min：一次网络抖动就把域名打入冷宫 10 分钟，
 * 后续请求被迫改路并反复切换；3min 足够避开瞬时故障，误切代价可控。
 */
const COOLDOWN_MS = 3 * 60 * 1000
/** 预热探测超时（秒）——只建连取响应，短超时避免拖慢启动 */
const PROBE_TIMEOUT_SEC = 6
/**
 * 【2026-11-29 分段超时】响应头阶段超时（ms）：仅对「可用镜像 ≥2」的族域名启用。
 * 黑洞型故障（丢包挂起、SYN 无响应）在头阶段即被打断并立即 failover，不再白撞满
 * 15s 总超时。单域名族/静态资源/外部域一律 0（慢站不能误杀，失败也无路可切）。
 */
const HEADERS_TIMEOUT_MS = 4000
/** EWMA 平滑系数：新请求延迟权重（0.3 ≈ 最近 ~10 次请求的有效窗口） */
const EWMA_ALPHA = 0.3
/** 周期重探间隔：probeLatency/EWMA 随时段漂移刷新 + 冷却域名半开复活 */
const REPROBE_INTERVAL_MS = 15 * 60 * 1000
/** 周期重探覆盖的族：javbus 不重探（其预热含防屏蔽地址发现逻辑，运行期由 EWMA 覆盖） */
const REPROBE_FAMILIES: SiteFamily[] = ['javlib', 'javdb', 'netflav']
/** JavLibrary 独立地址刷新间隔：与发现缓存 6h 对齐，长驻应用也能跟上最新防屏蔽地址 */
const JAVLIB_REFRESH_MS = 6 * 60 * 60 * 1000
/** JavDB 独立最新域名刷新间隔：与发现缓存 6h 对齐 */
const JAVDB_REFRESH_MS = 6 * 60 * 60 * 1000
/** 健康持久化文件：failures / EWMA / 最近错误跨启动保留（冷却与连续计数不恢复，新会话给容错机会） */
const HEALTH_FILE = 'site-health.json'
/** 恢复保鲜窗口：EWMA 超 7 天不再参与排序（过期死域不该排在从未探测的镜像前），
 *  失败计数超 24h 不再恢复展示（避免跨启动无限累积） */
const HEALTH_EWMA_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const HEALTH_FAIL_MAX_AGE_MS = 24 * 60 * 60 * 1000

interface HostState {
  /** 本次启动累计失败次数（展示用；成功不清零，否则健康面板永远显示 0） */
  failures: number
  /** 连续失败次数（仅用于冷却判定；成功清零，保持原有切换行为不变） */
  consecutive: number
  cooldownUntil: number
  lastLatencyMs: number
  lastOkAt: number
  lastFailureAt: number
  lastError: string
}

/** 底层异常 → 健康面板可展示的一行原因 */
function errorTextOf(error?: unknown): string {
  if (!error) return ''
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/\s+/g, ' ').trim().slice(0, 160)
}

class SiteGateway {
  private states = new Map<string, HostState>()
  /** 预热只做一次；失败也置位，避免每次启动都重复 3×N 次境外探测 */
  private warmed = false
  /** hostname → 站族索引（含用户配置镜像）；30s TTL 避免每请求都读配置库 */
  private familyIndex: Map<string, SiteFamily> | null = null
  private familyIndexAt = 0
  /** 「冷却但无镜像可切」提示去重：同一 host 每个冷却周期只记一次，避免刷屏 */
  private noMirrorWarned = new Set<string>()
  /** JavLibrary 地址发现/预热在途标记：启动与 6h 周期刷新不叠加 */
  private javlibWarmupRunning = false
  /** JavDB 最新域名发现/预热在途标记 */
  private javdbWarmupRunning = false

  /** 构建/刷新域名索引；镜像配置变更最多 30s 后生效，期间零 DB 读取 */
  private index(): Map<string, SiteFamily> {
    const now = Date.now()
    if (this.familyIndex && now - this.familyIndexAt < 30_000) return this.familyIndex
    const m = new Map<string, SiteFamily>()
    for (const def of FAMILIES) {
      for (const host of mirrorsOf(def)) m.set(this.keyOf(host), def.id)
    }
    this.familyIndex = m
    this.familyIndexAt = now
    return m
  }

  private keyOf(host: string): string {
    try { return new URL(host).hostname.toLowerCase() } catch { return String(host).toLowerCase() }
  }

  private stateOf(host: string): HostState {
    const k = this.keyOf(host)
    let s = this.states.get(k)
    if (!s) {
      s = { failures: 0, consecutive: 0, cooldownUntil: 0, lastLatencyMs: 0, lastOkAt: 0, lastFailureAt: 0, lastError: '' }
      this.states.set(k, s)
    }
    return s
  }

  private usable(host: string, now: number): boolean {
    const s = this.stateOf(host)
    return s.cooldownUntil <= now
  }

  /**
   * 业务侧取域名：首选域名健康时恒等于 preferred/primary（零影响）；仅在冷却时才选同族其它镜像。
   * 候选顺序：用户首选（若有）→ 族内置 primary → 其余 alternates，去重后跳过冷却项。
   * 这样即使首选是备用镜像（用户手动配了 h103n），它挂了也能回退到内置镜像。
   */
  pick(family: SiteFamily, preferred?: string, quiet = false): string {
    const def = FAMILIES.find(f => f.id === family)
    const first = (preferred || '').trim().replace(/\/+$/, '') || def?.primary || ''
    const now = Date.now()
    if (!def) return first
    // 去重候选：首选 → 用户配置/内置主域名 → 其余镜像（按 hostname 去重）
    const seen = new Set<string>()
    const candidates: string[] = []
    for (const h of [first, ...mirrorsOf(def)]) {
      const k = this.keyOf(h)
      if (!seen.has(k)) { seen.add(k); candidates.push(h) }
    }
    if (this.usable(first, now)) return first
    for (const h of candidates.slice(1)) {
      if (this.usable(h, now)) {
        // quiet=true：图片/link 批量 rebase 会调用几十次，日志只留真正发请求的那一处
        if (!quiet) logService.warn('SiteGateway', `${def.label} 域名冷却中，切换镜像：${first} → ${h}`)
        return h
      }
    }
    // 全部冷却：仍返回首选，让业务走原有失败/降级逻辑（与改动前一致）
    return first
  }

  /** 业务请求成功后调用：只清连续失败与冷却；累计失败数保留，供健康面板如实展示 */
  reportSuccess(family: SiteFamily, host: string, latencyMs?: number): void {
    const s = this.stateOf(host)
    s.consecutive = 0
    s.cooldownUntil = 0
    s.lastOkAt = Date.now()
    if (typeof latencyMs === 'number') {
      s.lastLatencyMs = latencyMs
      this.noteEwma(host, latencyMs)
    }
  }

  /**
   * 【2026-11-29】延迟 EWMA（公开：reportSuccess 调用 + 探针直测）。
   * EWMA 显著变化（>20% 或首采）才标脏持久化，避免浏览期每请求都写盘。
   */
  noteEwma(host: string, latencyMs: number): void {
    const k = this.keyOf(host)
    if (!Number.isFinite(latencyMs) || latencyMs < 0) return
    const prev = ewmaLatency.get(k)
    const next = prev === undefined ? latencyMs : prev * (1 - EWMA_ALPHA) + latencyMs * EWMA_ALPHA
    ewmaLatency.set(k, next)
    if (prev === undefined || Math.abs(next - prev) / Math.max(1, prev) > 0.2) {
      this.healthDirty = true
      this.scheduleHealthFlush()
    }
  }

  /**
   * 业务请求网络层失败后调用。
   * 【2026-11-28 修复】此前有两处让健康面板恒显「0 失败」：
   *   ① 单域名族直接 return，失败根本没记；
   *   ② reportSuccess 把同一个 failures 清零，重试成功后历史失败被抹掉。
   * 现在累计失败对所有族生效（展示用），冷却仍只对多镜像族生效（行为不变）。
   */
  reportFailure(family: SiteFamily, host: string, error?: unknown): void {
    const def = FAMILIES.find(f => f.id === family)
    const s = this.stateOf(host)
    const now = Date.now()
    s.failures += 1
    s.consecutive += 1
    s.lastFailureAt = now
    s.lastError = errorTextOf(error)
    this.healthDirty = true
    this.scheduleHealthFlush()
    // 【2026-11-29 IP 池自愈】连续失败 ≥2 且该 host 在 resolver 映射内 → 标记失效 IP，
    // 下次启动 buildResolverRules 跳过该 IP 回退正常 DNS（运行期命令行开关无法热更）。
    // 单域名族也适用 —— IP 映射主要就是给 javdb/netflav 这类无镜像族兜底的。
    if (s.consecutive >= FAIL_THRESHOLD) {
      try { siteAccelConfig.markDeadIp(host, error) } catch { /* ignore */ }
    }
    // 单域名族（javdb/netflav，用户未加备用域名时）冷却毫无意义：
    // 没有镜像可切，pickUrl 只能原样返回，唯一域名被白白打入冷宫 10min。
    if (!def || mirrorsOf(def).length < 2) {
      // 【⑪】javdb 这类有编号规律的族连续失败 → 失败触发式递增号镜像发现
      //（fire-and-forget、10min 防抖、站点已不可达才探测，最大 3 个候选请求）
      if (s.consecutive >= FAIL_THRESHOLD && def) this.maybeDiscoverNumberedMirrors(family)
      logService.debug('SiteGateway', `${family} 单域名族失败已计数但不冷却：${host}（累计 ${s.failures}，交由业务 retry/降级）`)
      return
    }
    // 冷却窗口固定：已在冷却中就不续期，避免持续失败导致「永远冷却」
    if (s.consecutive >= FAIL_THRESHOLD && s.cooldownUntil <= now) {
      s.cooldownUntil = now + COOLDOWN_MS
      logService.warn('SiteGateway', `${def.label} 域名连续失败 ${s.consecutive} 次，冷却 ${COOLDOWN_MS / 60000}min：${host}`)
    }
  }

  /**
   * 【请求内镜像 failover —— 2026-11-24 修复的核心】
   * pick()/pickUrl() 只在「下一次请求」生效，而业务单次调用的重试预算很小
   * （javbus-browse / javdb-browse 均 retries=1，共 2 次尝试）：第 2 次失败才刚触发
   * 冷却，业务却已耗尽重试并降级空列表——表现为「配了镜像却永远不切」。
   * 本方法在 HttpClient 单次调用内部、网络失败后立即给出同族下一个健康镜像，
   * 不消耗业务 retry。triedHosts 防止 A→B→A 来回抖；单域名族返回 null。
   */
  failoverUrl(failedUrl: string, triedHosts: string[] = []): string | null {
    const family = this.familyOfUrl(failedUrl)
    if (!family) return null
    const def = FAMILIES.find(f => f.id === family)
    if (!def) return null
    let u: URL
    try { u = new URL(failedUrl) } catch { return null }
    const failedHost = u.hostname.toLowerCase()
    const tried = new Set(triedHosts.map(h => String(h).toLowerCase()))
    tried.add(failedHost)
    const now = Date.now()
    for (const h of mirrorsOf(def)) {
      const host = this.keyOf(h)
      if (tried.has(host) || !this.usable(h, now)) continue
      // 已确认原域名网络失败且找到了可切镜像 → 直接冷却原域名。
      // 否则每次业务调用都要先在坏域名上白撞一次超时（15s）才切，用户仍感知卡顿。
      const s = this.stateOf(failedHost)
      if (s.cooldownUntil <= now) s.cooldownUntil = now + COOLDOWN_MS
      this.noMirrorWarned.delete(failedHost)
      u.hostname = host
      u.port = ''
      logService.warn('SiteGateway', `${def.label} ${failedHost} 请求失败，本次自动切换镜像：${failedHost} → ${host}（${u.pathname}），原域名冷却 ${COOLDOWN_MS / 60000}min`)
      return u.toString()
    }
    return null
  }

  /**
   * 各族当前实际使用的业务根地址：与列表/详情/刮削取址同源。
   * 设置页用它标注「当前首选」，避免出现「日志里首选 h103n、面板却只显示 f101w」的口径错位。
   * Netflav 无独立发现模块，退回该族延迟排序第一项。
   */
  /**
   * 组装三族「最快地址 + 就绪状态」并同步到地址配置页（Sets `Servers`）：
   * 只在预热探测出有效域名后才写；未就绪族带 ready=false，同步服务会跳过。
   * 对外单独暴露，供 IPC 主动触发（设置页打开时）与三处 warmup 完成后调用。
   */
  syncServerBases(): ReturnType<typeof syncPreferredServerBases> {
    const inputs = this.preferredBaseInputs()
    const result = syncPreferredServerBases(inputs)
    // 【2026-12-05】演员数据源的 javdb 行跟随同一份最快地址（ActorSources 配置，
    // 只改 baseUrl、手动锁定行不覆盖；详见 server-address-sync.syncPreferredActorBase）。
    // 变更明细随 IPC 一起回传，设置页可据此提示「演员源已更新」，也便于探针验证。
    result.actorUpdated = syncPreferredActorBase(inputs).updated
    return result
  }

  /** 只读：各族当前最快地址（含未就绪时的 fallback），供设置页展示「加速推荐」 */
  serverBaseRecommend(): Record<string, string> {
    const inputs = this.preferredBaseInputs()
    return peekPreferredBases(inputs)
  }

  /** 各族最快地址 + 是否完成有效探测（未就绪不得写回配置） */
  private preferredBaseInputs(): PreferredBases {
    return {
      bus: { base: javbusPreferredBase(), ready: javbusFastOrder.length > 0 },
      db: { base: javdbPreferredBase(), ready: javdbHasFastOrder() },
      library: { base: javlibPreferredBase(), ready: javlibHasFastOrder() },
    }
  }

  private preferredBaseOf(family: SiteFamily): string {
    switch (family) {
      case 'javlib': return javlibPreferredBase()
      case 'javdb': return javdbPreferredBase()
      case 'javbus': return javbusPreferredBase()
      default: {
        const def = FAMILIES.find(f => f.id === family)
        return def ? mirrorsOf(def)[0] || def.primary : ''
      }
    }
  }

  /** 供设置页展示：各域名健康快照（failures 含跨启动恢复的历史，不再被成功清零）；
   *  ewmaMs 为业务请求延迟滑动平均（0=尚无样本）；noMirror=true 表示该族镜像全部冷却
   *  ——「该加备用域名了」的最强信号（2026-11-29 ⑩）；preferred=true 为业务当前实际取址的域名。
   *  mirrorsOf(def) 已枚举内置 + 用户配置 + 自动发现的完整生效池，展示同源即取此列表。 */
  snapshot(): Array<{
    family: SiteFamily; host: string; failures: number; coolingMs: number; latencyMs: number; ewmaMs: number
    noMirror: boolean; preferred: boolean; lastFailureAt: number; lastError: string
  }> {
    const out: Array<{
      family: SiteFamily; host: string; failures: number; coolingMs: number; latencyMs: number; ewmaMs: number
      noMirror: boolean; preferred: boolean; lastFailureAt: number; lastError: string
    }> = []
    const now = Date.now()
    for (const def of FAMILIES) {
      const mirrors = mirrorsOf(def)
      const preferred = this.preferredBaseOf(def.id)
      for (const host of mirrors) {
        const s = this.stateOf(host)
        const cooling = s.cooldownUntil > now
        // 冷却中且族内没有其它可用镜像（含用户配置镜像）→ 整族不可用
        const otherUsable = cooling ? mirrors.some(h => h !== host && this.usable(h, now)) : true
        const ewma = ewmaLatency.get(this.keyOf(host))
        out.push({
          family: def.id, host, failures: s.failures,
          coolingMs: Math.max(0, s.cooldownUntil - now),
          latencyMs: s.lastLatencyMs,
          ewmaMs: typeof ewma === 'number' ? Math.round(ewma) : 0,
          noMirror: cooling && !otherUsable,
          preferred: !!preferred && hostKey(host) === hostKey(preferred),
          lastFailureAt: s.lastFailureAt,
          lastError: s.lastError,
        })
      }
    }
    return out
  }

  /**
   * 【2026-11-29 分段超时决策】族域名且当前可用（未冷却）镜像 ≥2 → 返回响应头阶段
   * 超时（HEADERS_TIMEOUT_MS）：黑洞型故障提前打断走 failover。单域名族 / 静态资源 /
   * 外部域（DMM 图床等）返回 0 —— 慢站不能误杀，失败也无镜像可切。
   */
  headersTimeoutMsFor(url: string): number {
    const family = this.familyOfUrl(url)
    if (!family) return 0
    const def = FAMILIES.find(f => f.id === family)
    if (!def) return 0
    const now = Date.now()
    const usableCount = mirrorsOf(def).filter(h => this.usable(h, now)).length
    return usableCount >= 2 ? HEADERS_TIMEOUT_MS : 0
  }

  /**
   * URL 的 hostname 属于哪个站族（含用户配置镜像）；非目标域名返回 null。
   * 【2026-11-25 关键修复】静态资源一律返回 null —— 一处豁免覆盖 pickUrl /
   * failoverUrl / hookSuccess / hookFailure 全部 hook 路径。
   * 原因：封面路径（如 JavBus 的 /pics/thumb/xxx.jpg）是站点专属资源，换镜像后
   * 同名文件往往不存在；单张图片超时/404 也不代表域名不可达。此前每张封面失败
   * 都冷却原域名并切下一个镜像，30 张图并发把整族域名依次打穿，列表页被迫反复
   * 改路（实测单页耗时 55~90s，且 javbus.com 这种不可能成功的域名被反复重试）。
   */
  private familyOfUrl(url: string): SiteFamily | null {
    let u: URL
    try { u = new URL(url) } catch { return null }
    const p = u.pathname.toLowerCase()
    if (/\.(jpe?g|png|gif|webp|avif|bmp|svg|ico|css|js|mjs|woff2?|ttf|otf)$/i.test(p)
      || /^\/(pics?|imgs?|images?|thumbs?|covers?|static|assets)\//i.test(p)) return null
    return this.index().get(u.hostname.toLowerCase()) || null
  }

  /**
   * 【顶层拦截 hook —— pickUrl】业务无需任何配置：任何 HttpClient 请求都会经过这里。
   * 目标域名健康 → 原样返回（零影响）；仅当进入冷却才把 host 换成同族健康镜像，
   * path/query/hash/协议全部保留。非目标域名（DMM/CDN/API）一律原样返回。
   */
  private pickUrl(url: string): string {
    const family = this.familyOfUrl(url)
    if (!family) return url
    let u: URL
    try { u = new URL(url) } catch { return url }
    const originalHost = u.hostname.toLowerCase()
    const now = Date.now()
    if (this.usable(originalHost, now)) return url   // 健康：逐字节原样
    // 原域名冷却：选同族健康镜像（pick 内部按首选→内置→其余去重回退）
    const replacement = this.pick(family, `${u.protocol}//${originalHost}`)
    let newHost: string
    try { newHost = new URL(replacement).hostname.toLowerCase() } catch { return url }
    if (newHost === originalHost) {
      // 冷却了却没有健康镜像可切（javdb/netflav 内置单域名时最常见）——
      // 这是「网关看似在工作但提升不明显」的关键可观测点，每个冷却周期只提示一次。
      if (!this.noMirrorWarned.has(originalHost)) {
        this.noMirrorWarned.add(originalHost)
        logService.warn('SiteGateway', `${family} ${originalHost} 已冷却，但无可切镜像（请在设置→站点加速→镜像域名池添加备用域名），本次保持原域名`)
      }
      return url
    }
    this.noMirrorWarned.delete(originalHost)   // 成功切走后可再次提示后续冷却
    u.hostname = newHost
    logService.warn('SiteGateway', `${family} ${originalHost} 冷却中，请求自动改路：${originalHost} → ${newHost}（${u.pathname}）`)
    return u.toString()
  }

  /** 【hook —— onSuccess】任何请求成功后自动上报，按 URL 识别站族（无需业务传 family） */
  private hookSuccess(url: string, status: number, latencyMs: number): void {
    const family = this.familyOfUrl(url)
    if (!family) return
    this.reportSuccess(family, url, latencyMs)
    // IP 自动收集：直连模式 + 目标域名 + 成功响应时记录解析 IP（task 234 实现）
    try { this.collectIp(url) } catch { /* ignore */ }
  }

  /** 【hook —— onFailure】任何请求网络层失败后自动上报，按 URL 识别站族 */
  private hookFailure(url: string, error?: unknown): void {
    const family = this.familyOfUrl(url)
    if (!family) return
    this.reportFailure(family, url, error)
  }

  /** 直连判定缓存：resolveProxy 是 async，30s 内复用，避免每请求一次代理探测 */
  private directCheckAt = 0
  private directCached = false

  /**
   * 【直连 IP 自动收集】仅当：① 用户开启 autoIpCollect ② 当前为该站族直连（非代理）
   * ③ 请求已成功——才 resolveHost 拿真实解析 IP 记入自动池。全程 fire-and-forget、
   * try/catch，绝不阻塞/影响业务请求。代理模式域名由代理端解析，本地 IP 无意义 → 跳过。
   */
  private collectIp(url: string): void {
    try {
      if (!siteAccelConfig.read().autoIpCollect) return
      void this.collectIpAsync(url)
    } catch { /* ignore */ }
  }

  private async collectIpAsync(url: string): Promise<void> {
    let host: string
    try { host = new URL(url).hostname.toLowerCase() } catch { return }
    // 直连判定（缓存）
    try {
      const now = Date.now()
      if (now - this.directCheckAt > 30_000) {
        const proxy = await this.resolveProxy(url)
        this.directCached = !proxy || /^DIRECT$/i.test(proxy.trim())
        this.directCheckAt = now
      }
      if (!this.directCached) return   // 代理模式：跳过收集
    } catch { return }
    // resolveHost 拿解析 IP（Chromium 栈，与真实请求同一解析器）
    try {
      const { session } = await import('electron')
      const res = await session.defaultSession.resolveHost(host)
      for (const ep of res?.endpoints || []) {
        const ip = String(ep?.address || '')
        if (ip) siteAccelConfig.recordAutoIp(host, ip)
      }
      logService.debug('SiteGateway', `自动收集 IP：${host} → ${(res?.endpoints || []).map(e => e.address).join(',')}`)
    } catch (e: any) {
      logService.debug('SiteGateway', `自动收集 IP 跳过 ${host}：${e?.message || e}`)
    }
  }

  /** resolveProxy 包装（便于测试替换 / try-catch 统一） */
  private async resolveProxy(url: string): Promise<string> {
    const { session } = await import('electron')
    return await session.defaultSession.resolveProxy(url)
  }

  /** 注册顶层 hook：模块加载即生效，所有 HttpClient 请求自动经过网关 */
  installHook(): void {
    const hook: HttpClientGatewayHook = {
      pickUrl: (url) => this.pickUrl(url),
      failoverUrl: (url, tried) => this.failoverUrl(url, tried),
      onSuccess: (url, status, latency) => this.hookSuccess(url, status, latency),
      onFailure: (url, error) => this.hookFailure(url, error),
      headersTimeoutMs: (url) => this.headersTimeoutMsFor(url),
    }
    setGatewayHook(hook)
  }

  // ============ 健康持久化（2026-11-29）============
  private healthDirty = false
  private healthFlushTimer: ReturnType<typeof setTimeout> | null = null
  /** 周期重探防重入 */
  private reprobeRunning = false

  private healthPath(): string {
    return path.join(app.getPath('userData'), HEALTH_FILE)
  }

  /**
   * 启动时恢复跨会话健康：failures/lastError 供面板如实展示，EWMA 预填排序表
   * （probeLatency 缺省时也预填，让冷启动的 failover 顺序立即正确避让长期坏域名）。
   * 不恢复 consecutive/cooldown —— 新会话给域名容错机会。
   */
  private loadPersistedHealth(): void {
    try {
      const f = this.healthPath()
      if (!fs.existsSync(f)) return
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8'))
      const hosts = obj?.hosts
      if (!hosts || typeof hosts !== 'object' || Array.isArray(hosts)) return
      const now = Date.now()
      for (const [host, rec] of Object.entries(hosts as Record<string, any>)) {
        const k = String(host).toLowerCase()
        const recAt = Number(rec?.at) || 0
        const ewma = Number(rec?.ewmaMs)
        // 保鲜门槛（2026-11-29 复查修复）：过期记录不恢复，死域不靠旧数据排到未探测镜像前
        if (Number.isFinite(ewma) && ewma > 0 && recAt && now - recAt <= HEALTH_EWMA_MAX_AGE_MS) {
          ewmaLatency.set(k, ewma)
          if (!probeLatency.has(k)) probeLatency.set(k, ewma)
        }
        if (rec?.failures && recAt && now - recAt <= HEALTH_FAIL_MAX_AGE_MS) {
          const s = this.stateOf(k)
          s.failures = Math.max(s.failures, Number(rec.failures) || 0)
          s.lastError = String(rec.lastError || s.lastError || '')
        }
      }
      logService.info('SiteGateway', `健康状态已恢复：${Object.keys(hosts).length} 个域名（${HEALTH_FILE}）`)
    } catch { /* 文件损坏/不可读：静默按无持久化处理 */ }
  }

  private scheduleHealthFlush(): void {
    if (this.healthFlushTimer || !this.healthDirty) return
    this.healthFlushTimer = setTimeout(() => {
      this.healthFlushTimer = null
      this.flushHealth()
    }, 2000)
    ;(this.healthFlushTimer as unknown as { unref?: () => void }).unref?.()
  }

  private flushHealth(): void {
    try {
      this.healthDirty = false
      const hosts: Record<string, { failures: number; ewmaMs?: number; lastError?: string; at: number }> = {}
      for (const [k, s] of this.states) {
        if (!s.failures && !s.lastLatencyMs) continue
        const rec: { failures: number; ewmaMs?: number; lastError?: string; at: number } = { failures: s.failures, at: Date.now() }
        const ewma = ewmaLatency.get(k)
        if (typeof ewma === 'number') rec.ewmaMs = Math.round(ewma)
        if (s.lastError) rec.lastError = s.lastError.slice(0, 200)
        hosts[k] = rec
      }
      const f = this.healthPath()
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify({ savedAt: Date.now(), hosts }, null, 2), 'utf-8')
    } catch { /* 持久化失败不影响任何业务 */ }
  }

  /** 周期重探（15min）：时段漂移刷新探测延迟；probe 成功清冷却 = 冷却域名由探针
   *  「半开」复活，业务请求不再第一个撞坏域名（P1⑥）。javbus 不重探（预热含防屏蔽
   *  地址发现逻辑，运行期延迟由业务请求 EWMA 覆盖）。探测失败只记 debug，不影响健康。 */
  private scheduleReprobe(): void {
    const timer = setInterval(() => {
      if (this.reprobeRunning) return
      this.reprobeRunning = true
      try {
        const tasks: Promise<void>[] = []
        for (const def of FAMILIES) {
          if (!REPROBE_FAMILIES.includes(def.id)) continue
          for (const host of mirrorsOf(def)) tasks.push(this.probe(def, host))
        }
        void Promise.all(tasks).finally(() => { this.reprobeRunning = false })
      } catch { this.reprobeRunning = false }
    }, REPROBE_INTERVAL_MS)
    ;(timer as unknown as { unref?: () => void }).unref?.()
  }

  /**
   * 启动预热：对常用域名做一次轻量连通性探测，让 Chromium 提前完成 DNS/TLS/连接复用。
   * - fire-and-forget 调用方不 await；内部并发 + 短超时；
   * - 探测失败只记 debug 日志，绝不 reportFailure（否则启动即把域名打成冷却，影响业务）；
   * - 探测成功会清掉历史失败状态，使此前被冷却的域名在重启后重新可用。
   * 【2026-11-29】首轮完成后：恢复跨启动健康 → 周期重探。
   */
  warmup(): void {
    if (this.warmed) return
    this.warmed = true
    this.loadPersistedHealth()
    // 退出兜底：防抖窗口（≤2s）内未落盘的健康数据在 will-quit 时强制写一次
    try {
      app.on('will-quit', () => { try { this.flushHealth() } catch { /* ignore */ } })
    } catch { /* ignore */ }
    const tasks: Promise<void>[] = []
    let domainCount = 0
    for (const def of FAMILIES) {
      if (def.id === 'javbus') {
        // javbus 独立处理：后台异步探测候选速度 + 解析首页「防屏蔽地址」补入镜像池。
        // 全程 skipGateway / try-catch，不污染健康状态、不阻塞启动。
        tasks.push(this.warmupJavbus(def))
        continue
      }
      for (const host of mirrorsOf(def)) {
        tasks.push(this.probe(def, host)); domainCount++
      }
    }
    void Promise.all(tasks).then(() => {
      logService.info('SiteGateway', `站点预热完成：${FAMILIES.length} 族 / ${domainCount} 个域名 + JavBus 独立发现`)
      this.scheduleReprobe()
    })
    // 【2026-12-04】JavLibrary 独立地址发现（主题页 + 图片 OCR）：
    // 故意放在既有预热任务之外 fire-and-forget —— 境外主题页最多 15s×2 次、图片 15s×1 次，
    // 绝不能拖慢「站点预热完成」与 15min 周期重探的注册时机。失败只记日志。
    this.runJavlibWarmup(false)
    // 长驻应用（合上盖子不退出）也能跟上新地址：6h 强制刷新一次，timer unref 不阻塞退出。
    const javlibTimer = setInterval(() => this.runJavlibWarmup(true), JAVLIB_REFRESH_MS)
    ;(javlibTimer as unknown as { unref?: () => void }).unref?.()
    // 【2026-12-04】JavDB 公告栏最新域名发现：同样在既有预热之外，失败只记日志。
    this.runJavdbWarmup(false)
    const javdbTimer = setInterval(() => this.runJavdbWarmup(true), JAVDB_REFRESH_MS)
    ;(javdbTimer as unknown as { unref?: () => void }).unref?.()
  }

  /** 统一兜底：发现/预热失败只记日志；force=true 跳过发现缓存（周期刷新用） */
  private runJavlibWarmup(force: boolean): void {
    if (this.javlibWarmupRunning) return
    void this.warmupJavlib(force).catch(e => logService.debug('SiteGateway', `Javlib 地址发现跳过：${e?.message || e}`))
  }

  /** 在途守卫：启动预热与周期刷新互不重叠 */
  private async warmupJavlib(force: boolean): Promise<void> {
    if (this.javlibWarmupRunning) return
    this.javlibWarmupRunning = true
    try { await this.doWarmupJavlib(force) } finally { this.javlibWarmupRunning = false }
  }

  /**
   * JavLibrary 独立预热（对标 warmupJavbus，但数据源完全不同）：
   *   1. 从 c99i 置顶帖「目前可以使用」与 zlibz 图片 OCR 取现行地址；
   *   2. 将内置/用户镜像 + 新发现地址一起做轻量页面探测（/cn/，skipGateway）；
   *   3. 只有「导航锚点 + JavLibrary 品牌」双校验通过才算有效，按耗时排序；
   *   4. 最快有效域名写入 javlibPreferredBase()（业务根地址），新域名补入镜像池；
   *   5. 全程不污染健康状态、不冷却域名、不影响既有四族预热与选路。
   */
  private async doWarmupJavlib(force: boolean): Promise<void> {
    const t0 = Date.now()
    const def = FAMILIES.find(f => f.id === 'javlib')
    if (!def) return
    const found = await discoverJavlibAddresses({ force })
    if (!found.addresses.length) {
      logService.info('SiteGateway', `Javlib 地址发现：未获得候选${found.errors.length ? `（${found.errors.join(' | ')}）` : ''}，沿用现有镜像`)
      return
    }
    logService.info('SiteGateway',
      `Javlib 地址发现：${found.fromCache ? '缓存 ' : ''}${found.addresses.length} 个候选 → ${found.addresses.map(a => this.keyOf(a)).join(', ')}`)

    // 内置 + 用户配置镜像在发现前取快照：后面写池时据此判断「真正新增」的域名
    const baseHosts = new Set(mirrorsOf(def).map(h => this.keyOf(h)))
    const candidates: string[] = []
    const seen = new Set<string>()
    for (const h of [...mirrorsOf(def), ...found.addresses]) {
      const k = this.keyOf(h)
      if (seen.has(k)) continue
      seen.add(k)
      candidates.push(h)
    }
    const results = await Promise.all(candidates.map(host => this.probeJavlibCandidate(def, host)))
    // 有效优先，其次按耗时升序；与 javbus 完全一致的排序语义
    const ranked = results.slice().sort((a, b) => (a.valid === b.valid ? a.ms - b.ms : (a.valid ? -1 : 1)))
    const valid = ranked.filter(r => r.valid)
    setJavlibFastOrder(valid.map(r => String(r.host).replace(/\/+$/, '')))
    for (const r of results) {
      if (!r.valid) continue
      this.reportSuccess(def.id, r.host, r.ms)
      probeLatency.set(this.keyOf(r.host), r.ms)
    }
    logService.info('SiteGateway',
      `Javlib 预热探测：${ranked.map(r => `${this.keyOf(r.host)} ${r.valid ? 'OK' : 'FAIL'}(${r.ms}ms)`).join(' > ')}`)
    logService.info('SiteGateway',
      `Javlib 首选域名：${valid.length ? this.keyOf(valid[0].host) : '无（沿用永久域名）'} → 列表/详情/刮削统一使用 ${valid.length ? String(valid[0].host).replace(/\/+$/, '') : 'https://www.c99i.com'}`)
    // 地址配置页跟随：把该族最快地址写回 Servers（只改 url，保留 Cookie/启用/默认）
    this.syncServerBases()

    // 只把「新发现 + 页面校验通过」的域名写进镜像池，坏域名/抢注域名绝不入池
    const additions = found.addresses.filter(a =>
      !baseHosts.has(this.keyOf(a)) && valid.some(r => this.keyOf(r.host) === this.keyOf(a)))
    if (!additions.length) {
      logService.info('SiteGateway', `Javlib 镜像池无需补充（耗时 ${Date.now() - t0}ms）`)
      return
    }
    try {
      const cfg = siteAccelConfig.read()
      const prev = Array.isArray(cfg.mirrors?.javlib) ? cfg.mirrors.javlib : []
      const merged = [...prev]
      const configured = new Set(merged.map(h => this.keyOf(h)))
      for (const a of additions) {
        const k = this.keyOf(a)
        if (configured.has(k)) continue
        configured.add(k)
        merged.push(a)
      }
      siteAccelConfig.write({ mirrors: { ...(cfg.mirrors || {}), javlib: merged } })
      this.familyIndex = null
      mirrorsCache.delete(def.id)
      logService.info('SiteGateway',
        `Javlib 镜像池补充 ${merged.length - prev.length} 个 → ${additions.map(a => this.keyOf(a)).join(', ')}（永久域名保持原样，耗时 ${Date.now() - t0}ms）`)
    } catch (e: any) {
      logService.warn('SiteGateway', `Javlib 镜像池补充失败：${e?.message || e}`)
    }
  }

  /** 单域名探测：与通用 probe() 同样 skipGateway，额外校验真实 JavLibrary 页面结构 */
  private async probeJavlibCandidate(def: FamilyDef, host: string): Promise<{ host: string; ms: number; valid: boolean; status: number }> {
    const s = Date.now()
    let status = -1
    let html = ''
    try {
      const url = `${host.replace(/\/+$/, '')}${def.probePath}`
      const res = await HttpClient.get(url, {
        timeout: PROBE_TIMEOUT_SEC, retries: 0, quiet: true, ignoreCert: true, skipGateway: true,
        headers: { Accept: 'text/html,*/*;q=0.8', 'User-Agent': DESKTOP_UA },
      })
      status = res?.status ?? -1
      html = status >= 200 && status < 400 ? String(res?.data || '') : ''
    } catch { /* 探测失败属常态 */ }
    return { host, ms: Date.now() - s, valid: status >= 200 && status < 400 && isJavlibPage(html), status }
  }

  /** JavDB 发现/预热统一兜底：失败只记日志；force=true 跳过发现缓存 */
  private runJavdbWarmup(force: boolean): void {
    if (this.javdbWarmupRunning) return
    void this.warmupJavdb(force).catch(e => logService.debug('SiteGateway', `JavDB 最新域名发现跳过：${e?.message || e}`))
  }

  /** 在途守卫：启动预热与周期刷新互不重叠 */
  private async warmupJavdb(force: boolean): Promise<void> {
    if (this.javdbWarmupRunning) return
    this.javdbWarmupRunning = true
    try { await this.doWarmupJavdb(force) } finally { this.javdbWarmupRunning = false }
  }

  /**
   * JavDB 独立预热（对标 warmupJavlib，数据源换成公告栏）：
   *   1. 从 javdb580 首页 nav.sub-header 的「最新域名:」段取现行域名；
   *   2. 内置/用户镜像 + 新发现域名一起探测首页（persist:javdb 会话 + 桌面 UA）；
   *   3. 只有「/v/ 影片入口 + JavDB 品牌」双校验通过才按耗时排序；
   *   4. 最快有效域名写入 javdbPreferredBase()，新域名补入镜像池；
   *   5. 全程 skipGateway/quiet，不冷却、不改路、不影响既有四族预热与递增号自救。
   */
  private async doWarmupJavdb(force: boolean): Promise<void> {
    const t0 = Date.now()
    const def = FAMILIES.find(f => f.id === 'javdb')
    if (!def) return
    const found = await discoverJavdbAddresses({ force })
    if (!found.addresses.length) {
      logService.info('SiteGateway', `JavDB 最新域名发现：未获得候选${found.errors.length ? `（${found.errors.join(' | ')}）` : ''}，沿用现有镜像`)
      return
    }
    logService.info('SiteGateway',
      `JavDB 最新域名发现：${found.fromCache ? '缓存 ' : ''}${found.addresses.length} 个 → ${found.addresses.map(a => this.keyOf(a)).join(', ')}`)

    const baseHosts = new Set(mirrorsOf(def).map(h => this.keyOf(h)))
    const candidates: string[] = []
    const seen = new Set<string>()
    for (const h of [...mirrorsOf(def), ...found.addresses]) {
      const k = this.keyOf(h)
      if (seen.has(k)) continue
      seen.add(k)
      candidates.push(h)
    }
    const results = await Promise.all(candidates.map(host => this.probeJavdbCandidate(def, host)))
    const ranked = results.slice().sort((a, b) => (a.valid === b.valid ? a.ms - b.ms : (a.valid ? -1 : 1)))
    const valid = ranked.filter(r => r.valid)
    setJavdbFastOrder(valid.map(r => String(r.host).replace(/\/+$/, '')))
    for (const r of results) {
      if (!r.valid) continue
      this.reportSuccess(def.id, r.host, r.ms)
      probeLatency.set(this.keyOf(r.host), r.ms)
    }
    logService.info('SiteGateway',
      `JavDB 预热探测：${ranked.map(r => `${this.keyOf(r.host)} ${r.valid ? 'OK' : 'FAIL'}(${r.ms}ms)`).join(' > ')}`)
    logService.info('SiteGateway',
      `JavDB 首选域名：${valid.length ? this.keyOf(valid[0].host) : '无（沿用内置 primary）'}`)
    // 地址配置页跟随：把该族最快地址写回 Servers（只改 url，保留 Cookie/启用/默认）
    this.syncServerBases()

    const additions = found.addresses.filter(a =>
      !baseHosts.has(this.keyOf(a)) && valid.some(r => this.keyOf(r.host) === this.keyOf(a)))
    if (!additions.length) {
      logService.info('SiteGateway', `JavDB 镜像池无需补充（耗时 ${Date.now() - t0}ms）`)
      return
    }
    try {
      const cfg = siteAccelConfig.read()
      const prev = Array.isArray(cfg.mirrors?.javdb) ? cfg.mirrors.javdb : []
      const merged = [...prev]
      const configured = new Set(merged.map(h => this.keyOf(h)))
      for (const a of additions) {
        const k = this.keyOf(a)
        if (configured.has(k)) continue
        configured.add(k)
        merged.push(a)
      }
      siteAccelConfig.write({ mirrors: { ...(cfg.mirrors || {}), javdb: merged } })
      this.familyIndex = null
      mirrorsCache.delete(def.id)
      logService.info('SiteGateway',
        `JavDB 镜像池补充 ${merged.length - prev.length} 个 → ${additions.map(a => this.keyOf(a)).join(', ')}（永久域名保持原样，耗时 ${Date.now() - t0}ms）`)
    } catch (e: any) {
      logService.warn('SiteGateway', `JavDB 镜像池补充失败：${e?.message || e}`)
    }
  }

  /** 单域名探测：skipGateway + JavDB 会话身份，额外校验真实 JavDB 首页结构 */
  private async probeJavdbCandidate(def: FamilyDef, host: string): Promise<{ host: string; ms: number; valid: boolean; status: number }> {
    const s = Date.now()
    let status = -1
    let html = ''
    try {
      const url = `${host.replace(/\/+$/, '')}${def.probePath}`
      const res = await HttpClient.get(url, {
        timeout: PROBE_TIMEOUT_SEC, retries: 0, quiet: true, ignoreCert: true, skipGateway: true,
        partition: JAVDB_PARTITION, useSessionCookies: true, userAgent: DESKTOP_UA,
        headers: { Accept: 'text/html,*/*;q=0.8' },
      })
      status = res?.status ?? -1
      html = status >= 200 && status < 400 ? String(res?.data || '') : ''
    } catch { /* 探测失败属常态 */ }
    return { host, ms: Date.now() - s, valid: status >= 200 && status < 400 && isJavdbPage(html), status }
  }

  /**
   * JavBus 独立预热（后台异步、fire-and-forget）：
   *  1. 并发探测候选域名首页（dv=1 过年龄验证），按「有效 + 加载快」排序；
   *  2. 用最快有效页面解析站点公布的「防屏蔽地址」，合并所有有效页面取并集；
   *  3. 去重（排除永久 primary 与已配置镜像）后补入用户镜像池，使下次启动即可用；
   *  4. 探测结果写入 javbusFastOrder，令后续 failover 优先切到快域名。
   * 任何失败只记日志，绝不抛错、绝不冷却域名（探测失败属常态）。
   */
  private async warmupJavbus(def: FamilyDef): Promise<void> {
    const t0 = Date.now()
    const candidates = mirrorsOf(def)
    const results = await Promise.all(candidates.map(async host => {
      const s = Date.now()
      let status = -1
      let html = ''
      try {
        const url = `${host.replace(/\/+$/, '')}${def.probePath}`
        const res = await HttpClient.get(url, {
          timeout: PROBE_TIMEOUT_SEC, retries: 0, quiet: true, ignoreCert: true,
          skipGateway: true,   // 探测不计入冷却、不被改路
          headers: { Accept: 'text/html,*/*;q=0.8', Cookie: 'dv=1; over18=18' },
        })
        status = res?.status ?? -1
        html = status > 0 && status < 500 ? String(res?.data || '') : ''
      } catch { /* ignore */ }
      // 有效首页必须含影片列表节点，排除年龄验证页 / 错误页 / 跳转页
      const valid = /movie-box/i.test(html)
      return { host, html, ms: Date.now() - s, valid, status }
    }))

    // 有效优先，其次按加载耗时升序 —— 快域名排前
    const ranked = results.slice().sort((a, b) => (a.valid === b.valid ? a.ms - b.ms : (a.valid ? -1 : 1)))
    // 存完整 origin 而非 hostname：javbusPreferredBase() 直接拿来拼列表/详情/图片 URL。
    javbusFastOrder = ranked.filter(r => r.valid).map(r => String(r.host).replace(/\/+$/, ''))
    // 【2026-11-28】同步写入通用排序表：failover / 健康面板按实测速度切，
    // 与业务构造 URL 用的 javbusPreferredBase() 保持同一顺序。
    for (const r of results) {
      if (!r.valid) continue
      this.reportSuccess(def.id, r.host, r.ms)
      probeLatency.set(this.keyOf(r.host), r.ms)
    }
    const best = ranked.find(r => r.valid)
    logService.info('SiteGateway',
      `JavBus 预热探测：${ranked.map(r => `${this.keyOf(r.host)} ${r.valid ? 'OK' : 'FAIL'}(${r.ms}ms)`).join(' > ')}`)
    logService.info('SiteGateway',
      `JavBus 最快域名：${best ? this.keyOf(best.host) : '无（沿用永久域名）'}(${best?.ms ?? '-'}ms) → 列表/详情/图片统一使用 ${javbusPreferredBase()}`)
    // 地址配置页跟随：把该族最快地址写回 Servers（只改 url，保留 Cookie/启用/默认）
    this.syncServerBases()

    // 从最快页面开始解析「防屏蔽地址」，合并所有有效页面取并集
    const found: string[] = []
    for (const r of ranked) {
      if (!r.valid) continue
      for (const u of extractJavbusMirrorUrls(r.html)) {
        if (!found.some(x => this.keyOf(x) === this.keyOf(u))) found.push(u)
      }
    }
    if (!found.length) {
      logService.info('SiteGateway', `JavBus 防屏蔽地址：未发现新地址（探测 ${results.length} 域名，耗时 ${Date.now() - t0}ms）`)
      return
    }
    logService.info('SiteGateway',
      `JavBus 防屏蔽地址：${best ? this.keyOf(best.host) : '-'} 等页面发现 ${found.length} 个 → ${found.map(u => this.keyOf(u)).join(', ')}`)

    // 去重：永久 primary 与已配置镜像一律跳过，只补真正的新域名
    const existing = new Set(candidates.map(h => this.keyOf(h)))
    const additions = found.filter(u => !existing.has(this.keyOf(u)))
    if (!additions.length) {
      logService.info('SiteGateway', `JavBus 防屏蔽地址：全部已在镜像池，无新增（耗时 ${Date.now() - t0}ms）`)
      return
    }
    try {
      const cfg = siteAccelConfig.read()
      const prev = Array.isArray(cfg.mirrors?.javbus) ? cfg.mirrors.javbus : []
      const merged = [...prev]
      const seen = new Set(merged.map(h => this.keyOf(h)))
      for (const u of additions) {
        const k = this.keyOf(u)
        if (seen.has(k)) continue
        seen.add(k); merged.push(u)
      }
      siteAccelConfig.write({ mirrors: { ...(cfg.mirrors || {}), javbus: merged } })
      this.familyIndex = null   // 新域名立即进入域名索引，无需等 30s TTL
      mirrorsCache.delete(def.id)   // 镜像列表缓存同步失效，新域名立即可用
      logService.info('SiteGateway',
        `JavBus 镜像池补充 ${merged.length - prev.length} 个 → ${additions.map(u => this.keyOf(u)).join(', ')}（永久域名保持原样，耗时 ${Date.now() - t0}ms）`)
    } catch (e: any) {
      logService.warn('SiteGateway', `JavBus 镜像池补充失败：${e?.message || e}`)
    }
  }

  /**
   * 【⑪ 递增号镜像自救】单域名族（仅 javdb 配置 numberedMirror）主域名连续失败且无镜像时，
   * 失败触发式探测末段数字 +1..+3 的同族域名；命中 → 复用 warmupJavbus 写入流程补进用户
   * 镜像池，pickUrl/failover/冷却立即接管。防抖每族 10min 一轮；探测失败属常态只记日志。
   */
  private discoveryAttempted = new Map<SiteFamily, number>()
  private discoveryRunning = new Set<SiteFamily>()

  private maybeDiscoverNumberedMirrors(family: SiteFamily): void {
    try {
      const def = FAMILIES.find(f => f.id === family)
      if (!def?.numberedMirror) return   // 仅配置了编号规律的族参与
      if (mirrorsOf(def).length >= 2) return   // 已有镜像（含用户配置）：无自救必要
      const now = Date.now()
      if (now - (this.discoveryAttempted.get(family) || 0) < NUMBERED_DISCOVERY_INTERVAL_MS) return
      this.discoveryAttempted.set(family, now)
      if (this.discoveryRunning.has(family)) return
      this.discoveryRunning.add(family)
      void this.discoverNumberedMirrors(def).finally(() => { this.discoveryRunning.delete(family) })
    } catch { /* 自救绝不影响业务失败处理 */ }
  }

  private async discoverNumberedMirrors(def: FamilyDef): Promise<void> {
    const candidates = numberedMirrorCandidates(def.primary)
    if (!candidates.length) return
    logService.info('SiteGateway', `${def.label} 主域名连续失败且无镜像，递增号镜像发现：${candidates.map(c => this.keyOf(c)).join(', ')}`)
    const results = await Promise.all(candidates.map(async host => {
      const s = Date.now()
      let html = ''
      let status = -1
      try {
        // 与 probe() 的 javdb 分支同一会话身份（persist:javdb + 桌面 UA），保证探测结论对真实业务有效
        const opts: HttpClientOptions = {
          timeout: PROBE_TIMEOUT_SEC, retries: 0, quiet: true, ignoreCert: true, skipGateway: true,
          headers: { Accept: 'text/html,*/*;q=0.8' },
        }
        if (def.id === 'javdb') {
          opts.partition = JAVDB_PARTITION
          opts.useSessionCookies = true
          opts.headers = { ...(opts.headers || {}), 'User-Agent': DESKTOP_UA }
        }
        const res = await HttpClient.get(`${host.replace(/\/+$/, '')}${def.probePath}`, opts)
        status = res?.status ?? -1
        html = status >= 200 && status < 400 ? String(res?.data || '') : ''
      } catch { /* ignore */ }
      const valid = status >= 200 && status < 400 && !!html && def.numberedMirror!.validate(html)
      return { host, ms: Date.now() - s, valid }
    }))
    const hits = results.filter(r => r.valid).sort((a, b) => a.ms - b.ms)
    if (!hits.length) {
      logService.info('SiteGateway', `${def.label} 递增号镜像发现：候选全部无效（${results.map(r => `${this.keyOf(r.host)}:${r.valid ? 'OK' : 'FAIL'}`).join(', ')}）`)
      return
    }
    logService.info('SiteGateway', `${def.label} 递增号镜像发现命中：${hits.map(h => `${this.keyOf(h.host)}(${h.ms}ms)`).join(', ')}`)
    try {
      const cfg = siteAccelConfig.read()
      const prev = Array.isArray(cfg.mirrors?.[def.id]) ? cfg.mirrors[def.id] : []
      const merged = [...prev]
      const seen = new Set(merged.map(h => this.keyOf(h)))
      const additions = hits.map(h => h.host).filter(h => !seen.has(this.keyOf(h)))
      for (const u of additions) { seen.add(this.keyOf(u)); merged.push(u) }
      siteAccelConfig.write({ mirrors: { ...(cfg.mirrors || {}), [def.id]: merged } })
      this.familyIndex = null          // 新域名立即进入域名索引与镜像缓存
      mirrorsCache.delete(def.id)
      const best = hits[0]
      this.reportSuccess(def.id, best.host, best.ms)
      probeLatency.set(this.keyOf(best.host), best.ms)
      logService.info('SiteGateway', `${def.label} 镜像池补充 ${additions.length} 个 → ${additions.map(u => this.keyOf(u)).join(', ')}（永久域名保持原样）`)
    } catch (e: any) {
      logService.warn('SiteGateway', `${def.label} 递增号镜像池补充失败：${e?.message || e}`)
    }
  }

  private async probe(def: FamilyDef, host: string): Promise<void> {
    const url = `${host.replace(/\/+$/, '')}${def.probePath}`
    const t0 = Date.now()
    const opts: HttpClientOptions = {
      timeout: PROBE_TIMEOUT_SEC,
      retries: 0,
      quiet: true,
      ignoreCert: true,
      skipGateway: true,   // 探测不计入冷却、不被改路（探测失败属常态）
      headers: { Accept: 'text/html,*/*;q=0.8' },
    }
    // 【2026-11-28】JavDB 业务请求走 persist:javdb 会话 + 桌面 UA（风控要求）。
    // 若预热用 defaultSession 无 Cookie 探测，403 也会被当成成功，排出来的快域名
    // 在真实请求里照样被拦/超时，日志就出现「预热 OK 但真实请求反复切换」。
    if (def.id === 'javdb') {
      opts.partition = JAVDB_PARTITION
      opts.useSessionCookies = true
      opts.headers = { ...(opts.headers || {}), 'User-Agent': DESKTOP_UA }
    }
    try {
      const res = await HttpClient.get(url, opts)
      // 4xx（403/404/429）不算健康：能拿到状态码只证明连通，不代表业务路径可用。
      if (res && res.status >= 200 && res.status < 400) {
        const ms = Date.now() - t0
        this.reportSuccess(def.id, host, ms)
        probeLatency.set(this.keyOf(host), ms)
        logService.debug('SiteGateway', `预热 ${def.label} ${host} → ${res.status} (${ms}ms)`)
      } else {
        logService.debug('SiteGateway', `预热 ${def.label} ${host} → HTTP ${res?.status ?? '无响应'}（不计入排序）`)
      }
    } catch (e: any) {
      // 探测失败属常态（GFW 闪断），只记 debug，不影响业务选路
      logService.debug('SiteGateway', `预热跳过 ${def.label} ${host}：${e?.message || e}`)
    }
  }
}

export const siteGateway = new SiteGateway()
// 顶层 hook 立即注册：所有 HttpClient 请求自动获得镜像选路 / 健康上报 / IP 收集能力，
// 业务代码（javdb / netflav / javlib / 爬虫 / 预告片 / 图片）零配置全覆盖。
siteGateway.installHook()
