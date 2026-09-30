/* ============================================================
   SubtitleService —— 离线中文字幕生成

   流水线（能省则省，别上来就跑 ASR）：
     ① 同目录已有外挂字幕（srt/ass/vtt）      → 直接翻译
     ② 视频内封字幕流（mkv/mp4 常见）         → ffmpeg 抽取 → 翻译
     ③ 都没有                                 → ffmpeg 抽音(16k mono) → whisper.cpp 转写 → 翻译

   ASR：whisper.cpp 的 whisper-cli，原生 `-osrt` 直接出带时间戳的 SRT。
   翻译：可插拔后端，默认 none（只出日语）；command = 调用外部命令（如 argos-translate 包装脚本）。

   ⚠️ 注意：Whisper 自带的 --translate 只能翻成英文，
      日→中必须「先转写日文，再单独翻译」。
   ============================================================ */
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as childProcess from 'child_process'
import { app, net } from 'electron'
import { ffmpegService } from './ffmpeg-service'
import { ConfigService } from './config-service'
import { logService } from './log-service'
import {
  locateEngine, scanLooseEngine, modelSearchDirs, scanModelIn, asrModelDir,
} from './subtitle-engine'

/** 一条字幕 */
export interface SubSegment {
  /** 秒 */
  start: number
  end: number
  text: string
  /** ASS 原始字段行（parseAss 才有），用来回写时保留 Style / 位置等外观设置 */
  assFields?: string[]
  /** ASS 各字段在 assFields 里的下标，形如 { start:1, end:2, text:9 } */
  assIdx?: { start: number; end: number; text: number }
}

/** 单个生成任务的入参 */
export interface GenerateOptions {
  /** 影片本地路径 */
  videoPath: string
  /** 关联 DataID（用于回写「已生成中文字幕」） */
  dataId?: number
  /** 输出文件路径；不传则生成到视频同目录 */
  outputPath?: string
  /** 进度回调：百分比 + 阶段说明 */
  onProgress?: (progress: number, message: string) => void
  /** 实时日志回调：ASR 子进程每产出一段就推一行，供任务面板「日志」列显示 */
  onLog?: (message: string) => void
}

export interface GenerateResult {
  ok: boolean
  /** 生成的字幕文件路径 */
  output: string
  /** 字幕来源：external=外挂 / embedded=内封 / asr=语音识别 */
  source: 'external' | 'embedded' | 'asr' | 'none'
  /** 是否经过翻译 */
  translated: boolean
  segments: number
  error?: string
}

// ========== SRT 解析 / 生成 ==========

/** "00:01:02,345" → 秒 */
function parseSrtTime(s: string): number {
  const m = String(s || '').trim().match(/(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})/)
  if (!m) return 0
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000
}

/** 秒 → "HH:MM:SS,mmm" */
function formatSrtTime(sec: number): string {
  const t = Math.max(0, Number(sec) || 0)
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = Math.floor(t % 60)
  const ms = Math.floor((t - Math.floor(t)) * 1000)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

export function parseSrt(text: string): SubSegment[] {
  const out: SubSegment[] = []
  const blocks = String(text || '').replace(/\r\n/g, '\n').split(/\n{2,}/)
  for (const b of blocks) {
    const lines = b.split('\n').map(l => l.trim()).filter(Boolean)
    if (lines.length < 2) continue
    const timeLine = lines.find(l => l.includes('-->'))
    if (!timeLine) continue
    const [a, b2] = timeLine.split('-->')
    if (!a || !b2) continue
    const idx = lines.indexOf(timeLine)
    const textLines = lines.slice(idx + 1)
    const seg: SubSegment = {
      start: parseSrtTime(a),
      end: parseSrtTime(b2),
      text: textLines.join('\n').trim(),
    }
    if (seg.text) out.push(seg)
  }
  return out
}

export function formatSrt(segs: SubSegment[]): string {
  return segs.map((s, i) =>
    `${i + 1}\n${formatSrtTime(s.start)} --> ${formatSrtTime(s.end)}\n${s.text}\n`,
  ).join('\n')
}

// ========== ASS 解析 / 生成 ==========

/** ASS 时间戳 `0:00:01.00` → 秒 */
function parseAssTime(s: string): number {
  const m = String(s || '').trim().match(/(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/)
  if (!m) return 0
  return (Number(m[1] || 0)) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000
}

/** 秒 → `0:00:01.00`（ASS 用点号分隔厘秒） */
function formatAssTime(sec: number): string {
  const t = Math.max(0, Number(sec) || 0)
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = Math.floor(t % 60)
  const cs = Math.floor(((t - Math.floor(t)) * 100) % 100)
  // 必须是 h:mm:ss.cc 三段、每段都补零。
  // 只在小时非零时补会写出 `0:1.00` 这种，播放器认不出来会直接丢掉这条字幕
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/** ASS 的 Dialogue 行：逗号分隔，但 Text 字段里也可能有逗号，末字段整体作为文本 */
function parseDialogue(line: string): { cols: string[]; text: string } | null {
  const m = /^Dialogue:/i.exec(line.trim())
  if (!m) return null
  const body = line.trim().slice(m[0].length).trim()
  const parts: string[] = []
  let inCurly = false
  let cur = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '{') inCurly = true
    if (ch === '}') inCurly = false
    if (ch === ',' && !inCurly) { parts.push(cur); cur = ''; continue }
    cur += ch
  }
  parts.push(cur)
  return { cols: parts, text: parts.slice(9).join(',') }
}

export interface AssSubtitle {
  /** [Script Info] 等头部，原样保留，只替换对话 */
  header: string
  segs: SubSegment[]
}

export function parseAss(text: string): AssSubtitle {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const first = lines.findIndex(l => /^Dialogue:/i.test(l.trim()))
  if (first < 0) return { header: String(text || ''), segs: [] }
  // 往前找最近的 Format: 行，才知道第 10 个字段叫 Text 还是别的位置
  let formatLine = ''
  for (let i = first - 1; i >= 0; i--) {
    if (/^Format:/i.test(lines[i].trim())) { formatLine = lines[i].trim(); break }
    if (/^\[/i.test(lines[i].trim())) break
  }
  const cols = formatLine.replace(/^Format:\s*/i, '').split(',').map(s => s.trim().toLowerCase())
  const idxOf = (name: string) => cols.indexOf(name)

  const segs: SubSegment[] = []
  for (const line of lines.slice(first)) {
    const d = parseDialogue(line)
    if (!d) continue
    const at = (name: string) => {
      const i = idxOf(name)
      return i >= 0 && i < d.cols.length ? d.cols[i] : ''
    }
    const seg: SubSegment = {
      start: parseAssTime(at('start')),
      end: parseAssTime(at('end')),
      text: d.text.replace(/\\N/gi, '\n').replace(/\\n/gi, '\n'),
      // 连原始字段一起留下：回写时照搬 Style / MarginV / Effect，
      // 否则原本用自定义风格或顶部对齐的字幕，翻完会掉回默认样子
      assFields: d.cols,
      assIdx: { start: idxOf('start'), end: idxOf('end'), text: idxOf('text') },
    }
    if (seg.text.trim()) segs.push(seg)
  }
  return { header: lines.slice(0, first).join('\n'), segs }
}

export function formatAss(header: string, segs: SubSegment[]): string {
  const head = String(header || '').replace(/\s+$/, '')
  const body = segs.map(s => {
    // 文本里的换行要折成 ASS 的 \N，否则会被当成新字段
    const text = String(s.text || '').replace(/\r/g, '').replace(/\n/g, '\\N')
    // 认得原始字段就照搬一遍（只换时间和正文），认不得才退回标准十字段。
    // 注意这里不能再拼 `0,` 前缀 —— cols 里第一项本来就是 Layer，
    // 再补一个会多出字段、把 Style 和时间整体挤错位
    const cols = s.assFields && s.assIdx ? s.assFields.slice(0) : null
    const put = (i: number, v: string) => { if (cols && i >= 0 && i < cols.length) cols[i] = v }
    put(s.assIdx?.start ?? -1, formatAssTime(s.start))
    put(s.assIdx?.end ?? -1, formatAssTime(s.end))
    put(s.assIdx?.text ?? -1, text)
    if (!cols) return `Dialogue: 0,${formatAssTime(s.start)},${formatAssTime(s.end)},Default,,0,0,0,,${text}`
    return `Dialogue: ${cols.join(',')}`
  }).join('\n')
  // 头部里已有 [Events]（说明格式行也是原样保留的），不要再补一份 Format
  if (/^\s*\[events\]/im.test(head)) return `${head}\n${body}\n`
  return `${head}\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${body}\n`
}

/** 按扩展名解析字幕，SRT / ASS 都吃 */
export function parseSubtitle(ext: string, text: string): { header: string; segs: SubSegment[] } {
  const e = String(ext || '').toLowerCase()
  if (e === '.ass' || e === '.ssa') {
    const a = parseAss(text)
    return { header: a.header, segs: a.segs }
  }
  return { header: '', segs: parseSrt(text) }
}

/**
 * 中文字幕输出路径：同目录 xxx.zh.srt，绝不覆盖原文件。
 * 原名已经带 .zh 的情况（比如识别出来的 NMSL-033.zh.srt 其实还是日语），
 * 再来一次会撞名，改让出 xxx.zh.2.srt，两份都留着。
 */
export function subtitleOutPath(src: string): string {
  const ext = path.extname(src).toLowerCase() || '.srt'
  const base = src.slice(0, src.length - ext.length)
  if (/\.zh$/i.test(base)) return `${base}.2${ext}`
  if (/\.zh[._-]?\d*$/i.test(base)) return base.replace(/(\.\d*)$/i, '') + '.2' + ext
  return `${base}.zh${ext}`
}

/**
 * 多个文件可能算出同一个输出路径：同一目录里的 x.srt 和 x.ass
 * 都会得到 x.zh.srt，后一个会直接盖掉前一个。这里按顺序让出 x.zh.2.srt。
 */
export function uniqueSubtitleOutPath(src: string, used: Set<string>): string {
  let p = subtitleOutPath(src)
  if (!used.has(p)) { used.add(p); return p }
  const ext = path.extname(p).toLowerCase() || '.srt'
  const base = p.slice(0, p.length - ext.length)
  for (let n = 2; ; n++) {
    const cand = `${base}.${n}${ext}`
    if (!used.has(cand)) { used.add(cand); return cand }
  }
}

// ========== 配置读取 ==========

function cfg() {
  return ConfigService.read('SubtitleConfig')
}

/** 解析 whisper-cli 路径：优先配置，其次随包 resources/asr，最后兜底扫描用户实际位置 */
export function resolveAsrExe(): string {
  const c = cfg() as any
  if (c?.AsrExePath && fs.existsSync(c.AsrExePath)) return c.AsrExePath
  try {
    // 既定 places：resources/asr、tools/asr、userData/asr
    const eng = locateEngine()
    if (eng.exe) return eng.exe
    // 兜底：项目里 / Release 目录 / Downloads 下已下好的包
    const loose = scanLooseEngine()
    if (loose.exe) return loose.exe
  } catch { /* ignore */ }
  return ''
}

/** 解析模型路径：优先精确路径，其次设置里配的目录 / ASR 根目录，最后内置默认目录 */
export function resolveAsrModel(): string {
  const c = cfg() as any
  if (c?.AsrModelPath && fs.existsSync(c.AsrModelPath)) return c.AsrModelPath
  try {
    for (const d of modelSearchDirs()) {
      const hit = scanModelIn(d)
      if (hit) return hit
    }
  } catch { /* ignore */ }
  return ''
}

/** 模型目录（供「把模型放到这里」提示用；用户配过就以用户为准） */
export function modelDir(): string {
  return asrModelDir()
}

// ========== 字幕来源探测 ==========

/** 同目录外挂字幕（不含我们要生成的 .zh 产物，避免自我命中） */
export function findExternalSubtitle(videoPath: string): string {
  try {
    const dir = path.dirname(videoPath)
    const base = path.basename(videoPath, path.extname(videoPath))
    for (const ext of ['.srt', '.ass', '.ssa', '.vtt']) {
      for (const cand of [path.join(dir, base + ext), path.join(dir, base + '.ja' + ext)]) {
        if (fs.existsSync(cand)) return cand
      }
    }
    // 放宽：同目录任意同名前缀的字幕
    for (const f of fs.readdirSync(dir)) {
      if (!/^.*\.(srt|ass|ssa|vtt)$/i.test(f)) continue
      if (f.toLowerCase().includes('.zh.')) continue
      if (path.basename(f, path.extname(f)).startsWith(base.slice(0, 8))) {
        return path.join(dir, f)
      }
    }
  } catch { /* ignore */ }
  return ''
}

/** ffprobe 探测内封字幕流 */
export async function detectEmbeddedSubtitles(videoPath: string): Promise<{ index: number; lang: string }[]> {
  try {
    const ffprobe = ffmpegService.getFFprobePath()
    const args = [
      '-v', 'error', '-select_streams', 's',
      '-show_entries', 'stream=index:stream_tags=language',
      '-of', 'json', videoPath,
    ]
    const { stdout } = await execFile(ffprobe, args, 30000)
    const j = JSON.parse(stdout || '{}')
    return (j?.streams || []).map((s: any, i: number) => ({
      index: typeof s?.index === 'number' ? s.index : i,
      lang: String(s?.tags?.language || ''),
    }))
  } catch {
    return []
  }
}

// ========== 底层执行封装 ==========

function execFile(cmd: string, args: string[], timeout = 0): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    childProcess.execFile(cmd, args, { timeout: timeout || 0, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(Object.assign(err, { stderr }))
        else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') })
      })
  })
}

/** 抽音：16k 单声道 PCM（whisper.cpp 要求）；可选预处理提升识别率 */
export async function extractAudio(videoPath: string, outWav: string, preprocess: boolean): Promise<void> {
  const ffmpeg = ffmpegService.getFFmpegPath()
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoPath, '-vn']
  if (preprocess) {
    // 响度归一 + 轻量降噪 + 去低频轰鸣/高频噪声：该类影片常见低语与背景音，性价比很高
    args.push('-af', 'loudnorm,afftdn=nf=-25,highpass=f=80,lowpass=f=8000')
  }
  args.push('-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', outWav)
  await execFile(ffmpeg, args, 0)
}

/** 抽取内封字幕流为 srt */
export async function extractEmbeddedSubtitle(videoPath: string, streamIndex: number, outSrt: string): Promise<void> {
  const ffmpeg = ffmpegService.getFFmpegPath()
  await execFile(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', videoPath, '-map', `0:${streamIndex}`, outSrt,
  ], 0)
}

/**
 * 调用 whisper.cpp 转写，返回带时间戳的分段。
 * 命令形如：whisper-cli -m <模型> -f <wav> -l ja -osrt -of <前缀> -np
 */
/** 段时间戳行，如 `[00:00:00.000 --> 00:00:11.860] 文本` */
const SEG_TS_RE = /\[(\d{1,3}):(\d{2}):(\d{2})\.(\d{3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2})\.(\d{3})\]/

/** 音频总时长行，如 `main: processing 'x.wav' (959989 samples, 60.0 sec)` */
const AUDIO_LEN_RE = /processing\s+'[^']*'\s*\((\d+)\s*samples?,\s*([\d.]+)\s*sec\)/

/** GPU 后端加载行：新版 whisper.cpp 打印 `load_backend: loaded CUDA backend from ...\ggml-cuda.dll` */
const GPU_OK_RE = /loaded CUDA backend/i
/** 没有 GPU 后端时的典型行（老版 `whisper_backend_init_gpu: no GPU found` 也一并覆盖） */
const NO_GPU_RE = /no CUDA|no GPU found|CUDA error|failed to load CUDA/i

export interface AsrProgress {
  /** 0~99：ASR 结束时仍不贴近 100，把尾格留给翻译与写盘 */
  progress: number
  /** 已识别到的音频位置（秒），由已打印段落的时间戳得出 */
  positionSec: number
  /** 音频总时长（秒）；解析不到时为 0 */
  durationSec: number
  /** 已产出段落数 */
  segments: number
  /** 最近一条有意义的行（用于任务日志） */
  line: string
}

function toSec(h: string, m: string, s: string, ms: string): number {
  return (+h) * 3600 + (+m) * 60 + (+s) + (+ms) / 1000
}

/**
 * 流式跑 whisper-cli，边解析段时间戳边上报进度。
 *
 * 老实现用 execFile 一次性等结束且传了 `-np`（no-prints），
 * 结果 ASR 阶段 30 分钟完全无输出 —— 任务面板只能卡在 55%。
 * 这里去掉 `-np`，改为逐步解析 `[mm:ss.mmm --> mm:ss.mmm]` 行估算进度。
 */
export async function runWhisper(
  wavPath: string,
  outPrefix: string,
  onProgress?: (p: AsrProgress) => void,
): Promise<SubSegment[]> {
  const exe = resolveAsrExe()
  const model = resolveAsrModel()
  if (!exe) {
    const loose = scanLooseEngine()
    throw new Error(loose.zip
      ? `未找到 whisper-cli，但检测到下载包 ${loose.zip}（去设置页点「一键安装」）`
      : '未找到 whisper-cli（请在设置里指定路径，或放到 resources/asr/）')
  }
  if (!model) throw new Error(`未找到 ggml 模型（请把 ggml-*.bin 放到 ${modelDir()}）`)

  const c = cfg() as any
  const lang = String(c?.Language || 'ja')

  // 速度档位：关 beam search 通常能快 2~4 倍，代价是轻微掉点准确率
  const args: string[] = ['-m', model, '-f', wavPath, '-l', lang, '-osrt', '-of', outPrefix]
  const threads = Math.max(1, Math.min(64, Number(c?.AsrThreads) || require('os').cpus().length))
  args.push('-t', String(threads))
  if (c?.AsrBeam === false) {
    args.push('-bo', '1', '-bs', '1')
    args.push('-nf')
  }
  if (c?.AsrProcessors) args.push('-p', String(Math.max(1, Number(c.AsrProcessors) || 1)))
  // 【防重复循环】长音频上 whisper 极易陷入「同一句话反复输出」的幻觉：
  // 它会把自己刚生成的文本当作上下文继续续写，越滚越离谱
  // （实测一部片子的字幕 3549 行里只有 169 行不重复，单行重复了 2310 次）。
  // -mc 0 = 不让上一段文本参与下一段解码，是 whisper.cpp 官方给的抑制手段。
  // 设为 -1 即恢复旧行为（无限上下文）。
  const maxCtx = Number(c?.AsrMaxContext)
  if (!isNaN(maxCtx) && maxCtx >= 0) args.push('-mc', String(Math.floor(maxCtx)))

  const emit = (line: string) => {
    try { onProgress?.({ progress: 0, positionSec: 0, durationSec: 0, segments: 0, line }) } catch { /* ignore */ }
  }
  emit(`whisper 参数: -t ${threads}${c?.AsrBeam === false ? ' -bo 1 -bs 1（已关 beam search）' : ''}`)
  const t0 = Date.now()

  await new Promise<void>((resolve, reject) => {
    const child = childProcess.spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let buf = ''
    let durationSec = 0
    let positionSec = 0
    let segments = 0
    let gpuWarned = false
    const flush = (extra?: string) => {
      if (!onProgress) return
      const pct = durationSec > 0
        ? Math.min(99, Math.round((positionSec / durationSec) * 99))
        : Math.min(99, segments > 0 ? 60 : 0)
      try {
        onProgress({
          progress: pct,
          positionSec,
          durationSec,
          segments,
          line: extra ?? (segments > 0 ? `已识别 ${segments} 段，进度到 ${positionSec.toFixed(0)}s` : ''),
        })
      } catch { /* ignore */ }
    }

    const onLine = (raw: string) => {
      const line = raw.trim()
      if (!line) return
      const len = AUDIO_LEN_RE.exec(line)
      if (len) { durationSec = parseFloat(len[2]); return }
      const ts = SEG_TS_RE.exec(line)
      if (ts) {
        positionSec = Math.max(positionSec, toSec(ts[5], ts[6], ts[7], ts[8]))
        segments++
        flush()
        return
      }
      if (!gpuWarned) {
        // 显卡到底有没有上，以运行时这行为准：
        // 编译期标志在新版 whisper.cpp 里已经不存在了，只有这里能证明
        if (GPU_OK_RE.test(line)) {
          gpuWarned = true
          emit('whisper 已加载 CUDA 后端，识别走显卡')
          return
        }
        if (NO_GPU_RE.test(line)) {
          gpuWarned = true
          emit('whisper 未启用 GPU（当前 whisper-cli 是 CPU 版，识别明显更慢）')
          return
        }
      }
    }

    if (child.stderr) {
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        buf += chunk
        const parts = buf.split(/\r?\n/)
        buf = parts.pop() ?? ''
        for (const p of parts) onLine(p)
      })
    }
    if (child.stdout) {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        buf += chunk
        const parts = buf.split(/\r?\n/)
        buf = parts.pop() ?? ''
        for (const p of parts) onLine(p)
      })
    }
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`whisper-cli 退出码 ${code}`))))
  })

  const srtPath = outPrefix + '.srt'
  if (!fs.existsSync(srtPath)) throw new Error('whisper 未产出 SRT 文件')
  return parseSrt(fs.readFileSync(srtPath, 'utf8'))
}

// ========== 翻译后端 ==========

/**
 * 用外部命令批量翻译。
 * 约定：待译文本按行写入 {in}，程序把译文按行写入 {out}，行数需一致。
 */
async function translateByCommand(
  lines: string[],
  onProgress?: (done: number, total: number) => void,
): Promise<string[]> {
  const c = cfg() as any
  const tpl = String(c?.TranslateCommand || '').trim()
  if (!tpl) throw new Error('未配置翻译命令')
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jvsub-'))
  const inFile = path.join(tmpDir, 'in.txt')
  const outFile = path.join(tmpDir, 'out.txt')
  fs.writeFileSync(inFile, lines.join('\n'), 'utf8')
  const cmd = tpl.replace(/\{in\}/g, `"${inFile}"`).replace(/\{out\}/g, `"${outFile}"`)
  try {
    // 这里坚持用 exec（而不是 spawn('cmd', ...)）：
    // cmd 有个经典坑 —— `/c` 之后若以双引号开头，它会剥掉第一对引号，
    // 于是 `"C:\...\python.exe" "tr.py" --in ...` 会被解析错，报「不是内部或外部命令」。
    // exec 内部按 `cmd /d /s /c "<整串引号包住>"` 调用，是安全的；实测 spawn 两种写法都失败。
    // 代价是 stderr 拿不到流式进度，只能等结束后解析 tr.py 打出的 [jvedio-progress]。
    const stderrLog = await new Promise<string>((resolve, reject) => {
      childProcess.exec(cmd, {
        windowsHide: true, timeout: 40 * 60 * 1000, maxBuffer: 64 * 1024 * 1024,
      }, (err, _stdout, stderr) => {
        const s = String(stderr || '')
        if (err) reject(new Error(s.trim() || String(err?.message || err)))
        else resolve(s)
      })
    })
    // 回放 tr.py 打出的进度，让任务面板能显示翻译走到哪了
    for (const line of stderrLog.split(/\r?\n/)) {
      const m = /\[jvedio-progress\]\s*(\d+)\s*\/\s*(\d+)/.exec(line.trim())
      if (m) onProgress?.(parseInt(m[1], 10), parseInt(m[2], 10) || lines.length)
    }
    if (!fs.existsSync(outFile)) throw new Error('翻译命令未产出输出文件')
    const out = fs.readFileSync(outFile, 'utf8').split('\n')
    // 行数对不上时用原文兜底，保证字幕不缺行
    return lines.map((src, i) => (out[i] !== undefined && String(out[i]).trim() ? String(out[i]).trim() : src))
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

// ========== 在线翻译后端 ==========

/**
 * 发一个 HTTPS 请求。
 * 走 Electron 网络栈而不是 node 的 https，是因为这样会自动跟随
 * 系统代理设置 —— 能直连 Google 翻译的用户，机器基本都开着系统代理；
 * 自己读环境变量或手写 CONNECT 隧道都容易在这类机器上失手。
 */
function httpsText(opts: {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    let req: any
    try {
      const headers: Record<string, string> = {
        'User-Agent': 'Jvedio/0.1 (+subtitle)',
        ...(opts.headers || {}),
      }
      // Electron 的 net.request 走 POST 时，不带 Content-Length 很可能把 body 丢掉
      // （服务端收不到 q 参数 → 返回空结果）。这里按字节数显式补上。
      if (opts.body) headers['Content-Length'] = String(Buffer.byteLength(opts.body, 'utf8'))
      req = net.request({
        method: opts.method || 'POST',
        url: opts.url,
        headers,
      })
    } catch (e: any) {
      reject(new Error(`无法发起请求：${e?.message || e}`))
      return
    }
    let data = ''
    req.on('response', (res: any) => {
      res.setEncoding('utf8')
      res.on('data', (c: string) => { data += c })
      res.on('end', () => resolve({ status: Number(res.statusCode) || 0, text: data }))
    })
    req.on('error', (e: any) => reject(new Error(String(e?.message || e))))
    req.setTimeout(opts.timeoutMs || 20_000, () => {
      req.destroy(new Error(`请求超时（>${opts.timeoutMs || 20000}ms）`))
    })
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

/**
 * MyMemory 免费端点：单条上限 500 字符（GET 超长还会直接 414）。
 * 额度按字符算：匿名每天 5000 字符，填了 'de' 邮箱（见 TranslateOnlineEmail）
 * 每天 5 万字符 —— 一部几千行的片子匿名必然撞额度，所以那个输入框值得填。
 * 实测本机并发 8 约 14 条/秒、并发 16 约 28 条/秒，质量明显好于离线小模型，
 * 而且**不用装任何东西、不占 CPU/GPU**。
 */
async function translateMyMemory(text: string, email?: string): Promise<string> {
  const params = new URLSearchParams()
  params.set('q', text)
  params.set('langpair', 'ja|zh-CN')
  if (email) params.set('de', email)
  const r = await httpsText({
    url: 'https://api.mymemory.translated.net/get',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    timeoutMs: 20_000,
  })
  if (r.status !== 200) throw new Error(`MyMemory 返回 HTTP ${r.status}`)
  let j: any
  try { j = JSON.parse(r.text) } catch { throw new Error(`MyMemory 返回了非 JSON：${r.text.slice(0, 120)}`) }

  // 关键：额度用尽/被拒时 MyMemory 的 HTTP 仍然是 200，真正的结论在 responseStatus
  // 与 quotaFinished 里。以前只取 translatedText，于是拿到「原样退回的日文」或
  // 警告文案，最后写出一份名为中文、实为日文的假文件。这里必须逐个判掉。
  const status = Number(j?.responseStatus)
  if (status && status !== 200) {
    const why = String(j?.responseDetails || j?.responseData?.translatedText || '')
    throw new Error(`MyMemory 拒绝翻译（responseStatus=${status}）${why ? '：' + why.slice(0, 120) : ''}`)
  }
  if (j?.quotaFinished === true) throw new Error('MyMemory 今日额度已用尽')

  const t = String(j?.responseData?.translatedText || '')
  if (!t) throw new Error(String(j?.responseDetails || 'MyMemory 未返回结果'))
  if (/QUERY LENGTH LIMIT|MYMEMORY WARNING|ALL AVAILABLE FREE TRANSLATIONS/i.test(t)) {
    throw new Error(t.slice(0, 120))
  }
  // 日→中 译文不该和原文一模一样；原样返回基本等于"没翻"，按失败处理
  if (t.trim() === text.trim()) throw new Error('MyMemory 原样返回了日文（多半是额度用尽）')
  return t.trim()
}

/**
 * Google 免费端点（client=gtx）。质量公认最好，但国内直连基本不通，
 * 需要系统代理。一次能吃下多行（用 \n 分隔）以减少请求数。
 */
async function translateGoogle(texts: string[]): Promise<string> {
  const q = encodeURIComponent(texts.join('\n'))
  const r = await httpsText({
    url: `https://translate.googleapis.com/translate_a/single?client=gtx&sl=ja&tl=zh-CN&dt=t&q=${q}`,
    timeoutMs: 20_000,
  })
  if (r.status !== 200) throw new Error(`Google 翻译返回 HTTP ${r.status}（多半是无代理直连不通）`)
  let j: any
  try { j = JSON.parse(r.text) } catch { throw new Error(`Google 翻译返回了非 JSON：${r.text.slice(0, 120)}`) }
  const segs: any[] = Array.isArray(j?.[0]) ? j[0] : []
  const merged = segs.map(s => String(s?.[0] ?? '')).filter(Boolean).join('\n')
  if (!merged) throw new Error('Google 翻译未返回内容')
  return merged
}

/** LibreTranslate 兼容实例（自建或第三方），需要 apiKey */
async function translateLibre(text: string, endpoint: string, apiKey?: string): Promise<string> {
  const r = await httpsText({
    url: endpoint || 'https://libretranslate.com/translate',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: text, source: 'ja', target: 'zh', api_key: apiKey || '' }),
    timeoutMs: 30_000,
  })
  if (r.status !== 200) throw new Error(`LibreTranslate 返回 HTTP ${r.status}`)
  let j: any
  try { j = JSON.parse(r.text) } catch { throw new Error(`LibreTranslate 返回了非 JSON：${r.text.slice(0, 120)}`) }
  const t = String(j?.translatedText || '')
  if (!t) throw new Error('LibreTranslate 未返回结果')
  return t
}

/** 按 n 路并发跑 tasks，保持返回顺序与输入一致 */
async function poolMap<T>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const i = idx++
      if (i >= items.length) return
      try { await task(items[i]) } catch { /* 具体处理交给调用方 */ }
    }
  })
  await Promise.all(workers)
}

/**
 * 在线翻译主入口。
 * 与离线后端的差别：不占 CPU/GPU，靠并发取胜，但受网络与免费额度限制，
 * 而且翻译质量通常好于离线小模型（尤其是 MyMemory 的机器翻译）。
 */
async function translateOnline(
  lines: string[],
  onProgress?: (done: number, total: number) => void,
): Promise<string[]> {
  const c = cfg() as any
  const provider = String(c?.TranslateOnlineProvider || 'mymemory').toLowerCase()
  const email = String(c?.TranslateOnlineEmail || '').trim() || undefined
  const endpoint = String(c?.TranslateOnlineEndpoint || '').trim()
  const apiKey = String(c?.TranslateOnlineKey || '').trim() || undefined
  const concurrency = Math.max(1, Math.min(16, Number(c?.TranslateOnlineConcurrency || 8) || 8))

  const out: string[] = new Array(lines.length).fill('')
  // 一次请求能带多少字。MyMemory 上限 500；Google 可以整段多行一起送。
  const CHUNK = provider === 'google' ? 2000 : 450
  const units: { i: number; text: string }[] = []
  lines.forEach((ln, i) => {
    if (!ln.trim()) { out[i] = ln; return }
    // 超长行切成多段分别请求，避免服务端直接拒掉整行
    for (let off = 0; off < ln.length; off += CHUNK) {
      units.push({ i, text: ln.slice(off, off + CHUNK) })
    }
  })
  const total = units.length
  let done = 0
  let failed = 0
  let firstErr = ''
  onProgress?.(0, total)

  // 额度预检：MyMemory 按字符计费，整部片子（几千行）必撞额度。
  // 与其烧掉几千个请求、最后写出一份全是日文的假文件，不如一开始就讲清楚。
  if (provider === 'mymemory') {
    const chars = units.reduce((n, u) => n + u.text.length, 0)
    const limit = email ? 50_000 : 5_000
    if (chars > limit) {
      throw new Error(
        `MyMemory 免费额度不够：这次要翻约 ${chars} 字符，` +
        `${email ? '填了邮箱每天上限也只有 5 万字符' : '匿名每天只有 5000 字符'}。` +
        `在线免费接口只够翻短字幕；整部片子请改用「离线（本机翻译）」后端。`,
      )
    }
  }

  await poolMap(units, concurrency, async (u) => {
    let value = ''
    let err = ''
    // 免费接口偶发抽风，重试一次比整批失败强
    for (let attempt = 0; attempt < 2 && !value; attempt++) {
      try {
        if (provider === 'google') {
          value = await translateGoogle([u.text])
        } else if (provider === 'libretranslate' || provider === 'libre') {
          value = await translateLibre(u.text, endpoint, apiKey)
        } else {
          value = await translateMyMemory(u.text, email)
        }
      } catch (e: any) {
        err = String(e?.message || e)
      }
    }
    if (value) {
      out[u.i] = value
    } else {
      // 失败的段落保留日文原文以免缺行，但要记账：
      // 大面积失败必须整体报错，否则会写出「看似成功、实则全是日文」的文件。
      failed++
      if (!firstErr) firstErr = err
      out[u.i] = u.text
    }
    done++
    onProgress?.(done, total)
  })

  if (total > 0 && failed / total >= 0.5) {
    throw new Error(
      `在线翻译失败 ${failed}/${total} 条，已中止（没有生成中文文件）。首个错误：${firstErr || '未知'}。` +
      `常见原因是当日额度用尽或网络不通；整部片子建议改用「离线（本机翻译）」。`,
    )
  }
  if (failed > 0) {
    logService.warn('Subtitle', `在线翻译有 ${failed}/${total} 条失败，这些行保留日文原文`)
  }

  return out
}

async function translateSegments(
  segs: SubSegment[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ segs: SubSegment[]; translated: boolean }> {
  const c = cfg() as any
  const backend = String(c?.TranslateBackend || 'none')
  if (backend === 'none' || !segs.length) return { segs, translated: false }
  if (backend === 'online') {
    const lines = segs.map(s => s.text.replace(/\n/g, ' '))
    try {
      const out = await translateOnline(lines, onProgress)
      return { segs: segs.map((s, i) => ({ ...s, text: out[i] ?? s.text })), translated: true }
    } catch (e: any) {
      logService.warn('Subtitle', `在线翻译失败，保留原文：${e?.message || e}`)
      return { segs, translated: false }
    }
  }
  if (backend === 'command' || backend === 'nllb') {
    const lines = segs.map(s => s.text.replace(/\n/g, ' '))
    let out: string[]
    try {
      out = await translateByCommand(lines, onProgress)
    } catch (e: any) {
      // 翻译失败不致命：保留日语原文，让字幕仍可用。
      // 但要把「命令本身没跑通」和「只是没装依赖」分开说，否则用户只能看到一句保留原文。
      const detail = String(e?.message || e)
      logService.warn('Subtitle', `翻译失败，保留原文：${detail}`)
      if (/argos|argostranslate|ModuleNotFoundError|No module named/i.test(detail)) {
        throw new Error(`翻译后端未就绪（argos 缺失）。请先执行：\n  pip install argostranslate\n  argospm install translate-ja_zh\n\n${detail}`)
      }
      if (/超时|timeout|ETIMEDOUT/i.test(detail)) {
        throw new Error(`翻译超时（${lines.length} 条）。离线翻译很慢，可先只跑 ASR 出日语字幕，或把翻译拆成小批次。\n${detail}`)
      }
      return { segs, translated: false }
    }
    return { segs: segs.map((s, i) => ({ ...s, text: out[i] ?? s.text })), translated: true }
  }
  return { segs, translated: false }
}

// ========== 主流程 ==========

export function defaultOutputPath(videoPath: string): string {
  const c = cfg() as any
  const suffix = String(c?.OutputSuffix || '.zh')
  const dir = path.dirname(videoPath)
  const base = path.basename(videoPath, path.extname(videoPath))
  return path.join(dir, `${base}${suffix}.srt`)
}

/**
 * 为一部影片生成中文字幕。
 * 注意：只写新文件（默认 xxx.zh.srt），绝不覆盖原视频或原字幕。
 */
export async function generateSubtitle(opts: GenerateOptions): Promise<GenerateResult> {
  const c = cfg() as any
  const videoPath = opts.videoPath
  const output = opts.outputPath || defaultOutputPath(videoPath)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jvsubgen-'))
  let source: GenerateResult['source'] = 'none'
  let segs: SubSegment[] = []

  const report = (p: number, msg: string) => {
    try { opts.onProgress?.(Math.max(0, Math.min(100, p)), msg) } catch { /* ignore */ }
  }
  /** 阶段日志：任务面板「日志」列靠它显示，ASR 子进程的行也走这里 */
  const note = (msg: string) => {
    try { opts.onLog?.(msg) } catch { /* ignore */ }
  }

  try {
    if (!fs.existsSync(videoPath)) throw new Error('影片文件不存在')
    report(5, '准备中…')
    note(`开始处理：${path.basename(videoPath)}`)

    // ① 外挂字幕
    if (c?.PreferExternal !== false) {
      report(10, '探测外挂字幕…')
      note('探测外挂字幕…')
      const ext = findExternalSubtitle(videoPath)
      if (ext && path.resolve(ext) !== path.resolve(output)) {
        segs = parseSrt(fs.readFileSync(ext, 'utf8'))
        if (segs.length) { source = 'external'; note(`命中外挂字幕：${path.basename(ext)}（${segs.length} 条）`) }
      }
    }

    // ② 内封字幕流
    if (!segs.length && c?.PreferEmbedded !== false) {
      report(20, '探测内封字幕流…')
      note('探测内封字幕流…')
      const streams = await detectEmbeddedSubtitles(videoPath)
      if (streams.length) {
        report(30, '抽取内封字幕…')
        note(`发现内封字幕流 ${streams.length} 条，抽取 #${streams[0].index}`)
        const tmpSrt = path.join(tmpDir, 'embedded.srt')
        await extractEmbeddedSubtitle(videoPath, streams[0].index, tmpSrt)
        if (fs.existsSync(tmpSrt)) {
          segs = parseSrt(fs.readFileSync(tmpSrt, 'utf8'))
          if (segs.length) { source = 'embedded'; note(`内封字幕抽取完成（${segs.length} 条）`) }
        }
      }
    }

    // ③ 抽音 + ASR
    if (!segs.length) {
      const wav = path.join(tmpDir, 'audio.wav')
      report(35, '提取音频…')
      note('提取音频…')
      const t0 = Date.now()
      await extractAudio(videoPath, wav, c?.AudioPreprocess !== false)
      const mb = (fs.existsSync(wav) ? fs.statSync(wav).size : 0) / 1048576
      note(`音频就绪 ${mb.toFixed(1)}MB，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s，开始语音识别…`)

      report(55, '语音识别中…')
      // 进度区间 55~74：尾下的 20 格留给翻译与写盘
      segs = await runWhisper(wav, path.join(tmpDir, 'asr'), (p) => {
        if (!p.line) return
        note(p.line)
        report(55 + Math.round(p.progress * 0.2), `语音识别中… ${p.line}`)
      })
      source = 'asr'
      note(`语音识别完成，共 ${segs.length} 段`)
    }

    if (!segs.length) throw new Error('未能获得任何字幕内容')

    const translateBackend = String(c?.TranslateBackend || 'none')
    if (translateBackend !== 'none') note(`开始翻译（后端 ${translateBackend}），共 ${segs.length} 条…`)
    report(80, translateBackend === 'none' ? '生成字幕…' : '翻译中…')
    const { segs: finalSegs, translated } = await translateSegments(segs, (done, total) => {
      // tr.py 每若干条往 stderr 吐一次 [jvedio-progress]，这里把 80→95 这段铺满
      report(80 + Math.round((done / Math.max(1, total)) * 15), `翻译中… ${done}/${total}`)
      note(`翻译进度 ${done}/${total}`)
    })
    if (translated) note('翻译完成')
    else note(translateBackend === 'none' ? '未配置翻译，保留原文' : '翻译未成功，保留日语原文')
    report(95, '写入字幕文件…')
    fs.writeFileSync(output, formatSrt(finalSegs), 'utf8')
    report(100, `已生成 ${finalSegs.length} 条字幕（${source}${translated ? ' · 已翻译' : ''}）`)

    return { ok: true, output, source, translated, segments: finalSegs.length }
  } catch (e: any) {
    note(`失败：${e?.message || e}`)
    return { ok: false, output, source, translated: false, segments: 0, error: String(e?.message || e) }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

// ========== 已有字幕文件 → 中文 ==========

export interface FileTranslateItem {
  file: string
  output: string
  ok: boolean
  segments: number
  error?: string
}

export interface TranslateFilesOptions {
  /** 文件级进度：第几个 / 共几个 */
  onFile?: (p: { done: number; total: number; file: string; message: string }) => void
  /** 翻译行级进度 */
  onLine?: (done: number, total: number) => void
  /** 实时日志 */
  onLog?: (message: string) => void
}

/**
 * 把已有的日文字幕文件整批转成中文。
 *
 * 走的还是 tr.py 那套离线翻译，只是输入从「ASR 分段」换成「字幕文件本身」，
 * 所以不依赖视频，对着 NMSL-033.zh.srt 这样的文件点一下就能得到中文版。
 * 多个文件合并成一个批次送翻译，省掉反复加载模型的开销。
 */
export async function translateSubtitleFiles(
  files: string[],
  opts: TranslateFilesOptions = {},
): Promise<{ items: FileTranslateItem[]; ok: boolean; translated: number; error?: string }> {
  const log = (m: string) => { try { opts.onLog?.(m) } catch { /* ignore */ } }
  const items: FileTranslateItem[] = []
  /** 已经占用的输出路径，防止不同文件的译文写进同一个文件互相覆盖 */
  const usedOut = new Set<string>()

  // 早校验：后端都没选就开跑，最后只会静默「成功 0 个」、文件一个没写，
  // 用户还以为翻译完成了。这里直接给出能照着做的提示。
  const c = cfg() as any
  const backend = String(c?.TranslateBackend || 'none')
  if (backend === 'none') {
    const e = '未选择翻译后端：请先在「设置 → 字幕生成 → 翻译」里选「离线（本机翻译）」或「在线（免费接口）」，否则没有可用的翻译引擎。'
    log(e)
    return { items, ok: false, translated: 0, error: e }
  }
  // command（argos 两跳）与 nllb（直连）共用同一个命令位，都要检查
  if ((backend === 'command' || backend === 'nllb') && !String(c?.TranslateCommand || '').trim()) {
    const e = backend === 'nllb'
      ? '直连翻译脚本未生成：请先在「设置 → 字幕生成 → 翻译（离线·直连）」点「生成直连脚本」。'
      : '离线翻译命令未配置：请先在「设置 → 字幕生成 → 翻译（离线）」点「生成翻译脚本并填入配置」，并按提示装好 argos。'
    log(e)
    return { items, ok: false, translated: 0, error: e }
  }

  // 1. 逐个解析（解析失败也要在原列表里占个位，让用户知道哪个文件有问题）
  const parsed: { file: string; ext: string; header: string; segs: SubSegment[]; out: string }[] = []
  for (const f of files) {
    const fail = (e: string) => { items.push({ file: f, output: '', ok: false, segments: 0, error: e }); opts.onFile?.({ done: items.length, total: files.length, file: f, message: e }) }
    if (!fs.existsSync(f)) { fail('文件不存在'); continue }
    const ext = path.extname(f).toLowerCase()
    if (['.srt', '.ass', '.ssa'].indexOf(ext) < 0) { fail(`不支持的扩展名 ${ext || '（无）'}，只支持 .srt / .ass / .ssa`); continue }
    try {
      const { header, segs } = parseSubtitle(ext, fs.readFileSync(f, 'utf8'))
      if (!segs.length) { fail('没有找到可翻译的字幕行（文件可能是空的或格式不认识）'); continue }
      // 输出路径在解析阶段就定死：写盘时再算一次会撞上 usedOut，
      // 同一个文件算出两个名字，前面报给用户的路径就是错的
      const out = uniqueSubtitleOutPath(f, usedOut)
      parsed.push({ file: f, ext, header, segs, out })
      items.push({ file: f, output: out, ok: true, segments: segs.length })
      opts.onFile?.({ done: items.length, total: files.length, file: f, message: `解析出 ${segs.length} 条` })
    } catch (e: any) {
      fail(String(e?.message || e))
    }
  }

  const total = items.length
  if (!parsed.length) return { items, ok: false, translated: 0 }

  try {
    // 2. 所有文件的所有文本行摊平，一次送翻译
    const refs: { fi: number; si: number; li: number }[] = []
    const lines: string[] = []
    parsed.forEach((p, fi) => p.segs.forEach((seg, si) => {
      seg.text.split(/\n/).forEach((ln, li) => {
        if (!ln.trim()) return
        lines.push(ln.trim())
        refs.push({ fi, si, li })
      })
    }))
    log(`共 ${lines.length} 行待译（来自 ${parsed.length} 个文件），开始翻译…`)
    const t0 = Date.now()
    const backend = String((cfg() as any)?.TranslateBackend || 'command')
    // 在线后端按后端自己的并发跑；离线后端仍走外部脚本
    const translated = backend === 'online'
      ? await translateOnline(lines, (d, t) => { try { opts.onLine?.(d, t) } catch { /* ignore */ } })
      : await translateByCommand(lines, (d, t) => { try { opts.onLine?.(d, t) } catch { /* ignore */ } })
    const secs = ((Date.now() - t0) / 1000).toFixed(1)
    log(`翻译完成，用时 ${secs}s，开始写盘中文字幕…`)

    // 3. 按行下标回填（读回来时是打平的，这里按 (文件, 段, 行) 还原）
    const map = new Map<string, string>()
    refs.forEach((r, i) => {
      const v = String(translated[i] ?? '').trim()
      map.set(`${r.fi}:${r.si}:${r.li}`, v || lines[i])
    })
    parsed.forEach((p, fi) => {
      p.segs.forEach((seg, si) => {
        seg.text = seg.text.split(/\n/).map((ln, li) => (ln.trim() ? (map.get(`${fi}:${si}:${li}`) ?? ln) : ln)).join('\n')
      })
      // 用解析阶段定好的路径：这里再算一次会拿到 .2 之后的第二个名字
      const out = p.out
      fs.writeFileSync(out, p.ext === '.ass' || p.ext === '.ssa'
        ? formatAss(p.header, p.segs)
        : formatSrt(p.segs), 'utf8')
    })
    log(`全部完成：${parsed.length} 个文件，共 ${lines.length} 行`)
  } catch (e: any) {
    const msg = String(e?.message || e)
    log(`失败：${msg}`)
    return { items, ok: false, translated: 0, error: msg }
  }

  return { items, ok: true, translated: items.filter(i => i.ok).length }
}

/** 环境自检：ffmpeg / whisper / 模型是否就绪（供设置页展示） */
export async function checkEnv(): Promise<{
  ffmpeg: string; ffprobe: string; asrExe: string; model: string;
  ready: boolean; messages: string[];
}> {
  const messages: string[] = []
  const ffmpeg = ffmpegService.getFFmpegPath()
  const ffprobe = ffmpegService.getFFprobePath()
  const asrExe = resolveAsrExe()
  const model = resolveAsrModel()
  if (!ffmpeg) messages.push('未找到 ffmpeg')
  if (!asrExe) {
    const loose = scanLooseEngine()
    messages.push(loose.zip
      ? `未找到 whisper-cli，但检测到下载包 ${loose.zip}（去设置页点「一键安装」）`
      : '未找到 whisper-cli（设置里指定，或放 resources/asr/whisper-cli.exe）')
  }
  if (!model) messages.push(`未找到 ggml 模型（放到 ${modelDir()}）`)
  return {
    ffmpeg, ffprobe, asrExe, model,
    ready: !!ffmpeg && !!asrExe && !!model,
    messages,
  }
}
