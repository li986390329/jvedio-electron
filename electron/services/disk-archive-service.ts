// disk-archive-service.ts：磁盘归档「计划 → 执行」管线
// ----------------------------------------------------------------------------
// 计划（planArchive）：只读探测 —— 展开分段、挑关联文件（字幕/nfo/图片目录）、
//   规范化命名、冲突/跨盘/只读标记；不动任何文件。
// 执行（executeArchive）：逐部「停 mpv → 清只读 → 移动 → DB 回写 → 进度迁移 → 清空目录」。
//
// 【为什么必须走这条管线而不是 videoOps:moveFiles】现网 moveFiles 有四个缺口：
//   ① 不展开 metadata_video.SubSection（分段片只搬 CD1）；
//   ② 不迁移 common_playback_progress/history（Path 为 PK，进度历史断链）；
//   ③ 不随迁同名字幕/.nfo/相对图片目录；
//   ④ 不清只读、不感知 mpv 常驻句柄。归档是"动整部片"，四个都必须补上。
//
// 【崩溃一致性】文件已移动、DB 未回写时应用崩溃：重扫会按「旧路径已不存在 →
//   新路径承接」（scan-import-writer 的移动场景判定）自动修复，不做额外回滚日志。
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { DBConnection } from '../db/connection'
import { ArchiveRepo, migratePlaybackPaths } from '../db/repositories/archive.repo'
import { expandPaths } from './disk-analyze-service'
import { SUBSECTION_SEP } from '../utils/subsection'
import {
  buildFilmBaseName, buildFilmMoves, resolveConflicts, isCrossDrive,
  type ArchiveDirVars,
} from './disk-archive/plan-core'
import * as mpvService from './mpv-service'
import { logService } from './log-service'
import type {
  ArchiveExecuteResult, ArchiveFailedItem, ArchiveOptions,
  ArchivePlanDTO, ArchivePlanItem, ArchivePlanParams,
} from '../../src/types/disk'

const ARCHIVE_LIST_LIMIT = 20_000
/** 计划缓存 TTL：执行必须引用一份「用户预览过的计划」，过期重新生成 */
const PLAN_TTL_MS = 30 * 60 * 1000
const MOVE_RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EIO', 'UNKNOWN'])

interface PlanCacheEntry {
  params: ArchivePlanParams
  items: ArchivePlanItem[]
  createdAt: number
}

const planCache = new Map<string, PlanCacheEntry>()

function sleep(ms: number): Promise<void> { return new Promise(r => setTimeout(r, ms)) }

/** 与 video-service.friendlyError 同口径的移动失败文案 */
function friendlyMoveError(e: any): string {
  const code = e?.code || ''
  if (code === 'EXDEV') return '跨盘移动失败'
  if (code === 'EPERM' || code === 'EACCES') return '没有移动权限（文件可能只读，或受系统保护，需手动处理）'
  if (code === 'EBUSY') return '文件被占用，请先关闭正在使用该文件的播放器/预览程序'
  if (code === 'ENOENT') return '源文件不存在或路径不可访问'
  if (code === 'ENOSPC') return '目标磁盘空间不足'
  if (code === 'EROFS') return '目标磁盘为只读'
  return e?.message || '未知错误'
}

function isReadOnly(p: string): boolean {
  try { return (fs.statSync(p).mode & 0o222) === 0 } catch { return false }
}

function statSize(p: string): number {
  try { const st = fs.statSync(p); return st.isFile() ? st.size : 0 } catch { return 0 }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * ImageUrls 中的本地绝对路径前缀替换（oldDir → newDir）。
 * 只做字符串前缀替换；JSON 里反斜杠被转义成 `\\`（双字符），单反斜杠模式永远
 * 匹配不上（check:archive 已锁此坑）—— 反斜杠/正斜杠/JSON 转义三种形态成对替换。
 */
export function rewriteImageUrls(raw: string | null | undefined, oldDir: string, newDir: string): string | undefined {
  if (!raw || !oldDir || !newDir) return undefined
  // JSON 转义形态：每个 `\` → `\\`（各路径段之间是双反斜杠字符）
  const jsonEscape = (s: string): string => s.replace(/\\/g, '\\\\')
  const pairs: Array<[string, string]> = [
    [oldDir, newDir],
    [oldDir.replace(/\\/g, '/'), newDir.replace(/\\/g, '/')],
    [jsonEscape(oldDir), jsonEscape(newDir)],
  ]
  let out = raw
  for (const [from, to] of pairs) {
    if (!from) continue
    out = out.replace(new RegExp(escapeRegExp(from), 'gi'), to)
  }
  return out === raw ? undefined : out
}

/** 目录内全部条目（含隐藏），失败返回空（目录不存在/无权限 → 计划阶段警告） */
function listDir(dir: string): string[] {
  try { return fs.readdirSync(dir) } catch { return [] }
}

/** mpv 正在播放的文件路径（常驻 idle 进程，句柄不释放）；未运行返回空 */
async function mpvPlayingPath(): Promise<string> {
  if (!mpvService.isRunning()) return ''
  try {
    const p = await mpvService.getProp('path')
    return String(p || '').trim()
  } catch { return '' }
}

// ==================== 计划 ====================

export async function planArchive(params: ArchivePlanParams): Promise<ArchivePlanDTO> {
  const { dbId, options } = params
  if (!options?.targetDir) throw new Error('缺少归档目标目录')
  // 目标目录可用性预检：不存在则创建、不可写直接报错 —— 否则用户预览完计划
  // 到执行时才发现整个目标盘不可写，几十部全部失败的体验太差
  try {
    fs.mkdirSync(options.targetDir, { recursive: true })
    fs.accessSync(options.targetDir, fs.constants.W_OK)
  } catch (e: any) {
    throw new Error(`归档目标目录不可用或不可写：${options.targetDir}（${e?.code || e?.message || '未知'}）`)
  }
  const repo = new ArchiveRepo(DBConnection.getDatasDB())
  const rows = (Array.isArray(params.dataIds) && params.dataIds.length)
    ? repo.listByIds(dbId, params.dataIds)
    : repo.listForArchive(dbId, ARCHIVE_LIST_LIMIT)
  // 结构模板：dirTemplate 优先；旧配置只有 subFolderPerFilm → 解析成等价模板
  const dirTemplate = options.dirTemplate !== undefined
    ? String(options.dirTemplate)
    : (options.subFolderPerFilm === false ? '' : '{VID}')
  // 分类变量（主女优/首个类型）批量取一次
  const classifyVars = repo.listClassifyVars(rows.map(r => r.DataID))
  const playingPath = (await mpvPlayingPath()).toLowerCase()

  const items: ArchivePlanItem[] = []
  for (const row of rows) {
    const warnings: string[] = []
    const allPaths = expandPaths(row.Path, row.SubSection)
    const existingVideos = allPaths.filter(p => { try { return fs.statSync(p).isFile() } catch { return false } })
    for (const miss of allPaths.filter(p => !existingVideos.includes(p))) {
      warnings.push(`分段缺失，跳过：${path.basename(miss)}`)
    }
    const primary = existingVideos[0] || row.Path
    if (!existingVideos.length) {
      items.push({
        dataId: row.DataID, dbId, vid: row.VID || '', title: row.Title || '',
        size: 0, sourceDir: path.dirname(row.Path), originalName: path.basename(row.Path),
        newBaseName: '', targetFilmDir: '', files: [], conflicts: [], warnings: ['源文件全部缺失，无法归档'],
        crossDrive: false, readOnlyCount: 0, status: 'error',
      })
      continue
    }
    if (playingPath && existingVideos.some(p => p.toLowerCase() === playingPath)) {
      warnings.push('该影片正在 mpv 中播放，执行时将自动停止播放以释放文件')
    }

    const sourceDir = path.dirname(primary)
    // 目标目录在源目录子树内的整树拒绝已移除：按片移动（rename 特定文件）不存在
    // 递归风险，「已归档后换方案重组」（dst/ABC-123 → dst/女优/ABC-123）是合法主路径。
    // 真正要防的是 from === to（已在目标位置）—— 见 resolveConflicts / 执行跳过。

    const dirFiles = listDir(sourceDir)
    const vid = row.VID || ''
    if (!vid) warnings.push('未识别番号，按原文件名归档')
    const baseName = buildFilmBaseName({
      template: options.nameTemplate,
      vid,
      originalName: path.basename(primary),
      vars: {
        Title: row.Title || undefined,
        ReleaseDate: row.ReleaseDate || undefined,
        Year: row.ReleaseYear || (row.ReleaseDate ? row.ReleaseDate.slice(0, 4) : undefined),
        Rating: row.Rating ?? undefined,
        Duration: row.Duration ?? undefined,
      },
    })
    // 结构模板变量：主女优 / 首个类型 / 年份等（{Actor}/{Genre}/{Year} 归类体系的数据源）
    const cv = classifyVars.get(row.DataID)
    const dirVars: ArchiveDirVars = {
      Title: row.Title || undefined,
      Actor: cv?.actor || undefined,
      Series: row.Series || undefined,
      Genre: cv?.genre || undefined,
      Year: row.ReleaseYear || (row.ReleaseDate ? row.ReleaseDate.slice(0, 4) : undefined),
      Studio: row.Studio || undefined,
      Director: row.Director || undefined,
      Rating: row.Rating ?? undefined,
      ReleaseDate: row.ReleaseDate || undefined,
    }
    const { filmDir, files } = buildFilmMoves({
      options, baseName, dirTemplate, vars: dirVars, vid,
      primaryPath: primary, videoPaths: existingVideos, dirFiles,
    })
    const { files: resolved, conflicts } = resolveConflicts(files, p => {
      try { return fs.existsSync(p) } catch { return false }
    })
    // 只读标记：视频+字幕+nfo 文件 + 源目录本身（目录只读会挡住「移出」）
    let readOnlyCount = isReadOnly(sourceDir) ? 1 : 0
    for (const f of resolved) {
      if (f.kind === 'imagedir') { if (isReadOnly(f.from)) readOnlyCount++; continue }
      if (isReadOnly(f.from)) readOnlyCount++
    }
    const crossDrive = resolved.some(f => isCrossDrive(f.from, f.to))
    // 换方案重组时影片可能已在自己现在的目标位置（from === to）：不算可移动项
    const atTarget = resolved.filter(f => f.kind === 'video' && f.from.toLowerCase() === f.to.toLowerCase()).length
    if (atTarget && atTarget === resolved.filter(f => f.kind === 'video').length) {
      warnings.push('影片已在目标位置，无需移动')
    }
    const status = conflicts.length ? 'conflict' : (warnings.length || readOnlyCount) ? 'warn' : 'ok'
    items.push({
      dataId: row.DataID, dbId, vid, title: row.Title || '',
      size: existingVideos.reduce((s, p) => s + statSize(p), 0),
      sourceDir, originalName: path.basename(primary),
      newBaseName: baseName, targetFilmDir: filmDir,
      files: resolved, conflicts, warnings, crossDrive, readOnlyCount, status,
    })
  }

  // ---- 跨片冲突消解 ----
  // 同批两部件同基名（库里重复番号很常见）时，单 item 的 resolveConflicts 互相看不见：
  // 两部都计划写 {target}/{VID}/{VID}.mp4，执行第二部必 EEXIST。这里按计划顺序
  // 统一补 _1 后缀并把占用登记进 batchOccupied；图片目录冲突标 conflict（执行时跳过）。
  const batchOccupied = new Set<string>()
  for (const item of items) {
    if (item.status === 'error') continue
    const { files, conflicts: extra } = resolveConflicts(item.files, p => {
      try { return fs.existsSync(p) || batchOccupied.has(p.toLowerCase()) } catch { return batchOccupied.has(p.toLowerCase()) }
    })
    if (extra.length) {
      item.conflicts = [...new Set([...item.conflicts, ...extra])]
      item.status = 'conflict'
    }
    item.files = files
    for (const f of files) batchOccupied.add(f.to.toLowerCase())
    batchOccupied.add(item.targetFilmDir.toLowerCase())
  }

  const summary = {
    total: items.length,
    ok: items.filter(i => i.status === 'ok').length,
    conflict: items.filter(i => i.status === 'conflict').length,
    warn: items.filter(i => i.status === 'warn').length,
    error: items.filter(i => i.status === 'error').length,
    fileCount: items.reduce((s, i) => s + i.files.length, 0),
    totalBytes: items.reduce((s, i) => s + i.size, 0),
  }
  const planId = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  planCache.set(planId, { params, items, createdAt: Date.now() })
  sweepPlanCache()
  logService.info('DiskArchive', `[plan] dbId=${dbId} 影片=${items.length} 文件=${summary.fileCount} 冲突=${summary.conflict}`)
  return { planId, dbId, targetDir: options.targetDir, createdAt: Date.now(), items, summary }
}

function sweepPlanCache(): void {
  const now = Date.now()
  for (const [id, e] of planCache) {
    if (now - e.createdAt > PLAN_TTL_MS) planCache.delete(id)
  }
}

/** 执行前窥视计划（不消费）：IPC 用它校验 planId 有效性并取影片数做任务标题 */
export function peekPlan(planId: string): { dbId: number; filmCount: number } | null {
  const e = planCache.get(planId)
  if (!e) return null
  return { dbId: e.params.dbId, filmCount: e.items.filter(i => i.status !== 'error').length }
}

// ==================== 执行 ====================

/** 清只读：文件/目录放开写位（unlinkWithRetry 同款前置），失败不阻断（rename 仍可能成功） */
function clearReadOnly(p: string): void {
  try {
    if (isReadOnly(p)) fs.chmodSync(p, 0o666)
  } catch { /* 权限不足留给 rename 报错 */ }
}

/** 同盘 rename；EXDEV（跨盘）→ 异步 copy + 重试删源。
 *  【必须异步】跨盘搬几 GB 的片若走 copyFileSync 会阻塞主进程事件循环，
 *  整个应用（全部 IPC/UI）冻结数十秒 —— fsp.copyFile 走线程池不阻塞。 */
async function moveFile(from: string, to: string): Promise<void> {
  clearReadOnly(from)
  try {
    fs.renameSync(from, to)
    return
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e
  }
  // 跨盘：copy → 校验大小 → 重试删源（占用/权限竞争要退避）
  await fsp.copyFile(from, to)
  try { fs.chmodSync(to, 0o666) } catch { /* ignore */ }
  if (statSize(to) !== statSize(from)) {
    await fsp.unlink(to).catch(() => {})
    throw Object.assign(new Error('跨盘复制后大小不一致'), { code: 'EIO' })
  }
  let lastErr: any = null
  for (let i = 0; i < 5; i++) {
    try { fs.unlinkSync(from); return } catch (e: any) {
      lastErr = e
      if (!MOVE_RETRY_CODES.has(e?.code)) break
      await sleep(200 * (i + 1))
      clearReadOnly(from)
    }
  }
  // 删源失败：清掉已复制的目标副本再失败 —— 否则 DB 仍指源文件、重试归档
  // 会因目标已存在走 _1 后缀，磁盘上留下双份影片
  await fsp.unlink(to).catch(() => {})
  throw Object.assign(new Error('跨盘移动后删除源文件失败'), { code: lastErr?.code || 'EBUSY' })
}

/** 图片目录整体搬迁：同盘 rename，跨盘异步递归 copy + rm（小目录但禁不起同步阻塞） */
async function moveDir(from: string, to: string): Promise<void> {
  clearReadOnly(from)
  try {
    fs.renameSync(from, to)
    return
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e
  }
  await copyDir(from, to)
  await fsp.rm(from, { recursive: true, force: false })
}

/** 手写异步递归复制（不用 fsp.cp：部分 Node 版本仍标 experimental） */
async function copyDir(from: string, to: string): Promise<void> {
  await fsp.mkdir(to, { recursive: true })
  const entries = await fsp.readdir(from, { withFileTypes: true })
  for (const e of entries) {
    const src = path.join(from, e.name)
    const dst = path.join(to, e.name)
    if (e.isDirectory()) await copyDir(src, dst)
    else if (e.isFile()) {
      clearReadOnly(src)
      await fsp.copyFile(src, dst)
    }
  }
}

/** 空目录清理：只在目录为空（含隐藏文件为 0）时删除，绝不递归 */
function removeDirIfEmpty(dir: string): boolean {
  try {
    if (fs.readdirSync(dir).length === 0) { fs.rmdirSync(dir); return true }
  } catch { /* 不存在/无权限/非空 */ }
  return false
}

export interface ExecuteHooks {
  onProgress: (p: { phase: 'move' | 'db' | 'cleanup' | 'done'; progress: number; message: string; current?: number; total?: number; moved?: number; failed?: number }) => void
  /** 取消探测：每部影片边界调用，true 则中止（已完成部分保留） */
  isCanceled: () => boolean
}

const NO_HOOKS: ExecuteHooks = { onProgress: () => {}, isCanceled: () => false }

export async function executeArchive(
  planId: string,
  hooks: ExecuteHooks = NO_HOOKS,
): Promise<ArchiveExecuteResult> {
  const entry = planCache.get(planId)
  if (!entry) throw new Error('归档计划不存在或已过期（超过 30 分钟），请重新生成计划')
  const { params, items } = entry
  const { options } = params
  const repo = new ArchiveRepo(DBConnection.getDatasDB())
  const t0 = Date.now()
  const failed: ArchiveFailedItem[] = []
  let moved = 0
  let fileCount = 0
  let cleanedDirs = 0
  let migratedPlayback = 0

  const runnable = items.filter(i => i.status !== 'error')
  const total = runnable.length
  // 执行前统一停掉「正在播放计划内文件」的 mpv（计划阶段已告知用户）
  try {
    const playing = await mpvPlayingPath()
    if (playing && items.some(i => i.files.some(f => f.kind === 'video' && f.from.toLowerCase() === playing))) {
      await mpvService.stop()
      logService.info('DiskArchive', '[execute] 检测到归档目标正在播放，已停止 mpv 释放句柄')
      await sleep(300)
    }
  } catch { /* mpv 未运行/停止失败 → 移动时会按 EBUSY 提示 */ }

  fs.mkdirSync(options.targetDir, { recursive: true })

  let done = 0
  for (const item of runnable) {
    if (hooks.isCanceled()) throw Object.assign(new Error('已取消'), { name: 'TaskCanceledError' })
    done++
    const progress = Math.min(95, Math.floor(((done - 1) / Math.max(1, total)) * 95))
    const label = item.vid || item.originalName
    try {
      // 目标影片目录
      fs.mkdirSync(item.targetFilmDir, { recursive: true })
      // 逐文件移动（先文件后目录；目录 rename 整目录最省 IO）
      let imageDirKept = false
      const ordered = [...item.files.filter(f => f.kind !== 'imagedir'), ...item.files.filter(f => f.kind === 'imagedir')]
      for (const f of ordered) {
        if (!fs.existsSync(f.from)) continue // 计划后文件被外部动过：跳过
        // 已在目标位置（换方案重组/重复执行）：不算移动也不计入文件数
        if (f.from.toLowerCase() === f.to.toLowerCase()) continue
        if (f.kind === 'imagedir') {
          // 同名图片目录已存在（同批同番号影片）→ 跳过搬迁，保留源目录，
          // ImageUrls 不重写（旧路径仍有效）；强行并入会互相覆盖对方的图
          if (fs.existsSync(f.to)) {
            imageDirKept = true
            logService.warn('DiskArchive', `[imagedir-skip] ${label}：${f.to} 已存在，图片目录保留原位置`)
            continue
          }
          await moveDir(f.from, f.to)
        } else {
          await moveFile(f.from, f.to)
        }
        fileCount++
      }
      // 清理空的源目录（可选）：视频+附属都移走后才可能为空；
      // 图片目录被跳过时源目录非空，这里自然不会删
      if (options.cleanEmptySourceDirs && removeDirIfEmpty(item.sourceDir)) cleanedDirs++

      // ---- DB 回写（datas 单事务）----
      const newVideos = item.files.filter(f => f.kind === 'video')
      if (!newVideos.length) throw new Error('内部错误：计划缺少视频目标路径')
      const newPrimary = (newVideos.find(f => f.primary) || newVideos[0]).to
      const newSub = newVideos.map(f => f.to).join(SUBSECTION_SEP)
      // ImageUrls 执行时重新读库取原文（计划不携带大 JSON；顺手拿到最新值）；
      // 图片目录被跳过时保持旧路径有效（不重写）
      const fresh = repo.listByIds(params.dbId, [item.dataId])[0]
      repo.applyMove(item.dataId, {
        Path: newPrimary,
        SubSection: newSub,
        ImageUrls: imageDirKept ? undefined : rewriteImageUrls(fresh?.ImageUrls, item.sourceDir, item.targetFilmDir),
      })

      // ---- 播放进度/历史迁移（configs 库，尽力而为）----
      if (options.migratePlayback) {
        for (const f of newVideos) {
          try {
            const r = migratePlaybackPaths(f.from, f.to, item.dataId, item.dbId)
            migratedPlayback += r.progress + r.history
          } catch (e: any) {
            logService.warn('DiskArchive', `[migratePlayback] ${label}: ${e?.message || e}`)
          }
        }
      }

      moved++
      hooks.onProgress({
        phase: 'move', progress,
        message: `已归档 ${label}（${done}/${total}）`,
        current: done, total, moved, failed: failed.length,
      })
      logService.info('DiskArchive', `[move] ${label} → ${item.targetFilmDir} 文件=${item.files.length}`)
    } catch (e: any) {
      const msg = friendlyMoveError(e)
      failed.push({ dataId: item.dataId, vid: item.vid, error: msg })
      hooks.onProgress({
        phase: 'move', progress,
        message: `归档失败 ${label}：${msg}`,
        current: done, total, moved, failed: failed.length,
      })
      logService.warn('DiskArchive', `[fail] ${label}: ${e?.code || ''} ${e?.message || e}`)
    }
  }

  const result: ArchiveExecuteResult = {
    dbId: params.dbId, moved, failed, fileCount,
    durationMs: Date.now() - t0, cleanedDirs, migratedPlayback,
  }
  hooks.onProgress({ phase: 'done', progress: 100, message: `归档完成：成功 ${moved} 部，失败 ${failed.length} 部`, moved, failed: failed.length })
  planCache.delete(planId)
  logService.info('DiskArchive', `[done] moved=${moved} failed=${failed.length} files=${fileCount} cleaned=${cleanedDirs} playback=${migratedPlayback} 耗时=${result.durationMs}ms`)
  return result
}
