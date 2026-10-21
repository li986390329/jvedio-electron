// task.ipc.ts：任务调度 IPC（task:list / cancel / restart / stats / cancelAll / clearFinished / logs）
// 说明：刮削（同步）任务由 scrape.ipc 的 scrape:list 单独提供（含 dataId/vid），
//       这里只汇总 下载 / 截图 / 扫描 三类，两者在渲染层按 key=`type:id` 合并去重。
import type { BrowserWindow, IpcMain } from 'electron'
import { downloadManager } from '../services/task/download-manager'
import { screenshotManager } from '../services/task/screenshot-manager'
import { compressManager } from '../services/task/compress-manager'
import { trimManager } from '../services/task/trim-manager'
import { scanManager } from '../services/task/scan-manager'
import { scrapeManager } from '../services/task/scrape-manager'
import { subtitleManager } from '../services/task/subtitle-manager'
import { logService } from '../services/log-service'
import { ipcHandle } from '../utils/ipc-utils'

/** 任务状态：0 等待 1 进行 2 完成 3 失败 4 取消 */
type StatusKey = 'pending' | 'running' | 'completed' | 'failed' | 'canceled'

const STATUS_KEY: StatusKey[] = ['pending', 'running', 'completed', 'failed', 'canceled']

interface StatBucket {
  total: number
  pending: number
  running: number
  completed: number
  failed: number
  canceled: number
}

function emptyBucket(): StatBucket {
  return { total: 0, pending: 0, running: 0, completed: 0, failed: 0, canceled: 0 }
}

function accumulate(bucket: StatBucket, status: unknown): void {
  const key = STATUS_KEY[Number(status)]
  if (!key) return
  bucket.total++
  bucket[key]++
}

export function registerTaskIpc(ipcMain: IpcMain, _getMainWindow: () => BrowserWindow | null): void {
  // 汇总「下载 / 截图 / 扫描 / 压缩 / 截断 / 字幕」任务（含历史，任务面板才能看到已结束记录）
  ipcHandle(ipcMain, 'task:list', async () => {
    try {
      const downloads = downloadManager.listDownloads()
      const screenshots = screenshotManager.listTasks()
      const scans = scanManager.listTasks()
      const compresses = compressManager.listTasks()
      const trims = trimManager.listTasks()
      const subtitles = subtitleManager.listSubtitleSnapshots()
      return { ok: true, data: [...downloads, ...screenshots, ...scans, ...compresses, ...trims, ...subtitles] }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 全量统计：总数 + 各状态 + 各类型，状态栏/任务面板汇总条用 */
  ipcHandle(ipcMain, 'task:stats', async () => {
    try {
      const all: any[] = [
        ...(downloadManager.listDownloads() as any[]),
        ...(screenshotManager.listTasks() as any[]),
        ...(scanManager.listTasks() as any[]),
        ...(compressManager.listTasks() as any[]),
        ...(trimManager.listTasks() as any[]),
        ...(subtitleManager.listSubtitleSnapshots() as any[]),
        ...(scrapeManager.listScrapeSnapshots() as any[]),
      ]
      const byKind: Record<string, StatBucket> = {
        scan: emptyBucket(), scrape: emptyBucket(),
        download: emptyBucket(), screenshot: emptyBucket(), compress: emptyBucket(),
        trim: emptyBucket(), subtitle: emptyBucket(),
      }
      const overall = emptyBucket()
      for (const t of all) {
        const rawKind = String(t?.type || '').toLowerCase()
        const kind = byKind[rawKind] ? rawKind : 'download'
        accumulate(byKind[kind], t?.status)
        accumulate(overall, t?.status)
      }
      return { ok: true, data: { ...overall, byKind } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'task:cancel', async (_e, taskId: string) => {
    try {
      if (!taskId) return { ok: false, error: 'taskId required' }
      // 扫描任务取消（最高优先级）
      if (scanManager.getCurrentTask()?.id === taskId) {
        scanManager.cancel()
        return { ok: true }
      }
      // 刮削（同步）任务
      if (scrapeManager.cancelTask(taskId)) return { ok: true }
      // 下载任务
      if (downloadManager.cancelDownload(taskId)) return { ok: true }
      // 截图任务
      if (screenshotManager.cancelTask(taskId)) return { ok: true }
      // 压缩任务
      if (compressManager.cancelTask(taskId)) return { ok: true }
      // 截断任务
      if (trimManager.cancelTask(taskId)) return { ok: true }
      // 字幕任务
      if (subtitleManager.cancelTask(taskId)) return { ok: true }
      return { ok: false, error: 'Task not found' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 全部取消：扫描 + 刮削 + 下载 + 截图 */
  ipcHandle(ipcMain, 'task:cancelAll', async () => {
    try {
      if (scanManager.isRunning()) scanManager.cancel()
      scrapeManager.cancelAll()
      downloadManager.cancelAll()
      screenshotManager.cancelAll()
      compressManager.cancelAll()
      trimManager.cancelAll()
      subtitleManager.cancelAll()
      logService.info('TaskIPC', '[task:cancelAll] 已请求取消全部任务')
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 清空已完成/失败/取消的历史记录（不影响正在跑的任务） */
  ipcHandle(ipcMain, 'task:clearFinished', async () => {
    try {
      let cleared = 0
      cleared += scanManager.clearFinished()
      // BaseManager 提供的"移除已完成"只清 Completed/Failed，补清 Canceled
      const beforeD = (downloadManager.listDownloads() as any[]).length
      downloadManager.removeCompleted()
      cleared += beforeD - (downloadManager.listDownloads() as any[]).length
      const beforeS = (screenshotManager.listTasks() as any[]).length
      screenshotManager.removeCompleted()
      cleared += beforeS - (screenshotManager.listTasks() as any[]).length
      const beforeC = (compressManager.listTasks() as any[]).length
      compressManager.removeCompleted()
      cleared += beforeC - (compressManager.listTasks() as any[]).length
      const beforeT = (trimManager.listTasks() as any[]).length
      trimManager.removeCompleted()
      cleared += beforeT - (trimManager.listTasks() as any[]).length
      // 字幕任务：BaseManager 的 removeCompleted 只清 Completed/Failed，补清 Canceled
      const beforeSub = (subtitleManager.listSubtitleSnapshots() as any[]).length
      subtitleManager.removeCompleted()
      subtitleManager.listHistory().filter(t => t.status === 4).forEach(t => subtitleManager.removeTask(t.id))
      cleared += beforeSub - (subtitleManager.listSubtitleSnapshots() as any[]).length
      return { ok: true, cleared }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 任务日志（任务面板「查看日志」） */
  ipcHandle(ipcMain, 'task:logs', async (_e, taskId: string) => {
    try {
      if (!taskId) return { ok: false, error: 'taskId required' }
      // 先按「是否真正持有该任务」定位归属管理器，再取日志。
      // 旧实现用 `||` 串联各管理器的 getTaskLogs：空数组是 falsy，会一直往后查，
      // 既可能在「找到但无日志」的任务上误命中别的管理器，也无法区分「未找到」与「找到但空」。
      const managers = [
        scanManager, scrapeManager, downloadManager, screenshotManager,
        compressManager, trimManager, subtitleManager,
      ]
      for (const m of managers) {
        if (m.hasTask?.(taskId)) {
          return { ok: true, data: m.getTaskLogs(taskId) }
        }
      }
      return { ok: true, data: [] }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'task:restart', async (_e, taskId: string) => {
    try {
      if (!taskId) return { ok: false, error: 'taskId required' }
      const ok = await downloadManager.restart(taskId)
      if (ok) return { ok: true }
      return { ok: false, error: 'Cannot restart: only download tasks support restart' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 按 id 批量删除任务（从下载/截图/扫描/刮削四类管理器中移除），用于「单独/批量删除失败任务」 */
  ipcHandle(ipcMain, 'task:remove', async (_e, taskIds: string[]) => {
    try {
      const ids = (Array.isArray(taskIds) ? taskIds : []).map(String).filter(Boolean)
      if (!ids.length) return { ok: false, error: 'taskIds required' }
      let removed = 0
      for (const id of ids) {
        if (downloadManager.removeTask(id)) removed++
        else if (screenshotManager.removeTask(id)) removed++
        else if (scanManager.removeTask(id)) removed++
        else if (scrapeManager.removeTask(id)) removed++
        else if (subtitleManager.removeTask(id)) removed++
      }
      return { ok: true, removed }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 继续任务：从历史中按 payload 重建并重新入队（断点续传 / 重新执行） */
  ipcHandle(ipcMain, 'task:resume', async (_e, kind: string, taskId: string) => {
    try {
      if (!kind || !taskId) return { ok: false, error: 'kind & taskId required' }
      let ok = false
      if (kind === 'download') ok = downloadManager.resume(taskId)
      else if (kind === 'screenshot') ok = screenshotManager.resume(taskId)
      else if (kind === 'scrape') ok = scrapeManager.resume(taskId)
      else if (kind === 'scan') ok = scanManager.resume(taskId)
      else if (kind === 'compress') ok = compressManager.resume(taskId)
      else if (kind === 'trim') ok = trimManager.resume(taskId)
      else if (kind === 'subtitle') ok = subtitleManager.resume(taskId)
      if (ok) return { ok: true }
      return { ok: false, error: '任务不存在或无法继续' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
