// 扫描管理器 ScanManager
// 不进并发池，直接 run()（来源 Core/Tasks/ScanManager.cs）
import { EventEmitter } from 'events'
import { AbstractTask } from './task-dispatcher'
import { scanService } from '../scan-service'

export interface ScanProgress {
  phase: 'scan' | 'parse' | 'import' | 'nfo' | 'notimport' | 'failfno' | 'done'
  progress: number      // 0-100
  message: string
  currentFile?: string
  totalFound?: number
  newAdded?: number
  updated?: number
  skipped?: number
}

export interface ScanTaskParams {
  scanPaths: string[]
  dbId: number
  dataType?: number
  minFileSize?: number
  fetchVID?: boolean
  scanNfo?: boolean
}

export class ScanTask extends AbstractTask {
  params: ScanTaskParams
  emitter: EventEmitter
  result = { totalFound: 0, newAdded: 0, updated: 0, skipped: 0, failed: 0, duration: 0 }

  constructor(params: ScanTaskParams, id?: string) {
    super(id)
    this.params = params
    this.emitter = new EventEmitter()
    this.title = `扫描库#${params.dbId}: ${params.scanPaths.map(p => p.split(/[\\/]/).pop()).join(', ')}`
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

    // 阶段1: 扫描目录 (0-30)
    this.emitProgress({ phase: 'scan', progress: 0, message: '开始扫描目录...' })
    const dataType = this.params.dataType ?? 0

    const files = scanService.enumerateFiles(
      this.params.scanPaths,
      dataType === 1 ? scanService.PICTURE_EXT : scanService.VIDEO_EXT,
      (file) => {
        this.checkStatus()
        this.emitProgress({
          phase: 'scan',
          progress: Math.floor((this.result.totalFound % 100) / 100 * 30),
          message: `扫描中... 已发现 ${this.result.totalFound + 1} 个文件`,
          currentFile: file
        })
        this.result.totalFound++
      }
    )
    this.result.totalFound = files.length
    this.emitProgress({ phase: 'scan', progress: 30, message: `扫描完成，共发现 ${files.length} 个文件`, totalFound: files.length })

    // 阶段2: 解析文件 (30-60)
    this.emitProgress({ phase: 'parse', progress: 30, message: '解析 VID / Hash...' })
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
    }
    this.emitProgress({ phase: 'parse', progress: 60, message: `解析完成，${parsedItems.length} 个有效文件` })

    // 阶段3: 去重 + 入库 (60-70)
    this.emitProgress({ phase: 'import', progress: 60, message: '去重并入库...' })
    const importResult = scanService.handleImport(parsedItems, this.params.dbId)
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
      try {
        const nfoUpdated = scanService.handleImportNFO(parsedItems, this.params.dbId, (i, total) => {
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
    }

    // 阶段5: 处理未导入 (80-90)
    this.emitProgress({ phase: 'notimport', progress: 80, message: '记录未导入原因...' })
    try {
      scanService.handleNotImport(importResult.notImported, this.params.dbId)
      this.emitProgress({ phase: 'notimport', progress: 90, message: '未导入记录已保存' })
    } catch {
      this.emitProgress({ phase: 'notimport', progress: 90, message: '未导入记录跳过' })
    }

    // 阶段6: 失败文件 (90-100)
    this.emitProgress({ phase: 'failfno', progress: 90, message: '生成报告...' })
    this.result.duration = Date.now() - startedAt
    this.emitProgress({
      phase: 'done', progress: 100,
      message: `扫描完成: 新增${this.result.newAdded}，更新${this.result.updated}，跳过${this.result.skipped}，失败${this.result.failed}，耗时${(this.result.duration / 1000).toFixed(1)}s`,
      totalFound: this.result.totalFound, newAdded: this.result.newAdded,
      updated: this.result.updated, skipped: this.result.skipped
    })
    this.log(`Scan done: found=${this.result.totalFound} added=${this.result.newAdded} updated=${this.result.updated} skipped=${this.result.skipped} failed=${this.result.failed}`)
  }
}

export class ScanManager {
  private static instance: ScanManager | null = null
  private currentTask: ScanTask | null = null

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
      // 清理引用，但保留结果供查询
      setTimeout(() => {
        if (this.currentTask === task) this.currentTask = null
      }, 60_000)
    }
    return task.result
  }

  cancel(): void {
    this.currentTask?.cancel()
  }

  getCurrentTask(): ScanTask | null {
    return this.currentTask
  }

  listTasks() {
    if (!this.currentTask) return []
    const t = this.currentTask
    return [{
      id: t.id,
      title: t.title,
      progress: t.progress,
      status: t.status,
      running: t.running,
      message: t.message,
      success: t.success,
      elapsedMs: t.elapsedMs,
      type: 'scan'
    }]
  }
}

export const scanManager = ScanManager.getInstance()
