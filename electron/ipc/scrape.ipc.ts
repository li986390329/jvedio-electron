// scrape.ipc.ts：刮削全链路 IPC（抓取 → 入库 → 下载图片 → 演员 → 预览图）
// 对标 C# DownLoadTask.DoWork 七步；任务走 ScrapeManager 调度器（并发2/间隔3s/每5个停10s）
import type { BrowserWindow, IpcMain } from 'electron'
import { scrapeManager } from '../services/task/scrape-manager'
import type { ScrapeSnapshot } from '../services/task/scrape-manager'
import type { WebType } from '../services/crawler-service'
import { DBConnection } from '../db/connection'
import { logService } from '../services/log-service'

// 前端可能传站点显示名（如 'JavBus'），归一化为 webType
const SITE_ALIAS: Record<string, WebType> = {
  javbus: 'bus', bus: 'bus',
  javdb: 'db', db: 'db',
  javlibrary: 'library', library: 'library',
  fc2: 'fc2', fc2adult: 'fc2',
}

function normalizeWebType(site?: string, webType?: WebType): WebType | undefined {
  if (webType && SITE_ALIAS[String(webType).toLowerCase()]) return SITE_ALIAS[String(webType).toLowerCase()]
  if (site) {
    const key = String(site).toLowerCase().replace(/[\s_-]/g, '')
    if (SITE_ALIAS[key]) return SITE_ALIAS[key]
  }
  return undefined  // 交给 autoFetch 自动选站
}

function push(win: BrowserWindow | null, channel: string, payload: unknown): void {
  try {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  } catch { /* 窗口已销毁 */ }
}

export function registerScrapeIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null): void {
  // ---- 事件转发到渲染进程（只绑一次，用静态标记防重复注册）----
  const g = globalThis as any
  if (!g.__scrapeHooksBound) {
    g.__scrapeHooksBound = true
    scrapeManager.onTaskProgress = (s: ScrapeSnapshot) => {
      logService.debug('ScrapeIPC', `[progress] ${s.vid || s.dataId} ${s.progress}% ${s.message}`)
      push(getMainWindow(), 'scrape:progress', s)
    }
    scrapeManager.onTaskInfoSaved = (dataId: number) => {
      logService.info('ScrapeIPC', `[infoSaved] DataID=${dataId}`)
      push(getMainWindow(), 'scrape:infoSaved', { dataId })
    }
    scrapeManager.onTaskPreview = (dataId: number, filePath: string) => {
      push(getMainWindow(), 'scrape:preview', { dataId, filePath })
    }
    scrapeManager.onTaskDone = (s: ScrapeSnapshot) => {
      logService.info('ScrapeIPC', `[done] ${s.vid || s.dataId} ok=${s.success} 耗时=${s.elapsedMs}ms ${s.message || ''}`)
      push(getMainWindow(), 'scrape:done', s)
    }
  }

  // ---- 单条刮削 ----
  ipcMain.handle('scrape:start', async (_e, params: {
    dataId?: number
    vid?: string
    dbId?: number
    site?: string
    webType?: WebType
    overrideInfo?: boolean
    downloadPreview?: boolean
  }) => {
    const t0 = Date.now()
    try {
      let dataId = Number(params?.dataId)
      const dbId = Number(params?.dbId) || 0

      // 没有 DataID 时按 VID 回查（渲染层通常只持有 VID）
      if ((!dataId || isNaN(dataId)) && params?.vid) {
        dataId = resolveDataIdByVid(params.vid, dbId)
      }
      if (!dataId || isNaN(dataId)) {
        return { ok: false, error: 'dataId or vid required' }
      }

      const webType = normalizeWebType(params?.site, params?.webType)
      const taskId = scrapeManager.start({
        dataId,
        dbId,
        vid: params?.vid,
        webType,
        overrideInfo: params?.overrideInfo,
        downloadPreview: params?.downloadPreview ?? false,
      })
      logService.info('ScrapeIPC', `[scrape:start] DataID=${dataId} VID=${params?.vid || '-'} webType=${webType || 'auto'} taskId=${taskId}`)
      return { ok: true, taskId, dataId, elapsedMs: Date.now() - t0 }
    } catch (e: any) {
      logService.error('ScrapeIPC', `[scrape:start] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // ---- 批量刮削 ----
  // 兼容两种入参：显式 dataIds，或 { dbId, onlyMissing } 由主进程自行挑选
  ipcMain.handle('scrape:batch', async (_e, params: {
    dbId?: number
    dataIds?: number[]
    site?: string
    webType?: WebType
    onlyMissing?: boolean
    overrideInfo?: boolean
    downloadPreview?: boolean
    limit?: number
  }) => {
    const t0 = Date.now()
    try {
      const dbId = Number(params?.dbId) || 0
      let dataIds = (params?.dataIds || []).map(Number).filter(n => !isNaN(n) && n > 0)

      if (!dataIds.length) {
        if (!dbId) return { ok: false, error: 'dbId or dataIds required' }
        dataIds = pickDataIds(dbId, params?.onlyMissing !== false, params?.limit)
      }
      if (!dataIds.length) {
        return { ok: true, taskIds: [], count: 0, message: '没有需要刮削的影片' }
      }

      const webType = normalizeWebType(params?.site, params?.webType)
      const taskIds = scrapeManager.startBatch(dataIds.map(dataId => ({
        dataId, dbId, webType,
        overrideInfo: params?.overrideInfo,
        downloadPreview: params?.downloadPreview ?? false,
      })))
      logService.info('ScrapeIPC', `[scrape:batch] DB=${dbId} 共 ${dataIds.length} 条 webType=${webType || 'auto'}`)
      return { ok: true, taskIds, count: dataIds.length, elapsedMs: Date.now() - t0 }
    } catch (e: any) {
      logService.error('ScrapeIPC', `[scrape:batch] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // ---- 列表 / 取消 ----
  ipcMain.handle('scrape:list', async () => {
    return { ok: true, data: scrapeManager.listScrapeSnapshots() }
  })

  ipcMain.handle('scrape:cancel', async (_e, params?: { taskId?: string; all?: boolean }) => {
    if (params?.all) {
      scrapeManager.cancelAll()
      return { ok: true }
    }
    if (!params?.taskId) return { ok: false, error: 'taskId required' }
    return { ok: scrapeManager.cancelTask(params.taskId) }
  })
}

/** 按 VID 查 DataID（渲染层常只持有 VID） */
function resolveDataIdByVid(vid: string, dbId: number): number {
  try {
    const db = DBConnection.getDatasDB()
    const sql = `SELECT m.DataID FROM metadata m
      INNER JOIN metadata_video v ON v.DataID=m.DataID
      WHERE v.VID=? COLLATE NOCASE ${dbId ? 'AND m.DBId=?' : ''}
      ORDER BY m.DataID DESC LIMIT 1`
    const row = dbId
      ? db.prepare(sql).get(vid, dbId) as { DataID: number } | undefined
      : db.prepare(sql).get(vid) as { DataID: number } | undefined
    return row ? Number(row.DataID) : NaN
  } catch {
    return NaN
  }
}

/**
 * 挑选待刮削的 DataID
 * onlyMissing=true 时只挑信息不全的（C# Video.ToDownload()：Title/WebUrl/ImageUrls 任一为空）
 */
function pickDataIds(dbId: number, onlyMissing: boolean, limit?: number): number[] {
  const db = DBConnection.getDatasDB()
  const where = [
    'm.DBId=@dbId',
    "m.DataType=0",
    "v.VID IS NOT NULL AND v.VID<>''",
    // 【新增】已标记为「不需要同步」的影片不再纳入批量刮削
    '(m.HideSync IS NULL OR m.HideSync=0)',
  ]
  if (onlyMissing) {
    where.push(`(m.Title IS NULL OR m.Title='' OR v.WebUrl IS NULL OR v.WebUrl='' OR v.ImageUrls IS NULL OR v.ImageUrls='')`)
  }
  const lim = limit && limit > 0 ? `LIMIT ${Math.floor(limit)}` : ''
  const sql = `SELECT m.DataID FROM metadata m
    INNER JOIN metadata_video v ON v.DataID=m.DataID
    WHERE ${where.join(' AND ')}
    ORDER BY m.DataID DESC ${lim}`
  return (db.prepare(sql).all({ dbId }) as { DataID: number }[]).map(r => Number(r.DataID))
}
