// server-address-sync.service.ts：把「站点加速」预热选出的最快地址同步到「地址配置」页
// ---------------------------------------------------------------------------------
// 背景（2026-12-05）：地址配置页（config『Servers』）里的 bus/db/library 是刮削/发现页的
// 显式地址，且 discovery-service.getLibraryBaseUrl / javdb-view.readJavDbConfig 都是
// 「先读 Servers，没配才用加速结果」——于是用户保存的旧地址（c99i / javdb580 …）会盖掉
// 加速预热选出的最快节点，加速等于白做。
//
// 本服务只做一件事：加速选出**有效**最快地址后，把对应 pluginID 的 url 更新为最快地址。
// 设计红线：
//   1. 只改 url，Cookie / headers / enabled / isDefault / available 等用户设置一律保留；
//   2. 用户手动改过的行（baseSource='manual'）绝不覆盖；
//   3. 只在地址真正变化时写库（避免每次 6h 刷新都写配置/刷日志）；
//   4. 未预热出有效地址（fastOrder 为空，仅 fallback）时不同步，避免把 fallback 当「最快」写死；
//   5. 不 import site-gateway（避免循环）：最快地址与就绪状态由调用方注入。
import { configService, type CrawlerServerConfig, type ActorSourceSetting } from './config-service'
import { logService } from './log-service'

/** 三个参与同步的插件标识 → 加速族 */
export type AccelPluginID = 'bus' | 'db' | 'library'

/** 调用方注入的某族最快地址与就绪状态 */
export type PreferredBase = {
  /** 预热探测出的最快根地址（origin，无尾斜杠） */
  base: string
  /** 是否已完成有效探测（false=仅 fallback，不可写回配置） */
  ready: boolean
}

export type PreferredBases = Partial<Record<AccelPluginID, PreferredBase>>

/** 同步结果（供 IPC 返回给 UI 展示） */
export type ServerBaseSyncResult = {
  updated: Array<{ pluginID: AccelPluginID; from: string; to: string }>
  /** 演员数据源 javdb 行跟随同一份 db 最快地址的变更明细 */
  actorUpdated: ActorBaseSyncResult['updated']
  /** 当前三族实际生效的最快地址（含未就绪的 fallback，供面板展示） */
  preferred: Record<AccelPluginID, string>
}

const PLUGIN_IDS: AccelPluginID[] = ['bus', 'db', 'library']

/** 归一化地址：去尾斜杠，非 http(s) 视为无效 */
function normalizeBase(raw: unknown): string {
  const v = String(raw || '').trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(v) ? v : ''
}

/**
 * 把注入的最快地址同步进 Servers 配置。
 * 仅在「该族 ready + 地址有效 + 与当前不同 + 行非 manual」时写库。
 * 返回本次变更明细与三族当前最快地址（供 UI 展示）。
 */
export function syncPreferredServerBases(preferred: PreferredBases): ServerBaseSyncResult {
  const preferredView: Record<AccelPluginID, string> = { bus: '', db: '', library: '' }
  for (const id of PLUGIN_IDS) preferredView[id] = normalizeBase(preferred[id]?.base)

  let servers: CrawlerServerConfig[]
  try {
    servers = configService.read('Servers') as CrawlerServerConfig[]
  } catch {
    return { updated: [], actorUpdated: [], preferred: preferredView }
  }
  if (!Array.isArray(servers) || !servers.length) return { updated: [], actorUpdated: [], preferred: preferredView }

  const updated: ServerBaseSyncResult['updated'] = []
  let changed = false
  const next = servers.map(row => {
    const id = String(row?.pluginID || '').trim().toLowerCase() as AccelPluginID
    if (!PLUGIN_IDS.includes(id)) return row
    // 用户手动锁定：绝不覆盖
    if (row.baseSource === 'manual') return row
    const info = preferred[id]
    if (!info?.ready) return row
    const base = normalizeBase(info.base)
    if (!base || normalizeBase(row.url) === base) return row
    updated.push({ pluginID: id, from: String(row.url || ''), to: base })
    changed = true
    return {
      ...row,
      url: base,
      baseSource: 'accel' as const,
      autoSyncedAt: new Date().toISOString(),
      // 换域名后旧的连通性标记失效，重置为未检测，避免面板显示「可用」误导
      available: 0,
      lastRefreshDate: '',
    }
  })

  if (changed) {
    try {
      configService.set('Servers', next)
      logService.info('ServerAddressSync',
        `地址配置跟随站点加速：${updated.map(u => `${u.pluginID} ${u.from || '(空)'} → ${u.to}`).join('；')}`)
    } catch (e: any) {
      logService.warn('ServerAddressSync', `写入地址配置失败：${e?.message || e}`)
      return { updated: [], actorUpdated: [], preferred: preferredView }
    }
  }
  return { updated, actorUpdated: [], preferred: preferredView }
}

/** 读取三族当前最快地址（不写库），供设置页展示「加速推荐值」 */
export function peekPreferredBases(preferred: PreferredBases): Record<AccelPluginID, string> {
  const out: Record<AccelPluginID, string> = { bus: '', db: '', library: '' }
  for (const id of PLUGIN_IDS) out[id] = normalizeBase(preferred[id]?.base)
  return out
}

// ==================== 演员数据源跟随（2026-12-05） ====================
// 「演员信息数据源」（config『ActorSources』）里也有一个 javdb 行（搜演员/档案），
// 同样受「用户保存的旧地址盖掉加速最快节点」问题影响。本节把 db 族最快地址同步到
// 该行 baseUrl，红线与 Servers 同步完全一致（只改 baseUrl / 手动锁定不覆盖 /
// 变了才写库 / 未就绪不写）。
//
// 解耦：本模块不 import actor/index（重模块且保持纯配置层定位），写库后通过
// reloader 回调让 actor.ipc 注册的内存 store 立即重载，保证下一次演员同步就用新地址。

/** 加速族 → 演员数据源站点标识（目前仅 javdb） */
const ACTOR_ACCEL_NAMES: Partial<Record<AccelPluginID, string>> = { db: 'javdb' }

/** 演员源同步结果 */
export type ActorBaseSyncResult = {
  updated: Array<{ name: string; from: string; to: string }>
}

let actorSourcesReloader: (() => void) | null = null

/** actor.ipc 启动时注册：ActorSources 写库后重载内存 store（解耦，避免本模块依赖 actor 层） */
export function setActorSourcesReloader(fn: () => void): void {
  actorSourcesReloader = fn
}

/**
 * 把 db 族最快地址同步进 ActorSources 的 javdb 行。
 * 红线与 Servers 同步一致：只改 baseUrl；行手动锁定（baseSource='manual'）不覆盖；
 * 地址未变不写库；未预热出有效地址（ready=false）不写。
 * 配置里尚无 javdb 行时不凭空创建（等设置页首次打开回填默认项后再同步）。
 */
export function syncPreferredActorBase(preferred: PreferredBases): ActorBaseSyncResult {
  const out: ActorBaseSyncResult = { updated: [] }
  const actorName = ACTOR_ACCEL_NAMES.db
  const info = preferred.db
  if (!actorName || !info?.ready) return out
  const base = normalizeBase(info.base)
  if (!base) return out
  let sources: ActorSourceSetting[]
  try {
    sources = configService.read('ActorSources') as ActorSourceSetting[]
  } catch {
    return out
  }
  if (!Array.isArray(sources) || !sources.length) return out
  const i = sources.findIndex(s => String(s?.name || '').trim().toLowerCase() === actorName)
  if (i < 0) return out   // 行不存在：不凭空创建
  const row = sources[i]
  // 用户手动锁定：绝不覆盖（与 Servers 的 baseSource 同义，缺省视为 accel）
  if (row?.baseSource === 'manual') return out
  if (normalizeBase(row?.baseUrl) === base) return out
  const next = sources.map((s, idx) => idx === i
    ? {
        ...s,
        baseUrl: base,
        baseSource: 'accel' as const,
        autoSyncedAt: new Date().toISOString(),
        // 换域名后旧的连通性标记失效，重置为未检测，避免面板显示「可用」误导
        available: 0,
      }
    : s)
  try {
    configService.set('ActorSources', next)
    try { actorSourcesReloader?.() } catch { /* store 重载失败不影响配置写入 */ }
    out.updated.push({ name: actorName, from: String(row?.baseUrl || ''), to: base })
    logService.info('ServerAddressSync', `演员数据源跟随站点加速：javdb ${row?.baseUrl || '(空)'} → ${base}`)
  } catch (e: any) {
    logService.warn('ServerAddressSync', `写入演员数据源失败：${e?.message || e}`)
  }
  return out
}
