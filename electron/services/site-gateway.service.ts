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
import { HttpClient, setGatewayHook, type HttpClientGatewayHook } from '../utils/http-client'
import { logService } from './log-service'
import { siteAccelConfig } from './site-accel-config.service'

export type SiteFamily = 'javlib' | 'javdb' | 'netflav'

/** 站点族：primary 必须与业务代码里的默认值逐字相同，确保零影响 */
interface FamilyDef {
  id: SiteFamily
  label: string
  primary: string
  /** 同站备用域名（仅同构镜像才列入；路径不同的不列，避免切过去解析不出东西） */
  alternates: string[]
  /** 预热探测路径：轻量 GET，只关心是否拿到 HTTP 响应 */
  probePath: string
}

// 【谨慎】只有 JavLibrary 确认有 3 个同构镜像（c99i / h103n / javsee，均 /cn/ 路径）；
// javdb / netflav 目前各只有一个可用域名，alternates 留空 —— 保留框架，将来加域名只需在此登记。
// 注意 h103n 的规范入口带 /cn/main.php，但榜单页 /cn/star_mostfav.php 同构，故列入。
// 【方案A】内置默认可用配置覆盖：siteAccelConfig.read().mirrors[family] 若非空，
// 则用用户配置，否则用下方内置默认（零影响）。
// ⚠ 用户常按字面「填入备用域名」只写备用、漏掉主域名；但业务代码里写死的是 primary，
//   而 hostname→族索引/健康上报都基于本列表 —— 若 primary 不在列表内，主域名失败永不被记录，
//   就永远不会触发切换。故 mirrorsOf 始终保证 primary 在列表内（见函数内 unshift）。
const FAMILIES: FamilyDef[] = [
  { id: 'javlib', label: 'JavLibrary', primary: 'https://www.c99i.com', alternates: ['https://www.h103n.com', 'https://www.javsee.bond'], probePath: '/cn/' },
  { id: 'javdb', label: 'JavDB', primary: 'https://javdb580.com', alternates: [], probePath: '/' },
  { id: 'netflav', label: 'Netflav', primary: 'https://netflav5.com', alternates: [], probePath: '/' },
]

/** 域名归一到 hostname（模块级，供 mirrorsOf 与 SiteGateway 共用） */
function hostKey(host: string): string {
  try { return new URL(host).hostname.toLowerCase() } catch { return String(host).toLowerCase() }
}

/** 取某族的有效镜像列表（用户配置优先，否则内置）。首个为首选。 */
function mirrorsOf(def: FamilyDef): string[] {
  try {
    const configured = siteAccelConfig.read().mirrors[def.id]
    if (Array.isArray(configured) && configured.length) {
      const list = configured.map(s => String(s || '').trim().replace(/\/+$/, '')).filter(s => /^https?:\/\//i.test(s))
      if (list.length) {
        // 业务代码写死 primary，索引与失败上报都基于本列表；用户只填备用域名时补回 primary，
        // 否则 familyOfUrl(primary)=null → 主域名失败永不被上报 → 永不切换。
        if (!list.some(h => hostKey(h) === hostKey(def.primary))) list.unshift(def.primary)
        return list
      }
    }
  } catch { /* 配置不可用时用内置 */ }
  return [def.primary, ...def.alternates]
}

/** 连续失败多少次才判定域名不健康并切换（避免单次数抖动误切） */
const FAIL_THRESHOLD = 2
/** 熔断冷却时长：冷却期内不再选它，到期后半开探测 */
const COOLDOWN_MS = 10 * 60 * 1000
/** 预热探测超时（秒）——只建连取响应，短超时避免拖慢启动 */
const PROBE_TIMEOUT_SEC = 6

interface HostState {
  failures: number
  cooldownUntil: number
  lastLatencyMs: number
  lastOkAt: number
}

class SiteGateway {
  private states = new Map<string, HostState>()
  /** 预热只做一次；失败也置位，避免每次启动都重复 3×N 次境外探测 */
  private warmed = false
  /** hostname → 站族索引（含用户配置镜像）；30s TTL 避免每请求都读配置库 */
  private familyIndex: Map<string, SiteFamily> | null = null
  private familyIndexAt = 0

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
    if (!s) { s = { failures: 0, cooldownUntil: 0, lastLatencyMs: 0, lastOkAt: 0 }; this.states.set(k, s) }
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
  pick(family: SiteFamily, preferred?: string): string {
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
        logService.warn('SiteGateway', `${def.label} 域名冷却中，切换镜像：${first} → ${h}`)
        return h
      }
    }
    // 全部冷却：仍返回首选，让业务走原有失败/降级逻辑（与改动前一致）
    return first
  }

  /** 业务请求成功后调用：清空失败计数与冷却，记录延迟 */
  reportSuccess(family: SiteFamily, host: string, latencyMs?: number): void {
    const s = this.stateOf(host)
    s.failures = 0
    s.cooldownUntil = 0
    s.lastOkAt = Date.now()
    if (typeof latencyMs === 'number') s.lastLatencyMs = latencyMs
  }

  /** 业务请求失败后调用（仅网络层失败）：累计到阈值进入冷却 */
  reportFailure(family: SiteFamily, host: string): void {
    const s = this.stateOf(host)
    s.failures += 1
    if (s.failures >= FAIL_THRESHOLD) {
      s.cooldownUntil = Date.now() + COOLDOWN_MS
      if (s.failures === FAIL_THRESHOLD) {
        logService.warn('SiteGateway', `${family} 域名连续失败 ${s.failures} 次，冷却 ${COOLDOWN_MS / 60000}min：${host}`)
      }
    }
  }

  /** 供日志/诊断：当前各域名健康快照 */
  snapshot(): Array<{ family: SiteFamily; host: string; failures: number; coolingMs: number; latencyMs: number }> {
    const out: Array<{ family: SiteFamily; host: string; failures: number; coolingMs: number; latencyMs: number }> = []
    const now = Date.now()
    for (const def of FAMILIES) {
      for (const host of mirrorsOf(def)) {
        const s = this.stateOf(host)
        out.push({ family: def.id, host, failures: s.failures, coolingMs: Math.max(0, s.cooldownUntil - now), latencyMs: s.lastLatencyMs })
      }
    }
    return out
  }

  /** URL 的 hostname 属于哪个站族（含用户配置镜像）；非目标域名返回 null */
  private familyOfUrl(url: string): SiteFamily | null {
    let host: string
    try { host = new URL(url).hostname.toLowerCase() } catch { return null }
    return this.index().get(host) || null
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
    if (newHost === originalHost) return url   // 全冷却/无镜像：保持原样走原有降级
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
  private hookFailure(url: string): void {
    const family = this.familyOfUrl(url)
    if (!family) return
    this.reportFailure(family, url)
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
      onSuccess: (url, status, latency) => this.hookSuccess(url, status, latency),
      onFailure: (url) => this.hookFailure(url),
    }
    setGatewayHook(hook)
  }

  /**
   * 启动预热：对常用域名做一次轻量连通性探测，让 Chromium 提前完成 DNS/TLS/连接复用。
   * - fire-and-forget 调用方不 await；内部并发 + 短超时；
   * - 探测失败只记 debug 日志，绝不 reportFailure（否则启动即把域名打成冷却，影响业务）；
   * - 探测成功会清掉历史失败状态，使此前被冷却的域名在重启后重新可用。
   */
  warmup(): void {
    if (this.warmed) return
    this.warmed = true
    const tasks: Promise<void>[] = []
    for (const def of FAMILIES) {
      for (const host of mirrorsOf(def)) {
        tasks.push(this.probe(def, host))
      }
    }
    void Promise.all(tasks).then(() => {
      logService.info('SiteGateway', `站点预热完成：${FAMILIES.length} 族 / ${tasks.length} 个域名`)
    })
  }

  private async probe(def: FamilyDef, host: string): Promise<void> {
    const url = `${host.replace(/\/+$/, '')}${def.probePath}`
    const t0 = Date.now()
    try {
      const res = await HttpClient.get(url, {
        timeout: PROBE_TIMEOUT_SEC,
        retries: 0,
        quiet: true,
        ignoreCert: true,
        skipGateway: true,   // 探测不计入冷却、不被改路（探测失败属常态）
        headers: { Accept: 'text/html,*/*;q=0.8' },
      })
      if (res && res.status > 0 && res.status < 500) {
        this.reportSuccess(def.id, host, Date.now() - t0)
        logService.debug('SiteGateway', `预热 ${def.label} ${host} → ${res.status} (${Date.now() - t0}ms)`)
      } else {
        logService.debug('SiteGateway', `预热 ${def.label} ${host} → HTTP ${res?.status ?? '无响应'}`)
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
