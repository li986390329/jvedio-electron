// download.ipc.ts：下载 IPC（download:image / download:queue / download:status / download:cancel）
import type { BrowserWindow, IpcMain } from 'electron'
import { downloadService } from '../services/download-service'
import { downloadManager } from '../services/task/download-manager'
import { ipcHandle } from '../utils/ipc-utils'

export function registerDownloadIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null = () => null): void {
  // 下载单张图片（快速）
  ipcHandle(ipcMain, 'download:image', async (_e, params: {
    url: string; savePath?: string; vid?: string; hash?: string; imageType?: number; skipExist?: boolean;
  }) => {
    try {
      if (!params?.url) return { ok: false, error: 'url required' }
      const ok = await downloadService.downloadImage({
        url: params.url,
        savePath: params.savePath,
        vid: params.vid,
        hash: params.hash,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        imageType: params.imageType as any,
        skipExist: params.skipExist ?? true
      })
      return { ok, data: ok }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 加入下载队列
  ipcHandle(ipcMain, 'download:queue', async (_e, params: {
    url: string; savePath?: string; vid?: string; hash?: string; imageType?: number;
  }) => {
    try {
      if (!params?.url) return { ok: false, error: 'url required' }
      const id = downloadService.queueImageDownload({
        url: params.url, savePath: params.savePath, vid: params.vid, hash: params.hash,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        imageType: params.imageType as any
      })
      return { ok: true, data: { taskId: id } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 下载进度广播（轮询 → 事件）
  ipcHandle(ipcMain, 'download:list', async () => {
    try {
      return { ok: true, data: downloadService.listTasks() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 取消任务
  ipcHandle(ipcMain, 'download:cancel', async (_e, taskId: string) => {
    try {
      if (!taskId) return { ok: false, error: 'taskId required' }
      const ok = downloadService.cancelTask(taskId)
      return { ok: true, data: ok }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 等待单个任务完成
  ipcHandle(ipcMain, 'download:wait', async (_e, params: { taskId: string; timeoutMs?: number }) => {
    try {
      if (!params?.taskId) return { ok: false, error: 'taskId required' }
      const ok = await downloadService.waitForTask(params.taskId, params.timeoutMs)
      return { ok: true, data: ok }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 后台定时推送下载进度
  const win = getMainWindow()
  if (win) {
    let timer: NodeJS.Timeout | null = null
    const startTimer = () => {
      if (timer) return
      timer = setInterval(() => {
        const w = getMainWindow()
        if (!w || w.isDestroyed()) { if (timer) { clearInterval(timer); timer = null }; return }
        try {
          const list = downloadManager.listSnapshots()
          if (list.length > 0) w.webContents.send('download:progress', list)
        } catch {}
      }, 800)
    }
    startTimer()
  }
}
