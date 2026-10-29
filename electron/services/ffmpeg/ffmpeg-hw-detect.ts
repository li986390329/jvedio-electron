// ffmpeg-hw-detect.ts：硬件编码「有没有、能不能用」
// ------------------------------------------------------------
// ffmpeg 的 `-encoders` 会列出**编译时支持**的所有编码器，`hevc_nvenc` 在列不代表能用：
// 驱动版本、会话数上限、vGPU/容器环境都可能让它在真正编码时才失败。所以这里的可用结论
// 一律以「1 秒 lavfi 冒烟编码真的跑通」为准（这也是 PROBE 比 LIST 慢的原因）。
//
// 【为什么 probe 函数都显式收 ffmpegPath】这三个探测只需要一个可执行文件路径，
// 与 FFmpegService 的实例状态无关。原先它们写在类里，顺手就能碰 this 的缓存字段，
// 于是「缓存」和「探测」两件事搅在一起：想单独验证探测逻辑就得先 new 一个服务。
// 现在缓存仍留在 FFmpegService 里，探测在这里，各管一段。

import { runFile } from '../../utils/process-runner'
import type { HwVendor } from '../../shared/hw-labels'

/**
 * 硬件编码对应的硬件解码方式。
 * 这是传给 ffmpeg `-hwaccel` 的**实参**（小写英文），与 `HWACCEL_LABEL` 的中文展示名
 * 是两回事 —— 别把展示名塞进命令行。
 */
export const HWACCEL_BY_VENDOR: Record<HwVendor, string> = {
  nvenc: 'cuda', qsv: 'qsv', amf: 'd3d11va',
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
    const { stdout } = await runFile(
      'nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader'], { timeoutMs: 8000 })
    const line = String(stdout || '').split('\n').find(x => x.trim()) || ''
    const parts = line.split(',').map(s => s.trim())
    if (parts[0]) return { name: parts[0], driver: parts[1] || '' }
  } catch { /* 没有 NVIDIA */ }
  if (process.platform === 'win32') {
    try {
      const { stdout } = await runFile('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join '; '"], { timeoutMs: 15000 })
      const s = String(stdout || '').trim()
      if (s) return { name: s.split(';')[0].trim(), driver: '' }
    } catch { /* ignore */ }
  }
  return { name: '', driver: '' }
}

/**
 * 列出 ffmpeg 编译时支持的软件编码器。
 * 注意这里**不**触发 resolveExecutables：调用方（FFmpegService）负责路径就绪。
 */
export async function probeEncoders(ffmpegPath: string): Promise<{ libx264: boolean; libx265: boolean; aac: boolean }> {
  const out = { libx264: false, libx265: false, aac: false }
  try {
    const { stdout } = await runFile(ffmpegPath, ['-hide_banner', '-encoders'], { timeoutMs: 15000 })
    const s = String(stdout || '')
    out.libx264 = /libx264\b/.test(s)
    out.libx265 = /libx265\b/.test(s)
    out.aac = /\baac\b/.test(s)
  } catch { /* 检测失败按不支持处理，UI 会给出提示 */ }
  return out
}

/** 用 1 帧 lavfi 源试编码一次，验证驱动/会话数是否真的可用（压缩时也会单独复用一次） */
export async function smokeTestEncoder(ffmpegPath: string, v: HwVendor): Promise<{ ok: boolean; error?: string }> {
  const codec = v === 'nvenc' ? 'hevc_nvenc' : v === 'qsv' ? 'hevc_qsv' : 'hevc_amf'
  const extra = v === 'qsv'
    ? ['-preset', 'veryfast']
    : v === 'amf'
      ? ['-usage', 'transcoding', '-quality', 'speed']
      : ['-preset', 'p1']
  try {
    await runFile(ffmpegPath, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=256x144:rate=25:duration=1',
      '-c:v', codec, ...extra, '-f', 'null', '-',
    ], { timeoutMs: 30000 })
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

/**
 * 硬件编码可用性（列出 ≠ 能用，逐个做 1 秒冒烟编码验证）。
 *
 * 即使硬件不可用也要拿到显卡名与驱动版本：UI 需要据此判断「让用户升级驱动」是不是一句有用建议。
 * 失败原因按 vendor 逐条记进 failures，UI 直接展示厂商相关的那句提示。
 */
export async function probeHwEncoders(ffmpegPath: string): Promise<HwEncoderInfo> {
  const declared: HwVendor[] = []
  try {
    const { stdout } = await runFile(ffmpegPath, ['-hide_banner', '-encoders'], { timeoutMs: 15000 })
    const s = String(stdout || '')
    if (/hevc_nvenc|h264_nvenc/.test(s)) declared.push('nvenc')
    if (/hevc_qsv|h264_qsv/.test(s)) declared.push('qsv')
    if (/hevc_amf|h264_amf/.test(s)) declared.push('amf')
  } catch { /* 探测失败按不支持处理 */ }

  const available: HwVendor[] = []
  const failures: Record<string, string> = {}
  for (const v of declared) {
    const r = await smokeTestEncoder(ffmpegPath, v)
    if (r.ok) available.push(v)
    else failures[v] = r.error || '不可用'
  }
  const gpu = (declared.length || available.length) ? await detectGpu() : { name: '', driver: '' }
  const recommendedPresetId = available.includes('nvenc') ? 'gpu-hevc-nvenc'
    : available.includes('qsv') ? 'gpu-hevc-qsv'
      : available.includes('amf') ? 'gpu-hevc-amf'
        : 'visual-lossless-h265'
  return {
    declared, available, recommendedPresetId,
    gpuName: gpu.name, driver: gpu.driver, tested: true, failures,
  }
}
