// stats.ipc.ts：侧栏导航计数 + 演员列表（带作品数）
//
// 背景：SideBar.vue 原先用 base*1.2 / max(3, base*0.4) 之类的**估算公式**算各分类数量，
//       于是"演员列表"显示 7（实际 1）、"我的标签"显示 5（实际 0）这类凭空数字。
//       这里改为从数据库真实聚合。
import type { IpcMain } from 'electron'
import { DBConnection } from '../db/connection'
import { VALID_VIDEO_SQL, splitMultiValue } from '../db/video-scope'
import { ACTOR_LIST_COLUMNS, actorSelect } from '../db/actor-columns'
import { logService } from '../services/log-service'
import { imagePathService } from '../services/image-path-service'
import { ipcHandle } from '../utils/ipc-utils'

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
    for (const r of rows) splitMultiValue(r.v).forEach(s => set.add(s))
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
  ipcHandle(ipcMain, 'stats:side', async (_e, params?: { dbId?: number }): Promise<{ ok: boolean; data: SideStats; error?: string }> => {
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
  ipcHandle(ipcMain, 'actor:list', async (_e, params?: {
    dbId?: number; keyword?: string; page?: number; pageSize?: number;
    /** 排序字段：名称 / 作品数 / 年龄 */
    sortField?: 'name' | 'works' | 'age';
    /** true=正序（A→Z / 少→多），false=倒序 */
    sortAsc?: boolean;
    /** @deprecated 旧五档字符串，仅用于兼容 */
    sort?: string;
  }): Promise<{ ok: boolean; data?: { total: number; list: any[] }; error?: string }> => {
    try {
      const dbId = Number(params?.dbId) || 0
      const page = Math.max(1, Number(params?.page) || 1)
      const pageSize = Math.max(1, Math.min(500, Number(params?.pageSize) || 200))
      const kw = (params?.keyword || '').trim()
      const db = DBConnection.getDatasDB()

      // —— 排序 ——
      // 新协议：**字段 + 方向**（sortField + sortAsc），与主页工具条「下拉 + 箭头」一致；
      // 旧的五档字符串（works_desc / works_asc / age_desc / age_asc / name）仍接受，
      // 用于兼容未升级的调用方。
      const p: any = params || {}
      let sortField = String(p.sortField || '')
      let sortAsc = typeof p.sortAsc === 'boolean' ? p.sortAsc : undefined
      if (!sortField) {
        const legacy = String(p.sort || (kw ? 'name' : 'works_desc'))
        if (legacy === 'name') { sortField = 'name'; if (sortAsc === undefined) sortAsc = true }
        else if (legacy === 'age_desc') { sortField = 'age'; if (sortAsc === undefined) sortAsc = false }
        else if (legacy === 'age_asc') { sortField = 'age'; if (sortAsc === undefined) sortAsc = true }
        else if (legacy === 'works_asc') { sortField = 'works'; if (sortAsc === undefined) sortAsc = true }
        else { sortField = 'works'; if (sortAsc === undefined) sortAsc = false }
      }
      if (sortAsc === undefined) sortAsc = false
      const dir = sortAsc ? 'ASC' : 'DESC'
      // works 是聚合别名；同值时用名称兜底，保证顺序稳定（否则每次查询行序可能不同）。
      // 年龄缺失（NULL/0）的一律沉到最后 —— 升序时排在「小」的一端会让人以为是一批婴儿。
      const orderBy =
        sortField === 'name' ? `a.ActorName ${dir}`
        : sortField === 'age'
          ? `(a.Age IS NULL OR a.Age = 0) ASC, a.Age ${dir}, a.ActorName ASC`
          : `works ${dir}, a.ActorName ASC`

      // 统一列清单（聚合查询里 actor_info 固定用别名 a）
      // 列清单真源在 db/actor-columns（ACTOR_LIST_COLUMNS）。ImagePath 单独 IFNULL，
      // 免得 NULL 一路传到渲染层后又要到处判空。
      const ACTOR_COLS = `${actorSelect(
        ACTOR_LIST_COLUMNS.filter((c) => c !== 'ImagePath'), 'a',
      )}, IFNULL(a.ImagePath,'') AS ImagePath`

      // —— 关键词搜索模式 ——
      // 跨库、直接按 actor_info.ActorName 匹配（兼容日中汉字异体），
      // 不要求「关联有效影片」(VIDEO_SCOPE) 也不限定当前库，
      // 否则大量无关联影片的演员（如仅以原名存在的 吉沢明歩）既看不到也搜不到。
      if (kw) {
        const variants = buildNameVariants(kw)
        const likeClauses = variants.map(() => 'LOWER(a.ActorName) LIKE ?')
        const likeArgs = variants.map(v => `%${v.toLowerCase()}%`)
        const searchWhere = likeClauses.join(' OR ')
        const totalRow = db.prepare(`SELECT COUNT(*) AS c FROM actor_info a WHERE ${searchWhere}`).get(...likeArgs) as { c: number }

        // 【性能】旧实现在 SELECT 里嵌 correlated subquery（每演员一次 COUNT 全表扫描），
        //        444 位演员实测 651ms。改为 LEFT JOIN + GROUP BY 一次聚合，实测 3ms。
        const rows = db.prepare(`
          SELECT ${ACTOR_COLS}, COUNT(v.DataID) AS works
          FROM actor_info a
          LEFT JOIN metadata_to_actor m2a ON m2a.ActorID = a.ActorID
          LEFT JOIN metadata v ON v.DataID = m2a.DataID AND ${VALID_VIDEO_SQL('v')}
          WHERE ${searchWhere}
          GROUP BY a.ActorID
          ORDER BY ${orderBy}
          LIMIT ? OFFSET ?
        `).all(...likeArgs, pageSize, (page - 1) * pageSize) as any[]

        const list = rows.map((r) => {
          let imagePath = String(r.ImagePath || '')
          if (!imagePath) {
            try { imagePath = imagePathService.syncActorLocalPath(Number(r.ActorID), r.ActorName).path || '' } catch { /* ignore */ }
          }
          return { ...r, ImagePath: imagePath, _count: Number(r.works ?? 0), VideoCount: Number(r.works ?? 0) }
        })
        return { ok: true, data: { total: Number(totalRow?.c ?? 0), list } }
      }

      // —— 浏览模式 ——
      // 只列出「当前库中关联了有效影片（DataType=0 且有本地路径）」的演员，
      // 保证列表内容、作品数、侧栏计数三者口径一致。
      const dbFilter = dbId ? 'AND m.DBId=?' : ''
      const dbArgs: any[] = dbId ? [dbId] : []

      const totalRow = db.prepare(`
        SELECT COUNT(DISTINCT a.ActorID) AS c
        FROM actor_info a
        INNER JOIN metadata_to_actor m2a ON m2a.ActorID = a.ActorID
        INNER JOIN metadata m ON m.DataID = m2a.DataID AND ${VIDEO_SCOPE} ${dbFilter}
      `).get(...dbArgs) as { c: number }

      // 【性能】同样是「correlated subquery → GROUP BY 聚合」的改造：
      //        旧实现每位演员都跑一次 COUNT 子查询，444 位演员实测 651ms；新写法实测 3ms。
      const rows = db.prepare(`
        SELECT ${ACTOR_COLS}, COUNT(*) AS works
        FROM actor_info a
        INNER JOIN metadata_to_actor m2a ON m2a.ActorID = a.ActorID
        INNER JOIN metadata m ON m.DataID = m2a.DataID AND ${VIDEO_SCOPE} ${dbFilter}
        GROUP BY a.ActorID
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?
      `).all(...dbArgs, pageSize, (page - 1) * pageSize) as any[]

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
