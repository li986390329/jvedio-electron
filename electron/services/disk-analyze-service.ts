/**
 * 磁盘分析服务
 *
 * 输入：当前库的全部有效影片（metadata.Path + metadata_video.SubSection）。
 * 输出：逐部影片的**实时**文件占用、统一评分、缺失状态，以及面向筛选的汇总分布。
 *
 * 性能约束：better-sqlite3 一次取出路径后逐个 fs.statSync，每 200 部让出事件循环，
 * 避免大库扫描期间主进程完全卡住。旧请求被新请求顶替时立即中止，返回值 error=STALE_REQUEST。
 */
import fs from 'node:fs'
import path from 'node:path'
import { DBConnection } from '../db/connection'
import { DiskAnalyzeRepo, type DiskAnalyzeRow } from '../db/repositories/disk-analyze.repo'
import { SUBSECTION_SEP } from '../utils/subsection'
import { deleteFile as deleteVideoFile } from './video-service'
import type {
  DiskAnalyzeDTO, DiskAnalyzeItem, DiskBucket, DiskDirStat, DiskDeleteDetail, DiskDeleteResult,
} from '../../src/types'

const MAX_ITEMS = 20_000
const YIELD_EVERY = 200
const STALE_ERROR = 'STALE_REQUEST'
const STALE_SNAPSHOT_BYTES = 2 * 1024 * 1024

const latestRequest = new Map<number, string>()

function yieldTick(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve))
}

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/** 分段影片的 SubSection 用 `|` 连接全部路径；主路径排第一，重复项只统计一次。
 *  【导出】归档等任何「动整部片」的场景都必须用它展开，否则只搬 CD1。
 *  【老库兼容】C# 原版导入的老库里 SubSection 存的是分段标记（`-1` / `_2` / `cd3`），
 *  不是路径；这类值必须忽略，否则会被当成文件展开 → 虚假「分段缺失」且回写脏数据。 */
export function expandPaths(primary: string, subSection: string | null | undefined): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: unknown): void => {
    const p = String(raw ?? '').trim()
    if (!p) return
    const key = path.resolve(p).toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(p)
  }
  push(primary)
  const looksLikePath = (s: string): boolean =>
    /[\\/]/.test(s) || /\.[a-z0-9]{1,8}$/i.test(s)   // 含分隔符或带扩展名才算路径
  for (const part of String(subSection ?? '').split(SUBSECTION_SEP)) {
    if (looksLikePath(part)) push(part)
  }
  return out
}

function localStamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function ratingSourceOf(ratingRaw: number, gradeRaw: number): DiskAnalyzeItem['ratingSource'] {
  if (ratingRaw > 0) return 'rating'
  if (gradeRaw > 0) return 'grade'
  return 'none'
}

function sizeBucketOf(item: DiskAnalyzeItem): string {
  if (item.missing) return 'missing'
  if (item.size >= 10 * 1024 ** 3) return 'huge'
  if (item.size >= 5 * 1024 ** 3) return 'big'
  if (item.size >= 1024 ** 3) return 'mid'
  if (item.size >= 500 * 1024 ** 2) return 'small'
  return 'tiny'
}

const SIZE_BUCKETS: { key: string; label: string }[] = [
  { key: 'huge', label: '≥10 GB' },
  { key: 'big', label: '5–10 GB' },
  { key: 'mid', label: '1–5 GB' },
  { key: 'small', label: '500 MB–1 GB' },
  { key: 'tiny', label: '<500 MB' },
  { key: 'missing', label: '文件缺失' },
]

const RATING_BUCKETS: { key: string; label: string }[] = [
  { key: 'none', label: '未评分' },
  { key: 'low', label: '1–2 星' },
  { key: 'mid', label: '3 星' },
  { key: 'high', label: '4–5 星' },
]

function ratingBucketKey(item: DiskAnalyzeItem): string {
  if (item.ratingSource === 'none') return 'none'
  if (item.rating <= 2) return 'low'
  if (item.rating < 4) return 'mid'
  return 'high'
}

function makeBuckets(defs: { key: string; label: string }[], items: DiskAnalyzeItem[], keyOf: (i: DiskAnalyzeItem) => string): DiskBucket[] {
  const acc = new Map<string, DiskBucket>()
  for (const d of defs) acc.set(d.key, { key: d.key, label: d.label, bytes: 0, count: 0 })
  for (const it of items) {
    const b = acc.get(keyOf(it))
    if (!b) continue
    b.bytes += it.size
    b.count += 1
  }
  return defs.map(d => acc.get(d.key)!)
}

export class DiskAnalyzeService {
  private repo: DiskAnalyzeRepo

  constructor(db = DBConnection.getDatasDB()) {
    this.repo = new DiskAnalyzeRepo(db)
  }

  async analyze(dbId: number, requestId: string): Promise<DiskAnalyzeDTO> {
    const token = requestId || `anon-${Date.now()}-${Math.random().toString(36).slice(2)}`
    latestRequest.set(dbId, token)
    const rows = this.repo.listForAnalysis(dbId, MAX_ITEMS + 1)
    const truncated = rows.length > MAX_ITEMS
    const scoped: DiskAnalyzeRow[] = truncated ? rows.slice(0, MAX_ITEMS) : rows
    const items: DiskAnalyzeItem[] = []

    for (let i = 0; i < scoped.length; i++) {
      if (latestRequest.get(dbId) !== token) throw new Error(STALE_ERROR)
      const row = scoped[i]
      const paths = expandPaths(row.Path, row.SubSection)
      let size = 0
      let existing = 0
      const primaryKey = path.resolve(row.Path).toLowerCase()
      let primaryExists = false
      for (const p of paths) {
        try {
          const st = fs.statSync(p)
          if (!st.isFile()) continue
          size += st.size
          existing += 1
          if (path.resolve(p).toLowerCase() === primaryKey) primaryExists = true
        } catch { /* 文件缺失 / 无权限：按不存在处理，不阻塞整次分析 */ }
      }

      const ratingRaw = num(row.Rating)
      const gradeRaw = num(row.Grade)
      const ratingValue = num(row.EffectiveGrade)
      const rating = Math.min(5, Math.max(0, ratingValue))
      const dbSize = num(row.Size)
      const missing = !primaryExists
      const item: DiskAnalyzeItem = {
        dataId: num(row.DataID),
        title: String(row.Title ?? '') || `VID ${String(row.VID ?? '').trim() || num(row.DataID)}`,
        vid: String(row.VID ?? '').trim(),
        path: String(row.Path ?? ''),
        paths,
        size,
        dbSize,
        rating,
        ratingRaw,
        gradeRaw,
        ratingSource: ratingSourceOf(ratingRaw, gradeRaw),
        favorite: num(row.FavoriteCount) > 0,
        duration: num(row.Duration),
        releaseDate: String(row.ReleaseDate ?? ''),
        imageUrls: String(row.ImageUrls ?? ''),
        missing,
        partialMissing: existing > 0 && existing < paths.length,
        fileCount: paths.length,
        isSubSection: paths.length > 1,
        wasteScore: size * (1 - rating / 5),
      }
      items.push(item)

      if (i % YIELD_EVERY === YIELD_EVERY - 1) await yieldTick()
    }
    if (latestRequest.get(dbId) !== token) throw new Error(STALE_ERROR)
    if (latestRequest.get(dbId) === token) latestRequest.delete(dbId)

    const dirMap = new Map<string, DiskDirStat>()
    let totalBytes = 0
    let missingBytes = 0
    let dbBytes = 0
    let fileCount = 0
    let missingCount = 0
    let staleCount = 0
    let lowRatedCount = 0
    let lowRatedBytes = 0
    let hugeCount = 0
    let largestBytes = 0

    for (const it of items) {
      totalBytes += it.size
      dbBytes += it.dbSize
      fileCount += it.fileCount
      if (it.missing) {
        missingCount += 1
        missingBytes += Math.max(0, it.dbSize - it.size)
      } else if (Math.abs(it.size - it.dbSize) >= STALE_SNAPSHOT_BYTES) {
        staleCount += 1
      }
      if (it.rating <= 2) { lowRatedCount += 1; lowRatedBytes += it.size }
      if (it.size >= 10 * 1024 ** 3) hugeCount += 1
      if (it.size > largestBytes) largestBytes = it.size

      const dir = path.dirname(it.path) || '.'
      const stat = dirMap.get(dir) || { dir, bytes: 0, count: 0 }
      stat.bytes += it.size
      stat.count += 1
      dirMap.set(dir, stat)
    }

    const topDirs = [...dirMap.values()].sort((a, b) => b.bytes - a.bytes || b.count - a.count).slice(0, 8)
    return {
      dbId,
      generatedAt: localStamp(new Date()),
      items,
      truncated,
      summary: {
        totalBytes,
        missingBytes,
        dbBytes,
        fileCount,
        movieCount: items.length,
        missingCount,
        staleCount,
        lowRatedCount,
        lowRatedBytes,
        hugeCount,
        averageBytes: items.length ? Math.round(totalBytes / items.length) : 0,
        largestBytes,
        sizeBuckets: makeBuckets(SIZE_BUCKETS, items, sizeBucketOf),
        ratingBuckets: makeBuckets(RATING_BUCKETS, items, ratingBucketKey),
        topDirs,
      },
    }
  }

  /**
   * 批量删除影片源文件。只删文件、不清刮削信息：全部文件删除成功才清空 Path/PathExist。
   * 路径从库里重新读取；分段影片逐段删除，某一段失败则该条不清路径，方便下次重试。
   */
  async deleteMovies(dbId: number, dataIds: number[]): Promise<DiskDeleteResult> {
    const rows = this.repo.listByIds(dbId, dataIds)
    const byId = new Map(rows.map(r => [num(r.DataID), r]))
    const clearedIds: number[] = []
    const details = new Map<number, DiskDeleteDetail>()
    const consumedPaths = new Set<string>()

    for (const id of dataIds) {
      const row = byId.get(id)
      if (!row) {
        details.set(id, { dataId: id, ok: false, freedBytes: 0, error: '库中未找到该影片' })
        continue
      }
      const paths = expandPaths(row.Path, row.SubSection)
      let freedBytes = 0
      let allOk = true
      let error = ''
      for (const p of paths) {
        const key = path.resolve(p).toLowerCase()
        if (consumedPaths.has(key)) continue
        consumedPaths.add(key)
        let before = 0
        try { const st = fs.statSync(p); if (st.isFile()) before = st.size } catch { /* 已缺失 */ }
        try {
          const r = await deleteVideoFile(p)
          if (r.ok) freedBytes += before
          else { allOk = false; error = error || r.error || '文件删除失败' }
        } catch (e: any) {
          allOk = false
          error = error || e?.message || '文件删除异常'
        }
      }
      if (allOk) {
        clearedIds.push(id)
        details.set(id, { dataId: id, ok: true, freedBytes })
      } else {
        details.set(id, { dataId: id, ok: false, freedBytes, error })
      }
    }

    if (clearedIds.length) this.repo.clearLocalPaths(dbId, clearedIds)
    const ordered = dataIds.map(id => details.get(id) || { dataId: id, ok: false, freedBytes: 0, error: '未处理' })
    return {
      deleted: ordered.filter(d => d.ok).length,
      failed: ordered.filter(d => !d.ok).length,
      freedBytes: ordered.reduce((s, d) => s + d.freedBytes, 0),
      details: ordered,
    }
  }
}

let instance: DiskAnalyzeService | null = null
export function getDiskAnalyzeService(): DiskAnalyzeService {
  if (!instance) instance = new DiskAnalyzeService()
  return instance
}
