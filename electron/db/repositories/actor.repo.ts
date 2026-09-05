// actor.repo：actor_info + metadata_to_actor，来源：Mapper/Common/ActorMapper.cs
import type Database from 'better-sqlite3'
import { VALID_VIDEO_SQL } from '../video-scope'
import type { ActorInfo } from '../../../src/types/actor'

const FIELDS = `ActorID,ActorName,Country,Nation,BirthPlace,Birthday,Age,BloodType,Height,Weight,Gender,Hobby,Cup,Chest,Waist,Hipline,WebType,WebUrl,Grade,ExtraInfo,CreateDate,UpdateDate,ImageUrl,ImagePath`

export class ActorRepo {
  constructor(private db: Database.Database) {}

  /** 列出全部演员（分页） */
  list(params?: { page?: number; pageSize?: number; keyword?: string; gender?: number }): { total: number; list: ActorInfo[] } {
    const where: string[] = []
    const args: Record<string, any> = {}
    if (params?.keyword) { where.push('ActorName LIKE @kw'); args.kw = `%${params.keyword}%` }
    if (params?.gender !== undefined) { where.push('Gender=@gender'); args.gender = params.gender }
    const ws = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS c FROM actor_info ${ws}`).get(args) as { c: number }
    const total = totalRow.c
    const page = params?.page ?? 1
    const pageSize = params?.pageSize ?? 50
    const list = this.db.prepare(`SELECT ${FIELDS} FROM actor_info ${ws} ORDER BY ActorName ASC LIMIT @lm OFFSET @of`).all({
      ...args, lm: pageSize, of: Math.max(0, (page - 1) * pageSize),
    }) as ActorInfo[]
    return { total, list }
  }

  getById(actorId: number): ActorInfo | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM actor_info WHERE ActorID=?`).get(actorId) as ActorInfo | undefined
  }

  /** 按姓名精确查找（唯一键近似） */
  getByName(name: string): ActorInfo | undefined {
    return this.db.prepare(`SELECT ${FIELDS} FROM actor_info WHERE ActorName=? COLLATE NOCASE LIMIT 1`).get(name) as ActorInfo | undefined
  }

  searchByName(keyword: string, limit = 20): ActorInfo[] {
    return this.db.prepare(`SELECT ${FIELDS} FROM actor_info WHERE ActorName LIKE ? ORDER BY ActorName ASC LIMIT ?`).all(`%${keyword}%`, limit) as ActorInfo[]
  }

  /** 取某视频的演员列表 */
  listByDataID(dataId: number): ActorInfo[] {
    return this.db.prepare(`
      SELECT ai.* FROM actor_info ai
      INNER JOIN metadata_to_actor m2a ON m2a.ActorID=ai.ActorID
      WHERE m2a.DataID=? ORDER BY m2a.ID ASC
    `).all(dataId) as ActorInfo[]
  }

  /** 取演员的所有视频 DataID（只含有本地路径的有效影片） */
  listDataIDsByActor(actorId: number, dbId?: number): number[] {
    const sql = `SELECT m.DataID FROM metadata m INNER JOIN metadata_to_actor m2a ON m2a.DataID=m.DataID WHERE m2a.ActorID=? AND ${VALID_VIDEO_SQL('m')}`
    + (dbId ? ' AND m.DBId=?' : '') + ' ORDER BY m.DataID DESC'
    const stmt = dbId ? this.db.prepare(sql).bind(actorId, dbId) : this.db.prepare(sql).bind(actorId)
    return (stmt.pluck() as any).all() as number[]
  }

  /** 创建或返回已存在 ID（去重：ActorName 大小写不敏感） */
  getOrCreate(name: string, init?: Partial<ActorInfo>): number {
    const exist = this.getByName(name)
    if (exist) return exist.ActorID
    const stmt = this.db.prepare(`
      INSERT INTO actor_info (ActorName,Country,Nation,BirthPlace,Birthday,Age,BloodType,Height,Weight,Gender,Hobby,Cup,Chest,Waist,Hipline,WebType,WebUrl,Grade,ExtraInfo,ImageUrl)
      VALUES (@ActorName,@Country,@Nation,@BirthPlace,@Birthday,@Age,@BloodType,@Height,@Weight,@Gender,@Hobby,@Cup,@Chest,@Waist,@Hipline,@WebType,@WebUrl,@Grade,@ExtraInfo,@ImageUrl)
    `)
    const info = stmt.run({
      ActorName: name,
      Country: init?.Country ?? '', Nation: init?.Nation ?? '', BirthPlace: init?.BirthPlace ?? '',
      Birthday: init?.Birthday ?? '', Age: init?.Age ?? 0, BloodType: init?.BloodType ?? '',
      Height: init?.Height ?? 0, Weight: init?.Weight ?? 0, Gender: init?.Gender ?? 0,
      Hobby: init?.Hobby ?? '', Cup: init?.Cup ?? 'Z', Chest: init?.Chest ?? 0, Waist: init?.Waist ?? 0,
      Hipline: init?.Hipline ?? 0, WebType: init?.WebType ?? '', WebUrl: init?.WebUrl ?? '',
      Grade: init?.Grade ?? 0, ExtraInfo: init?.ExtraInfo ?? '', ImageUrl: init?.ImageUrl ?? '',
    })
    return Number(info.lastInsertRowid)
  }

  update(actorId: number, fields: Partial<ActorInfo>): void {
    const sets: string[] = []
    const args: Record<string, any> = { _id: actorId }
    for (const k of Object.keys(fields)) {
      if (k === 'ActorID') continue
      sets.push(`${k}=@${k}`)
      args[k] = (fields as any)[k]
    }
    if (!sets.length) return
    this.db.prepare(`UPDATE actor_info SET ${sets.join(',')}, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE ActorID=@_id`).run(args)
  }

  /** 关联演员到视频（UNIQUE 冲突静默） */
  linkActor(actorId: number, dataId: number): void {
    this.db.prepare(`INSERT OR IGNORE INTO metadata_to_actor (ActorID,DataID) VALUES (?,?)`).run(actorId, dataId)
  }

  unlinkActor(actorId: number, dataId: number): void {
    this.db.prepare(`DELETE FROM metadata_to_actor WHERE ActorID=? AND DataID=?`).run(actorId, dataId)
  }

  /** 全量替换视频的演员（先删后插事务） */
  replaceActorsForData(dataId: number, actorNames: string[]): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM metadata_to_actor WHERE DataID=?`).run(dataId)
      for (const name of actorNames) {
        if (!name || !name.trim()) continue
        const aid = this.getOrCreate(name.trim())
        this.linkActor(aid, dataId)
      }
    })
    tx()
  }

  deleteByIds(actorIds: number[]): void {
    if (!actorIds.length) return
    const ph = actorIds.map(() => '?').join(',')
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM metadata_to_actor WHERE ActorID IN (${ph})`).run(...actorIds)
      this.db.prepare(`DELETE FROM actor_info WHERE ActorID IN (${ph})`).run(...actorIds)
    })
    tx()
  }

  /** 统计每个演员的视频数量（给列表用，只统计有本地路径的有效影片） */
  countByActor(dbId?: number): Record<number, number> {
    const sql = dbId
      ? `SELECT m2a.ActorID, COUNT(*) AS c FROM metadata_to_actor m2a INNER JOIN metadata m ON m.DataID=m2a.DataID WHERE ${VALID_VIDEO_SQL('m')} AND m.DBId=? GROUP BY m2a.ActorID`
      : `SELECT m2a.ActorID, COUNT(*) AS c FROM metadata_to_actor m2a INNER JOIN metadata m ON m.DataID=m2a.DataID WHERE ${VALID_VIDEO_SQL('m')} GROUP BY m2a.ActorID`
    const rows: any[] = dbId ? this.db.prepare(sql).all(dbId) : this.db.prepare(sql).all()
    const map: Record<number, number> = {}
    for (const r of rows) map[r.ActorID] = r.c
    return map
  }
}
