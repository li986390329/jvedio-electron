// subtitle-format.ts：SRT / ASS 的解析与生成 + 中文字幕输出路径
//
// 全是「文本进 → 文本出」，不 spawn 进程、不联网 —— 因此可以脱离环境单独验证
// （本轮拆分就是拿这一点做改前 / 改后对拍：喂同样的文本，出来的时间戳逐字节相同）。
//
// 为什么分出来：原文件 1046 行里，光字幕格式就占了 210 多行，
// 与「探测来源 → 抽音 → 转写 → 翻译」的流水线混在一起时，
// 想改一个时间戳的解析要在 1000 行的文件里翻 —— 而这段恰恰最该能单独验证。

import * as fs from 'fs'
import * as path from 'path'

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
