// ffmpeg-presets.ts：压缩预设表 / 命令行参数构造 / 进度解析
// ------------------------------------------------------------
// 从 ffmpeg-service.ts 整块搬过来的**纯静态部分**：不 spawn 进程、不读配置、不持有状态，
// 全是「给一组参数 → 得到一串 argv」这类可以脱离环境验证的东西。
//
// 为什么搬：原文件 1129 行里一半是这张预设表和参数拼装，真正的服务逻辑
// （可执行文件探测 / 截图 / GIF / 压缩 / 截断）被挤到看不清全貌；而这些常量一旦写完
// 就极少改动，混在服务类前面还会让人误以为「改一下 service 会动到预设」。
// 搬出来后各司其职：这里只回答「怎么编」，服务类只回答「怎么跑」。
//
// 【改这里的代价】CRF 数值、参数顺序、预设 id 都直接影响成品画质与体积，
// 且没有任何编译器保护 —— 所以 `node node_modules/.cache/jv-ffmpeg/driver.cjs`
// 会把改前 / 改后的预设表、argv、进度解析结果逐字段对拍。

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

// HwVendor / SpeedTier 两个类型与它们的中文展示名已收口到 `shared/hw-labels.ts`
// （此前本文件、VideoCompressPanel.vue、CompressDialog.vue 各写一份且文案不一致）。
// 这里原样转出，调用方不需要改 import。
// 注意：`export ... from` 不会把名字引入本作用域，而本文件后面还要用这两个类型
// （`Record<HwVendor, string>` 等），所以必须「先 import 再 re-export」，不能只转出。
import type { HwVendor, SpeedTier } from '../../shared/hw-labels'
import { SPEED_LABELS, HW_VENDOR_LABEL, HWACCEL_LABEL } from '../../shared/hw-labels'
export type { HwVendor, SpeedTier }
export { SPEED_LABELS, HW_VENDOR_LABEL, HWACCEL_LABEL }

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
