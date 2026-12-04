// 磁盘归档 repo：影片清单只读查询 + 「移动 → 回写」事务 + 播放进度/历史迁移。
// SQL 放在 repository 是硬约束（scripts/check-raw-sql.cjs 棘轮），ipc/service 不得写 .prepare。
import type Database from 'better-sqlite3'
import { VALID_VIDEO_SQL, splitMultiValue } from '../video-scope'
import { EFFECTIVE_GRADE_SQL } from './metadata.repo'
import { MetadataRepo } from './metadata.repo'
import { DBConnection } from '../connection'

export interface ArchiveRow {
  DataID: number
  DBId: number
  Title: string | null
  Size: number | null
  Path: string
  VID: string | null
  SubSection: string | null
  ImageUrls: string | null
  Rating: number | null
  Grade: number | null
  EffectiveGrade: number | null
  ReleaseDate: string | null
  ReleaseYear: number | null
  Duration: number | null
  Director: string | null
  Studio: string | null
  Series: string | null
  /** 最近一次成功归档的本地时间；空串/空值 = 从未归档 */
  ArchiveDate: string | null
}

const FIELDS = `m.DataID,m.DBId,m.Title,m.Size,m.Path,m.Rating,m.Grade,m.ReleaseDate,m.ReleaseYear,
  v.VID,v.SubSection,v.ImageUrls,v.Duration,v.Director,v.Studio,v.Series,m.ArchiveDate,
  ${EFFECTIVE_GRADE_SQL} AS EffectiveGrade`

export class ArchiveRepo {
  constructor(private db: Database.Database) {}

  /** 归档标记时间：与库内其它日期同口径用 SQLite 本地时钟（不用 JS Date，避免时区漂移） */
  private nowLocal(): string {
    return String((this.db.prepare("SELECT STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') AS t").get() as { t: string }).t)
  }

  /** 当前库全部可归档影片（有效视频作用域；番号缺失的也能列出，归档时按原名） */
  listForArchive(dbId: number, limit: number): ArchiveRow[] {
    return this.db.prepare(`
      SELECT ${FIELDS}
      FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID = m.DataID
      WHERE m.DBId = @dbId AND ${VALID_VIDEO_SQL('m')}
      ORDER BY m.Path ASC, m.DataID ASC
      LIMIT @limit
    `).all({ dbId, limit }) as ArchiveRow[]
  }

  /** 执行前按 DataID 重新读取权威路径（不信任渲染层提交的路径） */
  listByIds(dbId: number, dataIds: number[]): ArchiveRow[] {
    if (!dataIds.length) return []
    const marks = dataIds.map((_, i) => `@id${i}`).join(',')
    const args: Record<string, number> = { dbId }
    dataIds.forEach((id, i) => { args[`id${i}`] = id })
    return this.db.prepare(`
      SELECT ${FIELDS}
      FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID = m.DataID
      WHERE m.DBId = @dbId AND ${VALID_VIDEO_SQL('m')} AND m.DataID IN (${marks})
    `).all(args) as ArchiveRow[]
  }

  /**
   * 归档回写：Path/SubSection/ImageUrls 一次事务（复用 MetadataRepo.update 的
   * metadata/metadata_video 分表 + UpdateDate 触碰），PathExist 置 1（文件刚搬过去，必然存在）。
   * ArchiveDate 写入本地时间作为「已归档」标记：列表据此显示标签、区分已归档。
   */
  applyMove(dataId: number, patch: { Path: string; SubSection: string; ImageUrls?: string; ArchiveDate?: string }): void {
    const fields: Record<string, any> = {
      Path: patch.Path,
      PathExist: 1,
      SubSection: patch.SubSection,
      ArchiveDate: patch.ArchiveDate ?? this.nowLocal(),
    }
    if (patch.ImageUrls != null) fields.ImageUrls = patch.ImageUrls
    new MetadataRepo(this.db).update(dataId, fields)
  }

  /**
   * 归档结构模板变量（批量）：actor/genre = 主女优与首个类型（模板 {Actor}/{Genre} 用）；
   * actors/genres = 全部值（左侧实体目录分组用，多值影片可出现在多个组）。
   * 【用真实 schema】actor/actor_relation/genre_relation 是本库不存在的表
   * （nfo.ipc 修过一次的同款历史坑）—— 真源是 metadata_to_actor + actor_info
   * 与 metadata.Genre（splitMultiValue 同源分隔符）。
   */
  listClassifyVars(dataIds: number[]): Map<number, { actor: string; genre: string; actors: string[]; genres: string[] }> {
    const out = new Map<number, { actor: string; genre: string; actors: string[]; genres: string[] }>()
    if (!dataIds.length) return out
    const marks = dataIds.map((_, i) => `@id${i}`).join(',')
    const args: Record<string, number> = {}
    dataIds.forEach((id, i) => { args[`id${i}`] = id })
    const actors = this.db.prepare(`
      SELECT ma.DataID AS DataID, ai.ActorName AS Name
      FROM metadata_to_actor ma JOIN actor_info ai ON ai.ActorID = ma.ActorID
      WHERE ma.DataID IN (${marks}) AND ai.ActorName IS NOT NULL AND ai.ActorName <> ''
      ORDER BY ma.DataID ASC, ma.ID ASC
    `).all(args) as Array<{ DataID: number; Name: string }>
    for (const r of actors) {
      if (!out.has(r.DataID)) out.set(r.DataID, { actor: '', genre: '', actors: [], genres: [] })
      const cur = out.get(r.DataID)!
      const name = String(r.Name || '').trim()
      if (name && !cur.actors.includes(name)) cur.actors.push(name)
      if (!cur.actor) cur.actor = name
    }
    const genres = this.db.prepare(`
      SELECT DataID, Genre FROM metadata
      WHERE DataID IN (${marks}) AND Genre IS NOT NULL AND Genre <> ''
    `).all(args) as Array<{ DataID: number; Genre: string }>
    for (const r of genres) {
      // 左侧实体目录按「全部类型」分组：只取首个会让 223 种类型只剩 39 种，
      // 184 种类型永远无法在归档面板里被选中（真实库 1473/1476 部是多类型片）。
      // 归档模板 {Genre} 仍用首位（一部影片只能落一个物理目录）。
      const all = splitMultiValue(r.Genre)
      if (!all.length) continue
      if (!out.has(r.DataID)) out.set(r.DataID, { actor: '', genre: '', actors: [], genres: [] })
      const cur = out.get(r.DataID)!
      for (const g of all) if (!cur.genres.includes(g)) cur.genres.push(g)
      if (!cur.genre) cur.genre = all[0]
    }
    return out
  }
}

/**
 * 播放进度/历史迁移（app_configs.sqlite，Path 为主键/字段）。
 * 现网 rename/moveFiles 都不做这一步 → 归档/改名后进度历史断链；归档统一补齐。
 * configs 与 datas 是两个库无法共事务：在 datas 回写成功后调用，失败仅记日志不回滚。
 * @returns 实际迁移的行数（progress + history）
 */
export function migratePlaybackPaths(
  oldPath: string, newPath: string, dataId: number, dbId: number,
): { progress: number; history: number } {
  const cfg = DBConnection.getConfigDB()
  let progress = 0
  let history = 0
  const tx = cfg.transaction(() => {
    // 进度：Path 是主键。若新路径已有记录（重扫后产生）→ 保留新记录、删旧行；
    // 否则原地改 Path（先删后改会把进度整行弄丢 —— check:archive 已锁此坑）
    const conflict = cfg.prepare('SELECT Path FROM common_playback_progress WHERE Path = ?').get(newPath)
    if (conflict) {
      const del = cfg.prepare('DELETE FROM common_playback_progress WHERE Path = ?').run(oldPath)
      progress = del.changes
    } else {
      const upd = cfg.prepare(`
        UPDATE common_playback_progress
        SET Path = @newPath, DataID = @dataId, DBId = @dbId,
            UpdateDate = STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')
        WHERE Path = @oldPath
      `).run({ oldPath, newPath, dataId, dbId })
      progress = upd.changes
    }
    // 历史：追加型流水，历史行只改 Path 让「最近播放」仍能定位到新位置
    const hist = cfg.prepare('UPDATE common_playback_history SET Path = @newPath, DataID = @dataId, DBId = @dbId WHERE Path = @oldPath').run({ oldPath, newPath, dataId, dbId })
    history = hist.changes
  })
  tx()
  return { progress, history }
}
