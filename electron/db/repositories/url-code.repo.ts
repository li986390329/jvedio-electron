// url-code.repo：common_url_code（本地 VID/演员名 ↔ 远程站点识别码 映射）
import type Database from 'better-sqlite3'
import type { UrlCode } from '../../../src/types/common'

const FIELDS = `CodeId,LocalValue,ValueType,RemoteValue,WebType,CreateDate,UpdateDate`

export class UrlCodeRepo {
  constructor(private db: Database.Database) {}

  /** 本地 → 远程（爬虫用） */
  getRemote(localValue: string, webType: string, valueType = 'video'): string | undefined {
    const row = this.db.prepare(`SELECT RemoteValue FROM common_url_code WHERE LocalValue=? AND WebType=? AND ValueType=? LIMIT 1`)
      .get(localValue, webType, valueType) as { RemoteValue: string } | undefined
    return row?.RemoteValue
  }
  /** 远程 → 本地（反向查） */
  getLocal(remoteValue: string, webType: string, valueType = 'video'): string | undefined {
    const row = this.db.prepare(`SELECT LocalValue FROM common_url_code WHERE RemoteValue=? AND WebType=? AND ValueType=? LIMIT 1`)
      .get(remoteValue, webType, valueType) as { LocalValue: string } | undefined
    return row?.LocalValue
  }
  setMapping(localValue: string, remoteValue: string, webType: string, valueType = 'video'): void {
    this.db.prepare(`
      INSERT INTO common_url_code (LocalValue,ValueType,RemoteValue,WebType) VALUES (?,?,?,?)
      ON CONFLICT(ValueType,WebType,LocalValue,RemoteValue) DO NOTHING
    `).run(localValue, valueType, remoteValue, webType)
  }
  list(webType?: string, valueType?: string): UrlCode[] {
    let sql = `SELECT ${FIELDS} FROM common_url_code`
    const where: string[] = []; const args: any[] = []
    if (webType) { where.push('WebType=?'); args.push(webType) }
    if (valueType) { where.push('ValueType=?'); args.push(valueType) }
    if (where.length) sql += ` WHERE ${where.join(' AND ')}`
    return this.db.prepare(sql).all(...args) as UrlCode[]
  }
  remove(codeId: number): void {
    this.db.prepare(`DELETE FROM common_url_code WHERE CodeId=?`).run(codeId)
  }
}
