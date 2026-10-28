// scan.ipc.ts：扫描 IPC（scan:start/cancel + scan:new + 事件推送 scan:progress/scan:complete）
import type { BrowserWindow, IpcMain } from 'electron'
import { scanManager, normalizeSite } from '../services/task/scan-manager'
import type { ScanProgress, ScanTaskParams } from '../services/task/scan-manager'
import { scrapeManager } from '../services/task/scrape-manager'
import { scanService } from '../services/scan-service'
import { autoScanScheduler } from '../services/auto-scan-scheduler'
import { logService } from '../services/log-service'
import { ipcHandle } from '../utils/ipc-utils'

/** 防止「扫描新增」并发：它是同步查询+入队，瞬间完成后才允许下一次 */
let scanningNew = false

export function registerScanIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null): void {
  ipcHandle(ipcMain, 'scan:start', async (_event, params: ScanTaskParams & {
    scanPaths?: string[]; dbId?: number; paths?: string[];
    /** 扫描入库后自动同步未同步影片（默认 false，由前端显式开启） */
    autoSync?: boolean;
    autoSyncOptions?: { overrideInfo?: boolean; downloadPreview?: boolean; site?: string; limit?: number; onlyNew?: boolean };
  }) => {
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
      const autoSync = !!params?.autoSync
      logService.info('ScanIPC', `[scan:start] DB=${dbId} 路径数=${scanPaths.length} autoSync=${autoSync}`)

      void scanManager.start(
        {
          scanPaths,
          dbId,
          dataType: params.dataType ?? 0,
          minFileSize: params.minFileSize ?? 0,
          fetchVID: params.fetchVID ?? true,
          scanNfo: params.scanNfo ?? true,
          autoSync,
          autoSyncOptions: params.autoSyncOptions,
        },
        (p: ScanProgress) => {
          if (win && !win.isDestroyed()) {
            win.webContents.send('scan:progress', {
              progress: p.progress,
              msg: p.message,
              phase: p.phase,
              currentFile: p.currentFile,
              totalFound: p.totalFound, newAdded: p.newAdded,
              updated: p.updated, skipped: p.skipped,
              syncedQueued: p.syncedQueued,
            })
          }
        }
      ).then((result) => {
        logService.info('ScanIPC', `[scan:complete] 新增${result.newAdded} 更新${result.updated} 跳过${result.skipped} 同步入队${result.syncedQueued}`)
        if (win && !win.isDestroyed()) {
          win.webContents.send('scan:complete', { ok: true, result })
        }
      }).catch((e) => {
        logService.error('ScanIPC', `[scan:fail] ${e?.message || e}`)
        if (win && !win.isDestroyed()) {
          win.webContents.send('scan:complete', { ok: false, error: e?.message || String(e) })
        }
      })

      return { ok: true, data: { taskId: scanManager.getCurrentTask()?.id } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'scan:cancel', async () => {
    try {
      scanManager.cancel()
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 已扫描目录列表（记录扫描过的文件夹） */
  ipcHandle(ipcMain, 'scan:folders', async (_event, params: { dbId: number }) => {
    try {
      const dbId = Number(params?.dbId)
      if (!dbId) return { ok: false, error: 'dbId 必填' }
      return { ok: true, data: scanService.listScanFolders(dbId) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 移除一条已扫描目录记录 */
  ipcHandle(ipcMain, 'scan:folderRemove', async (_event, params: { dbId: number; folder: string }) => {
    try {
      const dbId = Number(params?.dbId)
      if (!dbId || !params?.folder) return { ok: false, error: 'dbId / folder 必填' }
      scanService.removeScanFolder(dbId, String(params.folder))
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 批量设置「已扫描目录」的自动扫描标记（folders 为空 = 该库全部目录） */
  ipcHandle(ipcMain, 'scan:folderAuto', async (_event, params: {
    dbId: number; folders: string[]; auto: boolean
  }) => {
    try {
      const dbId = Number(params?.dbId)
      if (!dbId) return { ok: false, error: 'dbId 必填' }
      const changed = scanService.setFoldersAutoScan(
        dbId, Array.isArray(params?.folders) ? params.folders : [], !!params?.auto)
      return { ok: true, changed }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 自动扫描状态（配置 + 上次/下次运行 + 是否运行中） */
  ipcHandle(ipcMain, 'scan:autoStatus', async () => ({ ok: true, data: autoScanScheduler.status() }))

  /** 某库勾选了「自动扫描」的目录列表（含未扫描过、仅勾选的配置目录） */
  ipcHandle(ipcMain, 'scan:autoFolders', async (_event, params: { dbId: number }) => {
    try {
      const dbId = Number(params?.dbId)
      if (!dbId) return { ok: true, data: [] }
      const group = scanService.listAutoScanFolders(dbId).find(g => g.dbId === dbId)
      return { ok: true, data: group ? group.folders : [] }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 更新自动扫描配置：{ enabled?, mode?, time?, intervalHours?, autoSync? } */
  ipcHandle(ipcMain, 'scan:autoConfig', async (_event, patch: {
    enabled?: boolean; mode?: 'daily' | 'interval'; time?: string;
    intervalHours?: number; autoSync?: boolean;
  }) => {
    try {
      const p: Record<string, any> = {}
      if (typeof patch?.enabled === 'boolean') p.AutoScanEnabled = patch.enabled
      if (patch?.mode) p.AutoScanMode = patch.mode
      if (patch?.time) p.AutoScanTime = patch.time
      if (typeof patch?.intervalHours === 'number') p.AutoScanIntervalHours = patch.intervalHours
      if (typeof patch?.autoSync === 'boolean') p.AutoScanAutoSync = patch.autoSync
      return { ok: true, data: autoScanScheduler.updateConfig(p as any) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 立即执行一次后台自动扫描 */
  ipcHandle(ipcMain, 'scan:autoRun', async () => {
    try {
      const r = await autoScanScheduler.runNow('手动')
      return r.ok ? { ok: true, data: autoScanScheduler.status() } : { ok: false, error: r.error }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 重复记录：同 VID / 同 Hash 下存在多个不同本地路径的影片 */
  ipcHandle(ipcMain, 'scan:duplicates', async (_event, params: { dbId: number }) => {
    try {
      const dbId = Number(params?.dbId)
      if (!dbId) return { ok: false, error: 'dbId 必填' }
      const groups = scanService.findDuplicateGroups(dbId)
      return { ok: true, data: groups, count: groups.length }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 选择保留哪个：保留 keepDataId，其余候选清空路径（自动隐藏） */
  ipcHandle(ipcMain, 'scan:resolveDuplicate', async (_event, params: {
    dbId: number; keepDataId: number; otherDataIds: number[]; keepPath?: string
  }) => {
    try {
      const dbId = Number(params?.dbId)
      const keepDataId = Number(params?.keepDataId)
      if (!dbId || !keepDataId) return { ok: false, error: 'dbId / keepDataId 必填' }
      const r = scanService.resolveDuplicate(dbId, keepDataId, Array.isArray(params?.otherDataIds) ? params!.otherDataIds.map(Number) : [], params?.keepPath)
      return r.ok ? { ok: true } : { ok: false, error: r.error }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 批量解决重复记录（「应用全部」）：单次事务处理多组，避免逐组 IPC 往返 */
  ipcHandle(ipcMain, 'scan:resolveDuplicates', async (_event, params: {
    dbId: number; items: { keepDataId: number; otherDataIds: number[] }[]
  }) => {
    try {
      const dbId = Number(params?.dbId)
      const items = Array.isArray(params?.items) ? params!.items : []
      if (!dbId) return { ok: false, error: 'dbId 必填' }
      if (!items.length) return { ok: true, data: { resolved: 0 } }
      const r = scanService.resolveDuplicates(dbId, items)
      return r.ok ? { ok: true, data: { resolved: r.resolved } } : { ok: false, error: r.error }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 校验本地文件：检查磁盘文件是否还在，回填 PathExist，返回统计 */
  ipcHandle(ipcMain, 'scan:verify', async (_event, params: { dbId: number }) => {
    try {
      const dbId = Number(params?.dbId)
      if (!dbId) return { ok: false, error: 'dbId 必填' }
      return { ok: true, data: scanService.verifyLocalFiles(dbId) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 清理失效路径：文件已不在磁盘上的记录，清空其 Path（PathExist=0），
   * 使其从列表（默认 hideNoPath=true）中消失；不删记录，信息保留可重新关联。
   */
  ipcHandle(ipcMain, 'scan:clearMissing', async (_event, params: { dbId: number }) => {
    try {
      const dbId = Number(params?.dbId)
      if (!dbId) return { ok: false, error: 'dbId 必填' }
      return { ok: true, data: scanService.clearMissingPaths(dbId) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * scan:new —— 扫描新增（仅库内未同步影片，自动同步）
   * 与 scan:start（遍历文件系统）不同：
   *  1. 不扫描目录，只查询库中「信息缺失」的影片（WebUrl/ImageUrls/Title 为空）；
   *  2. 查询到后立刻把这批未同步影片投进刮削队列「自动同步内容」；
   *  3. 弹窗里配置的是「同步项的参数」（站点 / 覆盖 / 预览图 / 上限）。
   * 进度通过 scan:progress / scan:complete 推送，复用 ScanProgressDialog + 任务面板。
   */
  ipcHandle(ipcMain, 'scan:new', async (_event, params: {
    dbId: number;
    site?: string;
    overrideInfo?: boolean;
    downloadPreview?: boolean;
    limit?: number;
    /** 是否把「已放弃同步（连续失败）但信息仍残缺」的影片重新放回队列 */
    retryAbandoned?: boolean;
  }) => {
    try {
      const dbId = typeof params?.dbId === 'number' ? params.dbId : NaN
      if (typeof dbId !== 'number' || Number.isNaN(dbId) || dbId <= 0) {
        return { ok: false, error: 'dbId (正整数) 必填，请先选择或创建一个数据库' }
      }
      if (scanningNew) {
        return { ok: false, error: '已有「扫描新增」任务在运行' }
      }
      const win = getMainWindow()
      scanningNew = true
      const emit = (p: Record<string, any>) => {
        if (win && !win.isDestroyed()) win.webContents.send('scan:progress', p)
      }
      try {
        // 阶段1: 扫描未同步影片（仅查库，不碰文件系统）
        emit({ phase: 'find', progress: 10, msg: '正在扫描未同步影片...' })
        // 用户显式勾选「重试已放弃」时，先把信息仍残缺的 HideSync 影片解封
        let revived = 0
        if (params.retryAbandoned) {
          revived = scanService.resetAbandonedSync(dbId)
          if (revived > 0) emit({ phase: 'find', progress: 20, msg: `已重新纳入 ${revived} 部曾放弃同步的影片` })
        }
        let rows = scanService.filterUnsynced(dbId)
        const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.floor(params.limit) : 0
        if (limit > 0 && rows.length > limit) rows = rows.slice(0, limit)
        // 曾失败的排在队列最后（按 SyncFailCount 升序），提示用户这部分最后才重试
        const retryLater = rows.filter(r => (r.fails || 0) > 0).length
        emit({
          phase: 'find', progress: 50,
          msg: `找到 ${rows.length} 部未同步影片` + (retryLater ? `（其中 ${retryLater} 部曾失败，已排在最后重试）` : ''),
          totalFound: rows.length, revived,
        })

        if (!rows.length) {
          emit({ phase: 'done', progress: 100, msg: '没有需要同步的影片（库中影片均已同步）', syncedQueued: 0, totalFound: 0 })
          if (win && !win.isDestroyed()) {
            win.webContents.send('scan:complete', { ok: true, result: { newAdded: 0, skipped: 0, syncedQueued: 0 } })
          }
          // 标准信封 { ok, data }：此前这里返回扁平的 { ok, syncedQueued }，
          // 渲染层却按契约读 data.syncedQueued（SideBar 一度读 result.syncedQueued），
          // 两条路都取不到值 —— 表现为「明明入队了 100 部，却提示没有需要同步的影片」。
          return { ok: true, data: { syncedQueued: 0 } }
        }

        // 阶段2: 自动同步（投进刮削队列，进度在任务面板实时可见）
        emit({ phase: 'sync', progress: 70, msg: '正在自动同步未同步影片...' })
        const webType = normalizeSite(params.site)
        // vid 一并传入：任务名直接是「刮削: ABC-123」，等待中也能看出是哪部片
        const taskIds = scrapeManager.startBatch(rows.map(r => ({
          dataId: r.dataId,
          vid: r.vid,
          dbId,
          webType,
          overrideInfo: !!params.overrideInfo,
          downloadPreview: !!params.downloadPreview,
        })))
        emit({ phase: 'sync', progress: 90, msg: `已将 ${taskIds.length} 部影片加入同步队列`, syncedQueued: taskIds.length })
        emit({ phase: 'done', progress: 100, msg: `扫描新增完成：已加入 ${taskIds.length} 条同步任务`, syncedQueued: taskIds.length, totalFound: rows.length })
        if (win && !win.isDestroyed()) {
          win.webContents.send('scan:complete', { ok: true, result: { newAdded: 0, skipped: 0, syncedQueued: taskIds.length } })
        }
        return { ok: true, data: { syncedQueued: taskIds.length } }
      } finally {
        scanningNew = false
      }
    } catch (e: any) {
      scanningNew = false
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
