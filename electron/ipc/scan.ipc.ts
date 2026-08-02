// scan.ipc.ts：扫描 IPC（scan:start/cancel + 事件推送 scan:progress/scan:complete）
import type { BrowserWindow, IpcMain } from 'electron'
import { scanManager } from '../services/task/scan-manager'
import type { ScanProgress, ScanTaskParams } from '../services/task/scan-manager'

export function registerScanIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('scan:start', async (_event, params: ScanTaskParams & { scanPaths?: string[]; dbId?: number }) => {
    try {
      if (!params?.scanPaths?.length || typeof params.dbId !== 'number') {
        return { ok: false, error: 'scanPaths (string[]) and dbId (number) are required' }
      }

      if (scanManager.isRunning()) {
        return { ok: false, error: '已有扫描任务在运行' }
      }

      const win = getMainWindow()

      void scanManager.start(
        {
          scanPaths: params.scanPaths,
          dbId: params.dbId,
          dataType: params.dataType ?? 0,
          minFileSize: params.minFileSize ?? 0,
          fetchVID: params.fetchVID ?? true,
          scanNfo: params.scanNfo ?? true
        },
        (p: ScanProgress) => {
          if (win && !win.isDestroyed()) {
            win.webContents.send('scan:progress', {
              progress: p.progress,
              msg: p.message,
              phase: p.phase,
              currentFile: p.currentFile,
              totalFound: p.totalFound, newAdded: p.newAdded,
              updated: p.updated, skipped: p.skipped
            })
          }
        }
      ).then((result) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('scan:complete', { ok: true, result })
        }
      }).catch((e) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('scan:complete', { ok: false, error: e?.message || String(e) })
        }
      })

      return { ok: true, taskId: scanManager.getCurrentTask()?.id }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('scan:cancel', async () => {
    try {
      scanManager.cancel()
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
