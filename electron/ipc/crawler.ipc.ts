// crawler.ipc.ts：爬虫 IPC（crawler:fetch/batch + crawler:progress 推送）
import type { BrowserWindow, IpcMain } from 'electron'
import { crawlerService, type WebType, type BatchProgress } from '../services/crawler-service'
import { DBConnection } from '../db/connection'
import { logService } from '../services/log-service'
import { httpPing } from '../utils/net-ping'
import { getR18Config, testR18Connection } from '../services/r18'
import { HAS_VID_SQL, INCOMPLETE_INFO_SQL } from '../db/video-scope'
import { ipcHandle } from '../utils/ipc-utils'

export function registerCrawlerIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null): void {
  ipcHandle(ipcMain, 'crawler:fetch', async (_e, params: { vid: string; webType?: WebType; header?: any }) => {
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
  ipcHandle(ipcMain, 'crawler:batch', async (_e, params: {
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
            HAS_VID_SQL('v'),
          ]
          if (params?.onlyMissing !== false) {
            where.push(INCOMPLETE_INFO_SQL('m', 'v'))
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

  ipcHandle(ipcMain, 'crawler:sites', async () => {
    try {
      const sites = crawlerService.listSupportedSites()
      logService.info('CrawlerIPC', `[crawler:sites] 返回 ${sites.length} 个站点`)
      return { ok: true, data: sites }
    } catch (e: any) {
      logService.error('CrawlerIPC', `[crawler:sites] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 连通性检测（对标 C# Jvedio 设置页「测试」按钮 / CrawlerServer.Available）
   * 对影片刮削站点地址做一次轻量探活，返回 { ok, status, latencyMs, error }。
   * 上层据此映射到 -1 不可用 / 1 可用 / 2 测试中 / 0 未检测。
   */
  ipcHandle(ipcMain, 'crawler:testServer', async (
    _e, params?: { url?: string; cookies?: string },
  ): Promise<{ ok: boolean; data?: { ok: boolean; healthy?: boolean; status: number; latencyMs: number; error?: string } }> => {
    const url = (params?.url || '').trim()
    if (!url) return { ok: false, data: { ok: false, status: 0, latencyMs: 0, error: '地址为空' } }
    // r18 是 PostgreSQL 镜像源，地址形如 postgres://...（来自插件 baseUrl 占位），
    // 其连通性应走本地 PG 连接检测，而非 HTTP 探活（HTTP 探活对 postgres:// 必失败）。
    if (/^postgres:\/\//i.test(url)) {
      try {
        const cfg = getR18Config()
        const r = await testR18Connection(cfg)
        const ok = r.ok === true
        logService.info('CrawlerIPC', `[crawler:testServer] url=${url} 类型=PG 可用=${ok}`)
        return { ok: true, data: { ok, healthy: ok, status: ok ? 1 : 0, latencyMs: 0, error: r.error } }
      } catch (e: any) {
        logService.error('CrawlerIPC', `[crawler:testServer] PG 检测异常 url=${url}：${e?.message || e}`)
        return { ok: true, data: { ok: false, healthy: false, status: 0, latencyMs: 0, error: e?.message || String(e) } }
      }
    }
    try {
      const r = await httpPing(url, { cookies: params?.cookies, timeout: 10 })
      logService.info('CrawlerIPC', `[crawler:testServer] url=${url} 可用=${r.ok} 健康=${r.healthy} status=${r.status} 耗时=${r.latencyMs}ms`)
      return { ok: true, data: r }
    } catch (e: any) {
      logService.error('CrawlerIPC', `[crawler:testServer] 异常 url=${url}：${e?.message || e}`)
      return { ok: true, data: { ok: false, healthy: false, status: 0, latencyMs: 0, error: e?.message || String(e) } }
    }
  })
}
