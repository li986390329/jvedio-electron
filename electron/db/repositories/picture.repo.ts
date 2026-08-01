// picture.repo：metadata_picture（DataType=Picture 子类型表）
import type Database from 'better-sqlite3'
import type { Picture } from '../../../src/types/common'

const FIELDS = `PID,DataID,Director,Studio,Publisher,Plot,Outline,PicCount,PicPaths,VideoPaths,ExtraInfo`

export class PictureRepo {
  constructor(private db: Database.Database) {}

  getById(pid: number): Picture | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM metadata_picture WHERE PID=?`).get(pid) as Picture | undefined
  }
  selectByDataID(dataId: number): Picture | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM metadata_picture WHERE DataID=?`).get(dataId) as Picture | undefined
  }
  upsert(dataId: number, fields: Partial<Picture>): void {
    const exist = this.db.prepare(`SELECT 1 FROM metadata_picture WHERE DataID=?`).get(dataId)
    if (exist) {
      const sets: string[] = []; const args: Record<string, any> = { _id: dataId }
      for (const k of Object.keys(fields)) {
        if (k === 'PID' || k === 'DataID') continue
        sets.push(`${k}=@${k}`); args[k] = (fields as any)[k]
      }
      if (sets.length) this.db.prepare(`UPDATE metadata_picture SET ${sets.join(',')} WHERE DataID=@_id`).run(args)
    } else {
      this.db.prepare(`
        INSERT INTO metadata_picture (DataID,Director,Studio,Publisher,Plot,Outline,PicCount,PicPaths,VideoPaths,ExtraInfo)
        VALUES (@DataID,@Director,@Studio,@Publisher,@Plot,@Outline,@PicCount,@PicPaths,@VideoPaths,@ExtraInfo)
      `).run({
        DataID: dataId, Director: fields.Director ?? '', Studio: fields.Studio ?? '', Publisher: fields.Publisher ?? '',
        Plot: fields.Plot ?? '', Outline: fields.Outline ?? '', PicCount: fields.PicCount ?? 0,
        PicPaths: fields.PicPaths ?? '', VideoPaths: fields.VideoPaths ?? '', ExtraInfo: fields.ExtraInfo ?? '',
      })
    }
  }
  deleteByDataIDs(dataIds: number[]): void {
    if (!dataIds.length) return
    const ph = dataIds.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM metadata_picture WHERE DataID IN (${ph})`).run(...dataIds)
  }
}
