// FFmpegService：截图/GIF/视频信息（命令与 C# 版完全一致）
// 来源：Core/FFmpeg/ScreenShot.cs:107,235 + MediaInfoLib (新版改用 ffprobe)
import * as fs from 'fs'
import * as path from 'path'
import * as childProcess from 'child_process'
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
  /** true = 在可用区间内随机取时间点；false = 等分 */
  random?: boolean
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

/** 探测某个可执行文件能否正常执行（用于选择 ffmpeg/ffprobe） */
function probeExecutable(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!cmd) return resolve(false)
    try {
      const p = childProcess.spawn(cmd, ['-version'], { windowsHide: true, stdio: 'ignore' })
      let settled = false
      const done = (v: boolean) => { if (!settled) { settled = true; resolve(v) } }
      const timer = setTimeout(() => { try { p.kill() } catch { /* ignore */ } done(false) }, 8000)
      p.on('error', () => { clearTimeout(timer); done(false) })
      p.on('close', (code) => { clearTimeout(timer); done(code === 0) })
    } catch { resolve(false) }
  })
}

/* ============================================================
   压缩预设
   ------------------------------------------------------------
   「无损」分两种：
     - 真·无损（remux）：不重新编码，视音频流原样复制，画质 100% 不变
     - 视觉无损（CRF 重编码）：用 H.265/H.264 的低 CRF 重编码，肉眼几乎
       看不出差别；音轨始终 copy，保证声音与字幕零损失
   ============================================================ */
export type CompressVideoCodec =
  | 'copy' | 'libx264' | 'libx265'
  | 'hevc_nvenc' | 'h264_nvenc'
  | 'hevc_qsv'   | 'h264_qsv'
  | 'hevc_amf'   | 'h264_amf'

export type CompressAudioMode = 'copy' | 'aac192' | 'aac128'

/** 硬件编码方案 */
export type HwVendor = 'nvenc' | 'qsv' | 'amf'

/** 编码速度档位：越快，体积越大 */
export type SpeedTier = 'fast' | 'balanced' | 'quality'

export const SPEED_LABELS: Record<SpeedTier, string> = {
  fast: '速度优先（体积略大）',
  balanced: '均衡',
  quality: '压缩率优先（明显更慢）',
}

export interface CompressPreset {
  id: string
  name: string
  desc: string
  /** true = 不重编码，画质 100% 保留 */
  lossless: boolean
  videoCodec: CompressVideoCodec
  /** CRF / CQ（copy 模式忽略）：越小画质越好、体积越大 */
  crf: number
  /** 编码器速度预设：越慢压缩率越高 */
  preset: string
  audio: CompressAudioMode
  keepSubtitles: boolean
  /** 硬件编码方案；未设置 = 纯 CPU */
  hw?: HwVendor
  /** 预设分组（UI 分组展示用） */
  group?: 'lossless' | 'cpu' | 'gpu'
}

/** 编码器归属的视频家族，用于「源已是目标编码就跳过重编码」 */
export function codecFamily(codec: string): 'copy' | 'hevc' | 'h264' {
  const c = String(codec || '').toLowerCase()
  if (c === 'copy') return 'copy'
  if (/hevc|x265|265/.test(c)) return 'hevc'
  return 'h264'
}

/** 各速度档位 → 编码器 preset 实参 */
const CPU_PRESET_BY_SPEED: Record<SpeedTier, string> = {
  fast: 'veryfast', balanced: 'medium', quality: 'slow',
}
const NVENC_PRESET_BY_SPEED: Record<SpeedTier, string> = {
  fast: 'p1', balanced: 'p4', quality: 'p6',
}
const QSV_PRESET_BY_SPEED: Record<SpeedTier, string> = {
  fast: 'veryfast', balanced: 'medium', quality: 'slow',
}
const AMF_QUALITY_BY_SPEED: Record<SpeedTier, string> = {
  fast: 'speed', balanced: 'balanced', quality: 'quality',
}

/** 硬件编码对应的硬件解码方式 */
export const HWACCEL_BY_VENDOR: Record<HwVendor, string> = {
  nvenc: 'cuda', qsv: 'qsv', amf: 'd3d11va',
}
export const HW_VENDOR_LABEL: Record<HwVendor, string> = {
  nvenc: 'NVIDIA NVENC', qsv: 'Intel 核显 QSV', amf: 'AMD AMF',
}

/** 硬件编码探测结果 */
export interface HwEncoderInfo {
  /** ffmpeg 编译里列出的硬件编码器 */
  declared: HwVendor[]
  /** 冒烟编码实际通过的（真正可用） */
  available: HwVendor[]
  /** 根据硬件推荐的预设 id */
  recommendedPresetId: string
  /** 显卡名称（best-effort，取不到为空） */
  gpuName: string
  /** NVIDIA 驱动版本（能取到时），用于判断 NVENC API 是否够新 */
  driver?: string
  tested: boolean
  /** 冒烟失败的具体原因（如驱动版本过低），UI 用来给出针对性建议 */
  failures?: Record<string, string>
}

export function emptyHwInfo(): HwEncoderInfo {
  return { declared: [], available: [], recommendedPresetId: 'visual-lossless-h265', gpuName: '', tested: false }
}

/** best-effort 取显卡名与驱动版本：NVIDIA 走 nvidia-smi，其余走 WMI */
async function detectGpu(): Promise<{ name: string; driver: string }> {
  try {
    const { stdout } = await execFile(
      'nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader'], 8000)
    const line = String(stdout || '').split('\n').find(x => x.trim()) || ''
    const parts = line.split(',').map(s => s.trim())
    if (parts[0]) return { name: parts[0], driver: parts[1] || '' }
  } catch { /* 没有 NVIDIA */ }
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join '; '"], 15000)
      const s = String(stdout || '').trim()
      if (s) return { name: s.split(';')[0].trim(), driver: '' }
    } catch { /* ignore */ }
  }
  return { name: '', driver: '' }
}

export const COMPRESS_PRESETS: CompressPreset[] = [
  {
    id: 'remux',
    name: '无损重封装（不重编码）',
    desc: '视音频流原样复制，画质 100% 不变，速度最快；仅清理冗余轨道与封装开销',
    lossless: true, videoCodec: 'copy', crf: 0, preset: 'veryfast',
    audio: 'copy', keepSubtitles: true, group: 'lossless',
  },
  /* ---------- CPU 软编码 ---------- */
  {
    id: 'visual-lossless-h265',
    name: '视觉无损 · H.265（CPU）',
    desc: 'HEVC CRF 22 重编码 + 音轨原样复制，肉眼几乎无差别，体积通常减少 40%~60%；CPU 编码很慢',
    lossless: false, videoCodec: 'libx265', crf: 22, preset: 'medium',
    audio: 'copy', keepSubtitles: false, group: 'cpu',
  },
  {
    id: 'visual-lossless-h264',
    name: '视觉无损 · H.264（CPU · 兼容性优先）',
    desc: 'AVC CRF 18 重编码 + 音轨原样复制，老设备/电视也能直接播放，体积减少 20%~40%',
    lossless: false, videoCodec: 'libx264', crf: 18, preset: 'medium',
    audio: 'copy', keepSubtitles: false, group: 'cpu',
  },
  {
    id: 'high-h265',
    name: '高压缩 · H.265（CPU · 最慢）',
    desc: 'HEVC CRF 26 + slow 档，体积最小但有轻微画质损失，耗时极长，建议只对少量珍藏片使用',
    lossless: false, videoCodec: 'libx265', crf: 26, preset: 'slow',
    audio: 'aac128', keepSubtitles: false, group: 'cpu',
  },
  /* ---------- GPU 硬件编码 ---------- */
  {
    id: 'gpu-hevc-nvenc',
    name: '显卡加速 · H.265（NVIDIA）',
    desc: 'NVENC 硬件编码，速度通常是 CPU 的 20~40 倍；为保住观感用 CQ 24，体积比 CPU 档大约 10%~20%',
    lossless: false, videoCodec: 'hevc_nvenc', crf: 24, preset: 'p4',
    audio: 'copy', keepSubtitles: false, hw: 'nvenc', group: 'gpu',
  },
  {
    id: 'gpu-h264-nvenc',
    name: '显卡加速 · H.264（NVIDIA）',
    desc: 'NVENC H.264，兼容性最好，速度最快；CQ 20，老设备/电视可直接播放',
    lossless: false, videoCodec: 'h264_nvenc', crf: 20, preset: 'p4',
    audio: 'copy', keepSubtitles: false, hw: 'nvenc', group: 'gpu',
  },
  {
    id: 'gpu-hevc-qsv',
    name: '显卡加速 · H.265（Intel 核显）',
    desc: 'QSV 硬件编码，速度约是 CPU 的 8~15 倍；适合没有独显的笔记本',
    lossless: false, videoCodec: 'hevc_qsv', crf: 24, preset: 'medium',
    audio: 'copy', keepSubtitles: false, hw: 'qsv', group: 'gpu',
  },
  {
    id: 'gpu-h264-qsv',
    name: '显卡加速 · H.264（Intel 核显）',
    desc: 'QSV H.264 硬件编码，兼容性好，速度快',
    lossless: false, videoCodec: 'h264_qsv', crf: 20, preset: 'medium',
    audio: 'copy', keepSubtitles: false, hw: 'qsv', group: 'gpu',
  },
  {
    id: 'gpu-hevc-amf',
    name: '显卡加速 · H.265（AMD）',
    desc: 'AMF 硬件编码，速度约是 CPU 的 10~20 倍',
    lossless: false, videoCodec: 'hevc_amf', crf: 24, preset: 'balanced',
    audio: 'copy', keepSubtitles: false, hw: 'amf', group: 'gpu',
  },
  {
    id: 'gpu-h264-amf',
    name: '显卡加速 · H.264（AMD）',
    desc: 'AMF H.264 硬件编码，兼容性好，速度快',
    lossless: false, videoCodec: 'h264_amf', crf: 20, preset: 'balanced',
    audio: 'copy', keepSubtitles: false, hw: 'amf', group: 'gpu',
  },
]

export function getCompressPreset(id?: string): CompressPreset {
  return COMPRESS_PRESETS.find(p => p.id === id) || COMPRESS_PRESETS[1]
}

/** 构造压缩命令参数（纯函数，便于单测） */
export interface BuildCompressArgsInput {
  input: string
  output: string
  preset: CompressPreset
  /** 0/未传 = 交给 ffmpeg 自动决定；用于限制 CPU 占用避免卡界面 */
  threads?: number
  /** 硬件解码方式（cuda / qsv / d3d11va / dxva2…）；留空 = 纯软解 */
  hwaccel?: string
  /** 输出最大高度（如 1080 / 720）；0 或未传 = 保持原始分辨率。只缩不放 */
  maxHeight?: number
  /** 速度档位，覆盖预设自带的 preset */
  speed?: SpeedTier
}
export function buildCompressArgs(o: BuildCompressArgsInput): string[] {
  const p = o.preset
  const args: string[] = ['-y', '-hide_banner', '-nostdin']

  // 硬件解码必须在 -i 之前。
  // cuda 必须同时指定 -hwaccel_output_format cuda，否则解码后的帧会先拷回内存再上传给
  // NVENC，来回搬运反而比纯软解慢一倍（实测 9.45s vs 2.76s）。
  if (o.hwaccel) {
    args.push('-hwaccel', o.hwaccel)
    if (o.hwaccel === 'qsv') args.push('-hwaccel_output_format', 'qsv')
    else if (o.hwaccel === 'cuda') args.push('-hwaccel_output_format', 'cuda')
  }
  if (o.threads && o.threads > 0) args.push('-threads', String(o.threads))
  args.push('-i', o.input)

  // 流选择：主视频 + 全部音轨（+ 可选字幕）
  args.push('-map', '0:v:0', '-map', '0:a?')
  if (p.keepSubtitles) args.push('-map', '0:s?')

  // 降分辨率：min(H,ih) 保证只缩不放。
  // 帧留在显存时（cuda surface）普通 scale 无法处理，必须用 scale_cuda，
  // 否则 ffmpeg 直接报 "Function not implemented" 失败。
  if (o.maxHeight && o.maxHeight > 0) {
    const h = `min(${o.maxHeight}\\,ih)`
    args.push('-vf', o.hwaccel === 'cuda' ? `scale_cuda=-2:${h}` : `scale=-2:${h}`)
  }

  // 视频编码
  if (p.videoCodec === 'copy') {
    args.push('-c:v', 'copy')
  } else if (p.hw === 'nvenc') {
    const sp = o.speed ? NVENC_PRESET_BY_SPEED[o.speed] : (p.preset || 'p4')
    args.push('-c:v', p.videoCodec, '-rc', 'vbr', '-cq', String(p.crf), '-preset', sp, '-tune', 'hq', '-b:v', '0')
  } else if (p.hw === 'qsv') {
    const sp = o.speed ? QSV_PRESET_BY_SPEED[o.speed] : (p.preset || 'medium')
    args.push('-c:v', p.videoCodec, '-global_quality', String(p.crf), '-preset', sp)
  } else if (p.hw === 'amf') {
    const q = o.speed ? AMF_QUALITY_BY_SPEED[o.speed] : (p.preset || 'balanced')
    args.push('-c:v', p.videoCodec, '-rc', 'cqp', '-qp_i', String(p.crf), '-qp_p', String(p.crf), '-quality', q, '-usage', 'transcoding')
  } else {
    const sp = o.speed ? CPU_PRESET_BY_SPEED[o.speed] : (p.preset || 'medium')
    args.push('-c:v', p.videoCodec, '-crf', String(p.crf), '-preset', sp)
    if (p.videoCodec === 'libx265' && /\.mp4$/i.test(o.output)) args.push('-tag:v', 'hvc1')
  }

  // 音频：默认原样复制（零损失）
  if (p.audio === 'copy') {
    args.push('-c:a', 'copy')
  } else {
    args.push('-c:a', 'aac', '-b:a', p.audio === 'aac192' ? '192k' : '128k')
  }
  if (p.keepSubtitles) args.push('-c:s', 'copy')

  args.push('-map_metadata', '0')
  args.push('-max_muxing_queue_size', '1024')
  if (/\.mp4$/i.test(o.output)) args.push('-movflags', '+faststart')
  args.push(o.output)
  return args
}

/** ffmpeg -progress 输出的单帧进度 */
export interface FfmpegProgress {
  frame: number
  fps: number
  bitrateKbps: number
  totalSize: number
  outTimeSec: number
  /** 处理速度倍率，如 2.5 */
  speed: number
  done: boolean
}

function parseHms(s: string): number {
  // 00:01:23.456
  const m = /^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?$/.exec(String(s || '').trim())
  if (!m) return 0
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number('0.' + m[4]) : 0)
}

/**
 * 增量解析 ffmpeg `-progress pipe:1 -nostats` 输出。
 * 每遇到 `progress=continue|end` 产出一条快照。
 */
export function createProgressParser(): (chunk: string) => FfmpegProgress[] {
  let buf = ''
  let cur: Record<string, string> = {}
  const snapshot = (m: Record<string, string>): FfmpegProgress => {
    const us = Number(m.out_time_us)
    const ms = Number(m.out_time_ms)
    let outTimeSec = 0
    if (Number.isFinite(us) && us > 0) outTimeSec = us / 1e6
    else if (Number.isFinite(ms) && ms > 0) outTimeSec = ms / 1e3
    else outTimeSec = parseHms(m.out_time || '')
    const speed = parseFloat(String(m.speed || '').replace(/x$/i, ''))
    return {
      frame: Number(m.frame) || 0,
      fps: Number(m.fps) || 0,
      bitrateKbps: parseFloat(String(m.bitrate || '')) || 0,
      totalSize: Number(m.total_size) || 0,
      outTimeSec: Number.isFinite(outTimeSec) ? outTimeSec : 0,
      speed: Number.isFinite(speed) ? speed : 0,
      done: String(m.progress) === 'end',
    }
  }
  return (chunk: string): FfmpegProgress[] => {
    buf += chunk
    const out: FfmpegProgress[] = []
    let idx = buf.indexOf('\n')
    while (idx >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      idx = buf.indexOf('\n')
      if (!line) continue
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const k = line.slice(0, eq)
      const v = line.slice(eq + 1).trim()
      cur[k] = v
      if (k === 'progress') { out.push(snapshot(cur)); cur = {} }
    }
    return out
  }
}

export interface CompressOptions {
  input: string
  output: string
  /** 预设 id；也允许直接传预设对象（调用方自定义参数） */
  presetId?: string | CompressPreset
  /** 限制编码线程数（0/未传 = ffmpeg 自动） */
  threads?: number
  /** 启用硬件解码（cuda / qsv / d3d11va）；留空 = 软解。仅对硬件编码有意义 */
  hwaccel?: string
  /** 输出最大高度（只缩不放），0/未传 = 保持原分辨率 */
  maxHeight?: number
  /** 速度档位 */
  speed?: SpeedTier
}

export interface CompressResult {
  output: string
  inputSize: number
  outputSize: number
  durationSec: number
  /** 源视频已是目标编码 → 自动改为「只复制不重编码」，避免无谓重编码导致画质下降 */
  skippedEncode: boolean
  /** 实际生效的预设 */
  preset: CompressPreset
  /** 自动降级说明（硬件不可用回退等） */
  note?: string
}

/* ============================================================
   截断开头（去片头广告）
   ------------------------------------------------------------
   - copy 模式：流拷贝，秒级完成、画质音质零损失，起点会吸附到最近关键帧
   - encode 模式：重新编码，精确到指定秒，但耗时长、体积会变化
   ============================================================ */
export type TrimMode = 'copy' | 'encode'

export interface TrimOptions {
  input: string
  output: string
  /** 从开头截掉的秒数 */
  startSec: number
  /** 截断方式，默认 copy */
  mode?: TrimMode
  /** encode 模式的画质（crf，越小越清晰，默认 20） */
  crf?: number
  /** encode 模式的速度档（默认 veryfast） */
  preset?: string
  /** 限制编码线程数（0/未传 = ffmpeg 自动） */
  threads?: number
  /**
   * 已探测到的源时长（秒）。
   * 传入后跳过一次 ffprobe —— 数 GB 的大文件探测也要数百毫秒到数秒，批量时省下可观时间。
   */
  durationSec?: number
  /**
   * 是否把 mp4 的 moov box 移到文件头（便于网络边下边播）。
   * 【性能】开启后 ffmpeg 会在封装结束后把**整个文件再重写一遍**，
   * 大文件耗时几乎翻倍；本地播放完全不需要，默认关闭。
   */
  faststart?: boolean
}

export interface TrimResult {
  output: string
  inputSize: number
  outputSize: number
  /** 源视频总时长（秒） */
  durationSec: number
  /** 实际截掉的秒数 */
  startSec: number
  mode: TrimMode
  /** 本次截断耗时（毫秒），用于计算吞吐、定位性能瓶颈 */
  elapsedMs: number
  /** 自动降级说明（如字幕流无法拷贝已自动丢弃） */
  note?: string
}

/**
 * 构造截断命令参数。
 * `-ss` 放在 `-i` 之前（输入定位）：先 seek 到最近关键帧再处理，速度远快于输出定位；
 * 在 encode 模式下 ffmpeg 会解码到精确位置再开始输出，因此精度不受影响。
 */
export function buildTrimArgs(o: {
  input: string
  output: string
  startSec: number
  mode: TrimMode
  crf?: number
  preset?: string
  threads?: number
  /** 是否保留字幕流（mp4 装不下部分字幕格式，失败时会自动去掉重试） */
  includeSubtitles?: boolean
  /**
   * 是否加 `-movflags +faststart`（把 moov 移到文件头）。
   * 默认 false：faststart 需要把整个输出文件**再重写一遍**，数 GB 的文件耗时几乎翻倍，
   * 而本地播放并不需要它——只有放到网上做「边下边播」才有意义。
   */
  faststart?: boolean
}): string[] {
  const args: string[] = ['-y', '-hide_banner', '-nostdin']
  args.push('-ss', String(o.startSec))
  args.push('-i', o.input)
  if (o.threads && o.threads > 0) args.push('-threads', String(o.threads))

  args.push('-map', '0:v:0', '-map', '0:a?')
  if (o.includeSubtitles) args.push('-map', '0:s?')

  if (o.mode === 'copy') {
    args.push('-c', 'copy')
    // 时间戳归零：否则部分播放器开头会黑屏或音画不同步
    args.push('-avoid_negative_ts', 'make_zero')
  } else {
    args.push('-c:v', 'libx264', '-crf', String(o.crf ?? 20), '-preset', o.preset || 'veryfast')
    args.push('-c:a', 'copy')
    if (o.includeSubtitles) args.push('-c:s', 'copy')
  }

  args.push('-map_metadata', '0')
  args.push('-max_muxing_queue_size', '1024')
  // 仅在明确要求时才做 faststart（代价是对大文件多一遍全量读写）
  if (o.faststart && /\.mp4$/i.test(o.output)) args.push('-movflags', '+faststart')
  args.push(o.output)
  return args
}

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
      if (await probeExecutable(c)) { this.ffmpegPath = c; break }
    }
    const probeCandidates = [this.customFfprobePath, 'ffprobe', ffprobeInstalledPath]
      .filter((x): x is string => !!x)
    for (const c of probeCandidates) {
      if (await probeExecutable(c)) { this.ffprobePath = c; break }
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
        const { stdout } = await execFile(ffmpeg, ['-version'], 8000)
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
    const out = { libx264: false, libx265: false, aac: false }
    try {
      const { stdout } = await execFile(this.ffmpegPath, ['-hide_banner', '-encoders'], 15000)
      const s = String(stdout || '')
      out.libx264 = /libx264\b/.test(s)
      out.libx265 = /libx265\b/.test(s)
      out.aac = /\baac\b/.test(s)
    } catch { /* 检测失败按不支持处理，UI 会给出提示 */ }
    this.encodersCache = out
    return out
  }

  /** 硬件编码可用性（列出 ≠ 能用，逐个做 1 秒冒烟编码验证） */
  async detectHwEncoders(force = false): Promise<HwEncoderInfo> {
    if (!force && this.hwCache) return this.hwCache
    await this.resolveExecutables()
    const declared: HwVendor[] = []
    try {
      const { stdout } = await execFile(this.ffmpegPath, ['-hide_banner', '-encoders'], 15000)
      const s = String(stdout || '')
      if (/hevc_nvenc|h264_nvenc/.test(s)) declared.push('nvenc')
      if (/hevc_qsv|h264_qsv/.test(s)) declared.push('qsv')
      if (/hevc_amf|h264_amf/.test(s)) declared.push('amf')
    } catch { /* 探测失败按不支持处理 */ }

    const available: HwVendor[] = []
    const failures: Record<string, string> = {}
    for (const v of declared) {
      const r = await this.smokeTestEncoder(v)
      if (r.ok) available.push(v)
      else failures[v] = r.error || '不可用'
    }
    // 即使硬件不可用也要拿到显卡名与驱动版本，UI 需要据此判断「升级驱动」是否可行
    const gpu = (declared.length || available.length) ? await detectGpu() : { name: '', driver: '' }
    const recommendedPresetId = available.includes('nvenc') ? 'gpu-hevc-nvenc'
      : available.includes('qsv') ? 'gpu-hevc-qsv'
        : available.includes('amf') ? 'gpu-hevc-amf'
          : 'visual-lossless-h265'
    const out: HwEncoderInfo = {
      declared, available, recommendedPresetId,
      gpuName: gpu.name, driver: gpu.driver, tested: true, failures,
    }
    this.hwCache = out
    return out
  }

  /** 用 1 帧 lavfi 源试编码一次，验证驱动/会话数是否真的可用 */
  private async smokeTestEncoder(v: HwVendor): Promise<{ ok: boolean; error?: string }> {
    const codec = v === 'nvenc' ? 'hevc_nvenc' : v === 'qsv' ? 'hevc_qsv' : 'hevc_amf'
    const extra = v === 'qsv'
      ? ['-preset', 'veryfast']
      : v === 'amf'
        ? ['-usage', 'transcoding', '-quality', 'speed']
        : ['-preset', 'p1']
    try {
      await execFile(this.ffmpegPath, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=256x144:rate=25:duration=1',
        '-c:v', codec, ...extra, '-f', 'null', '-',
      ], 30000)
      return { ok: true }
    } catch (e: any) {
      // 取出最有信息量的那行（驱动版本、API 版本、权限等）
      const s = String(e?.stderr || e?.message || '')
      const key = /nvenc|nvidia|driver|qsv|amf|d3d11|dxva|permission|not support|no device|failed/i
      const line = s.split('\n').map(x => x.trim()).filter(Boolean)
        .find(x => key.test(x) && x.length < 200)
      return { ok: false, error: line || s.slice(0, 160) || '未知错误' }
    }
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
    const { stdout } = await execFile(this.ffprobePath, args, 30000)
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
      await execFile(this.ffmpegPath, args)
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
      const smoke = await this.smokeTestEncoder(preset.hw)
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

    // 单次执行；带硬件解码失败时会自动降级为纯软解重试一次
    const runOnce = (hw: string): Promise<void> => new Promise<void>((resolve, reject) => {
      const args = buildCompressArgs({
        input: opts.input, output: opts.output, preset,
        threads: opts.threads, hwaccel: hw, maxHeight: opts.maxHeight, speed: opts.speed,
      })
      // 进度写到 stdout，日志写到 stderr，两者分开避免互相污染
      const full = ['-progress', 'pipe:1', '-nostats', ...args]

      let stderrTail = ''
      const parser = createProgressParser()
      let killed = false

      const proc = childProcess.spawn(this.ffmpegPath, full, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      // 轮询取消标志（ffmpeg 不响应 stdin，只能直接 kill）
      const stopTimer = setInterval(() => {
        if (!shouldStop || !shouldStop()) return
        killed = true
        try { proc.kill('SIGKILL') } catch { /* ignore */ }
      }, 400)

      const finish = (err?: Error) => {
        clearInterval(stopTimer)
        err ? reject(err) : resolve()
      }

      proc.stdout?.on('data', (d: Buffer) => {
        let snapshots: FfmpegProgress[] = []
        try { snapshots = parser(String(d)) } catch { /* 解析失败忽略 */ }
        if (!snapshots.length || !onProgress) return
        const last = snapshots[snapshots.length - 1]
        const pct = durationSec > 0
          ? Math.max(0, Math.min(99.9, (last.outTimeSec / durationSec) * 100))
          : 0
        onProgress(last, pct)
      })
      proc.stderr?.on('data', (d: Buffer) => {
        stderrTail += String(d)
        if (stderrTail.length > 8000) stderrTail = stderrTail.slice(-8000)
      })
      proc.on('error', (e) => finish(new Error(`无法启动 ffmpeg(${this.ffmpegPath})：${e.message}`)))
      proc.on('close', (code) => {
        if (killed) {
          const err = new Error('CANCELED')
          err.name = 'TaskCanceledError'
          finish(err)
          return
        }
        if (code === 0) { finish(); return }
        const tail = stderrTail.split('\n').filter(Boolean).slice(-4).join(' | ')
        finish(new Error(`ffmpeg 退出码 ${code}：${tail || '未知错误'}`))
      })
    })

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
  private runWithProgress(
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
    return new Promise<void>((resolve, reject) => {
      const full = ['-progress', 'pipe:1', '-nostats', ...args]
      let stderrTail = ''
      let done = false
      let watchdog: NodeJS.Timeout | null = null
      const parser = createProgressParser()
      let killed = false

      let lastEmit = 0
      let pending: { p: FfmpegProgress; pct: number } | null = null
      const emit = (p: FfmpegProgress, pct: number, force = false): void => {
        if (!onProgress) return
        const now = Date.now()
        if (!force && now - lastEmit < throttleMs) { pending = { p, pct }; return }
        lastEmit = now
        pending = null
        onProgress(p, pct)
      }

      const proc = childProcess.spawn(this.ffmpegPath, full, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      const stopTimer = setInterval(() => {
        if (!shouldStop || !shouldStop()) return
        killed = true
        try { proc.kill('SIGKILL') } catch { /* ignore */ }
      }, 400)

      const finish = (err?: Error) => {
        if (done) return
        done = true
        if (watchdog) clearTimeout(watchdog)
        clearInterval(stopTimer)
        // 收尾：把被节流掉的最后一个进度补发出去
        if (!err && pending) emit(pending.p, pending.pct, true)
        err ? reject(err) : resolve()
      }

      // 总执行看门狗：ffmpeg 长时间不退出（源异常/磁盘卡死）→ 强制终止并上报，避免任务永久挂起
      if (timeoutMs > 0) {
        watchdog = setTimeout(() => {
          killed = true
          try { proc.kill('SIGKILL') } catch { /* ignore */ }
          finish(new Error(`ffmpeg 执行超时（约 ${Math.round(timeoutMs / 1000)}s），已强制终止`))
        }, timeoutMs)
      }

      proc.stdout?.on('data', (d: Buffer) => {
        let snapshots: FfmpegProgress[] = []
        try { snapshots = parser(String(d)) } catch { /* 解析失败忽略 */ }
        if (!snapshots.length || !onProgress) return
        const last = snapshots[snapshots.length - 1]
        const pct = totalSec > 0
          ? Math.max(0, Math.min(99.9, (last.outTimeSec / totalSec) * 100))
          : 0
        emit(last, pct)
      })
      proc.stderr?.on('data', (d: Buffer) => {
        stderrTail += String(d)
        if (stderrTail.length > 8000) stderrTail = stderrTail.slice(-8000)
      })
      proc.on('error', (e) => finish(new Error(`无法启动 ffmpeg(${this.ffmpegPath})：${e.message}`)))
      proc.on('close', (code) => {
        if (killed) {
          const err = new Error('CANCELED')
          err.name = 'TaskCanceledError'
          finish(err)
          return
        }
        if (code === 0) { finish(); return }
        const tail = stderrTail.split('\n').filter(Boolean).slice(-4).join(' | ')
        finish(new Error(`ffmpeg 退出码 ${code}：${tail || '未知错误'}`))
      })
    })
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
