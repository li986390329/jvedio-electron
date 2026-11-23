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
   * 文件结构：{ enabled, hosts }；兼容旧的纯 { host: ip } 格式（视为 enabled=false）。
   */
  private readIpMapFile(): { enabled: boolean; hosts: IpMap } {
    try {
      const f = this.ipMapPath()
      if (!fs.existsSync(f)) return { enabled: false, hosts: {} }
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8'))
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { enabled: false, hosts: {} }
      // 新格式：{ enabled, hosts }
      const rawHosts = (obj.hosts && typeof obj.hosts === 'object' && !Array.isArray(obj.hosts)) ? obj.hosts : obj
      const enabled = obj.enabled === true || (obj.hosts === undefined && Array.isArray(obj) === false && Object.keys(obj).length > 0 && obj.enabled === undefined)
      const out: IpMap = {}
      for (const [host, ip] of Object.entries(rawHosts as Record<string, unknown>)) {
        if (!/^[a-z0-9.-]+$/i.test(host)) continue
        const ips = String(ip).split(/[,;\s]+/).map(s => s.trim()).filter(s => isIpLiteral(s))
        if (ips.length) out[host.toLowerCase()] = ips.join(',')
      }
      return { enabled, hosts: out }
    } catch (e: any) {
      logService.warn('SiteAccel', `读取 IP 映射失败：${e?.message || e}`)
      return { enabled: false, hosts: {} }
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
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify({ enabled: isOn, hosts: clean }, null, 2), 'utf-8')
    } catch (e: any) {
      logService.warn('SiteAccel', `写入 IP 映射失败：${e?.message || e}`)
      throw e
    }
    return { count: Object.keys(clean).length, needsRestart: true }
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
   * 同一 IP 累加 hits；返回是否新增/变更。写文件全程 try/catch，绝不影响业务请求。
   */
  recordAutoIp(host: string, ip: string): boolean {
    if (!isIpLiteral(ip) || !/^[a-z0-9.-]+$/i.test(host)) return false
    const h = host.toLowerCase()
    const now = Date.now()
    const pool = this.readAutoIp()
    if (!pool[h]) pool[h] = {}
    const prev = pool[h][ip]
    pool[h][ip] = { hits: (prev?.hits || 0) + 1, at: now }
    try {
      const f = this.autoIpPath()
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify(pool, null, 2), 'utf-8')
      // 控制池体积：单域名最多保留最近命中的 8 个 IP
      const ips = Object.entries(pool[h]).sort((a, b) => b[1].hits - a[1].hits || b[1].at - a[1].at)
      if (ips.length > 8) {
        for (const [dropped] of ips.slice(8)) delete pool[h][dropped]
        fs.writeFileSync(f, JSON.stringify(pool, null, 2), 'utf-8')
      }
      return true
    } catch (e: any) {
      logService.warn('SiteAccel', `写入自动 IP 池失败：${e?.message || e}`)
      return false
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
   */
  buildResolverRules(): string {
    const { enabled, hosts } = this.readIpMapFile()
    if (!enabled) return ''
    const merged: IpMap = { ...this.autoIpForMap(), ...hosts }   // 手动覆盖自动
    const rules: string[] = []
    for (const [host, ips] of Object.entries(merged)) {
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
