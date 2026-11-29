// engine-gpu.ts：这台机器能不能吃到显卡
//
// 两个层面：
//   detectGpuBackend()  —— 问 whisper-cli 自己：你编进去 CUDA 了吗、认到几张卡
//   scanLooseEngine()   —— 在常见目录里找用户下载好但还没解包的预编译包
// 结论以 whisper-cli 的真实输出为准（列出来 ≠ 能用，日志行会一并带回给 UI 展示）。

import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { ASR_EXE_NAMES } from './engine-locate'
import { app } from 'electron'
import { runFile, runFileSync } from '../../utils/process-runner'


/**
 * 兜底扫描：用户常常把 whisper 下在项目里或 Downloads 下，
 * 与其让他手动挪文件，不如直接扫。
 */
export interface GpuProbe {
  /** 是否确实启用了 GPU 后端 */
  has: boolean
  /** 展示给用户看的结论 */
  note: string
  /** 识别到的 CUDA 设备数 */
  devices: number
  /** 设备显存（MB） */
  vramMB: number
  /** 命中的原始日志行，用于「查看诊断依据」 */
  evidence: string
}

/**
 * 判断当前 whisper-cli 是否真的在用 GPU。
 *
 * 之前用 `--help` 里有没有 `--cuda`/`--use-gpu` 当判据，那是 whisper.cpp 的老写法。
 * 新版（含所有 cublas 预编译包）改成**编译期自动探测**，帮助文本里只有
 * `-ng/--no-gpu`、`-dev`，根本没有 `--cuda` 这几个词 —— 照老判据会把 GPU 版误报成纯 CPU。
 *
 * 唯一站得住的证据是运行时打印的后端加载行：
 *   load_backend: loaded CUDA backend from ...\ggml-cuda.dll
 *   ggml_cuda_init: found 1 CUDA devices (Total VRAM: 4095 MiB)
 * 连 `--help` 都会触发这套初始化，所以探测期间就能读到，代价只有几百毫秒。
 *
 * 千万别用「同目录有没有 cudart*.dll」判断：官方包两种构建都会把 CUDA 运行库
 * 一并放出，CPU 版照样躺在目录里（grep exe 的导入表命中为 0，但跑起来毫无区别）。
 */
const noEngine: GpuProbe = { has: false, note: '未定位到 whisper-cli，无法判断', devices: 0, vramMB: 0, evidence: '' }

/** 把 `--help` 的输出解析成结论。同步/异步两条路共用，避免判据分叉。 */
function parseGpuHelp(text: string): GpuProbe {
  const pick = (re: RegExp) => {
    const m = re.exec(text)
    return m ? m[0].trim() : ''
  }
  const evidence = pick(/ggml_cuda_init[^\n]*/i) || pick(/load_backend:[^\n]*backend[^\n]*/i)

  let devices = 0
  let vramMB = 0
  const dev = /found\s+(\d+)\s+CUDA devices[^\(]*\(Total VRAM:\s*(\d+)\s*MiB\)/i.exec(text)
  if (dev) { devices = parseInt(dev[1], 10) || 0; vramMB = parseInt(dev[2], 10) || 0 }

  if (/loaded CUDA backend/i.test(text)) {
    const devTxt = devices > 0 ? `（检测到 ${devices} 个 CUDA 设备，显存约 ${vramMB} MiB）` : ''
    return { has: true, note: `已启用 GPU 后端${devTxt}，识别走显卡`, devices, vramMB, evidence }
  }
  const noCuda = /no CUDA|no GPU found|CUDA error|failed to load CUDA/i.test(text)
  return {
    has: false,
    note: noCuda
      ? '当前 whisper-cli 没有加载 CUDA 后端（日志：no CUDA），显卡完全没被用上。'
        + '请换 whisper.cpp Releases 里的 whisper-cublas-bin-x64 包'
      : '未能确认 whisper-cli 是否启用 GPU，建议重新体检一次',
    devices, vramMB, evidence,
  }
}

export function detectGpuBackend(exe: string): GpuProbe {
  if (!exe) return noEngine
  try {
    const r = runFileSync(exe, ['--help'], { timeoutMs: 30_000 })
    // 旧实现忽略了 spawnSync 的启动错误：exe 路径失效时会静默走到空输出，
    // 于是提示「未能确认是否启用 GPU」，比没提示更误导。这里显式区分。
    if (r.error) {
      const code = (r.error as NodeJS.ErrnoException).code
      const why = code === 'ENOENT' ? '路径不存在' : (r.error.message || '启动失败')
      return { ...noEngine, note: `无法执行 whisper-cli（${why}），请到设置里重新指定路径` }
    }
    return parseGpuHelp(`${r.stdout}\n${r.stderr}`)
  } catch (e: any) {
    return { ...noEngine, note: `探测 whisper-cli 失败：${e?.message || e}` }
  }
}

/**
 * 异步版：给设置页「体检」用。spawnSync 会阻塞 Electron 主进程几十秒，
 * 期间整个窗口点不动 —— 这正是「点字幕 tab 页面卡死」的根因。
 * 解析逻辑与同步版共用 parseGpuHelp，判据不会有两套。
 */
export async function detectGpuBackendAsync(exe: string): Promise<GpuProbe> {
  if (!exe) return noEngine
  try {
    const r = await runFile(exe, ['--help'], { timeoutMs: 30_000 })
    return parseGpuHelp(`${r.stdout}\n${r.stderr}`)
  } catch (e: any) {
    const code = (e as NodeJS.ErrnoException)?.code
    const why = code === 'ENOENT' ? '路径不存在' : (e?.killed ? '执行超时' : (e?.message || '启动失败'))
    // 非零退出码时 stdout/stderr 仍有后端日志（whisper --help 通常 0，兜底保留）
    if (e?.stdout || e?.stderr) return parseGpuHelp(`${e.stdout || ''}\n${e.stderr || ''}`)
    return { ...noEngine, note: `无法执行 whisper-cli（${why}），请到设置里重新指定路径` }
  }
}

export function scanLooseEngine(): { exe: string; zip: string } {
  const roots: string[] = []
  try {
    roots.push(process.cwd())
    roots.push(app.getPath('userData'))
    const home = os.homedir()
    roots.push(path.join(home, 'Downloads'))
    roots.push(path.join(home, 'Desktop'))
  } catch { /* ignore */ }

  const zipNames = ['whisper-bin-x64.zip', 'whisper.cpp-master-bin-x64.zip']

  for (const root of roots) {
    try {
      if (!fs.existsSync(root)) continue
      for (const dirent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!dirent.isDirectory()) {
          if (zipNames.includes(dirent.name) || /^whisper.*\.zip$/i.test(dirent.name)) {
            return { exe: '', zip: path.join(root, dirent.name) }
          }
          continue
        }
        // 开发目录：<root>/whisper/Release/whisper-cli.exe
        const rel = dirent.name.toLowerCase()
        if (rel === 'release' || rel === 'bin') {
          for (const name of ASR_EXE_NAMES) {
            const p = path.join(root, dirent.name, name)
            if (fs.existsSync(p)) return { exe: p, zip: '' }
          }
        }
        // 解压出来的 whisper.cpp-*/Release/whisper-cli.exe
        if (/^whisper/i.test(dirent.name)) {
          for (const sub of ['Release', 'bin']) {
            const sd = path.join(root, dirent.name, sub)
            if (!fs.existsSync(sd)) continue
            for (const name of ASR_EXE_NAMES) {
              const p = path.join(sd, name)
              if (fs.existsSync(p)) return { exe: p, zip: '' }
            }
          }
        }
      }
    } catch { /* ignore */ }
  }
  return { exe: '', zip: '' }
}
