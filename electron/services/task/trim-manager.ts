// 截断管理器 TrimManager
// ------------------------------------------------------------
// 用途：调用 ffmpeg 截掉影片开头的片头广告，生成新文件（原文件不动）。
// 设计要点：
//   1. 与压缩/截图同框架：跑在主进程，渲染层只收进度事件 → 不卡主界面
//   2. copy 模式（默认）为流拷贝：秒级完成、画质音质零损失，起点吸附到最近关键帧
//      encode 模式重新编码：精确到指定秒，但耗时长、体积会变化
//   3. 先写临时文件再改名就位，失败/取消不会在目录里留下半截视频
//   4. 输出文件与源文件同目录、文件名加可配置后缀（默认 _cut），不入数据库
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { AbstractTask, TaskDispatcher } from './task-dispatcher'
import { BaseManager } from './base-manager'
import { ffmpegService, type FfmpegProgress, type TrimMode } from '../ffmpeg-service'
import { formatBytes, isOutputWriteError, placeFile } from './compress-manager'

export interface TrimTaskOptions {
  /** 影片路径 */
  input: string
  /** 关联的数据库记录（仅用于展示/日志，当前不回写数据库） */
  dataId?: number
  /** 从开头截掉的秒数 */
  startSec: number
  /** 截断方式，默认 copy */
  mode?: TrimMode
  /** encode 模式的画质（crf） */
  crf?: number
  /** encode 模式的速度档 */
  preset?: string
  /** 限制 ffmpeg 线程数（0 = 自动） */
  threads?: number
  /** 输出文件名后缀，默认 '_cut' */
  outputSuffix?: string
  /**
   * 输出目录（留空 = 与源文件同目录）。
   * 机械硬盘上指到另一块物理磁盘可显著加快：读写不再争抢同一磁头。
   */
  outputDir?: string
  /**
   * 是否把 mp4 的 moov 移到文件头（便于网络边下边播）。
   * 默认 false：开启后 ffmpeg 会把整个文件再重写一遍，数 GB 文件耗时几乎翻倍。
   */
  faststart?: boolean
}

export interface TrimTaskResult {
  output: string
  inputSize: number
  outputSize: number
  durationSec: number
  startSec: number
  mode: TrimMode
}

/** 生成输出路径：xxx.mp4 → xxx_cut.mp4（可指定独立输出目录，留空则与源文件同目录） */
export function trimOutputFor(input: string, suffix = '_cut', outputDir?: string): string {
  const ext = path.extname(input)
  const base = path.basename(input, ext)
  const dir = outputDir && outputDir.trim() ? outputDir.trim() : path.dirname(input)
  return path.join(dir, `${base}${suffix || '_cut'}${ext || '.mp4'}`)
}

/**
 * 临时输出文件路径。
 * 必须与**最终输出**同目录，这样最后一步只是原子改名，而不是跨盘复制数 GB。
 */
function tempOutputFor(input: string, outputDir?: string): string {
  const ext = path.extname(input)
  const base = path.basename(input, ext)
  const dir = outputDir && outputDir.trim() ? outputDir.trim() : path.dirname(input)
  return path.join(dir, `${base}.jvtrim${ext || '.mp4'}`)
}

/**
 * 回退输出目录：源目录写不进去（Defender「受控文件夹访问」等）时使用。
 * 优先用指定的输出目录（通常与最终目标同盘），否则退到系统临时目录
 * ——注意后者跨盘时，最后就位会退化成一次完整的复制。
 */
function fallbackTempFor(input: string, outputDir?: string): string {
  const ext = path.extname(input) || '.mp4'
  const base = path.basename(input, ext)
  const candidates = [
    outputDir && outputDir.trim() ? outputDir.trim() : '',
    path.join(os.tmpdir(), 'jvedio-trim'),
  ].filter(Boolean)
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.accessSync(dir, fs.constants.W_OK)
      return path.join(dir, `${base}.jvtrim${ext}`)
    } catch { /* 换下一个候选 */ }
  }
  const dir = path.join(os.tmpdir(), 'jvedio-trim')
  return path.join(dir, `${base}.jvtrim${ext}`)
}

export class TrimTask extends AbstractTask {
  opts: TrimTaskOptions
  result?: TrimTaskResult
  /** 当前正在写的临时文件（取消/失败时清理） */
  private tmpFile: string = ''

  constructor(opts: TrimTaskOptions, id?: string) {
    super(id)
    this.opts = {
      mode: 'copy',
      outputSuffix: '_cut',
      threads: 0,
      ...opts,
    }
    const name = opts.input.split(/[\\/]/).pop() || opts.input
    this.title = `截断 ${Math.round(opts.startSec || 0)}s: ${name.slice(0, 56)}`
  }

  get payload(): any { return { kind: 'trim', opts: this.opts } }

  /** 供取消时调用：删除半成品 */
  cleanupTemp(): void {
    try { if (this.tmpFile && fs.existsSync(this.tmpFile)) fs.unlinkSync(this.tmpFile) } catch { /* ignore */ }
  }

  /** 准备临时输出文件：清掉残留（残留被占用时换个名字，避免 ffmpeg 直接失败） */
  private prepareTemp(target: string): string {
    try {
      if (fs.existsSync(target)) fs.unlinkSync(target)
    } catch {
      const ext = path.extname(target)
      target = target.slice(0, target.length - ext.length) + `.${Date.now()}` + ext
    }
    this.tmpFile = target
    return target
  }

  protected async doWork(): Promise<void> {
    try {
      await this.doTrim()
    } catch (e) {
      this.cleanupTemp()
      throw e
    }
  }

  private async doTrim(): Promise<void> {
    this.checkStatus()
    const input = this.opts.input
    if (!fs.existsSync(input)) throw new Error('文件不存在：' + input)

    const mode: TrimMode = this.opts.mode === 'encode' ? 'encode' : 'copy'
    const startSec = Number(this.opts.startSec) || 0
    if (startSec <= 0) throw new Error('截断秒数必须大于 0')

    const outputDir = this.opts.outputDir || ''
    const output = trimOutputFor(input, this.opts.outputSuffix, outputDir)
    this.setProgress(2, `准备截断（${mode === 'copy' ? '流拷贝' : '重新编码'}，去掉开头 ${startSec}s）…`)

    // 预先拿时长：进度百分比与「秒数是否超长」校验都依赖它
    // （只探测一次，随后传给 ffmpegService.trim 复用，避免大文件重复 ffprobe）
    let duration = 0
    try {
      duration = Number((await ffmpegService.getVideoInfo(input))?.duration || 0)
    } catch (e: any) {
      throw new Error('读取视频信息失败（ffmpeg 不可用？）：' + (e?.message || e))
    }
    if (duration > 0 && startSec >= duration) {
      throw new Error(`截断秒数 ${startSec}s 超过视频总时长 ${duration.toFixed(1)}s`)
    }
    this.checkStatus()

    let tmp = this.prepareTemp(tempOutputFor(input, outputDir))
    let last = 0
    const runTrim = (out: string) => ffmpegService.trim(
      {
        input, output: out, startSec, mode,
        crf: this.opts.crf, preset: this.opts.preset, threads: this.opts.threads,
        // 复用已探测的时长，省掉一次 ffprobe
        durationSec: duration,
        faststart: this.opts.faststart,
      },
      (p: FfmpegProgress, pct: number) => {
        if (pct < last) return
        last = pct
        const speed = p.speed ? ` · ${p.speed.toFixed(1)}x` : ''
        const size = p.totalSize ? ` · 已输出 ${formatBytes(p.totalSize)}` : ''
        let eta = ''
        if (p.speed > 0 && duration > 0) {
          const remain = Math.max(0, duration - startSec - p.outTimeSec) / p.speed
          eta = ` · 剩余约 ${Math.ceil(remain / 60)} 分钟`
        }
        this.setProgress(pct, `截断中 ${pct.toFixed(1)}%${speed}${size}${eta}`)
      },
      () => this.isCanceled()
    )

    let res
    try {
      res = await runTrim(tmp)
    } catch (e: any) {
      // 同压缩：源目录写不进去（Defender「受控文件夹访问」等）时退到系统临时目录出片
      if (!isOutputWriteError(e?.message)) throw e
      this.cleanupTemp()
      const fb = fallbackTempFor(input)
      this.log(`源目录写入被拒绝（${e?.message || e}），改用临时目录出片：${fb}`)
      tmp = this.prepareTemp(fb)
      res = await runTrim(tmp)
    }
    this.checkStatus()

    if (res.note) this.log(res.note)

    // 就位：同盘 rename（原子），跨盘复制后改名，绝不留下半截文件
    placeFile(tmp, output)
    this.tmpFile = ''

    this.result = {
      output,
      inputSize: res.inputSize,
      outputSize: res.outputSize,
      durationSec: res.durationSec,
      startSec: res.startSec,
      mode: res.mode,
    }
    const saved = res.inputSize > 0
      ? ` · 体积 ${formatBytes(res.inputSize)} → ${formatBytes(res.outputSize)}`
      : ''
    this.setProgress(100, `已完成：${path.basename(output)}${saved}`)
    this.log(`输出文件：${output}`)

    // 吞吐统计：用于判断慢在 ffmpeg 参数还是磁盘本身
    const sec = (res.elapsedMs || 0) / 1000
    if (sec > 0.5) {
      const mbPerSec = (res.outputSize / 1048576) / sec
      let tip = ''
      if (mode === 'copy' && mbPerSec < 30) {
        tip = '（吞吐偏低：机械硬盘同盘读写，或 Windows Defender 正在实时扫描写入；'
          + '可把输出目录指到另一块磁盘，或把影片目录加入 Defender 排除项）'
      }
      this.log(`耗时 ${sec.toFixed(1)}s · 吞吐 ${mbPerSec.toFixed(1)} MB/s${this.opts.faststart ? ' · 含 faststart 二次重写' : ''}${tip}`)
    }
  }

  private isCanceled(): boolean {
    return this.status === 4 /* Canceled */
  }
}

export class TrimManager extends BaseManager<TrimTask> {
  protected taskType = 'trim'
  private static instance: TrimManager | null = null
  private concurrency: number = 1

  protected createFromPayload(payload: any, id: string): TrimTask {
    return new TrimTask(payload?.opts || {}, id)
  }

  private constructor() {
    super(new TaskDispatcher<TrimTask>({ taskCount: 1, taskDelay: 0 }))
  }

  static getInstance(): TrimManager {
    if (!TrimManager.instance) TrimManager.instance = new TrimManager()
    return TrimManager.instance
  }

  /** 调整并发（仅空闲时生效，避免打断正在跑的任务） */
  setConcurrency(n: number): void {
    const v = Math.max(1, Math.min(4, Math.floor(n || 1)))
    if (v === this.concurrency) return
    if (this.getCurrentCount() > 0) return
    this.concurrency = v
    this.dispatcher = new TaskDispatcher<TrimTask>({ taskCount: v, taskDelay: 0 })
  }
  getConcurrency(): number { return this.concurrency }

  addTrimTask(opts: TrimTaskOptions): string {
    const task = new TrimTask(opts)
    this.addTask(task)
    return task.id
  }

  listTasks() { return this.listSnapshots() }

  /** 批量截断：返回任务 id 列表 */
  addBatch(items: TrimTaskOptions[]): string[] {
    return items.map(o => this.addTrimTask(o))
  }

  /** 取消时清理半成品（等 ffmpeg 被 kill 后再删，否则文件被占用删不掉） */
  cancelTask(id: string): boolean {
    const ok = super.cancelTask(id)
    const t = this.listCurrent().find(x => x.id === id) ?? this.listHistory().find(x => x.id === id)
    if (t) {
      const task = t as TrimTask
      setTimeout(() => {
        task.cleanupTemp()
        setTimeout(() => task.cleanupTemp(), 1500)
      }, 1200)
    }
    return ok
  }
}

export const trimManager = TrimManager.getInstance()
