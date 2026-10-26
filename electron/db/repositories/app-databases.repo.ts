// app-databases.repo：多库管理，来源：Mapper/Common/AppDatabaseMapper.cs
import type Database from 'better-sqlite3'
import { HAS_PATH_SQL } from '../video-scope'
import type { AppDatabase } from '../../../src/types/database'

const FIELDS = `DBId,Name,Count,DataType,ImagePath,ViewCount,Hide,ScanPath,ExtraInfo,CreateDate,UpdateDate`

export class AppDatabasesRepo {
  constructor(private db: Database.Database) {}

  /** 列出所有库（DataType 可选过滤） */
  list(dataType?: number): AppDatabase[] {
    const sql = `SELECT ${FIELDS} FROM app_databases` + (typeof dataType === 'number' ? ' WHERE DataType=?' : '') + ' ORDER BY DBId ASC'
    const stmt = typeof dataType === 'number' ? this.db.prepare(sql).all(dataType) : this.db.prepare(sql).all()
    return stmt as AppDatabase[]
  }

  getById(dbId: number): AppDatabase | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM app_databases WHERE DBId=?`).get(dbId) as AppDatabase | undefined
  }

  create(entity: Partial<AppDatabase>): number {
    const stmt = this.db.prepare(`
      INSERT INTO app_databases (Name,Count,DataType,ImagePath,ViewCount,Hide,ScanPath,ExtraInfo)
      VALUES (@Name,@Count,@DataType,@ImagePath,@ViewCount,@Hide,@ScanPath,@ExtraInfo)
    `)
    const info = stmt.run({
      Name: entity.Name ?? '',
      Count: entity.Count ?? 0,
      DataType: entity.DataType ?? 0,
      ImagePath: entity.ImagePath ?? '',
      ViewCount: entity.ViewCount ?? 0,
      Hide: entity.Hide ?? 0,
      ScanPath: entity.ScanPath ?? '',
      ExtraInfo: entity.ExtraInfo ?? '',
    })
    return Number(info.lastInsertRowid)
  }

  update(dbId: number, fields: Partial<AppDatabase>): void {
    const sets: string[] = []
    const args: Record<string, any> = { DBId: dbId }
    for (const k of Object.keys(fields)) {
      if (k === 'DBId') continue
      sets.push(`${k}=@${k}`)
      ;(args as any)[k] = (fields as any)[k]
    }
    if (!sets.length) return
    const stmt = this.db.prepare(`UPDATE app_databases SET ${sets.join(',')}, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DBId=@DBId`)
    stmt.run(args)
  }

  /**
   * 库内「有本地路径的有效影片」条数。
   * 【P0 修复】只统计有本地路径的影片。迁移导入的无路径记录无法播放，
   * 若计入会出现「启动页显示 1700 条、实际能播放仅 10 条」的失真展示。
   *
   * 【为什么单独拆出来】这条口径此前被写了两遍：本文件的 updateCount() 与
   * `database.ipc.ts` 的 db:list 各自内联了一次同样的 SQL。同一条业务规则两份
   * 定义，任何一次只改一处都会让「启动页数量」与「写入库里的数量」对不上。
   * 现在两处都走这里。
   */
  countValid(dbId: number, dataType = 0): number {
    const row = this.db.prepare(
      `SELECT COUNT(*) AS c FROM metadata WHERE DBId=? AND DataType=? AND ${HAS_PATH_SQL('')}`,
    ).get(dbId, dataType) as { c: number }
    return Number(row?.c ?? 0)
  }

  /** 刷新库内数量并持久化（写入 Count + UpdateDate） */
  updateCount(dbId: number, dataType = 0): number {
    const cnt = this.countValid(dbId, dataType)
    this.db.prepare(`UPDATE app_databases SET Count=?, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DBId=?`).run(cnt, dbId)
    return cnt
  }

  /** 切换 Hide 状态 */
  toggleHide(dbId: number, hide: number): void {
    this.db.prepare(`UPDATE app_databases SET Hide=?, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DBId=?`).run(hide, dbId)
  }

  delete(dbId: number): void {
    const tx = this.db.transaction(() => {
      // 先删关联
      const dataIds = this.db.prepare(`SELECT DataID FROM metadata WHERE DBId=?`).pluck().all(dbId) as number[]
      if (dataIds.length) {
        // 级联删 metadata_to_* 和子类型
        const placeholders = dataIds.map(() => '?').join(',')
        this.db.prepare(`DELETE FROM metadata_to_actor WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM metadata_to_label WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM metadata_to_tagstamp WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM metadata_to_translation WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM metadata_video WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM metadata_picture WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM metadata_comic WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM metadata_game WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM common_magnets WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM common_picture_exist WHERE DataID IN (${placeholders})`).run(...dataIds)
        this.db.prepare(`DELETE FROM metadata WHERE DataID IN (${placeholders})`).run(...dataIds)
      }
      this.db.prepare(`DELETE FROM app_databases WHERE DBId=?`).run(dbId)
    })
    tx()
  }
}
