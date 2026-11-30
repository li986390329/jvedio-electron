// 任务管理器基类 BaseManager
// 来源：Core/Tasks/BaseManager.cs
import { AbstractTask, TaskDispatcher, TaskStatus } from './task-dispatcher'

export interface TaskSnapshot {
  id: string
  title: string
  progress: number
  status: TaskStatus
  running: boolean
  message: string
  success: boolean
  elapsedMs: number
  type: string
  /** 创建时间戳（ms）：重启后据此还原「按时间倒序」 */
  createdAt: number
  /** 结束时间戳（ms）；未结束为 0 */
  finishedAt: number
}

/** 可持久化的任务描述（跨进程重启保留，用于「继续 / 重新下载」） */
export interface PersistedTask {
  kind: string
  id: string
  title: string
  status: number
  progress: number
  message: string
  elapsedMs: number
  payload: any
  /** 任务日志（task:logs 用），重启后仍需可见，故一并落盘（上限截断，避免 state 文件膨胀） */
  logs?: string[]
  /** 创建时间戳（ms），老数据缺省时由 id 反推 */
  createdAt?: number
  /** 结束时间戳（ms），未结束为 0 */
  finishedAt?: number
}

/** 任务变更钩子：任意任务 addTask / 进入历史 / 取消 / 重启用后触发，用于触发状态落盘 */
let taskChangeHook: (() => void) | null = null
/** 任务变更的额外监听者（多播）：托盘菜单/徽章等旁路观察者，不参与落盘。
 *  与单槽的 taskChangeHook 分开 —— setTaskChangeHook 语义是「覆盖持久化钩子」，
 *  旁路监听走 addTaskChangeListener，谁也别覆盖谁。 */
const taskChangeListeners = new Set<() => void>()
/** 持久化的日志条数上限：超出只保留末尾，避免 task-state.json 随任务量膨胀 */
const PERSIST_LOG_LIMIT = 200
export function setTaskChangeHook(fn: (() => void) | null): void {
  taskChangeHook = fn
}
/** 注册任务变更监听（返回退订函数）。监听异常互不影响（各自 try/catch）。 */
export function addTaskChangeListener(fn: () => void): () => void {
  taskChangeListeners.add(fn)
  return () => taskChangeListeners.delete(fn)
}
function notifyTaskChange(): void {
  try { taskChangeHook?.() } catch { /* 钩子异常不影响任务流转 */ }
  for (const fn of taskChangeListeners) {
    try { fn() } catch { /* 旁路监听异常不影响任务流转 */ }
  }
}
/** 供非 BaseManager 派生的管理器（如 ScanManager）复用同一套「变更→落盘」钩子 */
export function triggerTaskPersist(): void { notifyTaskChange() }

/** 从任务 id 反推创建时间：id 形如 `task_<毫秒时间戳>_<随机串>` */
export function idToTime(id: string): number {
  const m = /^task_(\d+)_/.exec(String(id || ''))
  return m ? Number(m[1]) || 0 : 0
}

export abstract class BaseManager<T extends AbstractTask> {
  protected dispatcher: TaskDispatcher<T>
  protected currentTasks: Map<string, T> = new Map()
  protected historyTasks: T[] = []
  protected historyMax: number = 200
  protected abstract taskType: string

  /** 任务结束（完成/失败/取消）钩子，子类可覆写以推送通知。在移入历史前触发 */
  protected onTaskFinished?(task: T): void

  constructor(dispatcher: TaskDispatcher<T>) {
    this.dispatcher = dispatcher
  }

  private bindTaskCallbacks(task: T): void {
    task.onCompleted = (t) => {
      this.moveToHistory(t as T)
    }
    task.onError = (t) => {
      this.moveToHistory(t as T)
    }
    task.onCanceled = (t) => {
      this.moveToHistory(t as T)
    }
  }

  private moveToHistory(task: T): void {
    this.currentTasks.delete(task.id)
    try { this.onTaskFinished?.(task) } catch { /* 通知失败不影响任务流转 */ }
    this.pushHistory(task)
    notifyTaskChange()
  }

  /**
   * 失败任务去重键：同一文件 + 同一子类型。
   *
   * 同一部片反复刮削/下载/截图/GIF 失败时，每次都会 push 一条历史，任务面板因此堆满
   * 冗余记录。用这个键把「同文件同类型」的失败收敛为一条，只保留最后一次失败。
   *
   * 文件标识从各任务 payload 里按优先级提取：
   *   - screenshot/gif/compress/trim → opts.videoPath
   *   - subtitle → videoPath
   *   - download → savePath / url
   *   - scrape → dbId:dataId（同一部片）
   * 子类型取 payload.kind —— 截图和 GIF 共用 taskType='screenshot'，必须靠 kind 区分，
   * 否则给同一视频生成 GIF 失败会把它的截图失败记录一起吃掉。
   * 路径统一大小写与斜杠（Windows 下同文件可能因大小写/斜杠不同被当成两条）。
   * 返回空串表示无法识别文件标识，此时不合并（安全优先，宁可多留一条也不误删）。
   */
  protected failureKey(task: T): string {
    const p: any = (task as any).payload ?? {}
    const opts: any = p.opts ?? {}
    const raw =
      opts.videoPath || p.videoPath ||
      p.savePath || p.url ||
      (p.dataId ? `${p.dbId ?? 0}:${p.dataId}` : '') ||
      ''
    if (!raw) return ''
    const file = String(raw).replace(/\\/g, '/').trim().toLowerCase()
    const sub = String(p.kind || '').trim().toLowerCase()
    return `${this.taskType}|${sub}|${file}`
  }

  /** 入历史：失败任务按 failureKey 合并，移除旧的同键失败记录，只保留最后一次（当前这条） */
  private pushHistory(task: T): void {
    if (task.status === TaskStatus.Failed) {
      const key = this.failureKey(task)
      if (key) {
        for (let i = this.historyTasks.length - 1; i >= 0; i--) {
          const h = this.historyTasks[i]
          if (h.status === TaskStatus.Failed && this.failureKey(h) === key) {
            this.historyTasks.splice(i, 1)
          }
        }
      }
    }
    this.historyTasks.push(task)
    if (this.historyTasks.length > this.historyMax) {
      this.historyTasks.shift()
    }
  }

  exists(task: T): boolean {
    return this.currentTasks.has(task.id)
  }

  addTask(task: T): void {
    if (this.exists(task)) return
    this.currentTasks.set(task.id, task)
    this.bindTaskCallbacks(task)
    this.dispatcher.add(task)
    notifyTaskChange()
  }

  cancelAll(): void {
    this.dispatcher.cancelAll()
    for (const task of this.currentTasks.values()) {
      task.cancel()
    }
    notifyTaskChange()
  }

  cancelTask(id: string): boolean {
    const task = this.currentTasks.get(id)
    if (!task) return false
    task.cancel()
    this.dispatcher.cancel(id)
    notifyTaskChange()
    return true
  }

  /** 子类必须实现：从持久化 payload 重建一个「尚未开始」的任务实例 */
  protected abstract createFromPayload(payload: any, id: string): T

  /** 序列化当前 + 历史所有任务，供落盘 */
  serializeTasks(): PersistedTask[] {
    const out: PersistedTask[] = []
    for (const t of this.listCurrent()) out.push(this.toPersisted(t))
    for (const t of this.listHistory()) out.push(this.toPersisted(t))
    return out
  }

  private toPersisted(t: T): PersistedTask {
    return {
      kind: this.taskType,
      id: t.id,
      title: t.title,
      status: t.status,
      progress: t.progress,
      message: t.message,
      elapsedMs: t.elapsedMs,
      payload: (t as any).payload ?? {},
      logs: (t.logs || []).slice(-PERSIST_LOG_LIMIT),
      createdAt: t.createdAt,
      finishedAt: t.finishedAt,
    }
  }

  /**
   * 从持久化数据恢复任务：
   * - 未完成（pending/running，status<=1）→ 重新入队「继续」
   * - 已结束（completed/failed/canceled，status>=2）→ 放回历史，供面板展示 + 重试/重新下载
   */
  hydrate(ps: PersistedTask[]): void {
    for (const p of ps) {
      let task: T
      try { task = this.createFromPayload(p.payload ?? {}, p.id) }
      catch { continue }
      task.title = p.title || task.title
      task.progress = p.progress
      task.message = p.message
      // 还原真实时间戳：老持久化数据没有这两个字段时，从 id 内嵌的创建时间反推
      task.createdAt = Number(p.createdAt) || idToTime(p.id) || task.createdAt || Date.now()
      task.finishedAt = Number(p.finishedAt)
        || (p.status >= 2 ? task.createdAt + (Number(p.elapsedMs) || 0) : 0)
      // 恢复落盘的日志（旧数据无 logs 字段时为 undefined，保持空数组）
      if (Array.isArray(p.logs)) task.logs = p.logs.slice(-PERSIST_LOG_LIMIT)
      task.restoreTiming(Number(p.elapsedMs) || 0, task.finishedAt)
      if (p.status <= 1) {
        task.status = TaskStatus.Pending
        this.addTask(task)
      } else {
        task.status = p.status as TaskStatus
        task.running = false
        task.success = p.status === 2
        // 走同一合并逻辑：重启恢复时顺带清掉历史落盘里已有的重复失败记录
        this.pushHistory(task)
      }
    }
  }

  /** 继续任务：从历史中找出该任务，用其 payload 重建并重新入队 */
  resume(id: string): boolean {
    const idx = this.historyTasks.findIndex(t => t.id === id)
    let task = idx >= 0 ? this.historyTasks[idx] : this.currentTasks.get(id)
    if (!task) return false
    if (idx >= 0) this.historyTasks.splice(idx, 1)
    this.currentTasks.delete(id)
    let fresh: T
    try { fresh = this.createFromPayload((task as any).payload ?? {}, task.id) }
    catch { return false }
    fresh.title = task.title
    this.addTask(fresh)
    return true
  }

  async restart(id: string): Promise<boolean> {
    // 先从历史中找，找不到再从当前中找
    let task = this.historyTasks.find(t => t.id === id)
    if (!task) task = this.currentTasks.get(id)
    if (!task) return false
    // 重新执行：先从历史移除，再重启并重新入队（避免重复出现在历史）
    this.historyTasks = this.historyTasks.filter(t => t.id !== id)
    this.currentTasks.delete(id)
    task.cancel()
    await task.restart()
    this.addTask(task as T)
    return true
  }

  getTaskLogs(id: string): string[] {
    const task = this.currentTasks.get(id) ?? this.historyTasks.find(t => t.id === id)
    return task?.logs ?? []
  }

  /** 是否真正持有该任务（当前队列或历史），用于 task:logs 精确定位归属管理器 */
  hasTask(id: string): boolean {
    return this.currentTasks.has(id) || this.historyTasks.some(t => t.id === id)
  }

  removeCompleted(): void {
    this.historyTasks = this.historyTasks.filter(
      t => t.status !== TaskStatus.Completed && t.status !== TaskStatus.Failed
    )
    notifyTaskChange()
  }

  /** 按 id 删除任务（从当前队列与历史中均移除），用于「单独/批量删除失败任务」 */
  removeTask(id: string): boolean {
    let removed = false
    const task = this.currentTasks.get(id)
    if (task) {
      this.currentTasks.delete(id)
      try { this.dispatcher.cancel(id) } catch { /* 任务可能未在调度器内 */ }
      // 任务可能仍在 doWork（如图片下载）。等其结束 run() 会触发 onCanceled→moveToHistory，
      // 把已删除的任务「复活」回历史列表。这里置空生命周期回调，使其结束后不再入历史。
      task.onCompleted = undefined
      task.onError = undefined
      task.onCanceled = undefined
      removed = true
    }
    const idx = this.historyTasks.findIndex(t => t.id === id)
    if (idx >= 0) {
      this.historyTasks.splice(idx, 1)
      removed = true
    }
    if (removed) notifyTaskChange()
    return removed
  }

  getCurrentCount(): number { return this.currentTasks.size }
  getRunningCount(): number { return this.dispatcher.runningCount }

  listCurrent(): T[] { return Array.from(this.currentTasks.values()) }
  listHistory(): T[] { return [...this.historyTasks] }

  listSnapshots(): TaskSnapshot[] {
    const all = [...this.listCurrent(), ...this.listHistory()]
    return all.map(t => ({
      id: t.id,
      title: t.title,
      progress: t.progress,
      status: t.status,
      running: t.running,
      message: t.message,
      success: t.success,
      elapsedMs: t.elapsedMs,
      type: this.taskType,
      createdAt: t.createdAt,
      finishedAt: t.finishedAt,
    }))
  }
}
