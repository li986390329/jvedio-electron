// 归档管理器 ArchiveManager —— 与 ScanManager 同构的单长任务管理器：
// 一次归档 = 一个任务（事件进度 + 取消 + 历史 + 落盘 + 任务面板集成）。
// 不走 BaseManager 泛型池（归档是串行重 IO，无并发池需求），但复用 triggerTaskPersist
// 触发 task-state.json 落盘，任务面板经 listTasks() 看到当前+历史。
import { EventEmitter } from 'events'
import { AbstractTask, TaskStatus } from './task-dispatcher'
import {
  executeArchive, type ExecuteHooks,
} from '../disk-archive-service'
import { triggerTaskPersist, type PersistedTask } from './base-manager'
import type {
  ArchiveExecuteResult, ArchiveProgress,
} from '../../../src/types/disk'

export interface ArchiveTaskParams {
  planId: string
  dbId: number
  /** 任务标题里带的影片数（仅展示用） */
  filmCount: number
}

export class ArchiveTask extends AbstractTask {
  params: ArchiveTaskParams
  emitter: EventEmitter
  /** 取消标记：执行循环在每部影片边界查询（基类 token 是私有的） */
  private canceledFlag = false
  result: ArchiveExecuteResult = {
    dbId: 0, moved: 0, failed: [], fileCount: 0, durationMs: 0, cleanedDirs: 0, migratedPlayback: 0,
  }

  constructor(params: ArchiveTaskParams, id?: string) {
    super(id)
    this.params = params
    this.emitter = new EventEmitter()
    this.title = `磁盘归档：${params.filmCount} 部影片`
  }

  /** 持久化载荷：重启后无法恢复计划缓存（30min TTL 且在内存），未完成任务标记失效 */
  get payload(): any { return this.params }

  override cancel(): void {
    this.canceledFlag = true
    super.cancel()
  }

  on(event: 'progress', listener: (p: ArchiveProgress) => void): this
  on(event: string, listener: (...args: any[]) => void): this {
    this.emitter.on(event, listener)
    return this
  }

  private emitProgress(p: Omit<ArchiveProgress, 'taskId'>): void {
    this.setProgress(p.progress, p.message)
    this.emitter.emit('progress', { ...p, taskId: this.id })
  }

  protected async doWork(): Promise<void> {
    this.checkStatus()
    const hooks: ExecuteHooks = {
      onProgress: p => {
        this.emitProgress(p)
        // 取消中断时 result 不会被赋值 —— 用进度流同步计数，历史记录/日志才显示真实的已完成数
        if (p.moved !== undefined) this.result.moved = p.moved
      },
      isCanceled: () => this.canceledFlag,
    }
    try {
      this.result = await executeArchive(this.params.planId, hooks)
      this.emitProgress({
        phase: 'done', progress: 100,
        message: `归档完成：成功 ${this.result.moved} 部，失败 ${this.result.failed.length} 部`,
        moved: this.result.moved, failed: this.result.failed.length, taskId: this.id,
      } as any)
    } catch (e: any) {
      if (e?.name === 'TaskCanceledError') {
        this.log(`归档已取消：已完成 ${this.result.moved} 部（已完成部分保留，未开始的影片未动）`)
      }
      throw e
    }
  }
}

export class ArchiveManager {
  private static instance: ArchiveManager | null = null
  private currentTask: ArchiveTask | null = null
  private historyTasks: ArchiveTask[] = []
  private historyMax = 30

  private constructor() {}

  static getInstance(): ArchiveManager {
    if (!ArchiveManager.instance) ArchiveManager.instance = new ArchiveManager()
    return ArchiveManager.instance
  }

  isRunning(): boolean { return this.currentTask?.running ?? false }

  getCurrentTask(): ArchiveTask | null { return this.currentTask }

  async start(params: ArchiveTaskParams, onProgress?: (p: ArchiveProgress) => void): Promise<ArchiveExecuteResult> {
    if (this.isRunning()) throw new Error('已有归档任务在运行')
    const task = new ArchiveTask(params)
    this.currentTask = task
    if (onProgress) task.on('progress', onProgress)
    try {
      await task.run()
    } finally {
      this.pushHistory(task)
      triggerTaskPersist()
      setTimeout(() => {
        if (this.currentTask === task) this.currentTask = null
      }, 60_000)
    }
    return task.result
  }

  private pushHistory(task: ArchiveTask): void {
    if (this.historyTasks.some(t => t.id === task.id)) return
    this.historyTasks.unshift(task)
    if (this.historyTasks.length > this.historyMax) this.historyTasks.length = this.historyMax
  }

  cancel(): void {
    this.currentTask?.cancel()
    triggerTaskPersist()
  }

  /** 序列化当前+历史任务供落盘；归档计划不可跨重启恢复，统一按历史记录保留 */
  serializeTasks(): PersistedTask[] {
    const snap = (t: ArchiveTask): PersistedTask => ({
      kind: 'archive',
      id: t.id,
      title: t.title,
      status: t.status,
      progress: t.progress,
      message: t.message,
      elapsedMs: t.elapsedMs,
      payload: t.payload ?? {},
      logs: (t.logs || []).slice(-200),
      createdAt: t.createdAt,
      finishedAt: t.finishedAt,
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
   * 重启恢复：归档计划缓存在内存且 30 分钟过期，未完成任务无法继续执行 ——
   * 一律放回历史并标注「计划已失效」，用户重新生成计划即可，已完成部分不受影响。
   */
  hydrate(ps: PersistedTask[]): void {
    for (const p of ps) {
      try {
        const task = new ArchiveTask(p.payload as ArchiveTaskParams, p.id)
        task.title = p.title || task.title
        task.progress = p.progress
        if (p.status <= 1) {
          task.status = TaskStatus.Failed
          task.message = '应用重启导致归档计划失效，请重新生成计划执行'
          task.finishedAt = Number(p.finishedAt) || task.createdAt
          task.running = false
        } else {
          task.status = p.status as TaskStatus
          task.message = p.message
          task.success = p.status === 2
          task.running = false
          task.restoreTiming(Number(p.elapsedMs) || 0, Number(p.finishedAt) || 0)
        }
        if (Array.isArray((p as any)?.logs)) task.logs = ((p as any).logs as string[]).slice(-200)
        this.pushHistory(task)
      } catch { /* 重建失败跳过 */ }
    }
    triggerTaskPersist()
  }

  resume(): boolean {
    // 归档不支持「继续」：计划已失效，面板上不提供该入口
    return false
  }

  listTasks() {
    const snap = (t: ArchiveTask) => ({
      id: t.id,
      title: t.title,
      progress: t.progress,
      status: t.status,
      running: t.running,
      message: t.message,
      success: t.success,
      elapsedMs: t.elapsedMs,
      type: 'archive',
    })
    const list = this.currentTask ? [snap(this.currentTask)] : []
    for (const t of this.historyTasks) {
      if (this.currentTask?.id === t.id) continue
      list.push(snap(t))
    }
    return list
  }

  clearFinished(): number {
    const before = this.historyTasks.length
    this.historyTasks = this.historyTasks.filter(t =>
      t.status === TaskStatus.Pending || t.status === TaskStatus.Running)
    return before - this.historyTasks.length
  }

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

  getTaskLogs(id: string): string[] {
    if (this.currentTask?.id === id) return this.currentTask.logs
    return this.historyTasks.find(t => t.id === id)?.logs ?? []
  }

  hasTask(id: string): boolean {
    return this.currentTask?.id === id || this.historyTasks.some(t => t.id === id)
  }
}

export const archiveManager = ArchiveManager.getInstance()
