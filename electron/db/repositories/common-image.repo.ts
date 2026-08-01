// common-image.repo：common_images（图片索引，PathType+Path 唯一）
import type Database from 'better-sqlite3'
import type { CommonImage } from '../../../src/types/common'

const FIELDS = `ImageID,Name,Path,PathType,Ext,Size,Height,Width,Url,ExtraInfo,Source,CreateDate,UpdateDate`

export class CommonImageRepo {
  constructor(private db: Database.Database) {}

  getById(imageId: number): CommonImage | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM common_images WHERE ImageID=?`).get(imageId) as CommonImage | undefined
  }
  /** 按存储路径查（UNIQUE PathType+Path） */
  getByPath(pathType: number, path: string): CommonImage | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM common_images WHERE PathType=? AND Path=?`).get(pathType, path) as CommonImage | undefined
  }
  listBySource(source: string): CommonImage[] {
    return this.db.prepare(`SELECT ${FIELDS} FROM common_images WHERE Source=? ORDER BY ImageID DESC`).all(source) as CommonImage[]
  }
  upsert(img: Partial<CommonImage>): number {
    const exist = img.PathType !== undefined && img.Path ? this.getByPath(img.PathType, img.Path) : undefined
    if (exist) {
      this.update(exist.ImageID, img)
      return exist.ImageID
    }
    const info = this.db.prepare(`
      INSERT INTO common_images (Name,Path,PathType,Ext,Size,Height,Width,Url,ExtraInfo,Source)
      VALUES (@Name,@Path,@PathType,@Ext,@Size,@Height,@Width,@Url,@ExtraInfo,@Source)
    `).run({
      Name: img.Name ?? '', Path: img.Path ?? '', PathType: img.PathType ?? 0, Ext: img.Ext ?? '',
      Size: img.Size ?? 0, Height: img.Height ?? 0, Width: img.Width ?? 0, Url: img.Url ?? '',
      ExtraInfo: img.ExtraInfo ?? '', Source: img.Source ?? '',
    })
    return Number(info.lastInsertRowid)
  }
  update(imageId: number, fields: Partial<CommonImage>): void {
    const sets: string[] = []; const args: Record<string, any> = { _id: imageId }
    for (const k of Object.keys(fields)) {
      if (k === 'ImageID') continue
      sets.push(`${k}=@${k}`); args[k] = (fields as any)[k]
    }
    if (!sets.length) return
    this.db.prepare(`UPDATE common_images SET ${sets.join(',')}, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE ImageID=@_id`).run(args)
  }
  delete(imageId: number): void {
    this.db.prepare(`DELETE FROM common_images WHERE ImageID=?`).run(imageId)
  }
  /** 批量插入（事务） */
  insertBatch(imgs: Partial<CommonImage>[]): number {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO common_images (Name,Path,PathType,Ext,Size,Height,Width,Url,ExtraInfo,Source)
      VALUES (@Name,@Path,@PathType,@Ext,@Size,@Height,@Width,@Url,@ExtraInfo,@Source)
    `)
    const tx = this.db.transaction((list: Partial<CommonImage>[]) => {
      let n = 0
      for (const img of list) {
        const info = stmt.run({
          Name: img.Name ?? '', Path: img.Path ?? '', PathType: img.PathType ?? 0, Ext: img.Ext ?? '',
          Size: img.Size ?? 0, Height: img.Height ?? 0, Width: img.Width ?? 0, Url: img.Url ?? '',
          ExtraInfo: img.ExtraInfo ?? '', Source: img.Source ?? '',
        })
        if (info.changes) n++
      }
      return n
    })
    return tx(imgs)
  }
}
