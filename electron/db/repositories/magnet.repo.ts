// magnet.repo：common_magnets（磁力链接，仅复制到剪贴板，不调下载器）
import type Database from 'better-sqlite3'
import type { Magnet } from '../../../src/types/common'

const FIELDS = `MagnetID,MagnetLink,TorrentUrl,DataID,VID,Title,Size,Releasedate,Tag,DownloadNumber,ExtraInfo,CreateDate,UpdateDate`

export class MagnetRepo {
  constructor(private db: Database.Database) {}

  listByDataID(dataId: number): Magnet[] {
    return this.db.prepare(`SELECT ${FIELDS} FROM common_magnets WHERE DataID=? ORDER BY CreateDate DESC`).all(dataId) as Magnet[]
  }
  listByVID(vid: string | number): Magnet[] {
    return this.db.prepare(`SELECT ${FIELDS} FROM common_magnets WHERE VID=? ORDER BY CreateDate DESC`).all(vid) as Magnet[]
  }
  insert(m: Partial<Magnet>): number {
    const info = this.db.prepare(`
      INSERT OR IGNORE INTO common_magnets (MagnetLink,TorrentUrl,DataID,VID,Title,Size,Releasedate,Tag,DownloadNumber,ExtraInfo)
      VALUES (@MagnetLink,@TorrentUrl,@DataID,@VID,@Title,@Size,@Releasedate,@Tag,@DownloadNumber,@ExtraInfo)
    `).run({
      MagnetLink: m.MagnetLink ?? '', TorrentUrl: m.TorrentUrl ?? '', DataID: m.DataID ?? 0,
      VID: (m.VID as any) ?? 0, Title: m.Title ?? '', Size: m.Size ?? 0,
      Releasedate: m.Releasedate ?? '1900-01-01', Tag: m.Tag ?? '', DownloadNumber: m.DownloadNumber ?? 0, ExtraInfo: m.ExtraInfo ?? '',
    })
    return Number(info.lastInsertRowid)
  }
  update(id: number, fields: Partial<Magnet>): void {
    const sets: string[] = []; const args: Record<string, any> = { _id: id }
    for (const k of Object.keys(fields)) {
      if (k === 'MagnetID') continue
      sets.push(`${k}=@${k}`); args[k] = (fields as any)[k]
    }
    if (!sets.length) return
    this.db.prepare(`UPDATE common_magnets SET ${sets.join(',')}, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE MagnetID=@_id`).run(args)
  }
  delete(magnetId: number): void {
    this.db.prepare(`DELETE FROM common_magnets WHERE MagnetID=?`).run(magnetId)
  }
  deleteByDataIDs(dataIds: number[]): void {
    if (!dataIds.length) return
    const ph = dataIds.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM common_magnets WHERE DataID IN (${ph})`).run(...dataIds)
  }
  insertBatch(list: Partial<Magnet>[]): number {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO common_magnets (MagnetLink,TorrentUrl,DataID,VID,Title,Size,Releasedate,Tag,DownloadNumber,ExtraInfo)
      VALUES (@MagnetLink,@TorrentUrl,@DataID,@VID,@Title,@Size,@Releasedate,@Tag,@DownloadNumber,@ExtraInfo)
    `)
    const tx = this.db.transaction((arr: Partial<Magnet>[]) => {
      let n = 0
      for (const m of arr) {
        const info = stmt.run({
          MagnetLink: m.MagnetLink ?? '', TorrentUrl: m.TorrentUrl ?? '', DataID: m.DataID ?? 0,
          VID: (m.VID as any) ?? 0, Title: m.Title ?? '', Size: m.Size ?? 0,
          Releasedate: m.Releasedate ?? '1900-01-01', Tag: m.Tag ?? '', DownloadNumber: m.DownloadNumber ?? 0, ExtraInfo: m.ExtraInfo ?? '',
        })
        if (info.changes) n++
      }
      return n
    })
    return tx(list)
  }
}
