// label.repo：metadata_to_label（标签关联，无 common_label 独立表——Label 直接存字符串）
// 注意：旧版没有 common_label 表！LabelName 直接存 metadata_to_label.LabelName，去重按字符串。
import type Database from 'better-sqlite3'
import { VALID_VIDEO_SQL } from '../video-scope'

export class LabelRepo {
  constructor(private db: Database.Database) {}

  /** 列出指定库下所有标签（去重）+ 各自 COUNT（只统计有本地路径的有效影片） */
  listByDB(dbId: number): { LabelName: string; Count: number }[] {
    return this.db.prepare(`
      SELECT l2m.LabelName, COUNT(*) AS Count FROM metadata_to_label l2m
      INNER JOIN metadata m ON m.DataID=l2m.DataID
      WHERE ${VALID_VIDEO_SQL('m')} AND m.DBId=? GROUP BY l2m.LabelName ORDER BY Count DESC, l2m.LabelName ASC
    `).all(dbId) as { LabelName: string; Count: number }[]
  }
  /** 列出全部标签（跨库，只统计有本地路径的有效影片） */
  listAll(): { LabelName: string; Count: number }[] {
    return this.db.prepare(`
      SELECT l2m.LabelName, COUNT(*) AS Count FROM metadata_to_label l2m
      INNER JOIN metadata m ON m.DataID=l2m.DataID
      WHERE ${VALID_VIDEO_SQL('m')}
      GROUP BY l2m.LabelName ORDER BY Count DESC, l2m.LabelName ASC
    `).all() as { LabelName: string; Count: number }[]
  }
  /** 视频的标签列表 */
  listByDataID(dataId: number): string[] {
    return this.db.prepare(`SELECT LabelName FROM metadata_to_label WHERE DataID=? ORDER BY id ASC`)
      .pluck().all(dataId) as string[]
  }
  /** 某标签下所有 DataID（只含有本地路径的有效影片） */
  listDataIDsByLabel(labelName: string, dbId?: number): number[] {
    const sql = dbId
      ? `SELECT m.DataID FROM metadata m INNER JOIN metadata_to_label l2m ON l2m.DataID=m.DataID WHERE l2m.LabelName=? AND ${VALID_VIDEO_SQL('m')} AND m.DBId=? ORDER BY m.DataID DESC`
      : `SELECT l2m.DataID FROM metadata_to_label l2m INNER JOIN metadata m ON m.DataID=l2m.DataID WHERE l2m.LabelName=? AND ${VALID_VIDEO_SQL('m')} ORDER BY l2m.id DESC`
    const stmt = dbId ? this.db.prepare(sql).bind(labelName, dbId) : this.db.prepare(sql).bind(labelName)
    return (stmt.pluck() as any).all() as number[]
  }
  assign(dataId: number, labelName: string): void {
    const name = labelName.trim()
    if (!name) return
    this.db.prepare(`INSERT OR IGNORE INTO metadata_to_label (DataID,LabelName) VALUES (?,?)`).run(dataId, name)
  }
  remove(dataId: number, labelName: string): void {
    this.db.prepare(`DELETE FROM metadata_to_label WHERE DataID=? AND LabelName=?`).run(dataId, labelName)
  }
  /** 全量替换（先删后插事务） */
  replaceForData(dataId: number, labels: string[]): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM metadata_to_label WHERE DataID=?`).run(dataId)
      for (const name of labels) {
        const t = name.trim()
        if (t) this.db.prepare(`INSERT OR IGNORE INTO metadata_to_label (DataID,LabelName) VALUES (?,?)`).run(dataId, t)
      }
    })
    tx()
  }
  deleteByDataIDs(dataIds: number[]): void {
    if (!dataIds.length) return
    const ph = dataIds.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM metadata_to_label WHERE DataID IN (${ph})`).run(...dataIds)
  }
  /** 重命名所有出现的标签 */
  rename(oldName: string, newName: string): number {
    const info = this.db.prepare(`
      UPDATE OR IGNORE metadata_to_label SET LabelName=? WHERE LabelName=?
    `).run(newName.trim(), oldName.trim())
    return info.changes
  }
  /** 删除全局标签（所有视频中移除该标签） */
  deleteGlobal(labelName: string): void {
    this.db.prepare(`DELETE FROM metadata_to_label WHERE LabelName=?`).run(labelName.trim())
  }
}
