// 截断管理器 TrimManager
// ------------------------------------------------------------
// 用途：调用 ffmpeg 截掉影片开头的片头广告。
// 默认「覆盖原文件」（直接替换源文件，覆盖前校验产出可播放，校验不过自动退化为另存）；
// 也可选择保留源文件、同目录另存一份带后缀的新文件。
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
import { ffmpegService, type FfmpegProgress, type TrimMode, type TrimResult } from '../ffmpeg-service'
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
  /**
   * 截断后是否覆盖原文件。
   * true  = 直接替换源文件（默认）；会先做可播放性校验，校验不过自动退化为另存。
   * false = 保留源文件，同目录另存一份带后缀的新文件。
   */
  overwrite?: boolean
}

export interface TrimTaskResult {
  output: string
  inputSize: number
  outputSize: number
  durationSec: number
  startSec: number
  mode: TrimMode
  /** true = 已覆盖原文件（output 就是源文件路径） */
  overwritten?: boolean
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

/** 目标是否被其它进程占用（播放器占着源文件时 rename 会 EPERM/EBUSY） */
function isBusyError(e: any): boolean {
  const c = String(e?.code || '')
  return c === 'EPERM' || c === 'EBUSY' || c === 'EACCES'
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

    const overwrite = !!this.opts.overwrite
    // 覆盖模式：最终落点就是原文件本身（忽略输出目录/后缀）；否则同目录加后缀另存
    const outputDir = overwrite ? '' : (this.opts.outputDir || '')
    const output = overwrite ? input : trimOutputFor(input, this.opts.outputSuffix, outputDir)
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

    // ===== 覆盖原文件模式 =====
    if (overwrite) {
      // 安全闸门：正式覆盖前先用 ffprobe 校验产出是否真正可播放、时长是否真的变短，
      // 避免把原文件替换成一个坏文件（ffmpeg 偶发产出 0 字节/无法解码的半成品）。
      const verify = await this.verifyOutput(tmp, duration)
      if (!verify.ok) {
        // 校验不过：退化为「保留新文件（带后缀）」而非覆盖原文件，绝不丢片
        const safeOut = trimOutputFor(input, this.opts.outputSuffix || '_cut', this.opts.outputDir || '')
        this.log(`覆盖校验未通过：${verify.reason}，已改为保留新文件而非覆盖原文件`)
        try { if (fs.existsSync(safeOut)) fs.unlinkSync(safeOut) } catch { /* ignore */ }
        placeFile(tmp, safeOut)
        this.tmpFile = ''
        this.result = {
          output: safeOut, inputSize: res.inputSize, outputSize: res.outputSize,
          durationSec: res.durationSec, startSec: res.startSec, mode: res.mode, overwritten: false,
        }
        const saved = res.inputSize > 0
          ? ` · 体积 ${formatBytes(res.inputSize)} → ${formatBytes(res.outputSize)}` : ''
        this.setProgress(100, `已完成（未覆盖原文件）：${path.basename(safeOut)}${saved}`)
        this.log(`输出文件：${safeOut}`)
        this.logThroughput(res, mode)
        return
      }

      // 覆盖：先备份原名 → 落位 → 删除备份；任一环失败都回滚，原文件始终可恢复
      const oldPath = `${input}.jvold`
      try { if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath) } catch { /* ignore */ }
      try {
        fs.renameSync(input, oldPath)
      } catch (e: any) {
        if (isBusyError(e)) {
          throw new Error(`无法覆盖原文件：${path.basename(input)} 正在被其它程序占用（请关闭播放器/资源管理器预览后重试）`)
        }
        throw new Error(`无法移动原文件到备份：${e?.message || e}`)
      }
      try {
        placeFile(tmp, input)
      } catch (e: any) {
        // 回滚：把原文件放回去
        try { fs.renameSync(oldPath, input) } catch { /* 尽力而为 */ }
        if (isBusyError(e)) {
          throw new Error(`无法写入截断结果：${path.basename(input)} 被占用或目录不可写（请关闭播放器，或检查受控文件夹访问设置）`)
        }
        throw e
      }
      this.tmpFile = ''
      // 覆盖成功，删除备份
      try { if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath) } catch { /* ignore */ }
      this.log(`已覆盖原文件：${input}`)
      this.result = {
        output: input, inputSize: res.inputSize, outputSize: res.outputSize,
        durationSec: res.durationSec, startSec: res.startSec, mode: res.mode, overwritten: true,
      }
      const saved = res.inputSize > 0
        ? ` · 体积 ${formatBytes(res.inputSize)} → ${formatBytes(res.outputSize)}` : ''
      this.setProgress(100, `已覆盖原文件：${path.basename(input)}${saved}`)
      this.log(`输出文件：${input}`)
      this.logThroughput(res, mode)
      return
    }

    // ===== 非覆盖：原逻辑（就位为带后缀的新文件）=====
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
    this.logThroughput(res, mode)
  }

  /**
   * 覆盖前的安全校验：确认 tmp 是真正可播放、且时长确实短于原片的视频。
   * 只解析 metadata（ffprobe -show_format/-show_streams），不读取整个文件，开销很小。
   */
  private async verifyOutput(tmp: string, srcDuration: number): Promise<{ ok: boolean; reason?: string }> {
    try {
      const info = await ffmpegService.getVideoInfo(tmp)
      if (!info || info.duration <= 0) return { ok: false, reason: '产出视频无法读取时长' }
      if (srcDuration > 0 && info.duration >= srcDuration * 0.999) {
        return {
          ok: false,
          reason: `产出时长 ${info.duration.toFixed(1)}s 未明显短于原片 ${srcDuration.toFixed(1)}s，疑似未真正截断`,
        }
      }
      if (info.size <= 0) return { ok: false, reason: '产出文件体积为 0' }
      return { ok: true }
    } catch (e: any) {
      return { ok: false, reason: e?.message || '校验产出失败' }
    }
  }

  /** 吞吐统计：用于判断慢在 ffmpeg 参数还是磁盘本身 */
  private logThroughput(res: TrimResult, mode: TrimMode): void {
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
