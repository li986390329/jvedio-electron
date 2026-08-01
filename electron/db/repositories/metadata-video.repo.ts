// metadata-video.repo：metadata_video 子表操作，来源：Mapper/Common/VideoMapper.cs
import type Database from 'better-sqlite3'
import type { MetadataVideo } from '../../../src/types/video'

const FIELDS = `MVID,DataID,VID,VideoType,Series,Director,Studio,Publisher,Plot,Outline,Duration,SubSection,ImageUrls,WebType,WebUrl,ExtraInfo`

export class MetadataVideoRepo {
  constructor(private db: Database.Database) {}

  getByDataID(dataId: number): MetadataVideo | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM metadata_video WHERE DataID=?`).get(dataId) as MetadataVideo | undefined
  }

  /** 按 VID 查找（含跨库） */
  getByVID(vid: string): (MetadataVideo & { DataID: number; DBId?: number }) | undefined {
    const row = this.db.prepare(`
      SELECT v.*, m.DBId FROM metadata_video v
      INNER JOIN metadata m ON m.DataID=v.DataID
      WHERE v.VID=? LIMIT 1
    `).get(vid)
    return row as any
  }

  listByVIDs(vids: string[]): (MetadataVideo & { DBId: number })[] {
    if (!vids.length) return []
    const ph = vids.map(() => '?').join(',')
    return this.db.prepare(`
      SELECT v.*, m.DBId FROM metadata_video v
      INNER JOIN metadata m ON m.DataID=v.DataID
      WHERE v.VID IN (${ph})
    `).all(...vids) as any[]
  }

  upsert(dataId: number, fields: Partial<MetadataVideo>): void {
    const exist = this.db.prepare(`SELECT 1 FROM metadata_video WHERE DataID=?`).get(dataId)
    if (exist) {
      const sets: string[] = []
      const args: Record<string, any> = { _id: dataId }
      for (const k of Object.keys(fields)) {
        if (k === 'MVID' || k === 'DataID') continue
        sets.push(`${k}=@${k}`)
        args[k] = (fields as any)[k]
      }
      if (sets.length) this.db.prepare(`UPDATE metadata_video SET ${sets.join(',')} WHERE DataID=@_id`).run(args)
    } else {
      this.db.prepare(`
        INSERT INTO metadata_video (DataID,VID,VideoType,Series,Director,Studio,Publisher,Plot,Outline,Duration,SubSection,ImageUrls,WebType,WebUrl,ExtraInfo)
        VALUES (@DataID,@VID,@VideoType,@Series,@Director,@Studio,@Publisher,@Plot,@Outline,@Duration,@SubSection,@ImageUrls,@WebType,@WebUrl,@ExtraInfo)
      `).run({
        DataID: dataId, VID: fields.VID ?? '', VideoType: fields.VideoType ?? 0,
        Series: fields.Series ?? '', Director: fields.Director ?? '', Studio: fields.Studio ?? '',
        Publisher: fields.Publisher ?? '', Plot: fields.Plot ?? '', Outline: fields.Outline ?? '',
        Duration: fields.Duration ?? 0, SubSection: fields.SubSection ?? '', ImageUrls: fields.ImageUrls ?? '',
        WebType: fields.WebType ?? '', WebUrl: fields.WebUrl ?? '', ExtraInfo: fields.ExtraInfo ?? '',
      })
    }
  }

  updateByDataID(dataId: number, fields: Partial<MetadataVideo>): void {
    this.upsert(dataId, fields)
  }

  deleteByDataIDs(dataIds: number[]): void {
    if (!dataIds.length) return
    const ph = dataIds.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM metadata_video WHERE DataID IN (${ph})`).run(...dataIds)
  }
}
