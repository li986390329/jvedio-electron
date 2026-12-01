// scrape.ipc.ts：刮削全链路 IPC（抓取 → 入库 → 下载图片 → 演员 → 预览图）
// 对标 C# DownLoadTask.DoWork 七步；任务走 ScrapeManager 调度器（并发2/间隔3s/每5个停10s）
import type { BrowserWindow, IpcMain } from 'electron'
import { scrapeManager } from '../services/task/scrape-manager'
import type { ScrapeSnapshot } from '../services/task/scrape-manager'
import type { WebType } from '../services/crawler-service'
import { DBConnection } from '../db/connection'
import { logService } from '../services/log-service'
import { configService } from '../services/config-service'
import { HAS_VID_SQL, INCOMPLETE_INFO_SQL, EFFECTIVE_HIDE_SQL } from '../db/video-scope'
import { ipcHandle } from '../utils/ipc-utils'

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
  ipcHandle(ipcMain, 'scrape:start', async (_e, params: {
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
      return { ok: true, data: { taskId, dataId, elapsedMs: Date.now() - t0 } }
    } catch (e: any) {
      logService.error('ScrapeIPC', `[scrape:start] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // ---- 批量刮削 ----
  // 兼容两种入参：显式 dataIds，或 { dbId, onlyMissing } 由主进程自行挑选
  ipcHandle(ipcMain, 'scrape:batch', async (_e, params: {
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

      // 入队目标（DataID + VID）：VID 让任务名从入队起就是番号而非 #DataID
      let targets: { dataId: number; vid: string }[] = []
      if (!dataIds.length) {
        if (!dbId) return { ok: false, error: 'dbId or dataIds required' }
        targets = pickScrapeTargets(dbId, params?.onlyMissing !== false, params?.limit)
      } else {
        targets = resolveTargets(dbId, dataIds)
      }
      if (!targets.length) {
        return { ok: true, data: { taskIds: [], count: 0, message: '没有需要刮削的影片' } }
      }

      const webType = normalizeWebType(params?.site, params?.webType)
      const taskIds = scrapeManager.startBatch(targets.map(t => ({
        dataId: t.dataId,
        vid: t.vid,
        dbId,
        webType,
        overrideInfo: params?.overrideInfo,
        downloadPreview: params?.downloadPreview ?? false,
      })))
      logService.info('ScrapeIPC', `[scrape:batch] DB=${dbId} 候选 ${targets.length} 条，实际入队 ${taskIds.length} 条（重复已跳过）webType=${webType || 'auto'}`)
      // 标准信封 { ok, data }：此前是扁平的 { ok, taskIds, count }，与契约声明不一致，
      // 新调用方照契约写 data.count 会取到 undefined。
      return { ok: true, data: { taskIds, count: taskIds.length, elapsedMs: Date.now() - t0 } }
    } catch (e: any) {
      logService.error('ScrapeIPC', `[scrape:batch] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // ---- 列表 / 取消 ----
  ipcHandle(ipcMain, 'scrape:list', async () => {
    return { ok: true, data: scrapeManager.listScrapeSnapshots() }
  })

  ipcHandle(ipcMain, 'scrape:cancel', async (_e, params?: { taskId?: string; all?: boolean }) => {
    if (params?.all) {
      scrapeManager.cancelAll()
      return { ok: true }
    }
    if (!params?.taskId) return { ok: false, error: 'taskId required' }
    return { ok: scrapeManager.cancelTask(params.taskId) }
  })

  // 运行中实时调整同步（补全）并发数：立即生效，调度器按新上限补/收任务
  ipcHandle(ipcMain, 'scrape:setConcurrency', async (_e, n?: number) => {
    const v = Math.max(1, Math.min(16, Math.floor(Number(n) || 2)))
    scrapeManager.setConcurrency(v)
    try { configService.set('ScrapeConfig.Concurrency', v) } catch { /* 持久化失败不影响本次生效 */ }
    return { ok: true, data: { concurrency: v } }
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
 * 挑选待刮削的影片（DataID + VID）
 * onlyMissing=true 时只挑「信息残缺」的，口径统一走 INCOMPLETE_INFO_SQL：
 * 标题为空 / 标题仍是番号 / 没有发行日期 / 缺 WebUrl / 缺预览图地址
 *
 * 【修复】此前只 SELECT m.DataID，入队时没有番号 → 任务名退化成「刮削: #1977」。
 * 现在把 v.VID 一并选出，任务名从入队那一刻起就是「刮削: ABC-123」。
 */
function pickScrapeTargets(dbId: number, onlyMissing: boolean, limit?: number): { dataId: number; vid: string; fails: number }[] {
  const db = DBConnection.getDatasDB()
  const where = [
    'm.DBId=@dbId',
    "m.DataType=0",
    HAS_VID_SQL('v'),
    // 当天已失败 3 次的影片当天不再请求；跨天自动恢复（与扫描新增同口径）
    EFFECTIVE_HIDE_SQL('m'),
  ]
  if (onlyMissing) {
    where.push(INCOMPLETE_INFO_SQL('m', 'v'))
  }
  const lim = limit && limit > 0 ? `LIMIT ${Math.floor(limit)}` : ''
  // 【优先级】失败次数越多越靠后（SyncFailCount 升序）：限量入队时不占用名额，
  // 反复失败的只在其余都补完后才轮到（与 scan-service.filterUnsynced 同一口径）
  const sql = `SELECT m.DataID, v.VID, COALESCE(m.SyncFailCount,0) AS Fails FROM metadata m
    INNER JOIN metadata_video v ON v.DataID=m.DataID
    WHERE ${where.join(' AND ')}
    ORDER BY COALESCE(m.SyncFailCount,0) ASC, m.DataID DESC ${lim}`
  return (db.prepare(sql).all({ dbId }) as { DataID: number; VID: string; Fails: number }[])
    .map(r => ({
      dataId: Number(r.DataID),
      vid: String(r.VID || '').trim(),
      fails: Number(r.Fails || 0),
    }))
}

/** 调用方显式给了 dataIds 时，补查 VID 以便任务名可读（查不到则留空，任务名回退 #DataID） */
function resolveTargets(dbId: number, dataIds: number[]): { dataId: number; vid: string; fails: number }[] {
  const ids = (dataIds || []).map(Number).filter(n => !isNaN(n) && n > 0)
  if (!ids.length) return []
  try {
    const db = DBConnection.getDatasDB()
    const ph = ids.map(() => '?').join(',')
    const sql = `SELECT m.DataID, v.VID, COALESCE(m.SyncFailCount,0) AS Fails FROM metadata m
      INNER JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DataID IN (${ph}) ${dbId ? 'AND m.DBId=?' : ''}
      ORDER BY COALESCE(m.SyncFailCount,0) ASC, m.DataID DESC`
    const args: any[] = dbId ? [...ids, dbId] : ids
    return (db.prepare(sql).all(...args) as { DataID: number; VID: string; Fails: number }[])
      .map(r => ({
        dataId: Number(r.DataID),
        vid: String(r.VID || '').trim(),
        fails: Number(r.Fails || 0),
      }))
  } catch {
    return ids.map(n => ({ dataId: n, vid: '', fails: 0 }))
  }
}
