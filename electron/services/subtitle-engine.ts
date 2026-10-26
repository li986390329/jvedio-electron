/* ============================================================
   SubtitleEngine —— 字幕引擎「一键就绪」辅助

   解决的问题：whisper-cli 与 ggml 模型本来要用户手动下载、解压、
   拖到某个约定目录，三步才能跑起来。这里把查找范围铺开，并支持
   从官方预编译 zip 里直接提取，做到「点一下就好」。

   只依赖 node 内置 zlib，不引第三方解压库。
   ============================================================ */
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { inflateRawSync } from 'zlib'
import { app } from 'electron'
import { ConfigService } from './config-service'
import { logService } from './log-service'
import { runFileSync } from '../utils/process-runner'

// ========== ggml 模型目录（官方 + 国内镜像）==========

export interface ModelEntry {
  id: 'tiny' | 'base' | 'small' | 'medium'
  name: string
  sizeMB: number
  ramMB: number
  note: string
  /** huggingface 上的直链 */
  files: { label: string; url: string }[]
}

const HF_PATH = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'
const HF_MIRROR = 'https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main'

function filesFor(id: string) {
  return [
    { label: 'HuggingFace 官方', url: `${HF_PATH}/ggml-${id}.bin` },
    { label: 'HF 镜像（国内快）', url: `${HF_MIRROR}/ggml-${id}.bin` },
  ]
}

/** 模型档位：默认推荐 base —— 体积/速度与准确率最平衡 */
export const MODEL_CATALOG: ModelEntry[] = [
  { id: 'tiny', name: 'tiny', sizeMB: 75, ramMB: 273, note: '最快最省，准确率低，仅试水', files: filesFor('tiny') },
  { id: 'base', name: 'base', sizeMB: 142, ramMB: 392, note: '★ 推荐：体积与准确率平衡（1050Ti 级别约 10~15 分钟/小时视频）', files: filesFor('base') },
  { id: 'small', name: 'small', sizeMB: 466, ramMB: 852, note: '更准更慢，内存占用高', files: filesFor('small') },
  { id: 'medium', name: 'medium', sizeMB: 1500, ramMB: 2386, note: '最准，但对显卡内存和时长要求高', files: filesFor('medium') },
]

export const MODEL_PAGE_URL = 'https://huggingface.co/ggerganov/whisper.cpp/tree/main'

// ========== 引擎查找 ==========

/**
 * ASR 根目录：用户在设置里指定的那一层，引擎与模型都从它派生。
 * 例：填 D:\...\whisper  ->  引擎找 <root>/whisper-cli.exe（或 <root>/Release/）
 *                          模型找 <root>/models/
 * 留空才回落到内置默认目录。
 */
export function asrRoot(): string {
  try {
    const c = ConfigService.read('SubtitleConfig') as any
    const root = String(c?.AsrRoot || '').trim()
    return root && fs.existsSync(root) ? root : ''
  } catch { return '' }
}

/** 模型目录（用户指定 > AsrRoot/models > userData/models） */
export function asrModelDir(): string {
  try {
    const c = ConfigService.read('SubtitleConfig') as any
    const md = String(c?.AsrModelDir || '').trim()
    if (md) return md
    const root = asrRoot()
    if (root) return path.join(root, 'models')
  } catch { /* ignore */ }
  return path.join(app.getPath('userData'), 'models')
}

/** whisper-cli 引擎目录：自定义根目录优先，其次打包资源 / 开发目录 */
export function engineDirs(): string[] {
  const dirs: string[] = []
  const root = asrRoot()
  if (root) {
    dirs.push(root)
    dirs.push(path.join(root, 'Release'))
    dirs.push(path.join(root, 'bin'))
  }
  try {
    if (app.isPackaged) dirs.push(path.join(process.resourcesPath, 'asr'))
    else {
      dirs.push(path.join(process.cwd(), 'tools', 'asr'))
      dirs.push(path.join(process.cwd(), 'resources', 'asr'))
    }
    dirs.push(path.join(app.getPath('userData'), 'asr'))
  } catch { /* ignore */ }
  return Array.from(new Set(dirs.filter(Boolean)))
}

/** 模型搜索目录（用户指定 > AsrRoot 下一层 > 内置默认目录） */
export function modelSearchDirs(): string[] {
  const dirs: string[] = []
  try {
    const c = ConfigService.read('SubtitleConfig') as any
    const md = String(c?.AsrModelDir || '').trim()
    if (md) dirs.push(md)
    const root = asrRoot()
    if (root) {
      dirs.push(path.join(root, 'models'))
      dirs.push(root)
    }
  } catch { /* ignore */ }
  dirs.push(asrModelDir())
  dirs.push(path.join(app.getPath('userData'), 'models'))
  return Array.from(new Set(dirs.filter(Boolean)))
}

/**
 * 在目录（含一层子目录）里找 ggml 模型。
 * 用户常把模型直接丢进根目录，也可能放在 <root>/models/ 下，两种情况都要认。
 */
export function scanModelIn(root: string): string {
  const lookIn = (dir: string): string => {
    try {
      if (!fs.existsSync(dir)) return ''
      for (const f of fs.readdirSync(dir)) {
        if (/^ggml-.*\.bin$/i.test(f)) return path.join(dir, f)
      }
    } catch { /* ignore */ }
    return ''
  }
  const hit = lookIn(root)
  if (hit) return hit
  try {
    for (const d of fs.readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory()) continue
      const hit2 = lookIn(path.join(root, d.name))
      if (hit2) return hit2
    }
  } catch { /* ignore */ }
  return ''
}

// 注意：main.exe 是 whisper.cpp 的老版 CLI，命令行参数与新版不兼容（-wav 而非 -f），
// 这里只认 whisper-cli.exe，避免选中了旧版却报「参数错误」。
const ASR_EXE_NAMES = ['whisper-cli.exe', 'whisper-cli']

/** 在既定目录里找 whisper-cli，返回 { exe, dir } */
export function locateEngine(): { exe: string; dir: string } {
  for (const dir of engineDirs()) {
    for (const name of ASR_EXE_NAMES) {
      const p = path.join(dir, name)
      if (fs.existsSync(p)) return { exe: p, dir }
    }
  }
  return { exe: '', dir: '' }
}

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
export function detectGpuBackend(exe: string): GpuProbe {
  const empty: GpuProbe = { has: false, note: '未定位到 whisper-cli，无法判断', devices: 0, vramMB: 0, evidence: '' }
  if (!exe) return empty
  try {
    const r = runFileSync(exe, ['--help'], { timeoutMs: 30_000 })
    // 旧实现忽略了 spawnSync 的启动错误：exe 路径失效时会静默走到空输出，
    // 于是提示「未能确认是否启用 GPU」，比没提示更误导。这里显式区分。
    if (r.error) {
      const code = (r.error as NodeJS.ErrnoException).code
      const why = code === 'ENOENT' ? '路径不存在' : (r.error.message || '启动失败')
      return { ...empty, note: `无法执行 whisper-cli（${why}），请到设置里重新指定路径` }
    }
    const text = `${r.stdout}\n${r.stderr}`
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
      return {
        has: true,
        note: `已启用 GPU 后端${devTxt}，识别走显卡`,
        devices, vramMB, evidence,
      }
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
  } catch (e: any) {
    return { ...empty, note: `探测 whisper-cli 失败：${e?.message || e}` }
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

// ========== 最小 zip 提取 ==========

interface ZipEntry {
  name: string
  method: number
  csize: number
  usize: number
  offset: number
}

/** 从 EOCD 中心目录里遍历出条目 */
function readZipEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 文件')

  const count = buf.readUInt16LE(eocd + 10)
  let ptr = buf.readUInt32LE(eocd + 16)
  const out: ZipEntry[] = []
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break
    const method = buf.readUInt16LE(ptr + 10)
    const csize = buf.readUInt32LE(ptr + 20)
    const usize = buf.readUInt32LE(ptr + 24)
    const nameLen = buf.readUInt16LE(ptr + 28)
    const extraLen = buf.readUInt16LE(ptr + 30)
    const commentLen = buf.readUInt16LE(ptr + 32)
    const localOff = buf.readUInt32LE(ptr + 42)
    const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen)
    out.push({ name, method, csize, usize, offset: localOff })
    ptr += 46 + nameLen + extraLen + commentLen
  }
  return out
}

/**
 * 从 zip 里挑出需要的文件解到 destDir（扁平存放，丢掉 Release/ 前缀）。
 * want: 文件名白名单，命中即提取。
 */
export function extractZipEntries(zipPath: string, destDir: string, want: (name: string) => boolean): string[] {
  const buf = fs.readFileSync(zipPath)
  const entries = readZipEntries(buf)
  fs.mkdirSync(destDir, { recursive: true })
  const written: string[] = []

  for (const e of entries) {
    const flat = e.name.split('/').pop() || e.name
    if (!want(flat)) continue

    // 跳到本地文件头到数据区
    const nameLen = buf.readUInt16LE(e.offset + 26)
    const extraLen = buf.readUInt16LE(e.offset + 28)
    const dataStart = e.offset + 30 + nameLen + extraLen
    const comp = buf.subarray(dataStart, dataStart + e.csize)

    let raw: Buffer
    try {
      raw = e.method === 8 ? inflateRawSync(comp) : comp
    } catch {
      logService.warn('SubtitleEngine', `跳过损坏条目 ${e.name}`)
      continue
    }

    // 目录符号结尾的是纯目录，跳过
    if (e.name.endsWith('/')) continue

    const dest = path.join(destDir, flat)
    fs.writeFileSync(dest, raw)
    written.push(dest)
  }
  return written
}

// ========== 从 zip 安装引擎 ==========

/** whisper 预编译包里必须一起带的依赖（缺一个就起不来） */
function isEngineFile(name: string): boolean {
  return /^(whisper-cli\.exe|main\.exe|ggml\.dll|llama\.dll|SDL2\.dll|ggml-cpu-.*\.dll)$/i.test(name)
}

export interface InstallResult {
  ok: boolean
  exe: string
  dir: string
  extracted: string[]
  message: string
}

/** 最近一次落位的目录，供「在资源管理器中显示」用（scanned 场景拿不到） */
let lastEngineDir = ''

/**
 * 把 zip 里的 whisper-cli 及依赖解到 userData/asr，并写进配置。
 */
export function installEngineFromZip(zipPath: string): InstallResult {
  const dir = path.join(app.getPath('userData'), 'asr')
  lastEngineDir = dir
  try {
    const written = extractZipEntries(zipPath, dir, isEngineFile)
    const exe = path.join(dir, 'whisper-cli.exe')
    if (!fs.existsSync(exe)) {
      return {
        ok: false, exe: '', dir, extracted: written,
        message: '这个包里没有 whisper-cli.exe。请下载 whisper.cpp releases 里的 whisper-bin-x64.zip（Windows 预编译包）',
      }
    }
    const used = exe
    // 固化路径，避免以后扫描抖动
    try { ConfigService.set('SubtitleConfig.AsrExePath', used) } catch { /* ignore */ }
    logService.info('SubtitleEngine', `[install] 从 ${zipPath} 解出 ${written.length} 个文件 -> ${dir}`)
    return { ok: true, exe: used, dir, extracted: written, message: `已就绪：${written.length} 个文件` }
  } catch (e: any) {
    return { ok: false, exe: '', dir, extracted: [], message: String(e?.message || e) }
  }
}

// ========== 离线翻译脚本 ==========

/** 在 PATH 里找 python / python3（Windows 优先 py -3） */
export function findPython(): string {
  const candidates = process.platform === 'win32'
    ? ['py', 'python', 'python3']
    : ['python3', 'python']
  for (const c of candidates) {
    try {
      // 不只验「能不能跑」，直接验 argostranslate 在不在。
      // 机器上有多个 Python 很常见：py / Python314 装了 argos，
      // 而 PATH 里的 python 没装 —— 只看 --version 会挑错那个，
      // 结果生成出来的命令一跑就 ModuleNotFoundError。
      const r = runFileSync(c, ['-c', 'import argostranslate'], { timeoutMs: 15_000 })
      if (!r.error && r.status === 0) return c
    } catch { /* 继续找下一个 */ }
  }
  return ''
}

// ⚠️ 这串脚本【不能】带 `#!/usr/bin/env python` 这种 shebang：
// Windows 的 py 启动器会读脚本第一行去找解释器，它会挑 PATH 里那个 `python`
// （很可能没装 argos），于是必然报 ModuleNotFoundError: No module named 'argostranslate'。
// 实测把第一行 shebang 留着 = 必失败；删掉 = 正常。
// 脚本反正都是我们显式指定解释器来跑的（"py" "tr.py" ...），shebang 没有存在意义。
const TRANSLATE_SCRIPT = `# -*- coding: utf-8 -*-
"""
离线日 -> 中 翻译包装（argos-translate）

由 Jvedio 字幕引擎自动生成，调用方式：
    python tr.py --in <待译文本> --out <译文输出>

约定：
  * 待译文本按行写入 --in 指定的文件
  * 译文按行写回 --out 指定的文件（行数与输入一致）
  * 某一行翻译失败时原样保留该行，保证字幕不缺行
"""
import os
import argparse
import sys

LANG_FROM = "ja"
LANG_TO = "zh"
# argos 官方语言包里没有 translate-ja_zh 这种直连方向，argospm 会直接报
# Package not found。日文到中文必须经英文中转，所以要装的是这两条：
MID = "en"
# 一批送多少条去做推理。ctranslate2 的 translate_batch 会把这一批再按 token
# 数切开动态组批，所以给大一点不吃亏：32 太小，GPU 常常喂不饱。
BATCH = 128
# 设备策略：auto=能用显卡就用显卡；cuda=强制显卡（失败即报错）；cpu=锁 CPU。
# 注意 argostranslate 的 settings.device 默认是 cpu，必须显式覆盖才有的机会用显卡。
DEVICE_POLICY = "{DEVICE_POLICY}"
# 单条文本最多送多少个 token，超长直接截断，否则一条长句能拖垮整批
MAX_TOKENS = 256

INSTALL_HINT = (
    "离线翻译跑不起来：argos 的语言包没装全。请依次执行：\\n"
    "    pip install argostranslate\\n"
    "    argospm install translate-{f}-{m}\\n"
    "    argospm install translate-{m}-{t}\\n"
    "注意装的是两条（ja->en、en->zh），不是 translate-ja_zh —— "
    "argos 没有这个直连包。"
)


class BatchTranslator(object):
    """绕过 argos 分句器，直接用包内自带的 ctranslate2 模型做批量推理。

    为什么不走 argostranslate 的高层 API（translate.get_translation_system）：
    argos 1.11 只提供 stanza 和 minisbd 两种分句器，前者首次运行要往
    huggingface 拉 stanfordnlp/stanza-ja 的资源，后者往 github 拉 ja.onnx。
    代理/离线环境下两条路都是 502 直接崩，而且报错埋在模型加载里，
    看上去像「翻译失败」而不是「网络不通」。
    字幕文件天然一行一句，自己切句反而比模型更准，索性连分句器都不装。
    """

    def __init__(self):
        self._cache = {}

    def _find_package(self, from_code, to_code):
        import argostranslate.package as argos_pkg

        for pkg in argos_pkg.get_installed_packages():
            if pkg.from_code == from_code and pkg.to_code == to_code:
                return pkg
        return None

    _device = None

    @classmethod
    def device(cls):
        """显卡优先，结果缓存住，免得每个模型都去问一遍驱动。"""
        if cls._device is None:
            cls._device = cls._resolve_device()
        return cls._device

    @staticmethod
    def _resolve_device():
        policy = (DEVICE_POLICY or "auto").strip().lower()
        if policy in ("cpu", "off", "false", "0"):
            return "cpu"
        try:
            import ctranslate2

            count = ctranslate2.get_cuda_device_count()
        except Exception:
            count = 0
        if policy == "cuda":
            # 强制显卡：环境有问题就直接报，别偷偷回 cpu 让人白等
            if count > 0:
                return "cuda"
            raise RuntimeError(
                "指定了 device=cuda，但没检测到可用的 CUDA 设备"
            )
        if count > 0:
            return "cuda"
        return "cpu"

    def _build(self, key, device):
        import ctranslate2

        kw = dict(device=device, inter_threads=1)
        if device == "cpu":
            # CPU 上把线程吃满：argos 默认 intra_threads=1，等于单核跑，
            # 那是「翻得慢」的一大半原因
            kw["intra_threads"] = max(1, os.cpu_count() or 4)
        try:
            return ctranslate2.Translator(key, **kw)
        except TypeError:
            # 老版本 ctranslate2 的构造参数名不同，退回默认
            return ctranslate2.Translator(key, device=device)

    def _translator_of(self, pkg):
        model = str(pkg.package_path / "model")
        device = self.device()
        if (model, device) in self._cache:
            return self._cache[(model, device)]
        translator = self._build(model, device)
        if device == "cuda":
            # 光看设备数不够：ctranslate2 的 CUDA 版要 cuBLAS 等 DLL，
            # 机器上没装 CUDA 运行库时 get_cuda_device_count() 照样返回 1，
            # 但一推理就抛 "Library cublas64_12.dll is not found"。
            # 所以拿一句极短的话真跑一次，能跑通才算数。
            try:
                translator.translate_batch(
                    [(pkg.tokenizer.encode("テスト") or [""])[:8]], beam_size=1
                )
            except Exception as exc:
                sys.stderr.write(
                    "[warn] 显卡不可用（%s: %s），自动退回 CPU\\n" % (type(exc).__name__, exc)
                )
                device = "cpu"
                translator = self._build(model, "cpu")
        self._cache[(model, device)] = translator
        return translator

    def translate(self, from_code, to_code, texts):
        """把一批文本从 from_code 翻到 to_code，返回与输入等长的结果。"""
        pkg = self._find_package(from_code, to_code)
        if pkg is None:
            raise RuntimeError(
                INSTALL_HINT.format(f=from_code, m=MID, t=to_code)
            )
        translator = self._translator_of(pkg)
        encode = pkg.tokenizer.encode
        decode = pkg.tokenizer.decode

        encoded = [(t, (encode(t) or [""])[:MAX_TOKENS]) for t in texts]
        # 同一批里长短差得越远，浪费在 padding 上的计算越多（短的要按最长那条补）。
        # 先按 token 数排序再切批，最后按原下标还原顺序。
        order = sorted(range(len(encoded)), key=lambda i: len(encoded[i][1]))
        values = [None] * len(encoded)

        for s in range(0, len(order), BATCH):
            idxs = order[s:s + BATCH]
            results = translator.translate_batch(
                [encoded[i][1] for i in idxs],
                beam_size=1,
                length_penalty=0.2,
                replace_unknowns=True,
                max_batch_size=BATCH,
                batch_type="tokens",
            )
            for k, r in zip(idxs, results):
                src = encoded[k][0]
                try:
                    toks = (r.hypotheses[0] if r.hypotheses else []) or []
                    value = decode(toks)
                    if value.startswith(" "):
                        value = value[1:]  # 分词器加的前导空格，还原时去掉
                    values[k] = value
                except Exception as exc:
                    sys.stderr.write("[skip] 该条翻译失败，保留原文: %s\\n" % exc)
                    values[k] = src
        # 没填上的坑位一律回退原文，保证行数对得上、字幕不缺行
        return [v if v is not None else src for v, src in zip(values, texts)]


def main():
    ap = argparse.ArgumentParser(description="离线日中翻译（argos-translate）")
    ap.add_argument("--in", dest="infile", required=True)
    ap.add_argument("--out", dest="outfile", required=True)
    args = ap.parse_args()

    try:
        import argostranslate  # noqa: F401
    except ImportError:
        sys.stderr.write(INSTALL_HINT.format(f=LANG_FROM, m=MID, t=LANG_TO))
        sys.stderr.write("    (本体没装，先跑第一条 pip install argostranslate)\\n")
        sys.exit(2)

    with open(args.infile, encoding="utf-8") as f:
        # 只去掉换行符的话，CRLF 的行会留下一个回车，拼回去就变成行尾脏字符
        # （部分播放器会显示成多余空格）。所以回车也要一起去掉。
        lines = [ln.rstrip("\\r\\n") for ln in f]

    # 空行不占翻译配额；保留下标对应关系，行数必须与输入一致
    out_lines = list(lines)
    jobs = [(i, ln) for i, ln in enumerate(lines) if ln.strip()]
    total = len(jobs)
    if total == 0:
        with open(args.outfile, "w", encoding="utf-8") as f:
            f.write("\\n".join(out_lines))
        return

    # 首次要把翻译模型读进内存，几十秒属正常，先打个招呼免得以为卡死
    try:
        device = BatchTranslator.device()
    except Exception as exc:
        sys.stderr.write("[jvedio-error] %s\\n" % exc)
        sys.exit(3)
    sys.stderr.write("正在加载离线翻译模型，首次可能要几十秒…\\n")
    sys.stderr.write(f"[jvedio-progress] 0/{total}\\n")
    sys.stderr.flush()

    engine = BatchTranslator()
    # 设备要等第一个模型真正建好、自检跑通才知道最终落在哪（可能从 cuda 退回 cpu）
    sys.stderr.write(f"翻译设备：{engine.device()}（{BATCH} 条一批）\\n")
    # 连续剧里同一句台词会反复出现（「あー」「そう？」…），
    # 命中缓存就直接复用，不重复推理
    cache = {}
    for start in range(0, total, BATCH):
        chunk = jobs[start:start + BATCH]
        texts = [t for _, t in chunk]
        todo = [k for k, t in enumerate(texts) if t not in cache]
        batch = [texts[k] for k in todo]
        try:
            mid = engine.translate(LANG_FROM, MID, batch)
            final = engine.translate(MID, LANG_TO, mid)
            for k, v in zip(todo, final):
                cache[texts[k]] = v if v else texts[k]
        except Exception as exc:
            sys.stderr.write("[jvedio-error] %s\\n" % exc)
            sys.exit(3)
        for k, (idx, original) in enumerate(chunk):
            out_lines[idx] = cache.get(texts[k]) or original
        done = min(start + BATCH, total)
        sys.stderr.write(f"[jvedio-progress] {done}/{total}\\n")
        sys.stderr.flush()

    with open(args.outfile, "w", encoding="utf-8") as f:
        f.write("\\n".join(out_lines))


if __name__ == "__main__":
    main()
`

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
export function probeTranslateDevice(pythonOverride?: string): TranslateDeviceProbe {
  const empty: TranslateDeviceProbe = { device: 'cpu', devices: 0, cudaReady: false, note: '未探测' }
  const exe = pythonOverride || findPython()
  if (!exe) return { ...empty, note: '没找到 python，无法探测' }
  const code = [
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
  try {
    const r = runFileSync(exe, ['-c', code], { timeoutMs: 30_000 })
    if (r.error) throw r.error
    const j = JSON.parse(String(r.stdout || '{}'))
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

/**
 * NLLB 直连日译中脚本。
 *
 * 和 argos 那条路最大的不同：它是 jpn_Jpan -> zho_Hans **一步到位**，
 * 不再经英文中转 —— 枢轴翻译（ja->en->zh）每一跳都会丢一次语义，
 * 两跳叠加后译文常常和原文对不上，这正是用户反馈的「结果和原文没关联」。
 *
 * 解码参数很关键：默认贪心解码会出现「我也很高兴我也很高兴…」的死循环，
 * 必须开 repetition_penalty 与 no_repeat_ngram_size 压住。
 */
const NLLB_TRANSLATE_SCRIPT = `# -*- coding: utf-8 -*-
# NLLB 直连日译中：jpn_Jpan -> zho_Hans，一步到位，不经英文中转。
import argparse
import os
import sys
import time

import ctranslate2
import sentencepiece as spm

MODEL_DIR = r"{MODEL_DIR}"
SRC = "jpn_Jpan"
TGT = "zho_Hans"
BATCH = 96
MAX_TOKENS = 200
DEVICE_POLICY = "{DEVICE_POLICY}"

def build():
    policy = (DEVICE_POLICY or "auto").strip().lower()
    if policy not in ("cpu", "off", "false", "0"):
        try:
            t = ctranslate2.Translator(MODEL_DIR, device="cuda")
            # 真跑一句才算数：只问设备数会在缺运行库时误判成可用
            t.translate_batch([[SRC] + ["テスト"] + ["</s>"]], target_prefix=[[TGT]], beam_size=1)
            sys.stderr.write("NLLB 设备：cuda\\n")
            return t
        except Exception as exc:
            sys.stderr.write("[warn] 显卡不可用（%s），回退 CPU\\n" % exc)
    sys.stderr.write("NLLB 设备：cpu\\n")
    return ctranslate2.Translator(MODEL_DIR, device="cpu")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="infile", required=True)
    ap.add_argument("--out", dest="outfile", required=True)
    args = ap.parse_args()

    sp = spm.SentencePieceProcessor()
    sp.load(os.path.join(MODEL_DIR, "sentencepiece.bpe.model"))
    translator = build()

    with open(args.infile, encoding="utf-8") as f:
        lines = [ln.rstrip("\\r\\n") for ln in f]

    jobs = [(i, t) for i, t in enumerate(lines) if t.strip()]
    total = len(jobs)
    out = list(lines)
    # 连续剧里同一句会反复出现，命中缓存就不重复推理
    cache = {}
    t0 = time.time()
    done = 0
    for s in range(0, total, BATCH):
        chunk = jobs[s:s + BATCH]
        todo = [k for k, (_, t) in enumerate(chunk) if t not in cache]
        texts = [chunk[k][1] for k in todo]
        if texts:
            encoded = [[SRC] + sp.encode(x, out_type=str)[:MAX_TOKENS] + ["</s>"] for x in texts]
            results = translator.translate_batch(
                encoded,
                target_prefix=[[TGT]] * len(encoded),
                beam_size=1,
                # 不加这两个会出现「我也很高兴我也很高兴…」无限重复
                repetition_penalty=1.2,
                no_repeat_ngram_size=3,
                max_batch_size=BATCH,
                batch_type="tokens",
            )
            for k, r in zip(todo, results):
                hyp = r.hypotheses[0] if r.hypotheses else []
                if hyp and hyp[0] == TGT:
                    hyp = hyp[1:]
                value = sp.decode(hyp).strip()
                cache[chunk[k][1]] = value or chunk[k][1]
        for item in chunk:
            idx = item[0]
            original = item[1]
            out[idx] = cache.get(original) or original
        done = min(s + BATCH, total)
        sys.stderr.write("[jvedio-progress] %d/%d\\n" % (done, total))
        sys.stderr.flush()

    with open(args.outfile, "w", encoding="utf-8") as f:
        f.write("\\n".join(out))
    sys.stderr.write("完成 %d 行，用时 %.1fs\\n" % (len(out), time.time() - t0))

main()
`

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
export function engineDiagnostics(): {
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
} {
  const eng = locateEngine()
  const loose = eng.exe ? { exe: '', zip: '' } : scanLooseEngine()
  // 实际会拿去跑的那个exe：可能是兜底扫描出来的，不能只拿 locateEngine 的结果
  const usedExe = eng.exe || loose.exe
  const c = ConfigService.read('SubtitleConfig') as any
  const py = findPython()
  const scriptPath = lastScriptPath
  const modelPath = String(c?.AsrModelPath || '')
  let model = ''
  if (modelPath && fs.existsSync(modelPath)) model = modelPath
  if (!model) for (const d of modelSearchDirs()) { model = scanModelIn(d); if (model) break }

  const hasEngine = !!eng.exe || !!loose.exe
  const asrOk = hasEngine && !!model
  // 优先用本次会话刚写入的值，避免依赖 ConfigService 回读时序
  const cmd = String(c?.TranslateCommand || '').trim() || lastTranslateCommand
  const gpu = detectGpuBackend(usedExe)
  const tdev = probeTranslateDevice(py)

  return {
    ffmpeg: true, // ffmpeg 由 ffmpegService 管理，缺失在别处已提示
    engineExe: eng.exe || loose.exe,
    engineDir: eng.dir || lastEngineDir,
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
    cpuCores: require('os').cpus().length,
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
