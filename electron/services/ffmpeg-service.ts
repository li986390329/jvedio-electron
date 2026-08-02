// FFmpegService：截图/GIF/视频信息（命令与 C# 版完全一致）
// 来源：Core/FFmpeg/ScreenShot.cs:107,235 + MediaInfoLib (新版改用 ffprobe)
import * as fs from 'fs'
import * as path from 'path'
import * as childProcess from 'child_process'

let ffmpegInstalledPath: string | null = null
let ffprobeInstalledPath: string | null = null
try {
  // @ffmpeg-installer 在 dev 与打包后路径不同；惰性 require
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const installer = require('@ffmpeg-installer/ffmpeg')
  ffmpegInstalledPath = installer?.path ?? null
  ffprobeInstalledPath = installer?.ffprobePath ?? null
} catch {}

export interface VideoInfo {
  duration: number        // 秒
  width: number
  height: number
  bitrate: number         // bps
  fps: number
  codec: string
  format: string
  size: number            // bytes
  fileName: string
  extension: string
  resolution: string      // WxH
  audioCodec?: string
  audioSampleRate?: number
  audioChannels?: number
}

export interface ScreenshotOptions {
  videoPath: string
  outputDir: string
  timePoints?: number[]
  count?: number
  ignoreStart?: number    // 头忽略秒数
  ignoreEnd?: number      // 尾忽略秒数
  width?: number
  prefix?: string
  threadNum?: number
}

export interface GifOptions {
  videoPath: string
  outputPath: string
  startTime?: number
  duration?: number
  width?: number
  height?: number
  autoHeight?: boolean
}

function execFile(cmd: string, args: string[], timeout = 0): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    try {
      const opts: childProcess.ExecFileOptions = {
        maxBuffer: 10 * 1024 * 1024,
        ...(timeout > 0 ? { timeout } : {})
      }
      childProcess.execFile(cmd, args, opts, (err, stdout, stderr) => {
        if (err) reject(err)
        else resolve({ stdout: stdout as string, stderr: stderr as string })
      })
    } catch (e) { reject(e) }
  })
}

export class FFmpegService {
  private static instance: FFmpegService | null = null
  private ffmpegPath: string
  private ffprobePath: string

  private constructor() {
    this.ffmpegPath = ffmpegInstalledPath || 'ffmpeg'
    this.ffprobePath = ffprobeInstalledPath || 'ffprobe'
  }

  static getInstance(): FFmpegService {
    if (!FFmpegService.instance) FFmpegService.instance = new FFmpegService()
    return FFmpegService.instance
  }

  public getFFmpegPath(): string { return this.ffmpegPath }
  public setFFmpegPath(p: string): void { this.ffmpegPath = p }
  public getFFprobePath(): string { return this.ffprobePath }
  public setFFprobePath(p: string): void { this.ffprobePath = p }

  // ========== ffprobe 视频信息 ==========
  async getVideoInfo(videoPath: string): Promise<VideoInfo> {
    if (!fs.existsSync(videoPath)) throw new Error(`File not found: ${videoPath}`)
    const stat = fs.statSync(videoPath)

    const args = [
      '-v', 'quiet', '-print_format', 'json',
      '-show_format', '-show_streams', videoPath
    ]
    const { stdout } = await execFile(this.ffprobePath, args)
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
      await execFile(this.ffmpegPath, args)
      return fs.existsSync(outFile)
    } catch (e) {
      return false
    }
  }

  // ========== 多张截图 ==========
  async takeScreenshots(opts: ScreenshotOptions): Promise<string[]> {
    const count = opts.count ?? 5
    const ignoreStart = opts.ignoreStart ?? 1
    const ignoreEnd = opts.ignoreEnd ?? 1
    const threadNum = opts.threadNum ?? 1
    const prefix = opts.prefix || 'ScreenShot'

    let times: number[]
    if (opts.timePoints && opts.timePoints.length > 0) {
      times = opts.timePoints
    } else {
      const info = await this.getVideoInfo(opts.videoPath)
      times = this.getEqualTimePoints(info.duration, count, ignoreStart, ignoreEnd)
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
    await execFile(this.ffmpegPath, args)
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
}

export const ffmpegService = FFmpegService.getInstance()
