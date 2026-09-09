/**
 * r18.dev 离线镜像数据源 —— 模块出口。
 *
 * 对应 amane `crawlers/r18dev/__init__.py`：repository（SQL 契约）+ mapper（→ CrawlerResult）
 * + database（只读连接）。amane 那边的 importer（下载 dump / 建库 / 原子换名）**不迁移** ——
 * electron 版假定用户自备 PG 实例并已导入 dump，本模块只负责连接与查询。
 */

import { R18Database } from './database'
import type { SchemaCheckResult } from './database'
import { R18Repository, contentIdCandidates, compactId } from './repository'
import { toCrawlerResult } from './mapper'
import type { R18Config } from './types'
import { R18_CONFIG_DEFAULT } from './types'
import { ConfigService } from '../config-service'
import { logService } from '../log-service'

/**
 * 测试连接（不污染单例与已保存配置）：用传入配置新建一个临时连接，ping + schema 校验 + 统计，用完即关。
 * 设置页「测试连接」用它验证表单里的 Host/Port/User/Password/Database 是否可达，即便用户还没点「保存」也能先试。
 */
export async function testR18Connection(
  config: R18Config,
): Promise<{ ok: boolean; schema?: SchemaCheckResult; stats?: { videos: number; actresses: number } | null; error?: string }> {
  if (!config.Enabled) return { ok: false, error: 'R18 数据源未启用（Enabled=false）' }
  if (!config.Host || !config.Database) return { ok: false, error: 'Host 与 Database 必填' }
  const tmp = new R18Database(config)
  try {
    await tmp.ping()
    const schema = await tmp.validateSchema()
    const stats = schema.ok ? await tmp.stats() : null
    return { ok: true, schema, stats }
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) }
  } finally {
    await tmp.close()
  }
}

export {
  R18Database, R18Repository, contentIdCandidates, compactId, toCrawlerResult,
}
export { R18_CONFIG_DEFAULT }
export type { R18Config }
export type { R18Named, R18Person, R18Video, R18VideoDetail, R18Language } from './models'
export type { SchemaCheckResult } from './database'

// ===== 连接实例管理 =====

let instance: R18Database | null = null
/** 当前实例对应的配置指纹；配置变了就重建（例如用户在设置页改了端口） */
let instanceKey = ''

function keyOf(cfg: R18Config): string {
  return [cfg.Host, cfg.Port, cfg.User, cfg.Password, cfg.Database, cfg.StatementTimeoutMs, cfg.ConnectTimeoutMs].join('|')
}

/** 读取配置（DB 未就绪 / 读失败时回落到默认值，保证刮削链路不因配置异常中断） */
export function getR18Config(): R18Config {
  try {
    const cfg = ConfigService.get('R18Config', R18_CONFIG_DEFAULT) as R18Config
    return { ...R18_CONFIG_DEFAULT, ...(cfg || {}) }
  } catch {
    return { ...R18_CONFIG_DEFAULT }
  }
}

export function saveR18Config(cfg: Partial<R18Config>): R18Config {
  const next = { ...getR18Config(), ...cfg }
  ConfigService.set('R18Config', next)
  // 立即让旧实例失效，下次 getR18Database() 会按新配置重建
  resetR18Database()
  return next
}

/**
 * 取连接实例。未启用 / 配置不完整时返回 null —— 调用方应据此优雅降级，
 * 不要抛错打断多源聚合。
 */
export function getR18Database(): R18Database | null {
  const cfg = getR18Config()
  if (!cfg.Enabled) return null
  if (!cfg.Host || !cfg.Database) return null
  const key = keyOf(cfg)
  if (instance && instanceKey === key) return instance
  if (instance && instanceKey !== key) void instance.close()
  instance = new R18Database(cfg)
  instanceKey = key
  logService.info('R18', `[连接] 已建立 ${cfg.User}@${cfg.Host}:${cfg.Port}/${cfg.Database}`)
  return instance
}

/** 丢弃当前实例（配置变更后调用；下次访问自动重建） */
export function resetR18Database(): void {
  if (instance) {
    const old = instance
    instance = null
    instanceKey = ''
    void old.close()
  }
}

/** 是否已启用（供 UI / autoFetch 快速判断，不触发建连） */
export function isR18Enabled(): boolean {
  return getR18Config().Enabled
}
