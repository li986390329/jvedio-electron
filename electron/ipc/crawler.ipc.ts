// crawler.ipc.ts：爬虫 IPC（crawler:fetch/batch + crawler:progress 推送）
import type { BrowserWindow, IpcMain } from 'electron'
import { crawlerService, type WebType, type BatchProgress } from '../services/crawler-service'

export function registerCrawlerIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('crawler:fetch', async (_e, params: { vid: string; webType?: WebType; header?: any }) => {
    try {
      const vid = params?.vid?.trim()
      if (!vid) return { ok: false, error: 'vid required' }
      const result = params.webType
        ? await crawlerService.fetch(params.webType, { vid, header: params.header })
        : await crawlerService.autoFetch(vid, params.header)
      return { ok: result.success, data: result, error: result.error }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('crawler:batch', async (_e, params: { items: { vid: string; webType?: WebType }[]; header?: any }) => {
    try {
      const items = params?.items || []
      if (!items.length) return { ok: false, error: 'items required' }
      const win = getMainWindow()
      const results = await crawlerService.fetchBatch(
        items,
        params.header,
        (p: BatchProgress) => {
          if (win && !win.isDestroyed()) {
            win.webContents.send('crawler:progress', p)
          }
        }
      )
      return { ok: true, data: results }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('crawler:sites', async () => {
    try {
      return { ok: true, data: crawlerService.listSupportedSites() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
