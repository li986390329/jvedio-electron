/**
 * r18.dev 只读 PostgreSQL 连接管理。
 *
 * 移植自 amane `crawlers/r18dev/database.py`（那边是 asyncpg + SQLAlchemy 异步引擎，
 * 这里是 `pg` 连接池）。
 *
 * 与应用主库（SQLite）完全隔离：独立连接池，不进迁移体系，不进业务事务。
 * 只暴露查询入口，不提供任何写方法 —— 这是外部只读镜像，误写无意义且危险。
 */

import { Pool } from 'pg'
import { R18Repository } from './repository'
import type { R18Config } from './types'

export interface SchemaCheckResult {
  ok: boolean
  /** 失败的第 n 条探针（下标）与错误信息，ok=true 时为空 */
  failures: { probe: string; error: string }[]
  /** 通过 / 总数 */
  passed: number
  total: number
}

export class R18Database {
  private readonly pool: Pool

  constructor(cfg: R18Config) {
    this.pool = new Pool({
      host: cfg.Host,
      port: cfg.Port,
      user: cfg.User,
      password: cfg.Password,
      database: cfg.Database,
      connectionTimeoutMillis: cfg.ConnectTimeoutMs || 5000,
      // 池大小：刮削任务是串行 + 有限并发，8 条足够，避免占满 PG 连接数
      max: 8,
      idleTimeoutMillis: 30_000,
      allowExitOnIdle: true,
    })
    // 连接级兜底：任何异常连接直接丢弃，不让上层看到晦涩的 protocol error
    this.pool.on('error', (err) => {
      // eslint-disable-next-line no-console
      console.error('[R18Database] idle client error:', err?.message || err)
    })
    // 每条新建连接都设一次 statement_timeout（连接级生效，之后该连接上所有查询都受保护）
    const stmtTimeout = Math.max(1000, cfg.StatementTimeoutMs || 10_000)
    this.pool.on('connect', (client) => {
      client.query(`SET statement_timeout = ${stmtTimeout}`).catch(() => { /* 忽略：不影响可用性 */ })
    })
  }

  /** 执行只读查询（点查为主，正常 5ms 内返回） */
  async query(sql: string, params?: any[]): Promise<Record<string, any>[]> {
    const r = await this.pool.query(sql, params as any[])
    return r.rows as Record<string, any>[]
  }

  /** 用当前连接构造一个 repository（每次查询短生命周期，内部无状态） */
  repository(): R18Repository {
    return new R18Repository((sql, params) => this.query(sql, params))
  }

  /** 连通性检查 */
  async ping(): Promise<void> {
    await this.pool.query('SELECT 1')
  }

  /**
   * schema 兼容性校验：跑一遍 repository 的探针 SQL。
   *
   * 对应 amane 的「导入期校验」——那边用于拒绝坏 dump，这边用于「连接时就告诉你
   * 这个库不是 r18 镜像 / 版本不兼容」，避免刮削时逐条失败却只看到 miss。
   */
  async validateSchema(): Promise<SchemaCheckResult> {
    const probes = R18Repository.schemaProbes()
    const failures: { probe: string; error: string }[] = []
    let passed = 0
    for (const probe of probes) {
      try {
        await this.pool.query(probe)
        passed++
      } catch (e: any) {
        failures.push({ probe, error: e?.message || String(e) })
      }
    }
    return { ok: failures.length === 0, failures, passed, total: probes.length }
  }

  /** 库规模概览（设置页展示用） */
  async stats(): Promise<{ videos: number; actresses: number } | null> {
    try {
      const r = await this.pool.query(
        `SELECT
           (SELECT count(*) FROM derived_video) AS videos,
           (SELECT count(*) FROM derived_actress) AS actresses`,
      )
      const row = r.rows?.[0]
      if (!row) return null
      return { videos: Number(row.videos) || 0, actresses: Number(row.actresses) || 0 }
    } catch {
      return null
    }
  }

  async close(): Promise<void> {
    try {
      await this.pool.end()
    } catch {
      /* 关闭失败无需冒泡 */
    }
  }
}
