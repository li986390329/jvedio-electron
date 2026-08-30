// crawler.ipc.ts：爬虫 IPC（crawler:fetch/batch + crawler:progress 推送）
import type { BrowserWindow, IpcMain } from 'electron'
import { crawlerService, type WebType, type BatchProgress } from '../services/crawler-service'
import { DBConnection } from '../db/connection'
import { logService } from '../services/log-service'

export function registerCrawlerIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('crawler:fetch', async (_e, params: { vid: string; webType?: WebType; header?: any }) => {
    const t0 = Date.now()
    logService.info('CrawlerIPC', `[crawler:fetch] 收到请求 vid=${params?.vid} webType=${params?.webType || 'auto'}`)
    try {
      const vid = params?.vid?.trim()
      if (!vid) {
        logService.warn('CrawlerIPC', '[crawler:fetch] vid 为空，拒绝')
        return { ok: false, error: 'vid required' }
      }
      const result = params.webType
        ? await crawlerService.fetch(params.webType, { vid, header: params.header })
        : await crawlerService.autoFetch(vid, params.header)
      logService.info('CrawlerIPC', `[crawler:fetch] 完成 vid=${vid} ok=${result.success} 耗时=${Date.now() - t0}ms${result.error ? ` 错误=${result.error}` : ''} 日志${result.logs?.length || 0}条`)
      return { ok: result.success, data: result, error: result.error }
    } catch (e: any) {
      logService.error('CrawlerIPC', `[crawler:fetch] 异常 vid=${params?.vid} 耗时=${Date.now() - t0}ms：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 批量抓取（只抓信息、不入库；要入库+下载图片请用 scrape:batch）
   * 兼容两种入参：
   *   1) { items: [{ vid, webType }], header }
   *   2) { dbId, onlyMissing, site } —— 由主进程从库中挑出待刮削的 VID
   * 【修复】此前只认第 1 种，而 SettingsView 一直传第 2 种，导致必然返回 'items required'
   */
  ipcMain.handle('crawler:batch', async (_e, params: {
    items?: { vid: string; webType?: WebType }[]
    dbId?: number
    onlyMissing?: boolean
    limit?: number
    header?: any
  }) => {
    const t0 = Date.now()
    try {
      let items = (params?.items || []).filter(i => i && i.vid)

      // 入参 2：从库中挑选待刮削的 VID
      if (!items.length && params?.dbId) {
        try {
          const db = DBConnection.getDatasDB()
          const where = [
            'm.DBId=@dbId',
            'm.DataType=0',
            "v.VID IS NOT NULL AND v.VID<>''",
          ]
          if (params?.onlyMissing !== false) {
            where.push(`(m.Title IS NULL OR m.Title='' OR v.WebUrl IS NULL OR v.WebUrl='' OR v.ImageUrls IS NULL OR v.ImageUrls='')`)
          }
          const lim = params?.limit && params.limit > 0 ? `LIMIT ${Math.floor(params.limit)}` : ''
          const rows = db.prepare(`SELECT v.VID FROM metadata m
            INNER JOIN metadata_video v ON v.DataID=m.DataID
            WHERE ${where.join(' AND ')} ORDER BY m.DataID DESC ${lim}`)
            .all({ dbId: Number(params.dbId) }) as { VID: string }[]
          items = rows.map(r => ({ vid: r.VID }))
        } catch (e: any) {
          logService.error('CrawlerIPC', `[crawler:batch] 从库中挑选失败：${e?.message || e}`)
        }
      }

      logService.info('CrawlerIPC', `[crawler:batch] 收到请求 共 ${items.length} 条`)
      if (!items.length) return { ok: true, data: [], count: 0, message: '没有需要抓取的影片' }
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
      logService.info('CrawlerIPC', `[crawler:batch] 完成 共 ${items.length} 条，成功 ${results.filter(r => r.success).length} 条，耗时=${Date.now() - t0}ms`)
      return { ok: true, data: results }
    } catch (e: any) {
      logService.error('CrawlerIPC', `[crawler:batch] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('crawler:sites', async () => {
    try {
      const sites = crawlerService.listSupportedSites()
      logService.info('CrawlerIPC', `[crawler:sites] 返回 ${sites.length} 个站点`)
      return { ok: true, data: sites }
    } catch (e: any) {
      logService.error('CrawlerIPC', `[crawler:sites] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
