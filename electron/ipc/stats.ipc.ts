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

// 【有效影片口径】库内「有效影片」= 带本地路径的影片（DataType=0 且 Path 非空）。
// 合并多个数据库后库内残留大量无路径脏数据，影片类计数与「分类/演员」类计数
// 必须统一叠加该作用域，否则计数与列表（列表默认 hideNoPath=true）会对不上。
const VIDEO_SCOPE = VALID_VIDEO_SQL('m')

// 日中汉字异体对照表：演员名搜索时兼容两种写法（如 吉沢↔吉泽）。
// 起因：库里同时可能存在「吉泽明步」(中国简体录入) 与「吉沢明歩」(日本原名)，
// 用户按习惯输入其一却搜不到另一个，故对关键词生成全部异体组合一起匹配。
const CJK_VARIANTS: Record<string, string> = {
  '沢': '泽', '泽': '沢',
  '濱': '浜', '浜': '濱',
  '崎': '﨑', '﨑': '崎',
  '淵': '渕', '渕': '淵',
  '塚': '塚', '塚': '塚',
  '嶋': '島', '島': '嶋',
  '髙': '高', '高': '髙',
  '羽': '羽', '羽': '羽',
  '萠': '萌', '萌': '萠',
}

/** 生成关键词的所有异体拼写组合（幂集去重），如「吉泽」→「吉泽」「吉沢」 */
function buildNameVariants(kw: string): string[] {
  const chars = Array.from(kw)
  const positions: number[] = []
  for (let i = 0; i < chars.length; i++) {
    if (CJK_VARIANTS[chars[i]]) positions.push(i)
  }
  if (!positions.length) return [kw]
  const out = new Set<string>([kw])
  const n = positions.length
  for (let mask = 1; mask < (1 << n); mask++) {
    const arr = Array.from(kw)
    for (let b = 0; b < n; b++) {
      if (mask & (1 << b)) {
        const idx = positions[b]
        arr[idx] = CJK_VARIANTS[arr[idx]]
      }
    }
    out.add(arr.join(''))
  }
  return Array.from(out)
}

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
       WHERE m.DBId=? AND ${VALID_VIDEO_SQL('m')} AND m.${column} IS NOT NULL AND m.${column}<>''`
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

/** metadata_video 上的单值字段去重计数（分类维度：类型/系列/工作室/导演，限定有效影片） */
function distinctFromVideo(db: any, column: string, dbId: number): number {
  return scalar(db,
    `SELECT COUNT(DISTINCT v.${column}) AS c FROM metadata_video v
     INNER JOIN metadata m ON m.DataID=v.DataID
     WHERE m.DBId=? AND ${VALID_VIDEO_SQL('m')} AND v.${column} IS NOT NULL AND v.${column}<>''`,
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
        // 【有效影片口径】分类计数同样只统计「有本地路径」的有效影片：
        // 演员/标签/类型/系列/工作室/导演都从有效影片聚合，与列表（hideNoPath）口径一致
        AllActorCount: scalar(db,
          `SELECT COUNT(DISTINCT m2a.ActorID) AS c FROM metadata_to_actor m2a
             INNER JOIN metadata m ON m.DataID=m2a.DataID
             WHERE m.DBId=? AND ${VIDEO_SCOPE}`, dbId),
        AllLabelCount: scalar(db,
          `SELECT COUNT(DISTINCT ml.LabelName) AS c FROM metadata_to_label ml
             INNER JOIN metadata m ON m.DataID=ml.DataID
             WHERE m.DBId=? AND ${VIDEO_SCOPE}`, dbId),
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

      // —— 关键词搜索模式 ——
      // 跨库、直接按 actor_info.ActorName 匹配（兼容日中汉字异体），
      // 不要求「关联有效影片」(VIDEO_SCOPE) 也不限定当前库，
      // 否则大量无关联影片的演员（如仅以原名存在的 吉沢明歩）既看不到也搜不到。
      if (kw) {
        const variants = buildNameVariants(kw)
        const likeClauses = variants.map(() => 'LOWER(ai.ActorName) LIKE ?')
        const searchArgs = variants.map(v => `%${v.toLowerCase()}%`)
        const searchWhere = `WHERE ${likeClauses.join(' OR ')}`
        const totalRow = db.prepare(`SELECT COUNT(*) AS c FROM actor_info ai ${searchWhere}`).get(...searchArgs) as { c: number }
        const sort = String((params as any)?.sort || 'name')
        const orderBy = sort === 'works_desc' ? 'ORDER BY works DESC, ai.ActorName ASC'
          : sort === 'works_asc' ? 'ORDER BY works ASC, ai.ActorName ASC'
          : sort === 'age_desc' ? 'ORDER BY ai.Age DESC, ai.ActorName ASC'
          : sort === 'age_asc' ? 'ORDER BY ai.Age ASC, ai.ActorName ASC'
          : 'ORDER BY ai.ActorName ASC'
        // works 子查询跨库统计有效影片数（搜索结果不强制限定当前库）
        const worksSub = `SELECT COUNT(*) FROM metadata_to_actor m2a2
                          INNER JOIN metadata m2 ON m2.DataID=m2a2.DataID
                          WHERE m2a2.ActorID=ai.ActorID AND ${VALID_VIDEO_SQL('m2')}`
        const searchQueryArgs: any[] = [...searchArgs, pageSize, (page - 1) * pageSize]
        const rows = db.prepare(`
          SELECT DISTINCT ai.ActorID, ai.ActorName, ai.Country, ai.Nation, ai.Birthday,
                 ai.Age, ai.Height, ai.Weight, ai.Cup, ai.Chest, ai.Waist, ai.Hipline,
                 ai.Gender, ai.Grade, ai.ImageUrl, ai.WebUrl, ai.WebType, ai.BirthPlace, ai.Hobby,
                 IFNULL(ai.ImagePath,'') AS ImagePath,
                 (${worksSub}) AS works
          FROM actor_info ai
          ${searchWhere}
          ${orderBy}
          LIMIT ? OFFSET ?
        `).all(...searchQueryArgs) as any[]
        const list = rows.map((r) => {
          let imagePath = String(r.ImagePath || '')
          if (!imagePath) {
            try { imagePath = imagePathService.syncActorLocalPath(Number(r.ActorID), r.ActorName).path || '' } catch { /* ignore */ }
          }
          return { ...r, ImagePath: imagePath, _count: Number(r.works ?? 0), VideoCount: Number(r.works ?? 0) }
        })
        return { ok: true, data: { total: Number(totalRow?.c ?? 0), list } }
      }

      // 只列出「当前库中关联了有效影片（DataType=0 且有本地路径）」的演员，
      // 保证列表内容、作品数、侧栏计数三者口径一致。
      const where: string[] = [VIDEO_SCOPE]
      const args: any[] = []
      if (dbId) { where.push('m.DBId=?'); args.push(dbId) }
      // 演员名搜索：不区分大小写（LOWER 双端）
      if (kw) { where.push('LOWER(ai.ActorName) LIKE ?'); args.push(`%${kw.toLowerCase()}%`) }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

      const totalRow = db.prepare(`
        SELECT COUNT(DISTINCT ai.ActorID) AS c
        FROM actor_info ai
        INNER JOIN metadata_to_actor m2a ON m2a.ActorID=ai.ActorID
        INNER JOIN metadata m ON m.DataID=m2a.DataID
        ${whereSql}
      `).get(...args) as { c: number }

      // 排序：name=按名称；works_desc/works_asc=按有效影片作品数；age_desc/age_asc=按年龄
      // 默认按作品数量（多→少），满足「默认为作品数量」。
      const sort = String((params as any)?.sort || 'works_desc')
      // 作品数子查询：仅在 SELECT 内联一次并起别名 works，ORDER BY 直接引用别名。
      // 关键：better-sqlite3 要求 SQL 中 ? 的数量与实参数组严格相等。旧实现把同一子查询
      // 同时写进 SELECT 和 ORDER BY，却只给 ORDER BY 那份准备了 dbId 参数，SELECT 那份的
      // ? 永远缺实参，于是默认（name）排序下也抛 "Too few parameter values were provided"。
      const worksSub = `SELECT COUNT(*) FROM metadata_to_actor m2a2
                        INNER JOIN metadata m2 ON m2.DataID=m2a2.DataID
                        WHERE m2a2.ActorID=ai.ActorID AND ${VALID_VIDEO_SQL('m2')} ${dbId ? 'AND m2.DBId=?' : ''}`
      let orderBy: string
      if (sort === 'works_desc') orderBy = 'ORDER BY works DESC, ai.ActorName ASC'
      else if (sort === 'works_asc') orderBy = 'ORDER BY works ASC, ai.ActorName ASC'
      else if (sort === 'age_desc') orderBy = 'ORDER BY ai.Age DESC, ai.ActorName ASC'
      else if (sort === 'age_asc') orderBy = 'ORDER BY ai.Age ASC, ai.ActorName ASC'
      else orderBy = 'ORDER BY ai.ActorName ASC'

      // 参数严格按 SQL 中 ? 出现顺序绑定：where 实参 → worksSub 的 dbId（仅内联一次）→ LIMIT / OFFSET
      const queryArgs: any[] = [...args]
      if (dbId) queryArgs.push(dbId)
      queryArgs.push(pageSize, (page - 1) * pageSize)

      const rows = db.prepare(`
        SELECT DISTINCT ai.ActorID, ai.ActorName, ai.Country, ai.Nation, ai.Birthday,
               ai.Age, ai.Height, ai.Weight, ai.Cup, ai.Chest, ai.Waist, ai.Hipline,
               ai.Gender, ai.Grade, ai.ImageUrl, ai.WebUrl, ai.WebType, ai.BirthPlace, ai.Hobby,
               IFNULL(ai.ImagePath,'') AS ImagePath,
               (${worksSub}) AS works
        FROM actor_info ai
        INNER JOIN metadata_to_actor m2a ON m2a.ActorID=ai.ActorID
        INNER JOIN metadata m ON m.DataID=m2a.DataID
        ${whereSql}
        ${orderBy}
        LIMIT ? OFFSET ?
      `).all(...queryArgs) as any[]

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
          _count: Number(r.works ?? 0),
          // 前端列表沿用 VideoCount 字段名
          VideoCount: Number(r.works ?? 0),
        }
      })

      return { ok: true, data: { total: Number(totalRow?.c ?? 0), list } }
    } catch (e: any) {
      logService.error('StatsIPC', `[actor:list] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
