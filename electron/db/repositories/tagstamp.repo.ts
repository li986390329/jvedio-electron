// tagstamp.repo：common_tagstamp 标签戳（HD/Translated/新加入 等彩色徽章）+ metadata_to_tagstamp 关联
import type Database from 'better-sqlite3'
import { VALID_VIDEO_SQL } from '../video-scope'
import type { TagStamp } from '../../../src/types/common'

const FIELDS = `TagID,Foreground,Background,TagName,ExtraInfo,CreateDate,UpdateDate`

export class TagstampRepo {
  constructor(private db: Database.Database) {}

  /** 所有标签戳（附带 COUNT 关联数量，只统计有本地路径的有效影片） */
  getAllTagStamp(dbId?: number): (TagStamp & { Count: number })[] {
    const sql = dbId
      ? `SELECT t.*, (SELECT COUNT(*) FROM metadata_to_tagstamp m2t
          INNER JOIN metadata m ON m.DataID=m2t.DataID
          WHERE m2t.TagID=t.TagID AND ${VALID_VIDEO_SQL('m')} AND m.DBId=?) AS Count
         FROM common_tagstamp t ORDER BY t.TagID ASC`
      : `SELECT t.*, (SELECT COUNT(*) FROM metadata_to_tagstamp m2t
          INNER JOIN metadata m ON m.DataID=m2t.DataID
          WHERE m2t.TagID=t.TagID AND ${VALID_VIDEO_SQL('m')}) AS Count
         FROM common_tagstamp t ORDER BY t.TagID ASC`
    return (dbId ? this.db.prepare(sql).all(dbId) : this.db.prepare(sql).all()) as any[]
  }
  list(): TagStamp[] {
    return this.db.prepare(`SELECT ${FIELDS} FROM common_tagstamp ORDER BY TagID ASC`).all() as TagStamp[]
  }
  getById(tagId: number): TagStamp | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM common_tagstamp WHERE TagID=?`).get(tagId) as TagStamp | undefined
  }
  create(t: Partial<TagStamp>): number {
    const info = this.db.prepare(`
      INSERT INTO common_tagstamp (Foreground,Background,TagName,ExtraInfo)
      VALUES (@Foreground,@Background,@TagName,@ExtraInfo)
    `).run({
      Foreground: t.Foreground ?? '255,255,255,255', Background: t.Background ?? '154,88,183,255',
      TagName: t.TagName ?? '', ExtraInfo: t.ExtraInfo ?? '',
    })
    return Number(info.lastInsertRowid)
  }
  update(tagId: number, fields: Partial<TagStamp>): void {
    const sets: string[] = []; const args: Record<string, any> = { _id: tagId }
    for (const k of Object.keys(fields)) {
      if (k === 'TagID') continue
      sets.push(`${k}=@${k}`); args[k] = (fields as any)[k]
    }
    if (!sets.length) return
    this.db.prepare(`UPDATE common_tagstamp SET ${sets.join(',')}, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE TagID=@_id`).run(args)
  }
  delete(tagId: number): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM metadata_to_tagstamp WHERE TagID=?`).run(tagId)
      this.db.prepare(`DELETE FROM common_tagstamp WHERE TagID=?`).run(tagId)
    })
    tx()
  }
  /** 关联标签到视频 */
  assignTag(dataId: number, tagId: number): void {
    this.db.prepare(`INSERT OR IGNORE INTO metadata_to_tagstamp (DataID,TagID) VALUES (?,?)`).run(dataId, tagId)
  }
  removeTag(dataId: number, tagId: number): void {
    this.db.prepare(`DELETE FROM metadata_to_tagstamp WHERE DataID=? AND TagID=?`).run(dataId, tagId)
  }
  /** 取视频的所有 TagID */
  listByDataID(dataId: number): TagStamp[] {
    return this.db.prepare(`
      SELECT t.* FROM common_tagstamp t INNER JOIN metadata_to_tagstamp m2t ON m2t.TagID=t.TagID
      WHERE m2t.DataID=? ORDER BY t.TagID ASC
    `).all(dataId) as TagStamp[]
  }
}
