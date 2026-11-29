// site-accel-config.service.ts：站点加速配置（方案 A/B/C 统一收口）
// ---------------------------------------------------------------------------------
// 三套方案共用一份配置，全部「默认关闭 / 内置默认」——用户不配置时行为与改动前完全一致。
//   A 镜像池：每站族可配置镜像列表，覆盖内置；配合 site-gateway 的健康探测/熔断自动切换。
//   B DoH    ：配置 DoH 端点与模式（off/automatic/secure），main.ts 启动时应用。
//   C IP 兜底：域名→IP 静态映射，写独立 JSON（app ready 前可读），生成 Chromium
//              --host-resolver-rules，在 DNS 层 MAP，保持 URL 域名 → Host/SNI/证书全对。
//              ⚠ 命令行开关只在进程启动时生效，改配置后需重启应用（接口返回提示）。
//
// 配置来源：configService 的 'SiteAccel' 键（通用 config:get/set IPC 即可读写，无需新通道），
// IP 映射另存 userData/site-ip-map.json —— 因为 --host-resolver-rules 必须在 app ready 前设定，
// 那时 SQLite 配置库尚未初始化，只能读轻量 JSON 文件。
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { configService, type SiteAccelConfigDefaults } from './config-service'
import { logService } from './log-service'

/** 与 config-service 的 SiteAccelConfigDefaults 同源，避免两处类型漂移 */
export type SiteAccelConfig = SiteAccelConfigDefaults

const DEFAULT_CONFIG: SiteAccelConfig = {
  dohMode: 'off',
  dohServers: [],
  mirrors: {},
  ipMapEnabled: false,
  autoIpCollect: false,
}

const CONFIG_KEY = 'SiteAccel'
const IP_MAP_FILE = 'site-ip-map.json'
/** 自动收集的 IP 池（直连成功时记录），独立文件：app ready 前可读，且不与手动映射互相覆盖 */
const AUTO_IP_FILE = 'site-auto-ip.json'
/** 自动池条目 TTL：7 天未再成功访问则过期，避免 CDN 换 IP 后固化旧地址 */
const AUTO_IP_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** 同一 IP 至少成功命中 2 次才纳入 MAP 规则，避免单次 DNS 污染被固化 */
const AUTO_IP_MIN_HITS = 2
/** 失效 IP 标记 TTL：3 天后自动复活（CDN 可能换回/恢复，给重试机会） */
const DEAD_IP_TTL_MS = 3 * 24 * 60 * 60 * 1000
/** 自动池命中落盘防抖：命中先进内存，3s 统一 flush 一次（消除每请求同步读+双写） */
const AUTO_IP_FLUSH_MS = 3000

/** 域名 → IP（支持多 IP 逗号分隔，Chromium MAP 规则会随机选） */
export type IpMap = Record<string, string>

class SiteAccelConfigService {
  /** 读加速配置（含默认值合并，零配置时全关） */
  read(): SiteAccelConfig {
    try {
      const raw = configService.get<Partial<SiteAccelConfig>>(CONFIG_KEY, {})
      if (!raw || typeof raw !== 'object') return { ...DEFAULT_CONFIG }
      return {
        dohMode: raw.dohMode === 'automatic' || raw.dohMode === 'secure' ? raw.dohMode : 'off',
        dohServers: Array.isArray(raw.dohServers) ? raw.dohServers.filter(s => typeof s === 'string' && /^https:\/\//i.test(s)) : [],
        mirrors: raw.mirrors && typeof raw.mirrors === 'object' ? raw.mirrors : {},
        // IP 开关以 JSON 文件为准（app ready 前的启动逻辑也从文件读，保持一致）
        ipMapEnabled: this.isIpMapEnabled(),
        autoIpCollect: raw.autoIpCollect === true,
      }
    } catch {
      return { ...DEFAULT_CONFIG }
    }
  }

  /** 写加速配置（浅合并，保留未传字段） */
  write(patch: Partial<SiteAccelConfig>): SiteAccelConfig {
    const next = { ...this.read(), ...patch }
    configService.set(CONFIG_KEY, next)
    return next
  }

  private ipMapPath(): string {
    return path.join(app.getPath('userData'), IP_MAP_FILE)
  }

  /**
   * 读 IP 映射文件（app ready 前可用：纯 fs，不依赖 SQLite）。
   * 文件结构：{ enabled, hosts, dead }；兼容旧的纯 { host: ip } 格式（视为 enabled=false，
   * hosts 仍解析出来供 UI 展示，用户重新保存即写入新格式）。
   * dead：失效 IP 标记（resolver 无法热更，只能本轮跳过 + 下次启动生效），读取时按 TTL 剔除。
   */
  private readIpMapFile(): { enabled: boolean; hosts: IpMap; dead: Record<string, { at: number; ip: string }> } {
    try {
      const f = this.ipMapPath()
      if (!fs.existsSync(f)) return { enabled: false, hosts: {}, dead: {} }
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8'))
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { enabled: false, hosts: {}, dead: {} }
      // 【2026-11-29 修复】旧判定把 legacy 格式判成 enabled=true，与注释语义相反；
      // 现在 enabled 只认显式的 obj.enabled === true。
      const enabled = obj.enabled === true
      const rawHosts = (obj.hosts && typeof obj.hosts === 'object' && !Array.isArray(obj.hosts)) ? obj.hosts : obj
      const out: IpMap = {}
      for (const [host, ip] of Object.entries(rawHosts as Record<string, unknown>)) {
        if (!/^[a-z0-9.-]+$/i.test(host)) continue
        const ips = String(ip).split(/[,;\s]+/).map(s => s.trim()).filter(s => isIpLiteral(s))
        if (ips.length) out[host.toLowerCase()] = ips.join(',')
      }
      const dead: Record<string, { at: number; ip: string }> = {}
      const now = Date.now()
      if (obj.dead && typeof obj.dead === 'object' && !Array.isArray(obj.dead)) {
        for (const [host, rec] of Object.entries(obj.dead as Record<string, unknown>)) {
          const h = host.toLowerCase()
          const at = Number((rec as any)?.at) || 0
          if (!h || !at || now - at > DEAD_IP_TTL_MS) continue   // 过期自动复活
          dead[h] = { at, ip: String((rec as any)?.ip || '') }
        }
      }
      return { enabled, hosts: out, dead }
    } catch (e: any) {
      logService.warn('SiteAccel', `读取 IP 映射失败：${e?.message || e}`)
      return { enabled: false, hosts: {}, dead: {} }
    }
  }

  /** 读 IP 映射（供 UI/IPC 显示；开关以文件为准） */
  readIpMap(): IpMap {
    return this.readIpMapFile().hosts
  }

  /** 读 IP 映射开关（app ready 前可用：从文件读，不走 DB） */
  isIpMapEnabled(): boolean {
    return this.readIpMapFile().enabled
  }

  /**
   * 写 IP 映射 + 开关。返回 { count, needsRestart } —— needsRestart 恒为 true（命令行开关需重启）。
   * 开关从 DB 配置同步进文件，确保 app ready 前 buildResolverRules 能读到。
   */
  writeIpMap(map: IpMap, enabled?: boolean): { count: number; needsRestart: boolean } {
    const clean: IpMap = {}
    for (const [host, ip] of Object.entries(map || {})) {
      const h = String(host).trim().toLowerCase().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
      if (!/^[a-z0-9.-]+$/i.test(h)) continue
      const ips = String(ip).split(/[,;\s]+/).map(s => s.trim()).filter(s => isIpLiteral(s))
      if (ips.length) clean[h] = ips.join(',')
    }
    // 开关优先用显式传入，否则沿用文件里已有值
    const isOn = enabled === undefined ? this.isIpMapEnabled() : enabled === true
    const f = this.ipMapPath()
    try {
      // dead 标记保留未被本次重写的 host；被重写的 host 清除失效标记（用户重填=意图重新应用）
      const prev = this.readIpMapFile()
      const dead: Record<string, { at: number; ip: string }> = {}
      for (const [h, rec] of Object.entries(prev.dead)) {
        if (!clean[h]) dead[h] = rec
      }
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify({ enabled: isOn, hosts: clean, dead }, null, 2), 'utf-8')
    } catch (e: any) {
      logService.warn('SiteAccel', `写入 IP 映射失败：${e?.message || e}`)
      throw e
    }
    return { count: Object.keys(clean).length, needsRestart: true }
  }

  // ============ 失效 IP 自愈（2026-11-29）============
  /**
   * 标记失效 IP：该 host 的 MAP 规则下轮启动不再生成（运行期 Chromium 命令行开关
   * 无法热更，只能"本轮继续撞 + 下次启动跳过"）。仅当 host 真在 resolver 映射内
   * （手动映射 ∪ 自动池达标项）才标记；重复标记刷新时间戳。TTL 3 天后自动复活。
   * 返回是否实际标记（供网关日志区分）。
   */
  markDeadIp(host: string, reason?: unknown): boolean {
    try {
      // 归一化：网关 hookFailure 传入的是完整 URL（https://javdb580.com/...），剥离协议与路径
      const h = String(host || '').trim().toLowerCase().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
      if (!h || !/^[a-z0-9.-]+$/.test(h)) return false
      const cur = this.readIpMapFile()
      if (!cur.enabled) return false
      const ip = cur.hosts[h] || this.autoIpForMap()[h] || ''
      if (!ip) return false   // 不在映射内：失败与 IP 池无关（可能是 DNS/镜像问题）
      const f = this.ipMapPath()
      const reasonText = reason instanceof Error ? reason.message : String(reason || '')
      logService.warn('SiteAccel', `IP 映射失效标记：${h} → ${ip}${reasonText ? `（${reasonText.slice(0, 120)}）` : ''}；本轮仍会撞该 IP，重启后自动跳过`)
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify({ enabled: cur.enabled, hosts: cur.hosts, dead: { ...cur.dead, [h]: { at: Date.now(), ip } } }, null, 2), 'utf-8')
      return true
    } catch (e: any) {
      logService.warn('SiteAccel', `标记失效 IP 失败：${e?.message || e}`)
      return false
    }
  }

  /** 查询某 host 是否处于失效标记内（网关/健康面板展示用） */
  isDeadIp(host: string): boolean {
    return !!this.readIpMapFile().dead[String(host || '').toLowerCase()]
  }

  // ============ 直连 IP 自动收集池 ============
  /** 单条自动记录：每个 IP 的成功命中次数 + 最近成功时间 */
  private autoIpPath(): string {
    return path.join(app.getPath('userData'), AUTO_IP_FILE)
  }

  /**
   * 读自动池：{ host: { ip: { hits, at } } }。纯 fs，app ready 前可用。
   * 读取时顺带剔除过期条目（不写回，写入由 recordHit 负责）。
   */
  readAutoIp(): Record<string, Record<string, { hits: number; at: number }>> {
    try {
      const f = this.autoIpPath()
      if (!fs.existsSync(f)) return {}
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8'))
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
      const now = Date.now()
      const out: Record<string, Record<string, { hits: number; at: number }>> = {}
      for (const [host, ips] of Object.entries(obj)) {
        if (!/^[a-z0-9.-]+$/i.test(host)) continue
        const clean: Record<string, { hits: number; at: number }> = {}
        if (ips && typeof ips === 'object' && !Array.isArray(ips)) {
          for (const [ip, rec] of Object.entries(ips as Record<string, any>)) {
            if (!isIpLiteral(ip) || !rec || typeof rec !== 'object') continue
            const at = Number(rec.at) || 0
            if (now - at > AUTO_IP_TTL_MS) continue          // 过期剔除
            clean[ip] = { hits: Math.max(1, Number(rec.hits) || 1), at }
          }
        }
        if (Object.keys(clean).length) out[host.toLowerCase()] = clean
      }
      return out
    } catch (e: any) {
      logService.warn('SiteAccel', `读取自动 IP 池失败：${e?.message || e}`)
      return {}
    }
  }

  /**
   * 记录一次「域名 → IP」成功命中（直连模式由网关 hook 调用）。
   * 【2026-11-29 防抖】命中先累积进内存（每请求同步读+双写 JSON 会拖慢热路径），
   * 3s 定时器统一 flush：内存内裁剪到每域 8 个后一次写盘。全程 try/catch，绝不影响业务请求。
   */
  private pendingAutoHits = new Map<string, number>()
  private autoIpFlushTimer: ReturnType<typeof setTimeout> | null = null

  recordAutoIp(host: string, ip: string): boolean {
    if (!isIpLiteral(ip) || !/^[a-z0-9.-]+$/i.test(host)) return false
    const key = `${host.toLowerCase()}|${ip}`
    this.pendingAutoHits.set(key, (this.pendingAutoHits.get(key) || 0) + 1)
    if (!this.autoIpFlushTimer) {
      this.autoIpFlushTimer = setTimeout(() => {
        this.autoIpFlushTimer = null
        this.flushAutoIp()
      }, AUTO_IP_FLUSH_MS)
      ;(this.autoIpFlushTimer as unknown as { unref?: () => void }).unref?.()
    }
    return true
  }

  /** 把累积的命中合并进池并一次写盘（裁剪到每域 8 个在内存完成，不再二次写） */
  private flushAutoIp(): void {
    try {
      const pending = this.pendingAutoHits
      this.pendingAutoHits = new Map()
      if (!pending.size) return
      const pool = this.readAutoIp()
      const now = Date.now()
      for (const [key, count] of pending) {
        const idx = key.indexOf('|')
        const h = key.slice(0, idx)
        const ip = key.slice(idx + 1)
        if (!pool[h]) pool[h] = {}
        const prev = pool[h][ip]
        pool[h][ip] = { hits: (prev?.hits || 0) + count, at: now }
      }
      // 控制池体积：单域名最多保留最近命中的 8 个 IP（内存裁剪，一次写盘）
      for (const h of Object.keys(pool)) {
        const ips = Object.entries(pool[h]).sort((a, b) => b[1].hits - a[1].hits || b[1].at - a[1].at)
        if (ips.length > 8) pool[h] = Object.fromEntries(ips.slice(0, 8))
      }
      const f = this.autoIpPath()
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify(pool, null, 2), 'utf-8')
    } catch (e: any) {
      logService.warn('SiteAccel', `写入自动 IP 池失败：${e?.message || e}`)
    }
  }

  /** 清空自动池（UI「清空」按钮）；不影响手动映射 */
  clearAutoIp(): void {
    try {
      const f = this.autoIpPath()
      if (fs.existsSync(f)) fs.unlinkSync(f)
    } catch (e: any) {
      logService.warn('SiteAccel', `清空自动 IP 池失败：${e?.message || e}`)
    }
  }

  /** 取自动池中达到命中阈值、可用于 MAP 的 IP（按命中数降序，每域名最多 2 个） */
  autoIpForMap(): IpMap {
    const pool = this.readAutoIp()
    const out: IpMap = {}
    for (const [host, ips] of Object.entries(pool)) {
      const usable = Object.entries(ips)
        .filter(([, rec]) => rec.hits >= AUTO_IP_MIN_HITS)
        .sort((a, b) => b[1].hits - a[1].hits || b[1].at - a[1].at)
        .slice(0, 2)
        .map(([ip]) => ip)
      if (usable.length) out[host] = usable.join(',')
    }
    return out
  }

  /**
   * 生成 Chromium --host-resolver-rules 值："MAP host ip, MAP host2 ip2"。
   * ⚠ 必须在 app ready 前可用 → 只读 JSON 文件，绝不能读 SQLite（那时 DB 未初始化）。
   * 手动映射优先；自动池仅在 ipMapEnabled 开启且手动未覆盖该域名时补充。
   * 【2026-11-29】dead 失效标记的 host 跳过（自动池自愈回路：网关连续失败 → markDeadIp
   * → 下次启动不再 MAP 该 IP，回退正常 DNS）。TTL 内的 dead 条目由 readIpMapFile 剔除。
   */
  buildResolverRules(): string {
    const { enabled, hosts, dead } = this.readIpMapFile()
    if (!enabled) return ''
    const merged: IpMap = { ...this.autoIpForMap(), ...hosts }   // 手动覆盖自动
    const rules: string[] = []
    for (const [host, ips] of Object.entries(merged)) {
      if (dead[host]) continue
      rules.push(`MAP ${host} ${ips}`)
    }
    return rules.join(', ')
  }
}

/** 轻量 IP 字面量判定（IPv4 严格 + IPv6 含冒号宽松） */
function isIpLiteral(s: string): boolean {
  if (!s) return false
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(s)) {
    return s.split('.').every(n => { const v = Number(n); return v >= 0 && v <= 255 })
  }
  return s.includes(':') && /^[0-9a-f:.]+$/i.test(s)
}

export const siteAccelConfig = new SiteAccelConfigService()
