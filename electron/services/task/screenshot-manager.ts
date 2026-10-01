// 截图管理器 ScreenshotManager
// 参数：并发5 / 间隔0（来源 Core/Tasks/ScreenShotManager.cs）
import { AbstractTask, TaskDispatcher } from './task-dispatcher'
import { BaseManager } from './base-manager'
import { ffmpegService } from '../ffmpeg-service'

export interface ScreenshotTaskOptions {
  videoPath: string
  outputDir: string
  count?: number
  ignoreStart?: number
  ignoreEnd?: number
  /**
   * 文件名前缀，默认 'ScreenShot'。
   * 详情页按「以 VID 打头」列举截图（video:images），所以按影片截图时
   * 必须传 `${VID}_ScreenShot`，否则生成的图详情页读不到。
   */
  prefix?: string
  width?: number
  threadNum?: number
  /** true = 在可用区间内随机取时间点；false = 等分 */
  random?: boolean
}

export interface GifTaskOptions {
  videoPath: string
  outputFile: string
  width?: number
  height?: number
  duration?: number
}

export class ScreenshotTask extends AbstractTask {
  opts: ScreenshotTaskOptions
  outputFiles: string[] = []

  constructor(opts: ScreenshotTaskOptions, id?: string) {
    super(id)
    this.opts = opts
    this.title = `截图: ${opts.videoPath.split(/[\\/]/).pop()?.slice(0, 50) || opts.videoPath}`
  }

  get payload(): any { return { kind: 'screenshot', opts: this.opts } }

  protected async doWork(): Promise<void> {
    this.checkStatus()
    this.setProgress(5, '获取视频时长...')

    const count = this.opts.count ?? 10
    const ignoreStart = this.opts.ignoreStart ?? 1
    const ignoreEnd = this.opts.ignoreEnd ?? 1
    const random = this.opts.random ?? true
    this.log(`开始截图: ${this.opts.videoPath}（${count} 张，${random ? '随机' : '等分'}取点${this.opts.prefix ? `，前缀 ${this.opts.prefix}` : ''}）`)

    try {
      const info = await ffmpegService.getVideoInfo(this.opts.videoPath)
      this.checkStatus()
      this.setProgress(10, `时长 ${info.duration.toFixed(0)}s，开始截取 ${count} 张${random ? '（随机）' : '（等分）'}...`)

      const times = random
        ? ffmpegService.getRandomTimePoints(info.duration, count, ignoreStart, ignoreEnd)
        : ffmpegService.getEqualTimePoints(info.duration, count, ignoreStart, ignoreEnd)
      const prefix = this.opts.prefix || 'ScreenShot'
      for (let i = 0; i < times.length; i++) {
        this.checkStatus()
        const outFile = `${this.opts.outputDir}/${prefix}-${String(i + 1).padStart(2, '0')}.jpg`
        await ffmpegService.takeSingleScreenshot(
          this.opts.videoPath, outFile, times[i], this.opts.width, this.opts.threadNum ?? 1
        )
        this.outputFiles.push(outFile)
        this.setProgress(10 + Math.floor(((i + 1) / times.length) * 90), `已完成 ${i + 1}/${times.length}`)
      }

      this.setProgress(100, `截图完成，共 ${this.outputFiles.length} 张`)
      this.log(`Screenshot OK: ${this.opts.videoPath} -> ${this.outputFiles.length} files`)
    } catch (e) {
      if (e instanceof Error && e.name === 'TaskCanceledError') throw e
      this.log(`截图失败: ${e instanceof Error ? e.message : String(e)}`)
      throw e
    }
  }
}

export class GifTask extends AbstractTask {
  opts: GifTaskOptions
  outputFile: string = ''

  constructor(opts: GifTaskOptions, id?: string) {
    super(id)
    this.opts = opts
    this.title = `生成GIF: ${opts.videoPath.split(/[\\/]/).pop()?.slice(0, 50) || opts.videoPath}`
  }

  get payload(): any { return { kind: 'gif', opts: this.opts } }

  protected async doWork(): Promise<void> {
    this.checkStatus()
    this.setProgress(10, '开始生成GIF...')
    this.log(`开始生成 GIF: ${this.opts.videoPath} -> ${this.opts.outputFile}`)
    try {
      this.outputFile = await ffmpegService.generateGif({
        videoPath: this.opts.videoPath,
        outputPath: this.opts.outputFile,
        width: this.opts.width,
        height: this.opts.height,
        duration: this.opts.duration
      })
      this.setProgress(100, 'GIF生成完成')
      this.log(`GIF OK: ${this.outputFile}`)
    } catch (e) {
      if (e instanceof Error && e.name === 'TaskCanceledError') throw e
      this.log(`GIF失败: ${e instanceof Error ? e.message : String(e)}`)
      throw e
    }
  }
}

export type ScreenShotTaskUnion = ScreenshotTask | GifTask

export class ScreenshotManager extends BaseManager<ScreenShotTaskUnion> {
  protected taskType = 'screenshot'
  private static instance: ScreenshotManager | null = null

  protected createFromPayload(payload: any, id: string): ScreenShotTaskUnion {
    if (payload?.kind === 'gif') {
      return new GifTask(payload.opts, id)
    }
    return new ScreenshotTask(payload?.opts || {}, id)
  }

  private constructor() {
    super(new TaskDispatcher<ScreenShotTaskUnion>({
      taskCount: 5,
      taskDelay: 0,
      enableLongTaskDelay: false
    }))
  }

  static getInstance(): ScreenshotManager {
    if (!ScreenshotManager.instance) ScreenshotManager.instance = new ScreenshotManager()
    return ScreenshotManager.instance
  }

  addScreenshotTask(videoPath: string, outputDir: string, opts?: Omit<ScreenshotTaskOptions, 'videoPath' | 'outputDir'>): string {
    const task = new ScreenshotTask({ videoPath, outputDir, ...(opts || {}) })
    this.addTask(task)
    return task.id
  }

  addGifTask(videoPath: string, outputFile: string, opts?: Omit<GifTaskOptions, 'videoPath' | 'outputFile'>): string {
    const task = new GifTask({ videoPath, outputFile, ...(opts || {}) })
    this.addTask(task)
    return task.id
  }

  cancelTask(id: string): boolean {
    return super.cancelTask(id)
  }

  listTasks() {
    return this.listSnapshots()
  }
}

export const screenshotManager = ScreenshotManager.getInstance()
