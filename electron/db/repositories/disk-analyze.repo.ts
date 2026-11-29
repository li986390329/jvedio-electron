// 磁盘分析专用只读查询：与视频列表共用「有效影片」作用域和评分口径。
// SQL 放在 repository 是硬约束（scripts/check-raw-sql.cjs 棘轮），ipc/service 不得写 .prepare。
import type Database from 'better-sqlite3'
import { VALID_VIDEO_SQL } from '../video-scope'
import { EFFECTIVE_GRADE_SQL } from './metadata.repo'
import { AppDatabasesRepo } from './app-databases.repo'

export interface DiskAnalyzeRow {
  DataID: number
  DBId: number
  Title: string | null
  Size: number | null
  Path: string
  Rating: number | null
  Grade: number | null
  EffectiveGrade: number | null
  FavoriteCount: number | null
  ReleaseDate: string | null
  VID: string | null
  SubSection: string | null
  ImageUrls: string | null
  Duration: number | null
}

const FIELDS = `m.DataID,m.DBId,m.Title,m.Size,m.Path,m.Rating,m.Grade,m.FavoriteCount,m.ReleaseDate,
  v.VID,v.SubSection,v.ImageUrls,v.Duration,
  ${EFFECTIVE_GRADE_SQL} AS EffectiveGrade`

export class DiskAnalyzeRepo {
  constructor(private db: Database.Database) {}

  /** 当前库全部有本地路径的影片；按快照体积降序，limit 只作兜底防超大库 IPC 爆掉 */
  listForAnalysis(dbId: number, limit: number): DiskAnalyzeRow[] {
    return this.db.prepare(`
      SELECT ${FIELDS}
      FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID = m.DataID
      WHERE m.DBId = @dbId AND ${VALID_VIDEO_SQL('m')}
      ORDER BY COALESCE(m.Size, 0) DESC, m.DataID ASC
      LIMIT @limit
    `).all({ dbId, limit }) as DiskAnalyzeRow[]
  }

  /** 删除前按 DataID 重新读取权威路径，不信任渲染层提交的路径/大小 */
  listByIds(dbId: number, dataIds: number[]): DiskAnalyzeRow[] {
    if (!dataIds.length) return []
    const marks = dataIds.map((_, i) => `@id${i}`).join(',')
    const args: Record<string, number> = { dbId }
    dataIds.forEach((id, i) => { args[`id${i}`] = id })
    return this.db.prepare(`
      SELECT ${FIELDS}
      FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID = m.DataID
      WHERE m.DBId = @dbId AND ${VALID_VIDEO_SQL('m')} AND m.DataID IN (${marks})
    `).all(args) as DiskAnalyzeRow[]
  }

  /**
   * 文件删除成功后清空本地路径（刮削信息/Hash 全部保留，库内记录不删除）。
   * 与 videoOps:deleteFile 的语义一致；这里批量执行，避免选中 50 部就打 50 次 IPC。
   */
  clearLocalPaths(dbId: number, dataIds: number[]): number {
    if (!dataIds.length) return 0
    const marks = dataIds.map((_, i) => `@id${i}`).join(',')
    const args: Record<string, number> = { dbId }
    dataIds.forEach((id, i) => { args[`id${i}`] = id })
    const changes = this.db.prepare(`
      UPDATE metadata SET Path='', PathExist=0,
        UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')
      WHERE DBId=@dbId AND DataID IN (${marks})
    `).run(args).changes
    if (changes > 0) new AppDatabasesRepo(this.db).updateCount(dbId)
    return Number(changes)
  }
}
