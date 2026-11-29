// engine-translate.ts：离线日→中 翻译的「环境准备」
//
// 三条路：argos（默认）/ 外部命令 / NLLB 直连。这里负责探测 Python、生成脚本、
// 记录命令；真正的调用在 subtitle-translate.ts。

import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { app } from 'electron'
import { ConfigService } from '../config-service'
import { logService } from '../log-service'
import { runFile, runFileSync } from '../../utils/process-runner'
import { NLLB_TRANSLATE_SCRIPT, TRANSLATE_SCRIPT } from './engine-translate-scripts'

const PY_CANDIDATES = process.platform === 'win32'
  ? ['py', 'python', 'python3']
  : ['python3', 'python']

/**
 * 不只验「能不能跑」，直接验 argostranslate 在不在。
 * 机器上有多个 Python 很常见：py / Python314 装了 argos，
 * 而 PATH 里的 python 没装 —— 只看 --version 会挑错那个，
 * 结果生成出来的命令一跑就 ModuleNotFoundError。
 */
export function findPython(): string {
  for (const c of PY_CANDIDATES) {
    try {
      const r = runFileSync(c, ['-c', 'import argostranslate'], { timeoutMs: 15_000 })
      if (!r.error && r.status === 0) return c
    } catch { /* 继续找下一个 */ }
  }
  return ''
}

/** 异步版：设置页体检用，避免串行 spawnSync 阻塞主进程 */
export async function findPythonAsync(): Promise<string> {
  for (const c of PY_CANDIDATES) {
    try {
      await runFile(c, ['-c', 'import argostranslate'], { timeoutMs: 15_000 })
      return c
    } catch { /* 继续找下一个 */ }
  }
  return ''
}

export interface TranslateSetupResult {
  ok: boolean
  script: string
  command: string
  python: string
  message: string
  /** 翻译会不会用上显卡的结论，直接给设置页展示 */
  device: TranslateDeviceProbe
}

export interface TranslateDeviceProbe {
  /** 实际会跑的设备 */
  device: 'cuda' | 'cpu'
  /** 检测到的 CUDA 设备数 */
  devices: number
  /** 显卡到底能不能真跑起来（cuBLAS 就位才算） */
  cudaReady: boolean
  /** 给用户看的一句话结论 */
  note: string
}

/**
 * 探测离线翻译会不会用上显卡。
 *
 * 这里的坑：ctranslate2 从 PyPI 装的 Windows 包只带 cudnn，**不带 cuBLAS**；
 * 机器没装 CUDA Toolkit 时 get_cuda_device_count() 照样返回 1，
 * 但一推理就抛 "Library cublas64_12.dll is not found"。
 * 所以除了设备数，还得看 cuBLAS 的 dll 在不在。
 */
const probeDevicePyCode = [
  'import json, os, sys',
  'try:',
  '    import ctranslate2',
  'except Exception:',
  '    print(json.dumps({"devices": 0, "cublas": False, "dir": ""})); sys.exit(0)',
  'try:',
  '    n = int(ctranslate2.get_cuda_device_count())',
  'except Exception:',
  '    n = 0',
  'd = os.path.dirname(ctranslate2.__file__)',
  'has = any(os.path.exists(os.path.join(d, f)) for f in ("cublas64_12.dll", "cublasLt64_12.dll"))',
  'print(json.dumps({"devices": n, "cublas": has, "dir": d}))',
].join('\n')

/** 把 python 探测输出解析成结论。同步/异步共用，判据不会分叉。 */
function parseTranslateDevice(stdout: string, empty: TranslateDeviceProbe): TranslateDeviceProbe {
  const j = JSON.parse(String(stdout || '{}'))
  const devices = Number(j?.devices) || 0
  const cublas = !!j?.cublas
  if (devices === 0) {
    return {
      device: 'cpu', devices: 0, cudaReady: false,
      note: '有两种可能：显卡驱动没装好，或这台机器根本没有 NVIDIA 显卡。翻译会跑 CPU，小模型下差别不大。',
    }
  }
  if (!cublas) {
    return {
      device: 'cpu', devices, cudaReady: false,
      note: `找到了 ${devices} 个 CUDA 设备，但 ctranslate2 缺 cuBLAS 运行库（${j?.dir || ''} 下没有 cublas64_12.dll），推理会静默退回 CPU。` +
        '想用显卡：pip install nvidia-cublas-cu12 后把 nvidia/cublas/lib 里的 cublas64_12.dll、cublasLt64_12.dll 拷到 ctranslate2 包目录。',
    }
  }
  return {
    device: 'cuda', devices, cudaReady: true,
    note: `检测到 ${devices} 个 CUDA 设备，翻译会走显卡。`,
  }
}

export function probeTranslateDevice(pythonOverride?: string): TranslateDeviceProbe {
  const empty: TranslateDeviceProbe = { device: 'cpu', devices: 0, cudaReady: false, note: '未探测' }
  const exe = pythonOverride || findPython()
  if (!exe) return { ...empty, note: '没找到 python，无法探测' }
  try {
    const r = runFileSync(exe, ['-c', probeDevicePyCode], { timeoutMs: 30_000 })
    if (r.error) throw r.error
    return parseTranslateDevice(String(r.stdout || ''), empty)
  } catch (e: any) {
    return { ...empty, note: `探测失败：${e?.message || e}` }
  }
}

/** 异步版：设置页体检用，避免 spawnSync 阻塞主进程 */
export async function probeTranslateDeviceAsync(pythonOverride?: string): Promise<TranslateDeviceProbe> {
  const empty: TranslateDeviceProbe = { device: 'cpu', devices: 0, cudaReady: false, note: '未探测' }
  const exe = pythonOverride || await findPythonAsync()
  if (!exe) return { ...empty, note: '没找到 python，无法探测' }
  try {
    const r = await runFile(exe, ['-c', probeDevicePyCode], { timeoutMs: 30_000 })
    return parseTranslateDevice(String(r.stdout || ''), empty)
  } catch (e: any) {
    return { ...empty, note: `探测失败：${e?.message || e}` }
  }
}

/** 最近生成的翻译脚本路径，供「查看脚本」用 */
let lastScriptPath = ''
/** 最近写入的翻译命令：不依赖 ConfigService 回读，保证诊断即时准确 */
let lastTranslateCommand = ''

/** 生成翻译脚本并写进配置，用户只需 pip 装 argos */
export function setupOfflineTranslate(): TranslateSetupResult {
  const dir = path.join(app.getPath('userData'), 'subtitle')
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (e: any) {
    return {
      ok: false, script: '', command: '', python: '',
      message: `无法创建目录 ${dir}：${e?.message || e}`,
      device: probeTranslateDevice(),
    }
  }
  const script = path.join(dir, 'tr.py')
  // 设备策略是写死在脚本里的（Python 侧没法从命令行拿到），
  // 这里按配置把占位符替换掉再落盘：auto=能上显卡就用显卡
  let policy = 'auto'
  try {
    policy = String((ConfigService.read('SubtitleConfig') as any)?.TranslateDevicePolicy || 'auto')
  } catch { /* ignore */ }
  fs.writeFileSync(script, TRANSLATE_SCRIPT.replace(/\{DEVICE_POLICY\}/g, policy), 'utf8')
  lastScriptPath = script

  const python = findPython()
  const command = python
    ? `${python} "${script}" --in {in} --out {out}`
    : `"${script}" --in {in} --out {out}`

  lastTranslateCommand = command
  try {
    ConfigService.set('SubtitleConfig.TranslateBackend', 'command')
    ConfigService.set('SubtitleConfig.TranslateCommand', command)
  } catch (e: any) {
    logService.warn('SubtitleEngine', `写入翻译配置失败：${e?.message || e}`)
  }

  const probe = python ? probeTranslateDevice(python) : { device: 'cpu' as const, devices: 0, cudaReady: false, note: '' }
  const suffix = probe.cudaReady ? '（显卡可用）' : ''
  return {
    ok: true,
    script,
    command,
    python,
    device: probe,
    message: python
      ? `脚本已生成并填入配置，装完 argos 即可用${suffix}`
      : '脚本已生成并填入配置，但没探测到 python，请先在设置里手动填 python 路径',
  }
}

/** 找出已装好的 NLLB 直连模型（int8 优先：体积小、速度快） */
export function resolveNllbModelDir(): string {
  const base = path.join(app.getPath('userData'), 'subtitle')
  const cands = [path.join(base, 'nllb-ct2-int8'), path.join(base, 'nllb-ct2')]
  for (const d of cands) {
    try {
      if (fs.existsSync(path.join(d, 'model.bin'))
        && fs.existsSync(path.join(d, 'sentencepiece.bpe.model'))) return d
    } catch { /* ignore */ }
  }
  return ''
}

/**
 * 生成 NLLB 直连翻译脚本并写进配置。
 * 与 setupOfflineTranslate 的区别：那个是 argos 两跳，这个是一步直连。
 */
export function setupNllbTranslate(): TranslateSetupResult {
  const dir = path.join(app.getPath('userData'), 'subtitle')
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (e: any) {
    return {
      ok: false, script: '', command: '', python: '',
      message: `无法创建目录 ${dir}：${e?.message || e}`,
      device: probeTranslateDevice(),
    }
  }
  const modelDir = resolveNllbModelDir()
  if (!modelDir) {
    return {
      ok: false, script: '', command: '', python: '',
      message: `没有找到 NLLB 直连模型。需要把转换好的模型放到 ${dir}\\nllb-ct2-int8\\（内含 model.bin 与 sentencepiece.bpe.model）`,
      device: probeTranslateDevice(),
    }
  }
  let policy = 'auto'
  try {
    policy = String((ConfigService.read('SubtitleConfig') as any)?.TranslateDevicePolicy || 'auto')
  } catch { /* ignore */ }
  const script = path.join(dir, 'tr_nllb.py')
  fs.writeFileSync(
    script,
    NLLB_TRANSLATE_SCRIPT
      .replace(/\{MODEL_DIR\}/g, modelDir)
      .replace(/\{DEVICE_POLICY\}/g, policy),
    'utf8',
  )
  lastScriptPath = script

  const python = findPython()
  const command = python
    ? `${python} "${script}" --in {in} --out {out}`
    : `"${script}" --in {in} --out {out}`
  lastTranslateCommand = command
  try {
    ConfigService.set('SubtitleConfig.TranslateBackend', 'nllb')
    ConfigService.set('SubtitleConfig.TranslateCommand', command)
  } catch (e: any) {
    logService.warn('SubtitleEngine', `写入 NLLB 翻译配置失败：${e?.message || e}`)
  }

  const probe = python
    ? probeTranslateDevice(python)
    : { device: 'cpu' as const, devices: 0, cudaReady: false, note: '' }
  return {
    ok: true,
    script,
    command,
    python,
    device: probe,
    message: `已生成直连脚本（模型 ${path.basename(modelDir)}）`,
  }
}

/** 一次性体检：缺什么、该怎么办，全部给结论 */

/** 上次「生成脚本」写下的路径与命令（体检里用来兜底，不依赖配置回读时序） */
export function lastTranslateSetup(): { script: string; command: string } {
  return { script: lastScriptPath, command: lastTranslateCommand }
}
