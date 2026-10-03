// detail-browse.service.ts：详情窗口翻页的「浏览上下文」
//
// 背景：详情窗口是独立渲染进程，拿不到主窗口 pinia 里的列表，所以「上一部 / 下一部」
//       此前只能在主进程按 DataID 顺序现算 —— 网格明明按番号倒序 / 评分排序 / 演员筛选，
//       翻页却按入库顺序走，用户感受到的就是「下一部根本不是下一个」。
//
// 方案：主窗口每次 loadList() 成功后把当前的 VideoListQuery（排序 + 全部筛选条件）
//       同步到主进程；本模块用它与 MetadataRepo.listRows() 复现**同一条 SQL** 的有序序列，
//       详情窗口的翻页 / 跳号都在这个序列上定位。
//
// 关键点：
//  1. 只缓存一次构建结果。sortField 为 RANDOM() 时每次查询顺序都不同，
//     不缓存会导致「翻到下一部、再翻下一部却翻回自己」。
//  2. 归一化时剔除 page / pageSize —— 它们只影响取哪一页，不影响顺序；
//     否则主窗口翻页会让缓存键变化、白白重建整条序列。
//  3. 上下文缺失 / 当前影片不在序列里时（例如从演员窗口打开详情、主窗口换了库、
//     或打开详情后主窗口改了筛选把这部片排除），调用方回退到旧的 DataID 顺序逻辑。

import type { VideoListQuery } from '../../src/types/video'
import { DBConnection } from '../db/connection'
import { MetadataRepo } from '../db/repositories/metadata.repo'

export interface BrowseRow {
  DataID: number
  VID: string
  Title: string
}

/** 当前网格的查询条件（已归一化：page/pageSize 恒为占位值，不参与比对） */
let scopeQuery: VideoListQuery | null = null
/** 缓存键（归一化 query 的序列化） */
let cacheKey = ''
/** 有序序列缓存 */
let cachedRows: BrowseRow[] | null = null

/** 剔除分页字段后序列化：只保留影响「顺序 + 集合」的条件 */
function keyOf(q: VideoListQuery): string {
  const { page: _p, pageSize: _s, ...rest } = q as any
  return JSON.stringify(rest)
}

/**
 * 主窗口每次加载列表后调用，同步当前排序 / 筛选。
 * 条件没变时不做任何事（不重建序列），避免随机排序被打乱、也避免重复查库。
 */
export function setBrowseScope(q: Partial<VideoListQuery> | null | undefined): void {
  if (!q || typeof q !== 'object') { clearBrowseScope(); return }
  // page/pageSize 固定成占位值：不参与比对，且不影响 listRows 的 ORDER BY
  const norm = { ...(q as any), page: 1, pageSize: 0 } as VideoListQuery
  const key = keyOf(norm)
  if (key === cacheKey && cachedRows) { scopeQuery = norm; return }
  scopeQuery = norm
  cacheKey = key
  cachedRows = null      // 惰性重建：下一次真正翻页时才查库
}

/** 当前是否有可用的浏览上下文 */
export function hasBrowseScope(): boolean {
  return !!scopeQuery
}

/** 清空上下文（切库 / 退出时调用；也可由 setBrowseScope(null) 触发） */
export function clearBrowseScope(): void {
  scopeQuery = null
  cacheKey = ''
  cachedRows = null
}

/**
 * 取当前网格的有序序列（惰性构建 + 缓存）。
 * 返回 null 表示「没有上下文」或「查库失败」，调用方应回退到默认顺序。
 */
export function getBrowseRows(): BrowseRow[] | null {
  if (!scopeQuery) return null
  if (cachedRows) return cachedRows
  try {
    const db = DBConnection.getDatasDB()
    cachedRows = new MetadataRepo(db).listRows(scopeQuery) || []
  } catch {
    cachedRows = null
    return null
  }
  return cachedRows
}

/**
 * 在网格序列里定位某部影片，返回它的前后邻居与序号（全部 1-based）。
 * 找不到（不在当前筛选结果里）返回 null，由调用方回退。
 *
 * 跳过与自身 DataID 相同的相邻项：一部影片可能有多条 metadata_video（多 VID），
 * 序列里会出现连续重复，否则「下一部」会翻到自己。
 */
export function locateInBrowse(dataId: number): {
  prev: BrowseRow | null
  next: BrowseRow | null
  index: number
  total: number
} | null {
  const rows = getBrowseRows()
  if (!rows || !rows.length) return null
  const idx = rows.findIndex(r => Number(r.DataID) === Number(dataId))
  if (idx < 0) return null
  let prev: BrowseRow | null = null
  for (let i = idx - 1; i >= 0; i--) {
    if (Number(rows[i].DataID) !== Number(dataId)) { prev = rows[i]; break }
  }
  let next: BrowseRow | null = null
  for (let i = idx + 1; i < rows.length; i++) {
    if (Number(rows[i].DataID) !== Number(dataId)) { next = rows[i]; break }
  }
  return { prev, next, index: idx + 1, total: rows.length }
}

/** 按 1-based 序号取序列里的影片（详情页「跳至第 N 部」用） */
export function browseAt(index: number): { DataID: number; index: number; total: number } | null {
  const rows = getBrowseRows()
  if (!rows || !rows.length) return null
  const i = Math.max(1, Math.floor(Number(index) || 1))
  if (i > rows.length) return null
  return { DataID: Number(rows[i - 1].DataID), index: i, total: rows.length }
}
