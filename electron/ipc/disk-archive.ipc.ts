/** 磁盘归档 IPC：影片清单 / 生成归档计划 / 执行归档（进度经 archive:progress 推送）。 */
import type { IpcMain, BrowserWindow } from 'electron'
import { ipcHandle } from '../utils/ipc-utils'
import { DBConnection } from '../db/connection'
import { ArchiveRepo } from '../db/repositories/archive.repo'
import { planArchive, peekPlan } from '../services/disk-archive-service'
import { expandPaths } from '../services/disk-analyze-service'
import { archiveManager } from '../services/task/archive-manager'
import { logService } from '../services/log-service'
import type { ArchiveFilmRow } from '../../src/types/disk'

/** 归档可执行的数据片上限：与 disk:delete 同量级（一次勾几部到几百部是现实用法） */
const MAX_PLAN_IDS = 2000

function obj(p: unknown): Record<string, any> {
  return p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, any> : {}
}

const ALLOWED_OPTIONS = [
  'targetDir', 'dirTemplate', 'nameTemplate', 'subFolderPerFilm', 'includeSubtitles',
  'includeNfo', 'includeImageDirs', 'cleanEmptySourceDirs', 'migratePlayback',
]

export function registerDiskArchiveIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null): void {
  // 当前库可归档影片清单（面板按源目录分组展示）
  ipcHandle(ipcMain, 'archive:list', async (_e, raw) => {
    const p = obj(raw)
    for (const k of Object.keys(p)) {
      if (!['dbId'].includes(k)) throw new Error(`invalid-argument: ${k}`)
    }
    const dbId = Number(p.dbId)
    if (!Number.isSafeInteger(dbId) || dbId < 1) throw new Error('invalid-argument: dbId')
    const repo = new ArchiveRepo(DBConnection.getDatasDB())
    const rows = repo.listForArchive(dbId, 20_000)
    const classifyVars = repo.listClassifyVars(rows.map(r => r.DataID))
    const films: ArchiveFilmRow[] = rows.map(r => {
      // 与磁盘分析/归档同一套分段展开（老库 SubSection="-2" 这类标记不算路径）
      const paths = expandPaths(r.Path, r.SubSection)
      const cv = classifyVars.get(r.DataID)
      return {
        dataId: r.DataID,
        title: r.Title || '',
        vid: r.VID || '',
        series: r.Series || '',
        path: r.Path,
        paths,
        size: Number(r.Size) || 0,
        rating: Number(r.EffectiveGrade) || 0,
        duration: Number(r.Duration) || 0,
        releaseDate: r.ReleaseDate || '',
        isSubSection: paths.length > 1,
        actor: cv?.actor || '',
        genre: cv?.genre || '',
        actors: cv?.actors || [],
        genres: cv?.genres || [],
        archivedAt: r.ArchiveDate || '',
      }
    })
    return { ok: true, data: { dbId, films } }
  })

  // 生成归档计划（只读探测，不动文件）
  ipcHandle(ipcMain, 'archive:plan', async (_e, raw) => {
    const p = obj(raw)
    for (const k of Object.keys(p)) {
      if (!['dbId', 'dataIds', 'options'].includes(k)) throw new Error(`invalid-argument: ${k}`)
    }
    const dbId = Number(p.dbId)
    if (!Number.isSafeInteger(dbId) || dbId < 1) throw new Error('invalid-argument: dbId')
    const dataIds = p.dataIds === undefined ? [] : p.dataIds
    if (!Array.isArray(dataIds) || dataIds.length > MAX_PLAN_IDS) {
      throw new Error('invalid-argument: dataIds')
    }
    if (dataIds.some((v: unknown) => !Number.isSafeInteger(Number(v)) || Number(v) < 1)) {
      throw new Error('invalid-argument: dataIds')
    }
    const o = obj(p.options)
    for (const k of Object.keys(o)) {
      if (!ALLOWED_OPTIONS.includes(k)) throw new Error(`invalid-argument: options.${k}`)
    }
    if (!o.targetDir || typeof o.targetDir !== 'string') throw new Error('invalid-argument: options.targetDir')
    const data = await planArchive({
      dbId,
      dataIds: dataIds.map((v: unknown) => Number(v)),
      options: {
        targetDir: String(o.targetDir),
        dirTemplate: o.dirTemplate === undefined ? undefined : String(o.dirTemplate).slice(0, 200),
        nameTemplate: o.nameTemplate === undefined ? undefined : String(o.nameTemplate).slice(0, 120),
        subFolderPerFilm: o.subFolderPerFilm !== false,
        includeSubtitles: o.includeSubtitles !== false,
        includeNfo: o.includeNfo !== false,
        includeImageDirs: o.includeImageDirs !== false,
        cleanEmptySourceDirs: o.cleanEmptySourceDirs === true,
        migratePlayback: o.migratePlayback !== false,
      },
    })
    return { ok: true, data }
  })

  // 执行归档：入任务管理器后台跑，进度经 archive:progress 推送，完成推 archive:complete
  ipcHandle(ipcMain, 'archive:execute', async (_e, raw) => {
    const p = obj(raw)
    for (const k of Object.keys(p)) {
      if (!['planId'].includes(k)) throw new Error(`invalid-argument: ${k}`)
    }
    const planId = String(p.planId || '')
    if (!planId || planId.length > 64 || !/^plan_\d+_[a-z0-9]+$/.test(planId)) {
      throw new Error('invalid-argument: planId')
    }
    if (archiveManager.isRunning()) {
      return { ok: false, error: '已有归档任务在运行，请等待完成或先取消' }
    }
    // 计划必须仍在主进程缓存（执行引用的就是用户预览过的那份），影片数也从缓存读
    const plan = peekPlan(planId)
    if (!plan) return { ok: false, error: '归档计划不存在或已过期（超过 30 分钟），请重新生成计划' }
    const win = getMainWindow()
    logService.info('DiskArchiveIPC', `[archive:execute] planId=${planId} dbId=${plan.dbId} films=${plan.filmCount}`)
    void archiveManager.start({ planId, dbId: plan.dbId, filmCount: plan.filmCount }, (prog) => {
      if (win && !win.isDestroyed()) win.webContents.send('archive:progress', prog)
    }).then((result) => {
      if (win && !win.isDestroyed()) win.webContents.send('archive:complete', { ok: true, result })
    }).catch((e: any) => {
      logService.error('DiskArchiveIPC', `[archive:fail] ${e?.message || e}`)
      if (win && !win.isDestroyed()) win.webContents.send('archive:complete', { ok: false, error: e?.message || String(e) })
    })
    return { ok: true, data: { taskId: archiveManager.getCurrentTask()?.id } }
  })
}
