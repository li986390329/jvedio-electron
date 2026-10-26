// 下载管理器 DownloadManager
// 参数：并发2 / 间隔3000ms / 每5个暂停10s + 单任务后随机0-3000ms（防封）
// 来源：Core/Tasks/DownloadManager.cs:12-44 + DownLoadTask.cs:494
import * as fs from 'fs'
import * as path from 'path'
import axios from 'axios'
import { AbstractTask, TaskDispatcher } from './task-dispatcher'
import { BaseManager } from './base-manager'
import { formatBytes } from '../../utils/format'

export interface DownloadTaskOptions {
  url: string
  savePath: string
  retries?: number
  headers?: Record<string, string>
  timeout?: number
}

export class DownloadTask extends AbstractTask {
  url: string
  savePath: string
  retries: number
  headers?: Record<string, string>
  timeout: number
  bytesDownloaded: number = 0
  totalBytes: number = 0

  constructor(opts: DownloadTaskOptions, id?: string) {
    super(id)
    this.url = opts.url
    this.savePath = opts.savePath
    this.retries = opts.retries ?? 3
    this.headers = opts.headers
    this.timeout = opts.timeout ?? 60_000
    this.title = `下载: ${path.basename(opts.savePath) || opts.url.slice(0, 40)}`
  }

  private ensureDir(): void {
    const dir = path.dirname(this.savePath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
  }

  /** 持久化载荷：断点续传 / 重新下载都要用到 */
  get payload(): any {
    return {
      url: this.url,
      savePath: this.savePath,
      headers: this.headers,
      timeout: this.timeout,
      retries: this.retries,
    }
  }

  protected async doWork(): Promise<void> {
    this.ensureDir()
    this.log(`开始下载: ${this.url} -> ${this.savePath}`)
    let lastError: unknown = null

    for (let attempt = 0; attempt <= this.retries; attempt++) {
      this.checkStatus()
      // 断点续传：以「当前已落盘字节数」为起点继续（服务器支持 Range 时）。
      // 必须在每次尝试时重算：上一次尝试可能已写入部分数据，沿用旧偏移会导致
      // 同一区间被重复追加、文件损坏。
      // 注意：不能加 `status === Pending` 之类的判断 —— AbstractTask.run() 在调用
      // doWork() 前已把状态置为 Running，此类条件恒为假，会让续传彻底失效。
      let startOffset = 0
      try {
        const st = fs.statSync(this.savePath)
        if (st.size > 0) startOffset = st.size
      } catch { startOffset = 0 }
      if (attempt === 0 && startOffset > 0) {
        this.log(`检测到本地已存在 ${formatBytes(startOffset)}，将从断点继续（第 1 次尝试）`)
      } else if (attempt > 0) {
        this.log(`第 ${attempt + 1} 次尝试（共 ${this.retries + 1} 次）…`)
      }
      try {
        this.setProgress(
          startOffset > 0 ? Math.floor((startOffset / Math.max(1, this.totalBytes)) * 100) : 0,
          attempt > 0
            ? `第${attempt + 1}次尝试...`
            : (startOffset > 0 ? '断点续传中...' : '开始下载'),
        )

        const headers: Record<string, string> = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
          ...(this.headers || {}),
        }
        if (startOffset > 0) headers['Range'] = `bytes=${startOffset}-`

        const response = await axios.get(this.url, {
          responseType: 'stream',
          headers,
          timeout: this.timeout,
          onDownloadProgress: (ev) => {
            this.checkStatus()
            const total = Number(ev.total || 0)
            if (total <= 0) return
            // 进度按「整体文件」计算：已落盘偏移 + 本次已下 / 整体大小
            // （206 时 ev.total=剩余字节，200 时 ev.total=整文件大小，二者公式兼容）
            const fullTotal = startOffset > 0 ? startOffset + total : total
            const loadedNow = startOffset > 0 ? startOffset + ev.loaded : ev.loaded
            this.bytesDownloaded = loadedNow
            this.totalBytes = fullTotal
            this.setProgress(
              Math.floor((loadedNow / fullTotal) * 100),
              `${(loadedNow / 1024 / 1024).toFixed(1)}MB / ${(fullTotal / 1024 / 1024).toFixed(1)}MB`,
            )
          },
        })

        // 断点续传且服务器返回 206 → 追加写；否则（200 从头/不支持续传）覆盖写
        const status = (response as any).status as number
        const append = startOffset > 0 && status === 206
        const len = Number((response as any).headers?.['content-length'] || 0)
        if (len > 0) this.totalBytes = append ? startOffset + len : len

        this.checkStatus()
        const writer = fs.createWriteStream(this.savePath, { flags: append ? 'a' : 'w' })
        response.data.pipe(writer)

        await new Promise<void>((resolve, reject) => {
          writer.on('finish', () => resolve())
          writer.on('error', reject)
        })

        this.setProgress(100, '下载完成')
        const totalText = this.totalBytes > 0 ? `（${formatBytes(this.totalBytes)}）` : ''
        this.log(`下载完成 OK: ${this.savePath}${totalText}`)
        return
      } catch (e) {
        lastError = e
        if (e instanceof Error && e.name === 'TaskCanceledError') throw e
        this.log(`下载失败(尝试${attempt + 1}/${this.retries + 1}): ${e instanceof Error ? e.message : String(e)}`)
        // 失败且不处于续传中间态时，清理已写文件，避免留下半截脏数据
        if (fs.existsSync(this.savePath) && startOffset === 0) {
          try { fs.unlinkSync(this.savePath) } catch {}
        }
      }
    }
    throw lastError ?? new Error('下载失败')
  }
}

export class DownloadManager extends BaseManager<DownloadTask> {
  protected taskType = 'download'
  private static instance: DownloadManager | null = null

  protected createFromPayload(payload: any, id: string): DownloadTask {
    return new DownloadTask({
      url: payload?.url,
      savePath: payload?.savePath,
      headers: payload?.headers,
      timeout: payload?.timeout,
      retries: payload?.retries,
    }, id)
  }

  private constructor() {
    super(new TaskDispatcher<DownloadTask>({
      taskCount: 2,
      taskDelay: 3000,
      enableLongTaskDelay: true,
      longTaskCount: 5,
      longTaskDelay: 10_000,
      randomDelayAfterTask: 3000
    }))
  }

  static getInstance(): DownloadManager {
    if (!DownloadManager.instance) DownloadManager.instance = new DownloadManager()
    return DownloadManager.instance
  }

  addDownload(url: string, savePath: string, options?: Omit<DownloadTaskOptions, 'url' | 'savePath'>): string {
    const task = new DownloadTask({ url, savePath, ...(options || {}) })
    this.addTask(task)
    return task.id
  }

  addImageDownload(url: string, savePath: string): string {
    return this.addDownload(url, savePath, {
      timeout: 30_000,
      retries: 2,
      headers: {
        'Referer': new URL(url).origin + '/'
      }
    })
  }

  cancelDownload(id: string): boolean {
    return this.cancelTask(id)
  }

  /**
   * 重新下载：先从历史/当前中取出任务，删除本地残留的（可能半截的）文件，
   * 再交给基类重新入队执行，保证「重新下载」是从头完整拉取，而非断点续传。
   */
  async restart(id: string): Promise<boolean> {
    const task = this.historyTasks.find(t => t.id === id) ?? this.currentTasks.get(id)
    const sp = (task as DownloadTask | undefined)?.savePath
    if (sp && fs.existsSync(sp)) {
      try { fs.unlinkSync(sp) } catch { /* ignore */ }
    }
    return super.restart(id)
  }

  listDownloads() {
    return this.listSnapshots()
  }
}

export const downloadManager = DownloadManager.getInstance()
