// game.repo：metadata_game（DataType=Game 子类型表）
import type Database from 'better-sqlite3'
import type { Game } from '../../../src/types/common'

const FIELDS = `GID,DataID,Branch,OriginalPainting,VoiceActors,Play,Music,Singers,Plot,Outline,ExtraName,Studio,Publisher,WebType,WebUrl,ExtraInfo`

export class GameRepo {
  constructor(private db: Database.Database) {}

  getById(gid: number): Game | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM metadata_game WHERE GID=?`).get(gid) as Game | undefined
  }
  selectByDataID(dataId: number): Game | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM metadata_game WHERE DataID=?`).get(dataId) as Game | undefined
  }
  upsert(dataId: number, fields: Partial<Game>): void {
    const exist = this.db.prepare(`SELECT 1 FROM metadata_game WHERE DataID=?`).get(dataId)
    if (exist) {
      const sets: string[] = []; const args: Record<string, any> = { _id: dataId }
      for (const k of Object.keys(fields)) {
        if (k === 'GID' || k === 'DataID') continue
        sets.push(`${k}=@${k}`); args[k] = (fields as any)[k]
      }
      if (sets.length) this.db.prepare(`UPDATE metadata_game SET ${sets.join(',')} WHERE DataID=@_id`).run(args)
    } else {
      this.db.prepare(`
        INSERT INTO metadata_game (DataID,Branch,OriginalPainting,VoiceActors,Play,Music,Singers,Plot,Outline,ExtraName,Studio,Publisher,WebType,WebUrl,ExtraInfo)
        VALUES (@DataID,@Branch,@OriginalPainting,@VoiceActors,@Play,@Music,@Singers,@Plot,@Outline,@ExtraName,@Studio,@Publisher,@WebType,@WebUrl,@ExtraInfo)
      `).run({
        DataID: dataId, Branch: fields.Branch ?? '', OriginalPainting: fields.OriginalPainting ?? '',
        VoiceActors: fields.VoiceActors ?? '', Play: fields.Play ?? '', Music: fields.Music ?? '', Singers: fields.Singers ?? '',
        Plot: fields.Plot ?? '', Outline: fields.Outline ?? '', ExtraName: fields.ExtraName ?? '',
        Studio: fields.Studio ?? '', Publisher: fields.Publisher ?? '', WebType: fields.WebType ?? '',
        WebUrl: fields.WebUrl ?? '', ExtraInfo: fields.ExtraInfo ?? '',
      })
    }
  }
  deleteByDataIDs(dataIds: number[]): void {
    if (!dataIds.length) return
    const ph = dataIds.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM metadata_game WHERE DataID IN (${ph})`).run(...dataIds)
  }
}
