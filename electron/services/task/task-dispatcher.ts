// 任务调度系统：AbstractTask 基类 + TaskDispatcher 并发池
// 来源：SuperUtils.dll AbstractTask/TaskDispatcher（从 C# 调用点反推）

export enum TaskStatus {
  Pending = 0,
  Running = 1,
  Completed = 2,
  Failed = 3,
  Canceled = 4
}

export abstract class AbstractTask {
  id: string
  title: string = ''
  progress: number = 0
  status: TaskStatus = TaskStatus.Pending
  running: boolean = false
  logs: string[] = []
  message: string = ''
  success: boolean = false
  /** 任务创建时间戳（ms）。持久化后跨进程重启仍可据此还原顺序 */
  createdAt: number = 0
  /** 任务结束时间戳（ms）；未结束为 0 */
  finishedAt: number = 0

  private token: { canceled: boolean } = { canceled: false }
  protected startedAt: number = 0

  /**
   * 已耗时（ms）。
   * 运行中实时走秒 —— 早期版本只在 run() 收尾时赋值，导致「耗时」列在整个执行期间恒为 0。
   */
  get elapsedMs(): number {
    if (!this.startedAt) return 0
    return (this.finishedAt || Date.now()) - this.startedAt
  }

  onCompleted?: (t: AbstractTask) => void
  onError?: (t: AbstractTask, e: unknown) => void
  onCanceled?: (t: AbstractTask) => void
  onProgress?: (t: AbstractTask) => void

  constructor(id?: string) {
    this.id = id ?? `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    this.createdAt = Date.now()
  }

  protected abstract doWork(): Promise<void>

  checkStatus(): void {
    if (this.token.canceled) {
      const err = new Error('TaskCanceled')
      err.name = 'TaskCanceledError'
      throw err
    }
  }

  cancel(): void {
    this.token.canceled = true
    if (this.status !== TaskStatus.Completed && this.status !== TaskStatus.Failed) {
      this.status = TaskStatus.Canceled
    }
  }

  async restart(): Promise<void> {
    this.token = { canceled: false }
    this.progress = 0
    this.status = TaskStatus.Pending
    this.success = false
    this.message = ''
    this.finishedAt = 0
    this.logs = []
    await this.run()
  }

  /**
   * 从持久化数据恢复耗时。
   * elapsedMs 是只读 getter（靠 startedAt 实时算），所以恢复时要反推出 startedAt，
   * 否则重启后历史任务的「耗时」会一律变成 0。
   */
  restoreTiming(elapsedMs: number, finishedAt: number): void {
    const em = Math.max(0, Number(elapsedMs) || 0)
    const ft = Number(finishedAt) || 0
    this.startedAt = ft > 0 ? ft - em : 0
    if (ft > 0) this.finishedAt = ft
  }

  protected log(msg: string): void {
    const ts = new Date().toISOString()
    this.logs.push(`[${ts}] ${msg}`)
    if (this.logs.length > 500) this.logs.shift()
  }

  protected setProgress(p: number, msg?: string): void {
    this.progress = Math.max(0, Math.min(100, p))
    if (msg !== undefined) this.message = msg
    this.onProgress?.(this)
  }

  async run(): Promise<void> {
    this.running = true
    this.status = TaskStatus.Running
    this.startedAt = Date.now()
    try {
      await this.doWork()
      this.success = true
      this.status = TaskStatus.Completed
      this.progress = 100
      this.onCompleted?.(this)
    } catch (e) {
      if (e instanceof Error && e.name === 'TaskCanceledError') {
        this.status = TaskStatus.Canceled
        this.message = '任务已取消'
        this.onCanceled?.(this)
      } else {
        this.status = TaskStatus.Failed
        this.success = false
        this.message = e instanceof Error ? e.message : String(e)
        this.log(`ERROR: ${this.message}`)
        this.onError?.(this, e)
      }
    } finally {
      // 只记结束时刻；耗时由 elapsedMs getter 按 (finishedAt - startedAt) 算出
      this.finishedAt = Date.now()
      this.running = false
    }
  }
}

export interface TaskDispatcherOptions {
  taskCount: number              // 并发数
  taskDelay: number              // 任务间隔 ms
  enableLongTaskDelay?: boolean  // 是否启用长暂停
  longTaskCount?: number         // 每 N 个任务后长暂停
  longTaskDelay?: number         // 长暂停 ms
  randomDelayAfterTask?: number  // 单任务后随机延迟最大值 ms（防封）
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

export class TaskDispatcher<T extends AbstractTask> {
  private queue: T[] = []
  private active: Set<T> = new Set()
  private completedSinceLongPause: number = 0
  private scheduling: boolean = false
  private opts: Required<TaskDispatcherOptions>

  constructor(opts: TaskDispatcherOptions) {
    this.opts = {
      taskCount: opts.taskCount,
      taskDelay: opts.taskDelay,
      enableLongTaskDelay: opts.enableLongTaskDelay ?? false,
      longTaskCount: opts.longTaskCount ?? 5,
      longTaskDelay: opts.longTaskDelay ?? 10_000,
      randomDelayAfterTask: opts.randomDelayAfterTask ?? 0
    }
  }

  add(task: T): void {
    this.queue.push(task)
    this.schedule().catch(() => {})
  }

  addBatch(tasks: T[]): void {
    this.queue.push(...tasks)
    this.schedule().catch(() => {})
  }

  private async schedule(): Promise<void> {
    if (this.scheduling) return
    this.scheduling = true
    try {
      while (this.active.size < this.opts.taskCount && this.queue.length > 0) {
        // 长暂停检查
        if (this.opts.enableLongTaskDelay &&
            this.completedSinceLongPause >= this.opts.longTaskCount) {
          await sleep(this.opts.longTaskDelay)
          this.completedSinceLongPause = 0
        }

        const task = this.queue.shift()!
        this.active.add(task)

        task.run()
          .catch(() => {})
          .finally(async () => {
            this.active.delete(task)
            this.completedSinceLongPause++
            // 单任务后延迟
            const delay = this.opts.taskDelay +
              (this.opts.randomDelayAfterTask > 0
                ? Math.floor(Math.random() * this.opts.randomDelayAfterTask)
                : 0)
            if (delay > 0) await sleep(delay)
            this.schedule().catch(() => {})
          })
      }
    } finally {
      this.scheduling = false
    }
  }

  cancel(id: string): void {
    // 取消队列中的
    this.queue = this.queue.filter(t => {
      if (t.id === id) { t.cancel(); return false }
      return true
    })
    // 取消运行中的：标记取消并立即移出 active，
    // 让并发槽位立刻释放（否则要等其 doWork 抛 TaskCanceledError 后才在 finally 里移除）
    for (const t of this.active) {
      if (t.id === id) { t.cancel(); this.active.delete(t) }
    }
  }

  /**
   * 运行时调整并发数（1~N）。
   * 调大：若队列仍有任务且当前 active < 新上限，立即补调度。
   * 调小：已启动的任务自然跑完，循环条件会停止补新任务直至降到新上限。
   */
  setConcurrency(n: number): void {
    const v = Math.max(1, Math.min(16, Math.floor(Number(n) || 1)))
    this.opts.taskCount = v
    // 调大时需要主动再调度一轮，否则 schedule() 只在某任务结束的 finally 里被触发
    if (this.queue.length > 0) this.schedule().catch(() => {})
  }

  cancelAll(): void {
    for (const t of this.queue) t.cancel()
    this.queue = []
    for (const t of this.active) t.cancel()
  }

  get runningCount(): number { return this.active.size }
  get queuedCount(): number { return this.queue.length }
  get totalCount(): number { return this.active.size + this.queue.length }

  listActive(): T[] { return Array.from(this.active) }
  listQueued(): T[] { return [...this.queue] }
  listAll(): T[] { return [...this.active, ...this.queue] }

  getTask(id: string): T | undefined {
    return this.active.size > 0
      ? Array.from(this.active).find(t => t.id === id) ?? this.queue.find(t => t.id === id)
      : this.queue.find(t => t.id === id)
  }
}
