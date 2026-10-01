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
import { formatBytes, isOutputWriteError, placeFile, placeFileAsync } from './compress-manager'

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
  /**
   * ffmpeg 是否已成功产出完整结果。
   * 已产出时，后续失败（典型：最后改名时文件被播放器/Defender 占用）**不能删半成品**，
   * 否则用户点「继续」找不到成品，只能从头重跑一次 ffmpeg。
   */
  private tmpReady: boolean = false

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

  /** 供取消时调用：删除半成品（连同「已产出」标记一起清掉） */
  cleanupTemp(): void {
    try { if (this.tmpFile && fs.existsSync(this.tmpFile)) fs.unlinkSync(this.tmpFile) } catch { /* ignore */ }
    this.clearTempMarker(this.tmpFile)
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

  /** 「产出已完成」标记的后缀（与临时文件同目录、同名 + 该后缀） */
  private static readonly READY_SUFFIX = '.ready.json'

  /**
   * 尝试复用上次已完成的截断结果：仅当标记存在、参数一致（同一输入 / 同一截断秒数 / 同一模式）
   * 且体积吻合时才复用，避免把上一次其它参数的半成品当成成品直接落盘。
   */
  private tryReuseTemp(tmpPath: string, input: string, startSec: number, mode: TrimMode): TrimResult | null {
    try {
      if (!fs.existsSync(tmpPath)) return null
      const marker = `${tmpPath}${TrimTask.READY_SUFFIX}`
      if (!fs.existsSync(marker)) return null
      const m = JSON.parse(fs.readFileSync(marker, 'utf8'))
      if (!m || m.input !== input || Number(m.startSec) !== startSec || m.mode !== mode) return null
      const size = fs.statSync(tmpPath).size
      if (!size || size !== Number(m.size)) return null
      return {
        output: tmpPath,
        inputSize: Number(m.inputSize) || 0,
        outputSize: size,
        durationSec: Number(m.durationSec) || 0,
        startSec,
        mode,
        elapsedMs: 0,
      }
    } catch {
      return null
    }
  }

  /** 标记「该临时文件已是完整成品」，使失败后「继续」能跳过 ffmpeg 直接落盘 */
  private markTempReady(tmp: string, res: TrimResult, input: string, startSec: number, mode: TrimMode): void {
    this.tmpReady = true
    try {
      fs.writeFileSync(
        `${tmp}${TrimTask.READY_SUFFIX}`,
        JSON.stringify({
          input, startSec, mode,
          size: fs.statSync(tmp).size,
          inputSize: res.inputSize,
          outputSize: res.outputSize,
          durationSec: res.durationSec,
          at: Date.now(),
        })
      )
    } catch { /* 标记写不了不影响主流程，只是失去断点续作能力 */ }
  }

  /** 落盘就位后清掉标记（成品已就位，不再需要续作） */
  private clearTempMarker(tmp: string): void {
    try {
      const p = `${tmp}${TrimTask.READY_SUFFIX}`
      if (fs.existsSync(p)) fs.unlinkSync(p)
    } catch { /* ignore */ }
  }

  protected async doWork(): Promise<void> {
    try {
      await this.doTrim()
    } catch (e) {
      // 已经截断完成的产物必须保留：否则「继续」会找不到成品，只能从头重跑 ffmpeg
      if (!this.tmpReady) this.cleanupTemp()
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
    this.log(`开始截断: ${input}（${mode === 'copy' ? '流拷贝' : '重新编码'}，去掉开头 ${startSec}s${overwrite ? '，覆盖原文件' : `，输出 ${output}`}${this.opts.faststart ? '，含 faststart' : ''}）`)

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

    const tmpPath = tempOutputFor(input, outputDir)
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
        // 截断进度只推进到 98%，剩余 2% 留给「落盘」阶段（跨盘时可见、且不阻塞）
        const shown = Math.min(pct, 98)
        const speed = p.speed ? ` · ${p.speed.toFixed(1)}x` : ''
        const size = p.totalSize ? ` · 已输出 ${formatBytes(p.totalSize)}` : ''
        let eta = ''
        if (p.speed > 0 && duration > 0) {
          const remain = Math.max(0, duration - startSec - p.outTimeSec) / p.speed
          eta = ` · 剩余约 ${Math.ceil(remain / 60)} 分钟`
        }
        this.setProgress(shown, `截断中 ${shown.toFixed(1)}%${speed}${size}${eta}`)
      },
      () => this.isCanceled()
    )

    let tmp: string
    let res: TrimResult
    // ===== 断点续作：上次已截断成功、只是卡在最后改名/覆盖 → 直接复用，不重跑 ffmpeg =====
    let reusedPath = ''
    let reused: TrimResult | null = this.tryReuseTemp(tmpPath, input, startSec, mode)
    if (reused) {
      reusedPath = tmpPath
    } else {
      // 上次若走了「目录写入被拒 → 系统临时目录」的回退路径，成品也落在那儿
      const fb = fallbackTempFor(input, outputDir)
      const r = fb !== tmpPath ? this.tryReuseTemp(fb, input, startSec, mode) : null
      if (r) { reused = r; reusedPath = fb }
    }
    if (reused) {
      tmp = reusedPath
      this.tmpFile = tmp
      res = reused
      this.setProgress(98, '已存在完成的截断结果，正在落盘…')
      this.log(`复用上次已完成的截断结果（跳过重新截断）：${tmp}`)
    } else {
      tmp = this.prepareTemp(tmpPath)
      try {
        res = await runTrim(tmp)
      } catch (e: any) {
        // 同压缩：源目录写不进去（Defender「受控文件夹访问」等）时退到系统临时目录出片
        if (!isOutputWriteError(e?.message)) throw e
        this.cleanupTemp()
        const fb = fallbackTempFor(input, outputDir)
        this.log(`源目录写入被拒绝（${e?.message || e}），改用临时目录出片：${fb}`)
        tmp = this.prepareTemp(fb)
        res = await runTrim(tmp)
      }
      // 标记「已产出成品」：此后即便改名失败也保留它，供「继续」直接落盘
      this.markTempReady(tmp, res, input, startSec, mode)
    }
    this.checkStatus()

    if (res.note) this.log(res.note)

    // ===== 覆盖原文件模式 =====
    if (overwrite) {
      // 安全闸门：正式覆盖前先用 ffprobe 校验产出是否真正可播放、时长是否真的变短，
      // 避免把原文件替换成一个坏文件（ffmpeg 偶发产出 0 字节/无法解码的半成品）。
      const verify = await this.verifyOutput(tmp, duration, mode)
      if (verify.warn) this.log('覆盖前校验：' + verify.warn)
      if (!verify.ok) {
        // 校验不过：退化为「保留新文件（带后缀）」而非覆盖原文件，绝不丢片
        const safeOut = trimOutputFor(input, this.opts.outputSuffix || '_cut', this.opts.outputDir || '')
        this.log(`覆盖校验未通过：${verify.reason}，已改为保留新文件而非覆盖原文件`)
        try { if (fs.existsSync(safeOut)) fs.unlinkSync(safeOut) } catch { /* ignore */ }
        placeFile(tmp, safeOut)
        this.tmpFile = ''
        this.clearTempMarker(tmp)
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
      this.setProgress(98, '截断完成，正在落盘…')
      try {
        await placeFileAsync(
          tmp, input,
          (frac) => this.setProgress(98 + frac * 2, `落盘中 ${Math.round(98 + frac * 2)}%`),
          () => this.isCanceled(),
        )
      } catch (e: any) {
        if (String(e?.message) === 'CANCELED') {
          // 落盘阶段被取消：原文件归位、清理半成品
          try { fs.renameSync(oldPath, input) } catch { /* 尽力而为 */ }
          this.cleanupTemp()
          throw new Error('已取消')
        }
        // 回滚：把原文件放回去
        try { fs.renameSync(oldPath, input) } catch { /* 尽力而为 */ }
        if (isBusyError(e)) {
          throw new Error(`无法写入截断结果：${path.basename(input)} 被占用或目录不可写（请关闭播放器，或检查受控文件夹访问设置）`)
        }
        throw e
      }
      this.tmpFile = ''
      this.clearTempMarker(tmp)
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

    // ===== 非覆盖：就位为带后缀的新文件 =====
    // 临时文件本就落在最终落点所在磁盘（tempOutputFor 用 outputDir），
    // 故这里绝大多数情况是「同盘瞬间改名」；仅当回退到系统临时目录才会跨盘，
    // 此时用异步流式拷贝 + 进度，绝不阻塞主进程（避免 98% 假死）。
    this.setProgress(98, '截断完成，正在落盘…')
    await placeFileAsync(
      tmp, output,
      (frac) => this.setProgress(98 + frac * 2, `落盘中 ${Math.round(98 + frac * 2)}%`),
      () => this.isCanceled(),
    )
    this.tmpFile = ''
    this.clearTempMarker(tmp)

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
   * 覆盖前的安全校验：只拦「产出不可用」的场景（不存在 / 0 字节 / 无法解码），
   * 这些才是替换原文件会毁片的情况。
   * - ffprobe 已带 30s 超时：copy 模式下即便 ffprobe 超时/失败也**不**阻止覆盖
   *   （流拷贝几乎不会损坏视频，强行拦截反而让任务卡死/退化为另存）；
   * - 「时长是否变短」**不再作为拦截条件**（见下方实现注释）：长片截几秒时比例变化极小，
   *   比例阈值会大量误判，且没截断成功也只是多一份完整副本，不会丢片。
   * - encode 模式仍严格要求 ffprobe 成功，否则不覆盖原文件。
   */
  private async verifyOutput(tmp: string, srcDuration: number, mode: TrimMode): Promise<{ ok: boolean; reason?: string; warn?: string }> {
    try {
      fs.accessSync(tmp, fs.constants.R_OK)
    } catch {
      return { ok: false, reason: '产出文件不存在或不可读' }
    }
    let size = 0
    try { size = fs.statSync(tmp).size } catch { return { ok: false, reason: '产出文件无法访问' } }
    if (size <= 0) return { ok: false, reason: '产出文件体积为 0' }

    let info: any = null
    try { info = await ffmpegService.getVideoInfo(tmp) } catch { info = null }

    // 「时长是否变短」仅作为提示，**不再阻止覆盖**。原因：
    //   1. 片越长，截掉固定秒数的相对变化越小 —— 3 小时的片只截 8s，变化仅 0.07%，
    //      任何比例阈值（原来的 0.999）都会把它误判成「没截断」，白白退化成另存；
    //   2. 即便真没截断，产出的也是一份**完整可播放**的副本，覆盖原文件并不会丢片。
    // 真正必须拦的是「产出不可用」（0 字节 / 无法解码），那才会毁片。
    let durWarn = ''
    if (info && info.duration > 0 && srcDuration > 0 && info.duration >= srcDuration - 0.5) {
      durWarn = `产出时长 ${info.duration.toFixed(1)}s 与原片 ${srcDuration.toFixed(1)}s 基本相同` +
        `（可能未真正截断，或容器 duration 未随截断更新）`
    }

    if (!info && mode !== 'copy') {
      return { ok: false, reason: '无法读取产出视频信息（ffprobe 失败），为保险起见未覆盖原文件' }
    }
    const warn = !info
      ? '（未做可播放性校验：ffprobe 超时/失败，但流拷贝模式下产出基本可正常播放）'
      : durWarn
    return { ok: true, warn }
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
