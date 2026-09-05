// stats.ipc.ts：侧栏导航计数 + 演员列表（带作品数）
//
// 背景：SideBar.vue 原先用 base*1.2 / max(3, base*0.4) 之类的**估算公式**算各分类数量，
//       于是"演员列表"显示 7（实际 1）、"我的标签"显示 5（实际 0）这类凭空数字。
//       这里改为从数据库真实聚合。
import type { IpcMain } from 'electron'
import { DBConnection } from '../db/connection'
import { VALID_VIDEO_SQL } from '../db/video-scope'
import { logService } from '../services/log-service'
import { imagePathService } from '../services/image-path-service'

export interface SideStats {
  AllVideoCount: number
  FavoriteVideoCount: number
  RecentWatchCount: number
  AllActorCount: number
  AllLabelCount: number
  AllGenreCount: number
  AllSeriesCount: number
  AllStudioCount: number
  AllDirectorCount: number
}

const EMPTY: SideStats = {
  AllVideoCount: 0, FavoriteVideoCount: 0, RecentWatchCount: 0,
  AllActorCount: 0, AllLabelCount: 0, AllGenreCount: 0,
  AllSeriesCount: 0, AllStudioCount: 0, AllDirectorCount: 0,
}

// 【P0 修复】侧栏计数必须只统计「有本地路径、能播放」的影片，
// 否则迁移导入的无路径脏数据会把计数撑到 1700 而实际可播放仅 10 条。
const VIDEO_SCOPE = VALID_VIDEO_SQL('m')

/** 标量聚合（COUNT / COUNT DISTINCT），返回 0 表示无数据或出错 */
function scalar(db: any, sql: string, dbId: number): number {
  try {
    const row = db.prepare(sql).get(dbId) as { c: number } | undefined
    return Number(row?.c ?? 0)
  } catch (e: any) {
    logService.warn('StatsIPC', `统计失败：${e?.message || e}\nSQL: ${sql}`)
    return 0
  }
}

/**
 * 分隔符连接字段的去重计数（Genre 存的是 '动作 爱情 剧情' 这类用空格连接的串）
 * SQL 拆串麻烦且不可靠，取回后在这里拆分去重。
 */
function distinctFromJoined(db: any, column: string, dbId: number): number {
  try {
    const rows = db.prepare(
      `SELECT m.${column} AS v FROM metadata m
       WHERE m.DBId=? AND m.DataType=0 AND m.${column} IS NOT NULL AND m.${column}<>''`
    ).all(dbId) as { v: string }[]
    const set = new Set<string>()
    for (const r of rows) {
      String(r.v).split(/[,，、;；\/\s]+/).map(s => s.trim()).filter(Boolean).forEach(s => set.add(s))
    }
    return set.size
  } catch (e: any) {
    logService.warn('StatsIPC', `去重统计失败(${column})：${e?.message || e}`)
    return 0
  }
}

/** metadata_video 上的单值字段去重计数（分类维度，不过滤本地路径） */
function distinctFromVideo(db: any, column: string, dbId: number): number {
  return scalar(db,
    `SELECT COUNT(DISTINCT v.${column}) AS c FROM metadata_video v
     INNER JOIN metadata m ON m.DataID=v.DataID
     WHERE m.DBId=? AND m.DataType=0 AND v.${column} IS NOT NULL AND v.${column}<>''`,
    dbId)
}

export function registerStatsIpc(ipcMain: IpcMain): void {
  /** 侧栏各导航项的真实计数 */
  ipcMain.handle('stats:side', async (_e, params?: { dbId?: number }): Promise<{ ok: boolean; data: SideStats; error?: string }> => {
    const dbId = Number(params?.dbId) || 0
    if (!dbId) return { ok: true, data: { ...EMPTY } }
    try {
      const db = DBConnection.getDatasDB()
      // 收藏判定对齐 VideoUtils.toViewModel：FavoriteCount>0 > Grade>=4
      // （metadata 表没有 IsFavorite 列，那是 ViewModel 合成的字段）
      const stats: SideStats = {
        AllVideoCount: scalar(db,
          `SELECT COUNT(*) AS c FROM metadata m WHERE m.DBId=? AND ${VIDEO_SCOPE}`, dbId),
        FavoriteVideoCount: scalar(db,
          `SELECT COUNT(*) AS c FROM metadata m WHERE m.DBId=? AND ${VIDEO_SCOPE}
             AND (m.FavoriteCount>0 OR m.Grade>=4)`, dbId),
        RecentWatchCount: scalar(db,
          `SELECT COUNT(*) AS c FROM metadata m WHERE m.DBId=? AND ${VIDEO_SCOPE}
             AND m.ViewDate IS NOT NULL AND m.ViewDate<>''`, dbId),
        // 【分类计数不过滤本地路径】演员/标签等分类是"结构维度"，只要库内存在即应计入，
        // 否则迁移导入的无路径影片会让"演员列表=1"而实际已同步 5 位演员，造成计数失真。
        // 仅"影片"类计数（AllVideoCount 等）保持路径过滤，代表"可播放"。
        AllActorCount: scalar(db,
          `SELECT COUNT(DISTINCT m2a.ActorID) AS c FROM metadata_to_actor m2a
             INNER JOIN metadata m ON m.DataID=m2a.DataID
             WHERE m.DBId=? AND m.DataType=0`, dbId),
        AllLabelCount: scalar(db,
          `SELECT COUNT(DISTINCT ml.LabelName) AS c FROM metadata_to_label ml
             INNER JOIN metadata m ON m.DataID=ml.DataID
             WHERE m.DBId=? AND m.DataType=0`, dbId),
        AllGenreCount: distinctFromJoined(db, 'Genre', dbId),
        AllSeriesCount: distinctFromVideo(db, 'Series', dbId),
        AllStudioCount: distinctFromVideo(db, 'Studio', dbId),
        AllDirectorCount: distinctFromVideo(db, 'Director', dbId),
      }
      return { ok: true, data: stats }
    } catch (e: any) {
      logService.error('StatsIPC', `[stats:side] 异常：${e?.message || e}`)
      return { ok: false, data: { ...EMPTY }, error: e?.message || String(e) }
    }
  })

  /**
   * 演员列表（带每位演员的作品数）
   * 修复：渲染层原先调 window.api.actor.list，但 preload 从未暴露 api.actor，
   *       所以演员页永远回退到 20 条写死的假数据。
   */
  ipcMain.handle('actor:list', async (_e, params?: {
    dbId?: number; keyword?: string; page?: number; pageSize?: number
  }): Promise<{ ok: boolean; data?: { total: number; list: any[] }; error?: string }> => {
    try {
      const dbId = Number(params?.dbId) || 0
      const page = Math.max(1, Number(params?.page) || 1)
      const pageSize = Math.max(1, Math.min(500, Number(params?.pageSize) || 200))
      const kw = (params?.keyword || '').trim()
      const db = DBConnection.getDatasDB()

      // 作品数按当前库统计（同库的 metadata 关联数）；
      // 与侧栏"演员列表"计数保持一致：只要求 DataType=0，不过滤本地路径，
      // 否则迁移导入的无路径影片会让演员的"作品数"与侧栏计数严重失真。
      const countSql = `
        SELECT m2a.ActorID, COUNT(*) AS c
        FROM metadata_to_actor m2a
        INNER JOIN metadata m ON m.DataID=m2a.DataID
        WHERE m.DataType=0 ${dbId ? 'AND m.DBId=?' : ''}
        GROUP BY m2a.ActorID`
      const countRows = dbId
        ? db.prepare(countSql).all(dbId) as { ActorID: number; c: number }[]
        : db.prepare(countSql).all() as { ActorID: number; c: number }[]
      const countMap = new Map<number, number>()
      for (const r of countRows) countMap.set(Number(r.ActorID), Number(r.c))

      // 只列出「当前库中有关联影片（DataType=0）」的演员（不过滤本地路径，
      // 与侧栏"演员列表"计数口径一致，避免已同步的演员在页面/计数为 0）。
      const where: string[] = ['m.DataType=0']
      const args: any[] = []
      if (dbId) { where.push('m.DBId=?'); args.push(dbId) }
      if (kw) { where.push('ai.ActorName LIKE ?'); args.push(`%${kw}%`) }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

      const totalRow = db.prepare(`
        SELECT COUNT(DISTINCT ai.ActorID) AS c
        FROM actor_info ai
        INNER JOIN metadata_to_actor m2a ON m2a.ActorID=ai.ActorID
        INNER JOIN metadata m ON m.DataID=m2a.DataID
        ${whereSql}
      `).get(...args) as { c: number }

      const rows = db.prepare(`
        SELECT DISTINCT ai.ActorID, ai.ActorName, ai.Country, ai.Nation, ai.Birthday,
               ai.Age, ai.Height, ai.Weight, ai.Cup, ai.Chest, ai.Waist, ai.Hipline,
               ai.Gender, ai.Grade, ai.ImageUrl, ai.WebUrl, ai.WebType, ai.BirthPlace, ai.Hobby,
               IFNULL(ai.ImagePath,'') AS ImagePath
        FROM actor_info ai
        INNER JOIN metadata_to_actor m2a ON m2a.ActorID=ai.ActorID
        INNER JOIN metadata m ON m.DataID=m2a.DataID
        ${whereSql}
        ORDER BY ai.ActorName ASC
        LIMIT ? OFFSET ?
      `).all(...args, pageSize, (page - 1) * pageSize) as any[]

      // 【P0 修复】头像本地路径：库里没记录但磁盘上已存在的，探测并回写，
      // 让展示层可以优先用本地文件，而不是每次都走远程防盗链地址
      const list = rows.map(r => {
        let imagePath = String(r.ImagePath || '')
        if (!imagePath) {
          try { imagePath = imagePathService.syncActorLocalPath(Number(r.ActorID), r.ActorName).path || '' } catch { /* ignore */ }
        }
        return {
          ...r,
          ImagePath: imagePath,
          _count: countMap.get(Number(r.ActorID)) ?? 0,
        }
      })

      return { ok: true, data: { total: Number(totalRow?.c ?? 0), list } }
    } catch (e: any) {
      logService.error('StatsIPC', `[actor:list] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
