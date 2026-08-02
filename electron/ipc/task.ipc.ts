// task.ipc.ts：任务调度 IPC（task:list/cancel/restart）
import type { BrowserWindow, IpcMain } from 'electron'
import { downloadManager } from '../services/task/download-manager'
import { screenshotManager } from '../services/task/screenshot-manager'
import { scanManager } from '../services/task/scan-manager'

export function registerTaskIpc(ipcMain: IpcMain, _getMainWindow: () => BrowserWindow | null): void {
  // 汇总所有管理器的任务
  ipcMain.handle('task:list', async () => {
    try {
      const downloads = downloadManager.listDownloads()
      const screenshots = screenshotManager.listTasks()
      const scans = scanManager.listTasks()
      return { ok: true, data: [...downloads, ...screenshots, ...scans] }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('task:cancel', async (_e, taskId: string) => {
    try {
      if (!taskId) return { ok: false, error: 'taskId required' }
      // 扫描任务取消（最高优先级）
      if (scanManager.getCurrentTask()?.id === taskId) {
        scanManager.cancel()
        return { ok: true }
      }
      // 下载任务
      if (downloadManager.cancelDownload(taskId)) return { ok: true }
      // 截图任务
      if (screenshotManager.cancelTask(taskId)) return { ok: true }
      return { ok: false, error: 'Task not found' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('task:restart', async (_e, taskId: string) => {
    try {
      if (!taskId) return { ok: false, error: 'taskId required' }
      const ok = await downloadManager.restart(taskId)
      if (ok) return { ok: true }
      return { ok: false, error: 'Cannot restart: only download tasks support restart' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
