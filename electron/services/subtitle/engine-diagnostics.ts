// engine-diagnostics.ts：一次性体检 —— 缺什么、该怎么办，全部给结论
//
// 这是整个字幕引擎的**编排层**：它自己不做探测，只把各模块的结果汇总成
// 「引擎 / 模型 / 翻译」三步的完成度，交给设置页展示。
// 原先它和 900 行的探测 / 安装 / Python 脚本生成挤在同一个文件里，
// 改一个体检项要在 zlib 解压和 Python 脚本中间翻。

import * as fs from 'fs'
import * as os from 'os'
import { ConfigService } from '../config-service'
import {
  asrModelDir, asrRoot, locateEngine, modelSearchDirs, scanModelIn,
} from './engine-locate'
import { detectGpuBackendAsync, scanLooseEngine, type GpuProbe } from './engine-gpu'
import { lastInstalledEngineDir } from './engine-zip'
import {
  findPythonAsync, lastTranslateSetup, probeTranslateDeviceAsync, resolveNllbModelDir,
  type TranslateDeviceProbe,
} from './engine-translate'

export interface Diagnostics {
  ffmpeg: boolean
  engineExe: string
  engineDir: string
  looseExe: string
  looseZip: string
  model: string
  modelDirs: string[]
  /** 用户配置的 ASR 根目录（空 = 用内置默认目录） */
  asrRoot: string
  /** whisper-cli 是否带 CUDA 后端；false 表示只能吃 CPU */
  gpu: boolean
  /** GPU 判定依据，直接展示给用户看 */
  gpuNote: string
  /** 探测命中的原始日志行（证明判断不是猜的） */
  gpuEvidence: string
  /** 识别到的 CUDA 设备数 */
  gpuDevices: number
  /** 设备显存（MB） */
  gpuVramMB: number
  /** CPU 逻辑核数，用于「线程数建议」 */
  cpuCores: number
  /** 当前是否关闭了 beam search */
  beamOff: boolean
  python: string
  translateCommand: string
  translateScript: string
  /** 离线翻译推理会用哪套设备（显卡还是 CPU） */
  translateDevice: TranslateDeviceProbe
  /** 已装好的 NLLB 直连模型目录（空 = 未安装，用不了「直连」后端） */
  nllbModelDir: string
  ready: boolean
  steps: { key: string; done: boolean; title: string; hint: string }[]
}

interface DiagnosticsBase {
  eng: ReturnType<typeof locateEngine>
  loose: { exe: string; zip: string }
  usedExe: string
  c: any
  py: string
  lastSetup: ReturnType<typeof lastTranslateSetup>
  scriptPath: string
  model: string
  hasEngine: boolean
  asrOk: boolean
  cmd: string
}

/** 定位引擎/模型/配置：纯 fs 操作，快；py 由调用方探测后传入 */
function collectBase(py: string): DiagnosticsBase {
  const eng = locateEngine()
  const loose = eng.exe ? { exe: '', zip: '' } : scanLooseEngine()
  // 实际会拿去跑的那个exe：可能是兜底扫描出来的，不能只拿 locateEngine 的结果
  const usedExe = eng.exe || loose.exe
  const c = ConfigService.read('SubtitleConfig') as any
  const lastSetup = lastTranslateSetup()
  const scriptPath = lastSetup.script
  const modelPath = String(c?.AsrModelPath || '')
  let model = ''
  if (modelPath && fs.existsSync(modelPath)) model = modelPath
  if (!model) for (const d of modelSearchDirs()) { model = scanModelIn(d); if (model) break }
  const hasEngine = !!eng.exe || !!loose.exe
  // 优先用本次会话刚写入的值，避免依赖 ConfigService 回读时序
  const cmd = String(c?.TranslateCommand || '').trim() || lastSetup.command
  return { eng, loose, usedExe, c, py, lastSetup, scriptPath, model, hasEngine, asrOk: hasEngine && !!model, cmd }
}

/** 把基础信息 + GPU/翻译探测结果组装成 UI 用的诊断 */
function assembleDiagnostics(
  base: DiagnosticsBase,
  gpu: GpuProbe,
  tdev: TranslateDeviceProbe,
): Diagnostics {
  const { eng, loose, c, py, scriptPath, model, hasEngine, asrOk, cmd } = base
  return {
    ffmpeg: true, // ffmpeg 由 ffmpegService 管理，缺失在别处已提示
    engineExe: eng.exe || loose.exe,
    engineDir: eng.dir || lastInstalledEngineDir(),
    looseExe: loose.exe,
    looseZip: loose.zip,
    model,
    modelDirs: modelSearchDirs(),
    asrRoot: asrRoot(),
    gpu: gpu.has,
    gpuNote: gpu.note,
    gpuEvidence: gpu.evidence,
    gpuDevices: gpu.devices,
    gpuVramMB: gpu.vramMB,
    cpuCores: os.cpus().length,
    beamOff: c?.AsrBeam === false,
    python: py,
    translateCommand: cmd,
    translateScript: scriptPath,
    nllbModelDir: resolveNllbModelDir(),
    translateDevice: tdev,
    ready: asrOk && !!cmd,
    steps: [
      {
        key: 'engine',
        done: hasEngine,
        title: '语音识别程序',
        hint: eng.exe || loose.exe
          ? `已找到：${eng.exe || loose.exe}`
          : loose.zip
            ? `已检测到下载包 ${loose.zip}，点「一键安装」即可直接用`
            : '未找到 whisper-cli.exe，请下载 whisper.cpp 的 Windows 预编译包',
      },
      {
        key: 'model',
        done: !!model,
        title: '识别模型（ggml）',
        hint: model ? `已就绪：${model}` : `models 目录里还没有 ggml-*.bin，点下方直链下载后放进 ${asrModelDir()}`,
      },
      {
        key: 'translate',
        done: !!cmd,
        title: '离线翻译（日→中）',
        hint: cmd ? `已配置：${cmd}` : '未配置翻译，字幕会是日语；点「生成脚本」即可一键配好',
      },
    ],
  }
}

/**
 * 设置页「体检」专用（异步）。
 * 旧实现有 3 处 spawnSync（findPython 最多 3×15s、whisper --help 30s、
 * python 探测 30s），串起来最长能把 Electron 主进程卡死 100 秒以上 ——
 * 表现就是「一点字幕 tab 整个窗口点不动，等检测完才恢复」。
 * 这里全程走异步 execFile，且三个探测互不依赖，并发执行。
 */
export async function engineDiagnosticsAsync(): Promise<Diagnostics> {
  // fs 定位（找引擎/模型/配置）都是本地文件操作，很快，不阻塞事件循环
  const eng = locateEngine()
  const loose = eng.exe ? { exe: '', zip: '' } : scanLooseEngine()
  const usedExe = eng.exe || loose.exe
  // 三个外部进程探测互不依赖：并发跑，总耗时取最慢的一个而非三者之和。
  // 全程 execFile 异步，主进程事件循环不被占用，窗口保持可响应。
  const [py, gpu, tdev] = await Promise.all([
    findPythonAsync(),
    detectGpuBackendAsync(usedExe),
    probeTranslateDeviceAsync(),
  ])
  return assembleDiagnostics(collectBase(py), gpu, tdev)
}
