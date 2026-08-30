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
  }

  cancelAll(): void {
    this.dispatcher.cancelAll()
    for (const task of this.currentTasks.values()) {
      task.cancel()
    }
  }

  cancelTask(id: string): boolean {
    const task = this.currentTasks.get(id)
    if (!task) return false
    task.cancel()
    this.dispatcher.cancel(id)
    return true
  }

  async restart(id: string): Promise<boolean> {
    // 先从历史中找，找不到再从当前中找
    let task = this.historyTasks.find(t => t.id === id)
    if (!task) task = this.currentTasks.get(id)
    if (!task) return false
    // 重新执行：先取消任何进行中的，再重启并重新入队
    task.cancel()
    await task.restart()
    this.addTask(task as T)
    return true
  }

  getTaskLogs(id: string): string[] {
    const task = this.currentTasks.get(id) ?? this.historyTasks.find(t => t.id === id)
    return task?.logs ?? []
  }

  removeCompleted(): void {
    this.historyTasks = this.historyTasks.filter(
      t => t.status !== TaskStatus.Completed && t.status !== TaskStatus.Failed
    )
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
      type: this.taskType
    }))
  }
}
