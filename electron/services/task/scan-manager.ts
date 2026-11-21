// 扫描管理器 ScanManager
// 不进并发池，直接 run()（来源 Core/Tasks/ScanManager.cs）
import { EventEmitter } from 'events'
import { AbstractTask, TaskStatus } from './task-dispatcher'
import { scanService } from '../scan-service'
import { scrapeManager } from './scrape-manager'
import { triggerTaskPersist, type PersistedTask } from './base-manager'

export interface ScanProgress {
  phase: 'scan' | 'parse' | 'import' | 'nfo' | 'notimport' | 'sync' | 'failfno' | 'done'
  progress: number      // 0-100
  message: string
  currentFile?: string
  totalFound?: number
  newAdded?: number
  updated?: number
  skipped?: number
  /** 阶段7（自动同步）已排入刮削队列的条数 */
  syncedQueued?: number
}

/** 「扫描后自动同步」的刮削参数 */
export interface ScanAutoSyncOptions {
  /** 是否覆盖已有信息（默认 false，只补缺失） */
  overrideInfo?: boolean
  /** 是否下载预览图（默认 false，仅下载海报/缩略图/演员头像） */
  downloadPreview?: boolean
  /** 指定站点（javbus/javdb/javlibrary/fc2），不指定则自动选站 */
  site?: string
  /** 最多同步多少条，0/空表示不限 */
  limit?: number
  /** true=只同步本次新增的条目；false=同步库内所有未同步条目（默认） */
  onlyNew?: boolean
}

export interface ScanTaskParams {
  scanPaths: string[]
  dbId: number
  dataType?: number
  minFileSize?: number
  fetchVID?: boolean
  scanNfo?: boolean
  /** 扫描入库后是否自动把未同步影片投进刮削队列 */
  autoSync?: boolean
  autoSyncOptions?: ScanAutoSyncOptions
}

export class ScanTask extends AbstractTask {
  params: ScanTaskParams
  emitter: EventEmitter
  /** 取消标记：异步枚举需要主动查询它（基类 token 是私有的） */
  private canceledFlag = false
  result = {
    totalFound: 0, newAdded: 0, updated: 0, skipped: 0, failed: 0, duration: 0,
    /** 扫描完成后自动排入刮削队列的条数 */
    syncedQueued: 0,
    /** 本次扫描所属的库（供前端查重/查目录用） */
    dbId: 0,
  }

  constructor(params: ScanTaskParams, id?: string) {
    super(id)
    this.params = params
    this.emitter = new EventEmitter()
    this.title = `扫描库#${params.dbId}: ${params.scanPaths.map(p => p.split(/[\\/]/).pop()).join(', ')}`
  }

  /** 持久化载荷：重新扫描要用到原始扫描参数 */
  get payload(): any { return this.params }

  /** 取消：置位后立即返回，异步枚举/解析循环会在下一个检查点退出 */
  override cancel(): void {
    this.canceledFlag = true
    super.cancel()
  }

  on(event: 'progress', listener: (p: ScanProgress) => void): this
  on(event: string, listener: (...args: any[]) => void): this {
    this.emitter.on(event, listener)
    return this
  }

  private emitProgress(p: ScanProgress): void {
    this.setProgress(p.progress, p.message)
    this.emitter.emit('progress', p)
  }

  protected async doWork(): Promise<void> {
    const startedAt = Date.now()
    this.checkStatus()

    // 记录本次扫描的目录（即使后续取消/失败，也保留"扫过哪些文件夹"的痕迹）
    try {
      scanService.recordScanFolders(this.params.dbId, this.params.scanPaths)
    } catch { /* 目录记录失败不影响扫描主流程 */ }
    this.result.dbId = this.params.dbId

    // 收尾：无论成功/失败/取消，都把本次结果写回目录记录（设置页展示「上次扫描」）
    const finish = (status: 'ok' | 'fail' | 'cancel') => {
      try {
        scanService.updateScanFolderStats(this.params.dbId, this.params.scanPaths, {
          status,
          newAdded: this.result.newAdded,
          fileCount: this.result.totalFound,
          durationMs: Date.now() - startedAt,
        })
      } catch { /* ignore */ }
    }

    try {
      await this.doWorkInner(startedAt)
      finish('ok')
    } catch (e) {
      finish(e instanceof Error && e.name === 'TaskCanceledError' ? 'cancel' : 'fail')
      throw e
    }
  }

  private async doWorkInner(startedAt: number): Promise<void> {

    // 阶段1: 扫描目录 (0-30)
    this.emitProgress({ phase: 'scan', progress: 0, message: '开始扫描目录...' })
    this.log(`阶段1/7 扫描目录：库#${this.params.dbId} ${this.params.scanPaths.join(', ')}`)
    const dataType = this.params.dataType ?? 0

    // 异步枚举：每 50 个目录让出一次事件循环，后台扫描大目录树也不阻塞主进程
    const files = await scanService.enumerateFilesAsync(
      this.params.scanPaths,
      dataType === 1 ? scanService.PICTURE_EXT : scanService.VIDEO_EXT,
      (file) => {
        this.result.totalFound++
        // 进度回调节流：每 200 个文件才推送一次，避免上万文件时同步 IPC 洪水阻塞主线程
        if (this.result.totalFound % 200 === 0) {
          this.emitProgress({
            phase: 'scan',
            progress: 5,
            message: `扫描中... 已发现 ${this.result.totalFound} 个文件`,
            currentFile: file
          })
        }
      },
      () => this.canceledFlag,
    )
    this.checkStatus()
    this.result.totalFound = files.length
    this.emitProgress({ phase: 'scan', progress: 30, message: `扫描完成，共发现 ${files.length} 个文件`, totalFound: files.length })

    // 阶段2: 解析文件 (30-60)
    this.emitProgress({ phase: 'parse', progress: 30, message: '解析 VID / Hash...' })
    this.log(`阶段2/7 解析 VID/Hash：${files.length} 个文件`)
    const fetchVID = this.params.fetchVID ?? true
    const minFileSize = this.params.minFileSize ?? 0

    const parsedItems = []
    for (let i = 0; i < files.length; i++) {
      this.checkStatus()
      try {
        const item = scanService.processFile(files[i], {
          dbId: this.params.dbId,
          fetchVID,
          minFileSize
        })
        if (item) parsedItems.push(item)
      } catch (e) {
        this.result.failed++
        this.log(`解析失败: ${files[i]} -> ${e instanceof Error ? e.message : String(e)}`)
      }
      const p = 30 + Math.floor(((i + 1) / files.length) * 30)
      if (p !== this.progress) {
        this.emitProgress({
          phase: 'parse', progress: p,
          message: `解析 VID/Hash: ${i + 1}/${files.length}`,
          currentFile: files[i]
        })
      }
      // 每 100 个文件让出事件循环，避免主线程被哈希/解析长时间占用导致程序「未响应」
      if (i % 100 === 0) await new Promise<void>(r => setImmediate(r))
    }
    this.emitProgress({ phase: 'parse', progress: 60, message: `解析完成，${parsedItems.length} 个有效文件` })

    // 阶段2.5: 分段视频合并 / 重复视频取舍（对齐 C# ScanHelper：同番号多文件合并或取最大）
    this.emitProgress({ phase: 'parse', progress: 60, message: '合并分段视频...' })
    const merged = scanService.mergeSubSections(parsedItems)

    // 阶段3: 去重 + 入库 (60-70)
    this.emitProgress({ phase: 'import', progress: 60, message: '去重并入库...' })
    this.log(`阶段3/7 去重并入库：${merged.items.length} 个有效条目`)
    const importResult = await scanService.handleImport(merged.items, this.params.dbId)
    if (merged.notImported.length) {
      importResult.skipped += merged.notImported.length
      importResult.notImported.push(...merged.notImported)
    }
    this.result.newAdded = importResult.newAdded
    this.result.updated = importResult.updated
    this.result.skipped = importResult.skipped
    this.emitProgress({
      phase: 'import', progress: 70,
      message: `入库完成: 新增${this.result.newAdded}，更新${this.result.updated}，跳过${this.result.skipped}`,
      newAdded: this.result.newAdded, updated: this.result.updated, skipped: this.result.skipped
    })

    // 阶段4: NFO 导入 (70-80)
    if (this.params.scanNfo) {
      this.emitProgress({ phase: 'nfo', progress: 70, message: '导入 NFO...' })
      this.log(`阶段4/7 导入 NFO`)
      try {
        const nfoUpdated = scanService.handleImportNFO(merged.items, this.params.dbId, (i, total) => {
          this.setProgress(70 + Math.floor((i / total) * 10), `NFO 导入: ${i}/${total}`)
        })
        this.result.updated += nfoUpdated
        this.emitProgress({ phase: 'nfo', progress: 80, message: `NFO 导入完成，更新${nfoUpdated}条` })
      } catch (e) {
        this.log(`NFO导入异常: ${e instanceof Error ? e.message : String(e)}`)
        this.emitProgress({ phase: 'nfo', progress: 80, message: 'NFO 导入跳过' })
      }
    } else {
      this.emitProgress({ phase: 'nfo', progress: 80, message: '跳过 NFO 导入' })
      this.log(`阶段4/7 跳过 NFO 导入`)
    }

    // 阶段5: 未导入原因只随结果返回（ScanService.handleNotImport 是个空实现，已删除）
    this.emitProgress({ phase: 'notimport', progress: 80, message: '汇总未导入原因...' })
    this.log(`阶段5/7 未导入 ${importResult.notImported.length} 条（仅随结果返回，不落表）`)
    this.emitProgress({ phase: 'notimport', progress: 85, message: `未导入 ${importResult.notImported.length} 条` })

    // 阶段6: 扫描后自动同步（把未同步影片投进刮削队列）(85-95)
    this.log(`阶段6/7 扫描后自动同步${this.params.autoSync ? '' : '（已关闭）'}`)
    this.result.syncedQueued = this.autoSyncUnscraped(importResult.newDataIds, importResult.updatedDataIds)

    // 阶段7: 生成报告 (95-100)
    this.emitProgress({ phase: 'failfno', progress: 95, message: '生成报告...' })
    this.result.duration = Date.now() - startedAt
    const syncTip = this.result.syncedQueued > 0 ? `，已加入同步队列 ${this.result.syncedQueued} 条` : ''
    this.emitProgress({
      phase: 'done', progress: 100,
      message: `扫描完成: 新增${this.result.newAdded}，更新${this.result.updated}，跳过${this.result.skipped}，失败${this.result.failed}${syncTip}，耗时${(this.result.duration / 1000).toFixed(1)}s`,
      totalFound: this.result.totalFound, newAdded: this.result.newAdded,
      updated: this.result.updated, skipped: this.result.skipped,
      syncedQueued: this.result.syncedQueued,
    })
    this.log(`Scan done: found=${this.result.totalFound} added=${this.result.newAdded} updated=${this.result.updated} skipped=${this.result.skipped} failed=${this.result.failed} syncedQueued=${this.result.syncedQueued}`)
  }

  /**
   * 【扫描新增 → 自动同步】
   * 扫描入库只是把文件清单写进库，标题/封面/演员这些元数据还是空的，
   * 这里在扫描收尾时把「信息缺失」的条目直接投进给 ScrapeManager，
   * 用户点一次「扫描新增」就能打通"入库 → 刮削 → 下载图片"整条链路。
   * @returns 实际排入刮削队列的条数
   */
  private autoSyncUnscraped(newDataIds: number[], updatedDataIds: number[]): number {
    if (!this.params.autoSync) {
      this.emitProgress({ phase: 'sync', progress: 90, message: '已跳过自动同步', syncedQueued: 0 })
      return 0
    }
    try {
      const opts = this.params.autoSyncOptions || {}
      const dbId = this.params.dbId

      // 只同步本次新增 → 在新增集合里挑未同步的；否则扫全库未同步条目
      const scopeIds = opts.onlyNew
        ? [...new Set([...(newDataIds || []), ...(updatedDataIds || [])])]
        : undefined
      let rows = scanService.filterUnsynced(dbId, scopeIds)

      // 只同步本次新增时，若这批都已同步过（比如重复扫描），则不再重复投递
      if (opts.limit && opts.limit > 0) rows = rows.slice(0, Math.floor(opts.limit))
      if (!rows.length) {
        this.emitProgress({ phase: 'sync', progress: 92, message: '无需要同步的影片（信息均已完整）', syncedQueued: 0 })
        return 0
      }

      const webType = normalizeSite(opts.site)
      // vid 一并传入：任务名直接是「刮削: ABC-123」，等待中也能看出是哪部片
      const taskIds = scrapeManager.startBatch(rows.map(r => ({
        dataId: r.dataId,
        vid: r.vid,
        dbId,
        webType,
        overrideInfo: opts.overrideInfo ?? false,
        downloadPreview: opts.downloadPreview ?? false,
      })))

      this.emitProgress({
        phase: 'sync', progress: 95,
        message: `已把 ${taskIds.length} 条未同步影片加入同步队列，进度见任务面板`,
        syncedQueued: taskIds.length,
      })
      this.log(`AutoSync: queued ${taskIds.length} scrape task(s)`)
      return taskIds.length
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.log(`AutoSync异常: ${msg}`)
      this.emitProgress({ phase: 'sync', progress: 95, message: `自动同步失败：${msg}`, syncedQueued: 0 })
      return 0
    }
  }
}

/** 站点显示名 → webType（与主进程 scrape.ipc 的别名表保持一致） */
export function normalizeSite(site?: string): 'bus' | 'db' | 'library' | 'fc2' | 'r18' | undefined {
  if (!site) return undefined
  const key = String(site).toLowerCase().replace(/[\s_-]/g, '')
  const map: Record<string, 'bus' | 'db' | 'library' | 'fc2' | 'r18'> = {
    javbus: 'bus', bus: 'bus',
    javdb: 'db', db: 'db',
    javlibrary: 'library', library: 'library',
    fc2: 'fc2', fc2adult: 'fc2',
    r18: 'r18', r18dev: 'r18', r18pg: 'r18',
  }
  return map[key]
}

export class ScanManager {
  private static instance: ScanManager | null = null
  private currentTask: ScanTask | null = null
  /** 历史扫描任务（任务面板需要看到已结束的扫描，不能只在运行时可见） */
  private historyTasks: ScanTask[] = []
  private historyMax = 30

  private constructor() {}

  static getInstance(): ScanManager {
    if (!ScanManager.instance) ScanManager.instance = new ScanManager()
    return ScanManager.instance
  }

  isRunning(): boolean { return this.currentTask?.running ?? false }

  async start(params: ScanTaskParams, onProgress?: (p: ScanProgress) => void): Promise<ScanTask['result']> {
    if (this.isRunning()) throw new Error('已有扫描任务在运行')
    const task = new ScanTask(params)
    this.currentTask = task
    if (onProgress) task.on('progress', onProgress)

    try {
      await task.run()
    } finally {
      // 扫描结束（完成/失败/取消）后移入历史，任务面板仍可查看
      this.pushHistory(task)
      triggerTaskPersist()
      // 清理当前引用，但保留结果供查询
      setTimeout(() => {
        if (this.currentTask === task) this.currentTask = null
      }, 60_000)
    }
    return task.result
  }

  private pushHistory(task: ScanTask): void {
    if (this.historyTasks.some(t => t.id === task.id)) return
    // 同一库 + 同一组扫描路径的失败只保留最后一次（反复扫描同一目录失败时不堆冗余）
    if (task.status === TaskStatus.Failed) {
      const key = this.failureKey(task)
      if (key) {
        this.historyTasks = this.historyTasks.filter(h =>
          !(h.status === TaskStatus.Failed && this.failureKey(h) === key))
      }
    }
    this.historyTasks.unshift(task)
    if (this.historyTasks.length > this.historyMax) this.historyTasks.length = this.historyMax
  }

  /** 扫描失败去重键：库 ID + 归一化的扫描路径集合 */
  private failureKey(task: ScanTask): string {
    const p = task.params
    if (!p || !Array.isArray(p.scanPaths) || !p.scanPaths.length) return ''
    const paths = p.scanPaths.slice().map(s => String(s).replace(/\\/g, '/').trim().toLowerCase()).sort().join('|')
    return `scan:${p.dbId || 0}|${paths}`
  }

  cancel(): void {
    this.currentTask?.cancel()
    triggerTaskPersist()
  }

  /** 序列化当前 + 历史扫描任务，供落盘 */
  serializeTasks(): PersistedTask[] {
    const snap = (t: ScanTask): PersistedTask => ({
      kind: 'scan',
      id: t.id,
      title: t.title,
      status: t.status,
      progress: t.progress,
      message: t.message,
      elapsedMs: t.elapsedMs,
      payload: t.payload ?? {},
      logs: (t.logs || []).slice(-200),
    })
    const out: PersistedTask[] = []
    if (this.currentTask) out.push(snap(this.currentTask))
    for (const t of this.historyTasks) {
      if (this.currentTask?.id === t.id) continue
      out.push(snap(t))
    }
    return out
  }

  /**
   * 从持久化数据恢复：
   * - 未完成（pending/running）→ 重新启动扫描（继续）
   * - 已结束 → 放回历史，供面板展示
   */
  hydrate(ps: PersistedTask[]): void {
    for (const p of ps) {
      const params = p.payload as ScanTaskParams
      if (!params || !Array.isArray(params.scanPaths)) continue
      if (p.status <= 1) {
        // 继续：重新启动一次扫描（启动时无任务在跑，不会冲突）
        void this.start(params).catch(() => {})
      } else {
        try {
          const task = new ScanTask(params, p.id)
          task.status = p.status as TaskStatus
          task.progress = p.progress
          task.message = p.message
          if (Array.isArray((p as any)?.logs)) task.logs = ((p as any).logs as string[]).slice(-200)
          task.restoreTiming(Number((p as any)?.elapsedMs) || 0, Number((p as any)?.finishedAt) || 0)
          task.running = false
          this.pushHistory(task)
        } catch { /* 重建失败则跳过 */ }
      }
    }
  }

  /** 继续：从历史中找出该扫描任务，用其参数重新启动 */
  resume(id: string): boolean {
    const task = this.historyTasks.find(t => t.id === id)
    if (!task || !task.params) return false
    this.historyTasks = this.historyTasks.filter(t => t.id !== id)
    if (this.isRunning()) return false
    void this.start(task.params).catch(() => {})
    return true
  }

  getCurrentTask(): ScanTask | null {
    return this.currentTask
  }

  /** 当前 + 历史（新在前） */
  listTasks() {
    const snap = (t: ScanTask) => ({
      id: t.id,
      title: t.title,
      progress: t.progress,
      status: t.status,
      running: t.running,
      message: t.message,
      success: t.success,
      elapsedMs: t.elapsedMs,
      type: 'scan',
    })
    const list = this.currentTask ? [snap(this.currentTask)] : []
    for (const t of this.historyTasks) {
      if (this.currentTask?.id === t.id) continue
      list.push(snap(t))
    }
    return list
  }

  /** 只保留未完成的历史（任务面板「清空已完成」用） */
  clearFinished(): number {
    const before = this.historyTasks.length
    this.historyTasks = this.historyTasks.filter(t =>
      t.status === TaskStatus.Pending || t.status === TaskStatus.Running)
    return before - this.historyTasks.length
  }

  /** 按 id 删除任务（「单独/批量删除失败任务」用），返回是否删除成功 */
  removeTask(id: string): boolean {
    let removed = false
    if (this.currentTask && this.currentTask.id === id) {
      if (this.currentTask.running) this.currentTask.cancel()
      this.currentTask = null
      removed = true
    }
    const before = this.historyTasks.length
    this.historyTasks = this.historyTasks.filter(t => t.id !== id)
    if (this.historyTasks.length !== before) removed = true
    if (removed) triggerTaskPersist()
    return removed
  }

  /** 任务日志（任务面板「查看日志」用） */
  getTaskLogs(id: string): string[] {
    if (this.currentTask?.id === id) return this.currentTask.logs
    return this.historyTasks.find(t => t.id === id)?.logs ?? []
  }

  /** 是否真正持有该任务（用于 task:logs 精确定位归属管理器） */
  hasTask(id: string): boolean {
    return this.currentTask?.id === id || this.historyTasks.some(t => t.id === id)
  }
}

export const scanManager = ScanManager.getInstance()
