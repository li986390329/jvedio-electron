// 压缩管理器 CompressManager
// ------------------------------------------------------------
// 用途：调用 ffmpeg 对影片做「无损 / 视觉无损」压缩，支持批量 + 实时进度 + 取消。
// 设计要点：
//   1. 跑在主进程（与截图/扫描任务同框架），渲染进程只收进度事件 → 不卡主界面
//   2. 默认并发 1（编码吃满 CPU，串行最稳），可在设置里调到 1~4
//   3. 先写临时文件，成功后再替换原文件（失败/取消自动回滚，绝不留下损坏文件）
//   4. 可保留原文件备份；完成后回写 metadata 的 Size / Hash
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { AbstractTask, TaskDispatcher } from './task-dispatcher'
import { BaseManager } from './base-manager'
import { ffmpegService, type CompressPreset, getCompressPreset, type CompressResult, type FfmpegProgress, type SpeedTier } from '../ffmpeg-service'
import { DBConnection } from '../../db/connection'
import { calcFileHash } from '../../utils/hash'

export interface CompressTaskOptions {
  /** 影片路径 */
  input: string
  /** 关联的数据库记录（用于完成后回写 Size/Hash） */
  dataId?: number
  /** 压缩预设 id（见 ffmpeg-service.COMPRESS_PRESETS） */
  presetId?: string
  /** replace = 压缩后替换原文件（默认）；new-file = 保留原文件，另存一份 */
  mode?: 'replace' | 'new-file'
  /** replace 模式下是否保留原文件备份 */
  keepBackup?: boolean
  /** new-file 模式的文件名后缀，默认 '-compressed' */
  outputSuffix?: string
  /** 限制 ffmpeg 编码线程数（0 = 自动） */
  threads?: number
  /** 硬件解码方式（cuda / qsv / d3d11va）；留空 = 软解 */
  hwaccel?: string
  /** 输出最大高度（只缩不放），0 = 保持原分辨率 */
  maxHeight?: number
  /** 速度档位 */
  speed?: SpeedTier
}

export interface CompressTaskResult {
  output: string
  inputSize: number
  outputSize: number
  durationSec: number
  skippedEncode: boolean
  /** true = 压完体积没变小，已放弃结果保留原文件 */
  noGain?: boolean
}

/** 压完体积至少要比原来小这么多才算有收益（留 2% 余量给封装开销） */
const MIN_GAIN_RATIO = 0.98

/** 体积格式化（与 UI 保持一致） */
export function formatBytes(n: number): string {
  if (!n || n < 0) return '0 B'
  const gb = n / 1024 / 1024 / 1024
  if (gb >= 1) return `${gb.toFixed(2)} GB`
  const mb = n / 1024 / 1024
  if (mb >= 1) return `${mb.toFixed(1)} MB`
  return `${(n / 1024).toFixed(0)} KB`
}

/** 生成临时输出文件路径（同目录，保证 rename 原子） */
export function tempOutputFor(input: string): string {
  const dir = path.dirname(input)
  const ext = path.extname(input)
  const base = path.basename(input, ext)
  return path.join(dir, `${base}.jvtmp${ext || '.mp4'}`)
}

/** new-file 模式的输出路径 */
export function sideOutputFor(input: string, suffix = '-compressed'): string {
  const dir = path.dirname(input)
  const ext = path.extname(input)
  const base = path.basename(input, ext)
  return path.join(dir, `${base}${suffix || '-compressed'}${ext || '.mp4'}`)
}

/**
 * 判断 ffmpeg 报错是否属于「输出文件写不进去」。
 * Windows 上最常见的是 Defender「受控文件夹访问」拦住了 ffmpeg.exe，
 * 此时 Node 自己仍然有写权限 → 可以退到系统临时目录出片，再由 Node 搬回去。
 */
export function isOutputWriteError(msg: string): boolean {
  return /permission denied|access is denied|read-only|read only|error opening output|error opening output files|invalid argument|no space left|not enough space/i.test(String(msg || ''))
}

/** 回退输出目录：系统临时目录下的独立子目录 */
function fallbackTempFor(input: string): string {
  const ext = path.extname(input) || '.mp4'
  const base = path.basename(input, ext)
  const dir = path.join(os.tmpdir(), 'jvedio-compress')
  try { fs.mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  return path.join(dir, `${base}.jvtmp${ext}`)
}

/**
 * 把 src 放到 dst：同盘用 rename（原子），跨盘用「先复制到 .jvpart 再改名」。
 * 不直接用 copyFileSync 覆盖目标，避免中途失败留下半截文件。
 */
export function placeFile(src: string, dst: string): void {
  try {
    fs.renameSync(src, dst)
    return
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e
  }
  const part = `${dst}.jvpart`
  try { if (fs.existsSync(part)) fs.unlinkSync(part) } catch { /* ignore */ }
  fs.copyFileSync(src, part)
  fs.renameSync(part, dst)
  try { fs.unlinkSync(src) } catch { /* ignore */ }
}

/**
 * placeFile 的异步版本：同盘仍是瞬间 rename；跨盘时改为**分块流式拷贝 + 进度回调**，
 * 绝不调用会阻塞主进程的 copyFileSync —— 否则数 GB 文件搬移时整个 Electron 主进程被卡死
 * （界面假死、进度条停在 98%）。
 *
 * @param onProgress 跨盘拷贝进度回调，frac ∈ [0,1]
 * @param shouldStop 返回 true 时中断拷贝（取消场景），抛 CancelError
 * @param throttleMs 进度回调最小间隔
 */
export async function placeFileAsync(
  src: string, dst: string,
  onProgress?: (frac: number) => void,
  shouldStop?: () => boolean,
  throttleMs = 200,
): Promise<void> {
  // 同盘：原子改名，瞬间完成
  try {
    fs.renameSync(src, dst)
    return
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e
  }
  // 跨盘：异步流式拷贝，拷贝期间主线程可继续响应（进度 / 取消）
  const part = `${dst}.jvpart`
  try { if (fs.existsSync(part)) fs.unlinkSync(part) } catch { /* ignore */ }
  const total = safeSize(src)
  let copied = 0
  let lastReport = 0
  let stopped = false
  await new Promise<void>((resolve, reject) => {
    const rs = fs.createReadStream(src)
    const ws = fs.createWriteStream(part)
    let errored: Error | null = null
    const fail = (err: Error) => {
      if (errored) return
      errored = err
      try { rs.destroy() } catch { /* ignore */ }
      try { ws.destroy() } catch { /* ignore */ }
      reject(err)
    }
    rs.on('error', fail)
    ws.on('error', fail)
    rs.on('data', (chunk: string | Buffer) => {
      copied += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
      // 取消：立即中断，留 .jvpart 由调用方清理
      if (shouldStop && shouldStop()) {
        stopped = true
        try { rs.destroy() } catch { /* ignore */ }
        try { ws.destroy() } catch { /* ignore */ }
        reject(new Error('CANCELED'))
        return
      }
      const now = Date.now()
      if (onProgress && total > 0 && now - lastReport >= throttleMs) {
        lastReport = now
        onProgress(Math.min(1, copied / total))
      }
    })
    rs.pipe(ws)
    ws.on('finish', () => {
      if (errored || stopped) return
      if (onProgress) onProgress(1)
      resolve()
    })
  })
  // 拷贝完成 → 改名就位 → 删除源；任一环失败都尽力回滚 .jvpart
  try {
    fs.renameSync(part, dst)
  } catch (e: any) {
    try { if (fs.existsSync(part)) fs.unlinkSync(part) } catch { /* ignore */ }
    throw e
  }
  try { if (fs.existsSync(src)) fs.unlinkSync(src) } catch { /* ignore */ }
}

function safeSize(p: string): number {
  try { return fs.statSync(p).size } catch { return 0 }
}

/** 目标是否被其它进程占用（播放器占着源文件时 rename 会 EPERM/EBUSY） */
function isBusyError(e: any): boolean {
  const c = String(e?.code || '')
  return c === 'EPERM' || c === 'EBUSY' || c === 'EACCES'
}

export class CompressTask extends AbstractTask {
  opts: CompressTaskOptions
  result?: CompressTaskResult
  /** 当前正在写的临时文件（取消/失败时清理） */
  private tmpFile: string = ''
  /** 已完成编码的标记文件后缀（与临时文件同名 + 该后缀） */
  private static readonly READY_SUFFIX = '.ready.json'
  /** 成品已产出（供「继续」直接落盘，不重跑 ffmpeg） */
  private tmpReady = false;

  constructor(opts: CompressTaskOptions, id?: string) {
    super(id)
    this.opts = {
      mode: 'replace',
      keepBackup: false,
      outputSuffix: '-compressed',
      threads: 0,
      ...opts,
    }
    const name = opts.input.split(/[\\/]/).pop() || opts.input
    this.title = `压缩: ${name.slice(0, 60)}`
  }

  get payload(): any { return { kind: 'compress', opts: this.opts } }

  /** 供取消时调用：删除半成品 */
  cleanupTemp(): void {
    try { if (this.tmpFile && fs.existsSync(this.tmpFile)) fs.unlinkSync(this.tmpFile) } catch { /* ignore */ }
  }

  /** 准备临时输出文件：清掉可能存在的残留（残留被占用时换个名字，避免 ffmpeg 直接失败） */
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

  /** 目录可写性预检：Node 都没权限时直接快速失败，并给出可操作的提示 */
  private assertWritable(dir: string, what: string): void {
    try {
      fs.accessSync(dir, fs.constants.W_OK)
    } catch {
      throw new Error(
        `无法写入${what}：${dir}。请检查磁盘是否为只读/写保护、` +
        `文件夹权限，或 Windows 安全中心的「受控文件夹访问」是否拦截了本程序`
      )
    }
  }

  /**
   * 断点续作：上次**已经压完**、只是卡在最后的改名/覆盖（典型是文件被播放器占用），
   * 这次直接复用成品落盘 —— 否则点「继续」会把几小时的编码重跑一遍。
   * 校验输入路径、预设、体积三项一致，避免把别的参数的半成品当成品用。
   */
  private tryReuseTemp(tmpPath: string, input: string, presetId: string): CompressResult | null {
    try {
      if (!fs.existsSync(tmpPath)) return null
      const marker = `${tmpPath}${CompressTask.READY_SUFFIX}`
      if (!fs.existsSync(marker)) return null
      const m = JSON.parse(fs.readFileSync(marker, 'utf8'))
      if (!m || m.input !== input || String(m.presetId) !== String(presetId)) return null
      const size = fs.statSync(tmpPath).size
      if (!size || size !== Number(m.size)) return null
      return {
        output: tmpPath,
        inputSize: Number(m.inputSize) || 0,
        outputSize: size,
        durationSec: Number(m.durationSec) || 0,
        skippedEncode: !!m.skippedEncode,
        preset: getCompressPreset(presetId),
        note: '复用上次已完成的压缩结果',
      }
    } catch {
      return null
    }
  }

  /** 标记「该临时文件已是完整成品」 */
  private markTempReady(tmp: string, res: CompressResult, input: string, presetId: string): void {
    this.tmpReady = true
    try {
      fs.writeFileSync(
        `${tmp}${CompressTask.READY_SUFFIX}`,
        JSON.stringify({
          input, presetId,
          size: fs.statSync(tmp).size,
          inputSize: res.inputSize,
          outputSize: res.outputSize,
          durationSec: res.durationSec,
          skippedEncode: !!res.skippedEncode,
          at: Date.now(),
        })
      )
    } catch { /* 标记写不了只失去续作能力，不影响主流程 */ }
  }

  /** 落盘就位后清掉标记 */
  private clearTempMarker(tmp: string): void {
    try {
      const p = `${tmp}${CompressTask.READY_SUFFIX}`
      if (fs.existsSync(p)) fs.unlinkSync(p)
    } catch { /* ignore */ }
  }

  /**
   * 解析本次压缩使用的预设。
   * 未指定 presetId 时**不再死板地回落到 CPU 档**：先做硬件探测（结果有缓存），
   * 有可用显卡就直接走 GPU 预设 —— 否则通过 IPC/批量入口发起的压缩会一直用
   * 最慢的 CPU H.265，用户根本不知道自己有更快的选择。
   */
  private async resolvePreset(): Promise<CompressPreset> {
    if (this.opts.presetId) return getCompressPreset(this.opts.presetId)
    try {
      const hw = await ffmpegService.detectHwEncoders()
      if (hw?.recommendedPresetId) return getCompressPreset(hw.recommendedPresetId)
    } catch { /* 探测失败按无显卡处理 */ }
    return getCompressPreset()
  }

  protected async doWork(): Promise<void> {
    try {
      await this.doCompress()
    } catch (e) {
      // 已压完的产物必须保留：否则「继续」找不到成品，只能从头重跑 ffmpeg
      if (!this.tmpReady) this.cleanupTemp()
      throw e
    }
  }

  private async doCompress(): Promise<void> {
    this.checkStatus()
    const input = this.opts.input
    if (!fs.existsSync(input)) throw new Error('文件不存在：' + input)

    const preset: CompressPreset = await this.resolvePreset()
    this.setProgress(2, `准备压缩（${preset.name}）…`)
    this.log(`开始压缩: ${input}（预设 ${preset.name}${this.opts.speed ? `，速度 ${this.opts.speed}` : ''}${this.opts.maxHeight ? `，最高 ${this.opts.maxHeight}p` : ''}${this.opts.hwaccel ? '，硬件解码' : ''}）`)

    // 用 ffprobe 预先拿时长，进度才准
    let duration = 0
    let inputSize = 0
    try {
      const info = await ffmpegService.getVideoInfo(input)
      duration = info.duration
      inputSize = info.size
    } catch (e: any) {
      throw new Error('读取视频信息失败（ffmpeg 不可用？）：' + (e?.message || e))
    }
    this.checkStatus()

    // 源目录不可写时 Node 也会失败，提前报错，避免白压一遍才发现放不回去
    this.assertWritable(path.dirname(input), '影片所在目录')

    const tmpPath = tempOutputFor(input)
    let last = 0
    const runEncode = async (out: string) => ffmpegService.compress(
      {
        input, output: out,
        presetId: preset,
        threads: this.opts.threads,
        // 【关键】UI 选的「速度档位 / 降分辨率 / 硬件解码」必须透传，
        // 否则 buildCompressArgs 收不到这些参数，用户怎么选都用预设默认值
        // ——速度档默认 fast 本应让 x264/x265 走 veryfast（比 medium 快数倍）。
        speed: this.opts.speed,
        maxHeight: this.opts.maxHeight,
        hwaccel: this.opts.hwaccel,
      },
      (p: FfmpegProgress, pct: number) => {
        // 进度只增不减，避免 ffmpeg 输出抖动导致进度条倒退
        if (pct < last) return
        last = pct
        const speed = p.speed ? ` · ${p.speed.toFixed(1)}x` : ''
        const size = p.totalSize ? ` · 已输出 ${formatBytes(p.totalSize)}` : ''
        let eta = ''
        if (p.speed > 0 && duration > 0) {
          const remain = Math.max(0, duration - p.outTimeSec) / p.speed
          eta = ` · 剩余约 ${Math.ceil(remain / 60)} 分钟`
        }
        this.setProgress(pct, `压缩中 ${pct.toFixed(1)}%${speed}${size}${eta}`)
      },
      () => this.isCanceled()
    )

    // ===== 断点续作：上次已压完、只是卡在落盘 → 直接复用，不重跑编码 =====
    let tmp: string
    let res: CompressResult
    let reused = this.tryReuseTemp(tmpPath, input, preset.id)
    if (!reused) {
      const fb = fallbackTempFor(input)
      if (fb !== tmpPath) reused = this.tryReuseTemp(fb, input, preset.id)
      if (reused) tmp = fb
    }
    if (reused) {
      tmp = reused.output
      this.tmpFile = tmp
      this.tmpReady = true
      res = reused
      this.setProgress(98, '已存在完成的压缩结果，正在落盘…')
      this.log(`复用上次已完成的压缩结果（跳过重新编码）：${tmp}`)
    } else {
      tmp = this.prepareTemp(tmpPath)
      try {
        res = await runEncode(tmp)
      } catch (e: any) {
        // ffmpeg 写不进源目录（Windows 上典型为 Defender「受控文件夹访问」拦了 ffmpeg.exe），
        // 但 Node 自己往往仍有写权限 → 改用系统临时目录出片，之后由 Node 搬回原位置。
        if (!isOutputWriteError(e?.message)) throw e
        this.cleanupTemp()
        const fb = fallbackTempFor(input)
        this.log(`源目录写入被拒绝（${e?.message || e}），改用临时目录出片：${fb}`)
        tmp = this.prepareTemp(fb)
        res = await runEncode(tmp)
      }
      // 标记「已产出成品」：此后即便改名失败也保留，供「继续」直接落盘
      this.markTempReady(tmp, res, input, preset.id)
    }
    this.checkStatus()

    if (res.note) this.log(res.note)
    if (res.skippedEncode) {
      this.log(`源文件已是 ${String(res.preset.videoCodec === 'libx265' ? 'H.265' : 'H.264')}，自动改为只复制不重编码，避免画质损失`)
    }

    // ===== 收益保护：压完没变小就保留原文件 =====
    // 高码率 10-bit / 低复杂度片源在硬件编码器上很容易「越压越大」，
    // 直接替换等于白丢画质还占更多空间，这里拦掉。
    if (!res.skippedEncode && inputSize > 0 && res.outputSize >= inputSize * MIN_GAIN_RATIO) {
      try { if (tmp && fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ }
      this.clearTempMarker(tmp)
      this.tmpFile = ''
      this.tmpReady = false
      const growPct = ((res.outputSize - inputSize) / inputSize) * 100
      this.result = {
        output: input, inputSize, outputSize: inputSize,
        durationSec: duration, skippedEncode: false, noGain: true,
      }
      const msg = `压缩后未减小（${formatBytes(inputSize)} → ${formatBytes(res.outputSize)}` +
        `${growPct > 0 ? `，+${growPct.toFixed(1)}%` : ''}），已保留原文件`
      this.setProgress(100, msg)
      this.log(msg + '。建议：源已是高效编码时可改用「无损重封装」，或换压缩率更高的档位')
      return
    }

    // ===== 落位：先备份再替换，失败自动回滚 =====
    this.setProgress(99.5, '压缩完成，正在替换文件…')
    let finalPath = tmp
    if (this.opts.mode === 'new-file') {
      const target = sideOutputFor(input, this.opts.outputSuffix)
      this.setProgress(99.5, '压缩完成，正在落盘…')
      await placeFileAsync(tmp, target, (f) => this.setProgress(99.5 + f * 0.5, `落盘中 ${Math.round(99.5 + f * 0.5)}%`))
      finalPath = target
      this.tmpFile = ''
      this.clearTempMarker(tmp)
    } else {
      const oldPath = `${input}.jvold`
      try { if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath) } catch { /* ignore */ }
      try {
        fs.renameSync(input, oldPath)
      } catch (e: any) {
        if (isBusyError(e)) {
          throw new Error(`无法替换原文件：${input} 正在被其它程序占用（请关闭播放器/资源管理器预览后重试）`)
        }
        throw new Error(`无法移动原文件到 ${oldPath}：${e?.message || e}`)
      }
      try {
        this.setProgress(99.5, '压缩完成，正在落盘…')
        await placeFileAsync(tmp, input, (f) => this.setProgress(99.5 + f * 0.5, `落盘中 ${Math.round(99.5 + f * 0.5)}%`))
      } catch (e: any) {
        // 回滚：把原文件放回去
        try { fs.renameSync(oldPath, input) } catch { /* 尽力而为 */ }
        if (isBusyError(e)) {
          throw new Error(`无法写入压缩结果：${input} 被占用或目录不可写（请关闭播放器，或检查受控文件夹访问设置）`)
        }
        throw e
      }
      this.tmpFile = ''
      this.clearTempMarker(tmp)
      finalPath = input
      if (this.opts.keepBackup) {
        const backup = `${input}.jvbackup`
        // 同盘是瞬间 rename，但跨盘/异常路径会走拷贝 → 必须用异步版，
        // 否则数 GB 备份会把主进程卡住（与之前 98% 假死同理）
        try {
          await placeFileAsync(oldPath, backup, (f) => this.setProgress(100, `备份中 ${Math.round(f * 100)}%`))
        } catch { /* 备份失败不影响主结果 */ }
      } else {
        try { if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath) } catch { /* ignore */ }
      }
    }

    // ===== 回写数据库 =====
    if (this.opts.dataId && this.opts.mode === 'replace') {
      try {
        const db = DBConnection.getDatasDB()
        let hash = ''
        try { hash = calcFileHash(finalPath) } catch { /* 读不到就算了 */ }
        const size = fs.statSync(finalPath).size
        db.prepare(`UPDATE metadata SET Size=?, LastScanDate=? WHERE DataID=?`)
          .run(size, new Date().toISOString().slice(0, 19).replace('T', ' '), this.opts.dataId)
        if (hash) {
          try { db.prepare(`UPDATE metadata SET Hash=? WHERE DataID=?`).run(hash, this.opts.dataId) } catch { /* ignore */ }
        }
      } catch (e: any) {
        this.log(`回写数据库失败：${e?.message || e}`)
      }
    }

    const saved = inputSize > 0 ? ((inputSize - res.outputSize) / inputSize) * 100 : 0
    this.result = {
      output: finalPath, inputSize, outputSize: res.outputSize,
      durationSec: duration, skippedEncode: res.skippedEncode,
    }
    this.setProgress(100,
      `${formatBytes(inputSize)} → ${formatBytes(res.outputSize)}` +
      (saved > 0 ? `（省 ${saved.toFixed(1)}%）` : '') +
      (res.skippedEncode ? '（已是目标编码，未重编码）' : ''))
    this.log(`Compress OK: ${input} -> ${finalPath}, saved ${saved.toFixed(1)}%`)
  }

  /** 供 shouldStop 回调使用（AbstractTask 的 token 是私有的） */
  private isCanceled(): boolean {
    return this.status === 4 /* Canceled */
  }
}

export class CompressManager extends BaseManager<CompressTask> {
  protected taskType = 'compress'
  private static instance: CompressManager | null = null
  private concurrency: number = 1
  /** 用户/调用方是否**显式**设置过并发（显式设置后不再自动调整） */
  private concurrencyExplicit = false
  /** 自动并发是否已完成（首次压缩前算一次即可，探测结果有缓存） */
  private tuned = false

  protected createFromPayload(payload: any, id: string): CompressTask {
    return new CompressTask(payload?.opts || {}, id)
  }

  private constructor() {
    super(new TaskDispatcher<CompressTask>({ taskCount: 1, taskDelay: 0 }))
  }

  static getInstance(): CompressManager {
    if (!CompressManager.instance) CompressManager.instance = new CompressManager()
    return CompressManager.instance
  }

  /** 调整并发（仅空闲时生效，避免打断正在跑的编码）。显式设置后不再被自动策略覆盖 */
  setConcurrency(n: number): void {
    const v = Math.max(1, Math.min(4, Math.floor(n || 1)))
    this.concurrencyExplicit = true
    if (v === this.concurrency) return
    if (this.getCurrentCount() > 0) return
    this.concurrency = v
    this.dispatcher = new TaskDispatcher<CompressTask>({ taskCount: v, taskDelay: 0 })
  }
  getConcurrency(): number { return this.concurrency }

  /**
   * 并发自适应：按硬件与 CPU 核心数挑一个合理并发。
   *   - 有可用硬件编码：2（消费级 NVENC/QSV 一般允许多路会话，2 路能吃满又不易触发限制）
   *   - 纯 CPU 软编码：核心 ≥ 12 才开 2，否则 1（编码器自身已吃满多线程，并行反而互相抢）
   * 只在未显式设置、且当前空闲时生效；探测结果有缓存，只有第一次有几秒开销。
   */
  async ensureTuned(): Promise<void> {
    if (this.concurrencyExplicit || this.tuned) return
    this.tuned = true
    try {
      const hw = await ffmpegService.detectHwEncoders()
      const cores = os.cpus()?.length || 4
      const n = (hw?.available && hw.available.length) ? 2 : (cores >= 12 ? 2 : 1)
      if (n !== this.concurrency && this.getCurrentCount() === 0) {
        this.concurrency = n
        this.dispatcher = new TaskDispatcher<CompressTask>({ taskCount: n, taskDelay: 0 })
      }
    } catch { /* 探测失败保持默认 1 */ }
  }

  addCompressTask(opts: CompressTaskOptions): string {
    const task = new CompressTask(opts)
    this.addTask(task)
    return task.id
  }

  listTasks() { return this.listSnapshots() }

  /** 批量压缩：返回任务 id 列表 */
  addBatch(items: CompressTaskOptions[]): string[] {
    return items.map(o => this.addCompressTask(o))
  }

  /** 取消时把半成品临时文件删掉（等 ffmpeg 被 kill 后再删，否则文件被占用删不掉） */
  cancelTask(id: string): boolean {
    const ok = super.cancelTask(id)
    const t = this.listCurrent().find(x => x.id === id) ?? this.listHistory().find(x => x.id === id)
    if (t) {
      const task = t as CompressTask
      // 文件可能还被 ffmpeg 占用，失败后稍等再试一次
      setTimeout(() => {
        task.cleanupTemp()
        setTimeout(() => task.cleanupTemp(), 1500)
      }, 1200)
    }
    return ok
  }
}

export const compressManager = CompressManager.getInstance()
