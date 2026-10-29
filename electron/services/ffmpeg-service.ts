// FFmpegService：截图/GIF/视频信息（命令与 C# 版完全一致）
// 来源：Core/FFmpeg/ScreenShot.cs:107,235 + MediaInfoLib (新版改用 ffprobe)
import * as fs from 'fs'
import * as path from 'path'
import { runFile, canRun, spawnStream } from '../utils/process-runner'
import { ConfigService } from './config-service'

let ffmpegInstalledPath: string | null = null
let ffprobeInstalledPath: string | null = null
try {
  // @ffmpeg-installer 在 dev 与打包后路径不同；惰性 require
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const installer = require('@ffmpeg-installer/ffmpeg')
  ffmpegInstalledPath = installer?.path ?? null
  ffprobeInstalledPath = installer?.ffprobePath ?? null
} catch {}

/**
 * 用户在设置里指定的 ffmpeg 路径。
 *
 * 历史上有两个配置段都存这个东西：压缩页写 `CompressConfig.FFmpegPath`，
 * 早期下载页写 `FFmpegConfig.Path`。这里是唯一一处把两者合并成单一取值的地方
 * （压缩页优先），别在任何别处再写一遍优先级判断。
 */
export function resolveConfiguredFfmpegPath(): string {
  try {
    const compress = (ConfigService.get('CompressConfig', null) as any)?.FFmpegPath
    if (compress) return String(compress)
    const legacy = (ConfigService.get('FFmpegConfig', null) as any)?.Path
    return legacy ? String(legacy) : ''
  } catch {
    // 配置库还没打开（启动早期）就当没配
    return ''
  }
}

// 静态部分（预设表 / 参数构造 / 进度解析）与硬件探测已搬到 ./ffmpeg/ 下两个兄弟模块，
// 本文件从此只留「可执行文件怎么选、任务怎么跑」这层运行时逻辑。
import {
  COMPRESS_PRESETS, buildCompressArgs, buildTrimArgs, codecFamily, createProgressParser,
  getCompressPreset,
  type BuildCompressArgsInput, type CompressOptions, type CompressPreset, type CompressResult,
  type FfmpegProgress, type GifOptions, type ScreenshotOptions, type TrimMode, type TrimOptions,
  type TrimResult, type VideoInfo,
} from './ffmpeg/ffmpeg-presets'
import {
  HWACCEL_BY_VENDOR, emptyHwInfo, probeEncoders, probeHwEncoders, smokeTestEncoder,
  type HwEncoderInfo,
} from './ffmpeg/ffmpeg-hw-detect'

export class FFmpegService {
  private static instance: FFmpegService | null = null
  private ffmpegPath: string
  private ffprobePath: string
  /** 用户在设置里指定的自定义路径（优先级最高） */
  private customFfmpegPath: string = ''
  private customFfprobePath: string = ''
  /** 探测结果缓存（避免每次调用都 spawn -version） */
  private resolved: boolean = false
  private encodersCache: { libx264: boolean; libx265: boolean; aac: boolean } | null = null
  /** 硬件编码器探测结果缓存（含 1 秒冒烟测试，不能每次都跑） */
  private hwCache: HwEncoderInfo | null = null

  private constructor() {
    this.ffmpegPath = ffmpegInstalledPath || 'ffmpeg'
    this.ffprobePath = ffprobeInstalledPath || 'ffprobe'
  }

  static getInstance(): FFmpegService {
    if (!FFmpegService.instance) FFmpegService.instance = new FFmpegService()
    return FFmpegService.instance
  }

  public getFFmpegPath(): string { return this.ffmpegPath }
  public getFFprobePath(): string { return this.ffprobePath }
  public setFFmpegPath(p: string): void {
    this.customFfmpegPath = p || ''
    if (p) this.ffmpegPath = p
    this.resolved = false
    this.encodersCache = null
    this.hwCache = null
  }
  public setFFprobePath(p: string): void {
    this.customFfprobePath = p || ''
    if (p) this.ffprobePath = p
    this.resolved = false
  }

  /**
   * 选择可用的 ffmpeg / ffprobe，优先级：
   *   用户在设置里指定的自定义路径 → 系统 PATH（全局安装的 ffmpeg）→ 打包内置的 @ffmpeg-installer
   * 用户环境已全局安装 ffmpeg 时会优先使用系统版本（功能最完整）。
   */
  async resolveExecutables(): Promise<{ ffmpeg: string; ffprobe: string; source: string }> {
    if (this.resolved) {
      return { ffmpeg: this.ffmpegPath, ffprobe: this.ffprobePath, source: this.ffmpegPath === 'ffmpeg' ? 'system' : 'custom' }
    }
    // 自定义路径由服务自己读配置。以前只靠 ffmpeg:check 顺手注入一次，
    // 用户配了路径但没打开过设置页就去压缩/截图的话，配置会被静默忽略、退回系统 ffmpeg。
    if (!this.customFfmpegPath) {
      const cfg = resolveConfiguredFfmpegPath()
      if (cfg) this.customFfmpegPath = cfg
    }
    const ffCandidates = [this.customFfmpegPath, 'ffmpeg', ffmpegInstalledPath]
      .filter((x): x is string => !!x)
    for (const c of ffCandidates) {
      if (await canRun(c, ['-version'])) { this.ffmpegPath = c; break }
    }
    const probeCandidates = [this.customFfprobePath, 'ffprobe', ffprobeInstalledPath]
      .filter((x): x is string => !!x)
    for (const c of probeCandidates) {
      if (await canRun(c, ['-version'])) { this.ffprobePath = c; break }
    }
    this.resolved = true
    const source = this.ffmpegPath === 'ffmpeg' ? 'system' : (this.ffmpegPath === ffmpegInstalledPath ? 'bundled' : 'custom')
    return { ffmpeg: this.ffmpegPath, ffprobe: this.ffprobePath, source }
  }

  /** 环境自检：ffmpeg/ffprobe 路径 + 版本 + 可用编码器（UI 展示用） */
  async checkEnvironment(): Promise<{
    ok: boolean
    ffmpeg: string
    ffprobe: string
    source: string
    version: string
    encoders: { libx264: boolean; libx265: boolean; aac: boolean }
    hw: HwEncoderInfo
    error?: string
  }> {
    try {
      const { ffmpeg, ffprobe, source } = await this.resolveExecutables()
      let version = ''
      let encoders = { libx264: false, libx265: false, aac: false }
      try {
        const { stdout } = await runFile(ffmpeg, ['-version'], { timeoutMs: 8000 })
        const line = String(stdout || '').split('\n')[0] || ''
        const m = /ffmpeg version\s+([^\s]+)/i.exec(line)
        version = m ? m[1] : line.slice(0, 40)
      } catch (e: any) {
        return {
          ok: false, ffmpeg, ffprobe, source, version, encoders, error: 'ffmpeg 无法执行：' + (e?.message || e),
          hw: emptyHwInfo(),
        }
      }
      encoders = await this.getEncoders()
      const hw = await this.detectHwEncoders()
      return { ok: true, ffmpeg, ffprobe, source, version, encoders, hw }
    } catch (e: any) {
      return {
        ok: false, ffmpeg: this.ffmpegPath, ffprobe: this.ffprobePath, source: 'unknown',
        version: '', encoders: { libx264: false, libx265: false, aac: false },
        hw: { declared: [], available: [], recommendedPresetId: 'visual-lossless-h265', gpuName: '', tested: false },
        error: e?.message || String(e),
      }
    }
  }

  /** 解析 `ffmpeg -encoders` 判断是否支持 H.264 / H.265 / AAC */
  async getEncoders(): Promise<{ libx264: boolean; libx265: boolean; aac: boolean }> {
    if (this.encodersCache) return this.encodersCache
    this.encodersCache = await probeEncoders(this.ffmpegPath)
    return this.encodersCache
  }

  /**
   * 硬件编码可用性（列出 ≠ 能用，逐个做 1 秒冒烟编码验证）。
   * 探测本身在 ffmpeg-hw-detect.probeHwEncoders()；这里只负责「先确保路径就绪、再缓存结果」——
   * 缓存放在这里是刻意的：冒烟编码要 spawn 一次 ffmpeg，同一个会话里问几十次没必要。
   */
  async detectHwEncoders(force = false): Promise<HwEncoderInfo> {
    if (!force && this.hwCache) return this.hwCache
    await this.resolveExecutables()
    this.hwCache = await probeHwEncoders(this.ffmpegPath)
    return this.hwCache
  }

  // ========== ffprobe 视频信息 ==========
  async getVideoInfo(videoPath: string): Promise<VideoInfo> {
    await this.resolveExecutables()
    if (!fs.existsSync(videoPath)) throw new Error(`File not found: ${videoPath}`)
    const stat = fs.statSync(videoPath)

    const args = [
      '-v', 'quiet', '-print_format', 'json',
      '-show_format', '-show_streams', videoPath
    ]
    // 关键：ffprobe 必须带超时。某些大文件（moov 在文件尾）或异常封装会让 ffprobe
    // 长时间甚至永久挂起，若无超时则上层截断任务会卡死在「准备截断」阶段 → 表现为主程序无响应。
    const { stdout } = await runFile(this.ffprobePath, args, { timeoutMs: 30000 })
    const data = JSON.parse(stdout)
    const fmt = data.format || {}
    const vStream = (data.streams || []).find((s: any) => s.codec_type === 'video') || {}
    const aStream = (data.streams || []).find((s: any) => s.codec_type === 'audio') || {}

    const duration = parseFloat(fmt.duration || vStream.duration || '0') || 0
    const width = parseInt(vStream.width || '0', 10) || 0
    const height = parseInt(vStream.height || '0', 10) || 0

    // fps: "30000/1001" → 29.97
    let fps = 0
    const fpsStr = vStream.r_frame_rate || vStream.avg_frame_rate || '0/1'
    if (typeof fpsStr === 'string' && fpsStr.includes('/')) {
      const [n, d] = fpsStr.split('/').map((x: string) => parseInt(x, 10))
      if (d > 0) fps = n / d
    }

    return {
      duration, width, height,
      bitrate: parseInt(fmt.bit_rate || '0', 10) || 0,
      fps: Math.round(fps * 100) / 100,
      codec: vStream.codec_name || '',
      format: fmt.format_long_name || fmt.format_name || '',
      size: stat.size,
      fileName: path.basename(videoPath),
      extension: path.extname(videoPath).slice(1),
      resolution: width && height ? `${width}x${height}` : '',
      audioCodec: aStream.codec_name,
      audioSampleRate: aStream.sample_rate ? parseInt(aStream.sample_rate, 10) : undefined,
      audioChannels: aStream.channels,
    }
  }

  // ========== 等分时间点（排除头尾）==========
  getEqualTimePoints(duration: number, count = 5, ignoreStart = 1, ignoreEnd = 1): number[] {
    if (duration <= 0 || count <= 0) return []
    const head = Math.max(0, Math.min(duration / 3, ignoreStart))
    const tail = Math.max(0, Math.min(duration / 3, ignoreEnd))
    const usable = Math.max(0, duration - head - tail)
    if (usable <= 0) {
      // 太短则平均分布
      return Array.from({ length: count }, (_, i) => (duration * (i + 1)) / (count + 1))
    }
    const step = usable / (count + 1)
    return Array.from({ length: count }, (_, i) => head + step * (i + 1))
  }

  /** 随机时间点（排除头尾，排序后返回），用于「随机截 10 张图」 */
  getRandomTimePoints(duration: number, count = 10, ignoreStart = 1, ignoreEnd = 1): number[] {
    if (duration <= 0 || count <= 0) return []
    const head = Math.max(0, Math.min(duration / 3, ignoreStart))
    const tail = Math.max(0, Math.min(duration / 3, ignoreEnd))
    const usable = Math.max(0, duration - head - tail)
    if (usable <= 0) {
      return Array.from({ length: count }, (_, i) => (duration * (i + 1)) / (count + 1))
    }
    const set = new Set<number>()
    // 避免随机冲突导致数量不足：最多重试 count*5 次
    for (let i = 0; i < count * 5 && set.size < count; i++) {
      set.add(head + Math.random() * usable)
    }
    // 若仍有缺口（极短视频），用等分补齐
    while (set.size < count) {
      const idx = set.size
      set.add(head + (usable * (idx + 1)) / (count + 1))
    }
    return Array.from(set).sort((a, b) => a - b)
  }

  randomCutoff(duration: number, ignoreStart = 1, ignoreEnd = 1): number {
    const head = Math.max(0, Math.min(duration / 3, ignoreStart))
    const tail = Math.max(0, Math.min(duration / 3, ignoreEnd))
    const usable = Math.max(0, duration - head - tail)
    return head + Math.random() * usable
  }

  // ========== 单张截图（命令：ffmpeg -y -threads 1 -ss {t} -i "{p}" -f image2 -frames:v 1 "{out}" ==========
  async takeSingleScreenshot(videoPath: string, outFile: string, timeSec: number, width?: number, threadNum = 1): Promise<boolean> {
    if (!fs.existsSync(videoPath)) throw new Error(`Video not found: ${videoPath}`)
    const dir = path.dirname(outFile)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })

    const args: string[] = ['-y', '-threads', String(threadNum), '-ss', timeSec.toFixed(3), '-i', videoPath]
    if (width && width > 0) {
      args.push('-vf', `scale=${width}:-2`)
    }
    args.push('-f', 'image2', '-frames:v', '1', '-q:v', '2', outFile)

    try {
      await runFile(this.ffmpegPath, args)
      return fs.existsSync(outFile)
    } catch (e) {
      return false
    }
  }

  // ========== 多张截图 ==========
  async takeScreenshots(opts: ScreenshotOptions): Promise<string[]> {
    const count = opts.count ?? 10
    const ignoreStart = opts.ignoreStart ?? 1
    const ignoreEnd = opts.ignoreEnd ?? 1
    const threadNum = opts.threadNum ?? 1
    const prefix = opts.prefix || 'ScreenShot'
    const random = opts.random ?? false

    let times: number[]
    if (opts.timePoints && opts.timePoints.length > 0) {
      times = opts.timePoints
    } else {
      const info = await this.getVideoInfo(opts.videoPath)
      times = random
        ? this.getRandomTimePoints(info.duration, count, ignoreStart, ignoreEnd)
        : this.getEqualTimePoints(info.duration, count, ignoreStart, ignoreEnd)
    }

    const outputs: string[] = []
    const outDir = opts.outputDir
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })

    for (let i = 0; i < times.length; i++) {
      const outFile = path.join(outDir, `${prefix}-${String(i + 1).padStart(2, '0')}.jpg`)
      const ok = await this.takeSingleScreenshot(opts.videoPath, outFile, times[i], opts.width, threadNum)
      if (ok) outputs.push(outFile)
    }
    return outputs
  }

  // ========== GIF 生成（命令：ffmpeg -y -t {d} -ss {t} -i "{p}" -s {w}x{h} "{out}")
  async generateGif(opts: GifOptions): Promise<string> {
    if (!fs.existsSync(opts.videoPath)) throw new Error(`Video not found: ${opts.videoPath}`)
    const outDir = path.dirname(opts.outputPath)
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })

    const dur = opts.duration ?? 3
    let startTime: number
    if (opts.startTime !== undefined) {
      startTime = opts.startTime
    } else {
      const info = await this.getVideoInfo(opts.videoPath)
      startTime = this.randomCutoff(info.duration, 1, 1)
    }

    let width = opts.width ?? 300
    let height: number | string
    if (opts.autoHeight !== false && opts.height === undefined) {
      // 自动高度，先看视频比例
      try {
        const info = await this.getVideoInfo(opts.videoPath)
        if (info.width && info.height) {
          const ratio = info.height / info.width
          height = Math.max(1, Math.round(width * ratio / 2) * 2)
        } else {
          height = 168
        }
      } catch { height = opts.height ?? 168 }
    } else {
      height = opts.height ?? 168
    }

    const args: string[] = [
      '-y', '-t', String(dur), '-ss', startTime.toFixed(3),
      '-i', opts.videoPath,
      '-vf', `fps=10,scale=${width}:${height}:flags=lanczos`,
      '-loop', '0', opts.outputPath
    ]
    await runFile(this.ffmpegPath, args)
    if (!fs.existsSync(opts.outputPath)) {
      throw new Error('GIF generation failed')
    }
    return opts.outputPath
  }

  /**
   * 获取视频时长（ffprobe 快速版，不解析全部）
   */
  async getDuration(videoPath: string): Promise<number> {
    try {
      const info = await this.getVideoInfo(videoPath)
      return info.duration
    } catch {
      return 0
    }
  }

  /* ============================================================
     压缩（无损 / 视觉无损）
     - 通过 `-progress pipe:1` 实时解析进度，回调给任务层
     - shouldStop 返回 true 时立即 kill 掉 ffmpeg（取消任务）
     ============================================================ */
  async compress(
    opts: CompressOptions,
    onProgress?: (p: FfmpegProgress, percent: number) => void,
    shouldStop?: () => boolean
  ): Promise<CompressResult> {
    await this.resolveExecutables()
    if (!fs.existsSync(opts.input)) throw new Error(`File not found: ${opts.input}`)

    const base = typeof opts.presetId === 'string' || opts.presetId === undefined
      ? getCompressPreset(opts.presetId as string | undefined)
      : (opts.presetId as CompressPreset)

    // 拿时长用于算百分比；拿编码用于「已是目标编码就不再重编码」。
    // ffprobe 缺失时不能让整个压缩失败，降级为未知信息（进度按帧数/体积退化显示）。
    let info: VideoInfo | null = null
    try { info = await this.getVideoInfo(opts.input) } catch { info = null }
    const srcCodec = String(info?.codec || '').toLowerCase()
    const durationSec = Number(info?.duration || 0)
    // 源视频已经是目标编码 → 重编码只会白白损失画质，自动降级为「只复制」
    let preset = base
    let skippedEncode = false
    if (!base.lossless) {
      const target = codecFamily(base.videoCodec)
      if (target !== 'copy' && codecFamily(srcCodec) === target) {
        preset = { ...base, videoCodec: 'copy', lossless: true }
        skippedEncode = true
      }
    }

    // 硬件编码不可用（驱动/会话数限制）→ 回退到同家族 CPU 编码器，而不是让任务直接失败
    let hwaccel = opts.hwaccel || (preset.hw ? HWACCEL_BY_VENDOR[preset.hw] : '')
    let note: string | undefined
    if (!preset.lossless && preset.hw) {
      const smoke = await smokeTestEncoder(this.ffmpegPath, preset.hw)
      if (!smoke.ok) {
        const fam = codecFamily(preset.videoCodec)
        preset = {
          ...preset, hw: undefined, preset: 'medium',
          videoCodec: fam === 'hevc' ? 'libx265' : 'libx264',
        }
        hwaccel = ''
        note = `硬件编码不可用（${smoke.error || '未知原因'}），已自动回退 CPU 软编码（${preset.videoCodec}）`
      }
    }

    const outDir = path.dirname(opts.output)
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })

    // 单次执行；带硬件解码失败时会自动降级为纯软解重试一次。
    // 直接复用 runWithProgress（节流 0 = 保持即时回调，看门狗 0 = 不限时）。
    const runOnce = (hw: string): Promise<void> => this.runWithProgress(
      buildCompressArgs({
        input: opts.input, output: opts.output, preset,
        threads: opts.threads, hwaccel: hw, maxHeight: opts.maxHeight, speed: opts.speed,
      }),
      durationSec, onProgress, shouldStop, 0, 0
    )

    try {
      await runOnce(hwaccel)
    } catch (e: any) {
      // 硬件解码不可用（ffmpeg 未编译 cuda/驱动问题）→ 自动降级软解重试，不让整批失败
      if (hwaccel && e?.name !== 'TaskCanceledError') {
        note = `${note ? note + '；' : ''}硬件解码不可用，已改用软件解码重试`
        await runOnce('')
      } else {
        throw e
      }
    }

    if (!fs.existsSync(opts.output)) throw new Error('压缩完成但未生成输出文件')
    const inputSize = fs.statSync(opts.input).size
    const outputSize = fs.statSync(opts.output).size
    return { output: opts.output, inputSize, outputSize, durationSec, skippedEncode, preset, note }
  }

  /**
   * 通用：带进度回调与取消支持的 ffmpeg 执行。
   * 进度走 `-progress pipe:1`，取消靠外部轮询 + kill（ffmpeg 不响应 stdin）。
   */
  private async runWithProgress(
    args: string[],
    totalSec: number,
    onProgress?: (p: FfmpegProgress, percent: number) => void,
    shouldStop?: () => boolean,
    /**
     * 进度回调节流间隔（毫秒）。
     * 流拷贝模式下 ffmpeg 的 `-progress` 刷新极快，若每次都回调，
     * 上层会高频 setProgress → 推 IPC → 渲染层重绘，白白抢走 IO 与主线程时间。
     * 这里默认 400ms 合并一次；结束时会补发最后一次，保证进度能到 100%。
     */
    throttleMs = 400,
    /** 总执行看门狗（毫秒）。0 = 不限制；防止 ffmpeg 因源异常/磁盘卡死而永久不退出 */
    timeoutMs = 0
  ): Promise<void> {
    // 进度写到 stdout，日志写到 stderr，两者分开避免互相污染
    const full = ['-progress', 'pipe:1', '-nostats', ...args]
    const parser = createProgressParser()

    let lastEmit = 0
    // 用对象包一层：跨 await 的控制流分析会把裸变量收窄成 null，读不到属性
    const pend: { cur: { p: FfmpegProgress; pct: number } | null } = { cur: null }
    const emit = (p: FfmpegProgress, pct: number, force = false): void => {
      if (!onProgress) return
      const now = Date.now()
      if (!force && now - lastEmit < throttleMs) { pend.cur = { p, pct }; return }
      lastEmit = now
      pend.cur = null
      onProgress(p, pct)
    }

    // 收尾回填：进入改用 process-runner 的通用 spawnStream，
    // 取消轮询 / 看门狗 / stderr 尾剪 / 退出码判定都在那里面统一处理。
    await spawnStream({
      cmd: this.ffmpegPath,
      args: full,
      label: 'ffmpeg',
      ...(shouldStop ? { shouldStop } : {}),
      timeoutMs,
      onStdout: (text) => {
        let snapshots: FfmpegProgress[] = []
        try { snapshots = parser(text) } catch { /* 解析失败忽略 */ }
        if (!snapshots.length || !onProgress) return
        const last = snapshots[snapshots.length - 1]
        const pct = totalSec > 0
          ? Math.max(0, Math.min(99.9, (last.outTimeSec / totalSec) * 100))
          : 0
        emit(last, pct)
      },
    })
    // 成功结束：把被节流掉的最后一个进度补发出去，保证进度能到尾部
    if (pend.cur) emit(pend.cur.p, pend.cur.pct, true)
  }

  /**
   * 截断视频开头 N 秒，生成新文件（原文件不动）。
   * - copy 模式：流拷贝，秒级完成、无损，起点吸附到最近关键帧
   * - encode 模式：重新编码，精确到指定秒，但耗时较长
   */
  async trim(
    opts: TrimOptions,
    onProgress?: (p: FfmpegProgress, percent: number) => void,
    shouldStop?: () => boolean
  ): Promise<TrimResult> {
    await this.resolveExecutables()
    if (!fs.existsSync(opts.input)) throw new Error(`File not found: ${opts.input}`)

    const mode: TrimMode = opts.mode === 'encode' ? 'encode' : 'copy'
    const startSec = Number(opts.startSec) || 0
    if (startSec <= 0) throw new Error('截断秒数必须大于 0')

    const startedAt = Date.now()

    // 上层（trim-manager）已经探测过时长就直接复用，省掉一次 ffprobe
    let durationSec = Number(opts.durationSec) || 0
    if (durationSec <= 0) {
      try { durationSec = Number((await this.getVideoInfo(opts.input))?.duration || 0) } catch { durationSec = 0 }
    }
    if (durationSec > 0 && startSec >= durationSec) {
      throw new Error(`截断秒数 ${startSec}s 超过视频总时长 ${durationSec.toFixed(1)}s`)
    }

    const outDir = path.dirname(opts.output)
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })

    const totalSec = durationSec > 0 ? Math.max(1, durationSec - startSec) : 0

    // 看门狗：按文件大小给 ffmpeg 一个宽松的执行上限，超时即强制终止。
    // 杜绝「源异常 / 磁盘被 Defender 重度扫描」导致 ffmpeg 长时间不退出、任务永久挂起、UI 假死。
    let inputSize = 0
    try { inputSize = fs.statSync(opts.input).size } catch { /* ignore */ }
    const floorMs = mode === 'copy' ? 10 * 60_000 : 60 * 60_000
    const bySizeMs = mode === 'copy'
      ? (inputSize / (3 * 1024 * 1024)) * 1000   // copy 仅搬运，机械盘+Defender 最慢约 3MB/s
      : (inputSize / (0.5 * 1024 * 1024)) * 1000 // encode 重编码更慢，约 0.5MB/s 等效
    const watchdogMs = Math.max(floorMs, bySizeMs)

    const build = (withSubs: boolean) => buildTrimArgs({
      input: opts.input, output: opts.output, startSec, mode,
      crf: opts.crf, preset: opts.preset, threads: opts.threads,
      includeSubtitles: withSubs,
      faststart: !!opts.faststart,
    })

    let note: string | undefined
    let usedSubs = true
    try {
      await this.runWithProgress(build(true), totalSec, onProgress, shouldStop, 400, watchdogMs)
    } catch (e: any) {
      // mp4 装不下部分字幕格式（dvd_subtitle 等）→ 去掉字幕流重试，不让整批失败
      if (e?.name !== 'TaskCanceledError') {
        note = '原字幕流无法直接拷贝，已自动丢弃字幕'
        usedSubs = false
        await this.runWithProgress(build(false), totalSec, onProgress, shouldStop, 400, watchdogMs)
      } else {
        throw e
      }
    }

    if (!fs.existsSync(opts.output)) throw new Error('截断完成但未生成输出文件')
    const outputSize = fs.statSync(opts.output).size
    if (usedSubs) note = undefined
    return {
      output: opts.output, inputSize, outputSize, durationSec, startSec, mode,
      elapsedMs: Date.now() - startedAt,
      note,
    }
  }
}

export const ffmpegService = FFmpegService.getInstance()
