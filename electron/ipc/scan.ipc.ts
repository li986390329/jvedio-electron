// scan.ipc.ts：扫描 IPC（scan:start/cancel + 事件推送 scan:progress/scan:complete）
import type { BrowserWindow, IpcMain } from 'electron'
import { scanManager } from '../services/task/scan-manager'
import type { ScanProgress, ScanTaskParams } from '../services/task/scan-manager'

export function registerScanIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('scan:start', async (_event, params: ScanTaskParams & { scanPaths?: string[]; dbId?: number; paths?: string[] }) => {
    try {
      // 【问题 2/3 修复】同时兼容前端传的 paths（主流程）和 scanPaths（别名）
      const scanPaths: string[] = Array.isArray(params?.scanPaths) && params.scanPaths.length
        ? params.scanPaths
        : Array.isArray(params?.paths) && (params as any).paths.length
          ? (params as any).paths as string[]
          : []

      const dbId = typeof params?.dbId === 'number'
        ? params.dbId
        : (typeof (params as any)?.DBId === 'number' ? (params as any).DBId as number : NaN)

      if (typeof dbId !== 'number' || Number.isNaN(dbId) || dbId <= 0) {
        return { ok: false, error: 'dbId (正整数) 必填，请先选择或创建一个数据库' }
      }
      // 允许 scanPaths 为空（由 scan-manager 内部回落到 DB.ScanPath / Config 中的路径），
      // 但若确实无任何路径也会在后续抛错，这里只做"字段存在"的宽松校验
      if (!Array.isArray(scanPaths)) {
        return { ok: false, error: 'scanPaths/paths 必须是字符串数组' }
      }

      if (scanManager.isRunning()) {
        return { ok: false, error: '已有扫描任务在运行' }
      }

      const win = getMainWindow()

      void scanManager.start(
        {
          scanPaths,
          dbId,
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
