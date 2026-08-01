// comic.repo：metadata_comic（DataType=Comics 子类型表）
import type Database from 'better-sqlite3'
import type { Comic } from '../../../src/types/common'

const FIELDS = `CID,DataID,Language,ComicType,Artist,Plot,Outline,PicCount,PicPaths,WebType,WebUrl,ExtraInfo`

export class ComicRepo {
  constructor(private db: Database.Database) {}

  getById(cid: number): Comic | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM metadata_comic WHERE CID=?`).get(cid) as Comic | undefined
  }
  selectByDataID(dataId: number): Comic | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM metadata_comic WHERE DataID=?`).get(dataId) as Comic | undefined
  }
  upsert(dataId: number, fields: Partial<Comic>): void {
    const exist = this.db.prepare(`SELECT 1 FROM metadata_comic WHERE DataID=?`).get(dataId)
    if (exist) {
      const sets: string[] = []; const args: Record<string, any> = { _id: dataId }
      for (const k of Object.keys(fields)) {
        if (k === 'CID' || k === 'DataID') continue
        sets.push(`${k}=@${k}`); args[k] = (fields as any)[k]
      }
      if (sets.length) this.db.prepare(`UPDATE metadata_comic SET ${sets.join(',')} WHERE DataID=@_id`).run(args)
    } else {
      this.db.prepare(`
        INSERT INTO metadata_comic (DataID,Language,ComicType,Artist,Plot,Outline,PicCount,PicPaths,WebType,WebUrl,ExtraInfo)
        VALUES (@DataID,@Language,@ComicType,@Artist,@Plot,@Outline,@PicCount,@PicPaths,@WebType,@WebUrl,@ExtraInfo)
      `).run({
        DataID: dataId, Language: fields.Language ?? '', ComicType: fields.ComicType ?? 0, Artist: fields.Artist ?? '',
        Plot: fields.Plot ?? '', Outline: fields.Outline ?? '', PicCount: fields.PicCount ?? 0,
        PicPaths: fields.PicPaths ?? '', WebType: fields.WebType ?? '', WebUrl: fields.WebUrl ?? '', ExtraInfo: fields.ExtraInfo ?? '',
      })
    }
  }
  deleteByDataIDs(dataIds: number[]): void {
    if (!dataIds.length) return
    const ph = dataIds.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM metadata_comic WHERE DataID IN (${ph})`).run(...dataIds)
  }
}
