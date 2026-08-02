// 下载管理器 DownloadManager
// 参数：并发2 / 间隔3000ms / 每5个暂停10s + 单任务后随机0-3000ms（防封）
// 来源：Core/Tasks/DownloadManager.cs:12-44 + DownLoadTask.cs:494
import * as fs from 'fs'
import * as path from 'path'
import axios from 'axios'
import { AbstractTask, TaskDispatcher } from './task-dispatcher'
import { BaseManager } from './base-manager'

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

  protected async doWork(): Promise<void> {
    this.ensureDir()
    let lastError: unknown = null

    for (let attempt = 0; attempt <= this.retries; attempt++) {
      this.checkStatus()
      try {
        this.setProgress(0, attempt > 0 ? `第${attempt + 1}次尝试...` : '开始下载')

        const response = await axios.get(this.url, {
          responseType: 'stream',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
            ...(this.headers || {})
          },
          timeout: this.timeout,
          onDownloadProgress: (progressEvent) => {
            this.checkStatus()
            if (progressEvent.total) {
              this.totalBytes = progressEvent.total
              this.bytesDownloaded = progressEvent.loaded
              this.setProgress(
                Math.floor((progressEvent.loaded / progressEvent.total) * 100),
                `${(progressEvent.loaded / 1024 / 1024).toFixed(1)}MB / ${(progressEvent.total / 1024 / 1024).toFixed(1)}MB`
              )
            }
          }
        })

        this.checkStatus()
        const writer = fs.createWriteStream(this.savePath)
        response.data.pipe(writer)

        await new Promise<void>((resolve, reject) => {
          writer.on('finish', () => resolve())
          writer.on('error', reject)
        })

        this.setProgress(100, '下载完成')
        this.log(`Download OK: ${this.url} -> ${this.savePath}`)
        return
      } catch (e) {
        lastError = e
        if (e instanceof Error && e.name === 'TaskCanceledError') throw e
        this.log(`下载失败(尝试${attempt + 1}/${this.retries + 1}): ${e instanceof Error ? e.message : String(e)}`)
        if (fs.existsSync(this.savePath)) {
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

  listDownloads() {
    return this.listSnapshots()
  }
}

export const downloadManager = DownloadManager.getInstance()
