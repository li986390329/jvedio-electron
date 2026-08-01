// app-config.repo：app_configs 表（SQLite 配置键值对，ConfigValue 存 JSON）
// 来源：Mapper/Common/AppConfigMapper.cs + Config/AbstractConfig.cs
import type Database from 'better-sqlite3'
import type { AppConfig } from '../../../src/types/common'

export class AppConfigRepo {
  constructor(private db: Database.Database) {}

  getAll(): Record<string, any> {
    const rows = this.db.prepare(`SELECT ConfigName, ConfigValue FROM app_configs`).all() as { ConfigName: string; ConfigValue: string }[]
    const map: Record<string, any> = {}
    for (const r of rows) {
      try {
        map[r.ConfigName] = JSON.parse(r.ConfigValue)
      } catch {
        map[r.ConfigName] = r.ConfigValue
      }
    }
    return map
  }

  get<T = any>(name: string, defaultValue?: T): T | undefined {
    const row = this.db.prepare(`SELECT ConfigValue FROM app_configs WHERE ConfigName=?`).get(name) as { ConfigValue: string } | undefined
    if (!row) return defaultValue
    try { return JSON.parse(row.ConfigValue) as T } catch { return row.ConfigValue as any }
  }

  set(name: string, value: any): void {
    const json = typeof value === 'string' ? value : JSON.stringify(value)
    this.db.prepare(`
      INSERT INTO app_configs (ConfigName, ConfigValue) VALUES (@n, @v)
      ON CONFLICT(ConfigName) DO UPDATE SET ConfigValue=@v, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')
    `).run({ n: name, v: json })
  }

  remove(name: string): void {
    this.db.prepare(`DELETE FROM app_configs WHERE ConfigName=?`).run(name)
  }

  list(): AppConfig[] {
    return this.db.prepare(`SELECT ConfigId,ConfigName,ConfigValue,CreateDate,UpdateDate FROM app_configs ORDER BY ConfigName ASC`).all() as AppConfig[]
  }
}
