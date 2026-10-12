// 来源：01-数据层迁移.md §A1 + SqlManager.cs/PathManager.cs
// 管理 better-sqlite3 数据库连接：app_datas.sqlite（业务表）+ app_configs.sqlite（配置表）

import Database from 'better-sqlite3'
import path from 'path'
import fs from 'fs'
import { app } from 'electron'
import log from 'electron-log'
import { resourcePaths } from '../services/resource-paths'

export class DBConnection {
  private static instances = new Map<string, Database.Database>()

  /**
   * 应用数据目录（对应旧版 {Base}/data/{UserName}）。
   * 【可配置】位置由 ResourcePaths 决定：默认 <userData>/data，
   * 用户可在设置页把数据库迁到别的盘（C 盘常常被图片/缓存吃满）。
   * 引导配置刻意放在 <userData>/resource-paths.json（不在本目录内），
   * 否则「库在哪」要读库才知道，形成循环依赖。
   */
  static getAppDataDir(): string {
    return resourcePaths.getDataDir()
  }

  /** app_datas.sqlite（所有业务表） */
  static getDatasDBPath(): string {
    return path.join(this.getAppDataDir(), 'app_datas.sqlite')
  }

  /** app_configs.sqlite（仅配置表） */
  static getConfigDBPath(): string {
    return path.join(this.getAppDataDir(), 'app_configs.sqlite')
  }

  /**
   * 打开/复用数据库连接
   * better-sqlite3 为同步 API；加 WAL 提升并发写性能（旧版 DELETE，非兼容性要求）
   */
  static getConnection(dbPath: string): Database.Database {
    if (this.instances.has(dbPath)) {
      return this.instances.get(dbPath)!
    }
    // 父目录不存在则创建
    const dir = path.dirname(dbPath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const db = new Database(dbPath)
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    db.pragma('busy_timeout = 5000')
    this.instances.set(dbPath, db)
    log.info(`[DB] opened: ${dbPath}`)
    return db
  }

  /** 获取 datas DB（业务表） */
  static getDatasDB(): Database.Database {
    return this.getConnection(this.getDatasDBPath())
  }

  /** 获取 config DB（配置表） */
  static getConfigDB(): Database.Database {
    return this.getConnection(this.getConfigDBPath())
  }

  /** 关闭单连接 */
  static close(dbPath: string): void {
    const db = this.instances.get(dbPath)
    if (db) {
      db.close()
      this.instances.delete(dbPath)
      log.info(`[DB] closed: ${dbPath}`)
    }
  }

  /** 关闭所有连接（退出前调用） */
  static closeAll(): void {
    for (const [dbPath, db] of this.instances) {
      try {
        db.close()
        log.info(`[DB] closed: ${dbPath}`)
      } catch (e) {
        log.error(`[DB] close error ${dbPath}:`, e)
      }
    }
    this.instances.clear()
  }
}

export default DBConnection
