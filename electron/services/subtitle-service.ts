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

// 格式 / 配置 / 翻译已搬到 ./subtitle/ 下三个兄弟模块，
// 本文件只留流水线：探测来源 → 抽音 → whisper 转写 → 翻译 → 落盘。
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { ffmpegService } from './ffmpeg-service'
import { runFile, spawnStream } from '../utils/process-runner'
import { logService } from './log-service'
import { scanLooseEngine } from './subtitle/engine-gpu'
import { cfg, modelDir, resolveAsrExe, resolveAsrModel } from './subtitle/subtitle-config'
import {
  formatAss, formatSrt, parseSrt, parseSubtitle, subtitleOutPath, uniqueSubtitleOutPath,
  type AssSubtitle, type GenerateOptions, type GenerateResult, type SubSegment,
} from './subtitle/subtitle-format'
import {
  translateByCommand, translateOnline, translateSegments,
} from './subtitle/subtitle-translate'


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
    const { stdout } = await runFile(ffprobe, args, { timeoutMs: 30000 })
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
// 一律走 utils/process-runner：maxBuffer / windowsHide / 错误消息格式在那边统一，
// 这里不再各写一份 execFile。

/** 抽音：16k 单声道 PCM（whisper.cpp 要求）；可选预处理提升识别率 */
export async function extractAudio(videoPath: string, outWav: string, preprocess: boolean): Promise<void> {
  const ffmpeg = ffmpegService.getFFmpegPath()
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoPath, '-vn']
  if (preprocess) {
    // 响度归一 + 轻量降噪 + 去低频轰鸣/高频噪声：该类影片常见低语与背景音，性价比很高
    args.push('-af', 'loudnorm,afftdn=nf=-25,highpass=f=80,lowpass=f=8000')
  }
  args.push('-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', outWav)
  await runFile(ffmpeg, args, { timeoutMs: 0 })
}

/** 抽取内封字幕流为 srt */
export async function extractEmbeddedSubtitle(videoPath: string, streamIndex: number, outSrt: string): Promise<void> {
  const ffmpeg = ffmpegService.getFFmpegPath()
  await runFile(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', videoPath, '-map', `0:${streamIndex}`, outSrt,
  ], { timeoutMs: 0 })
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

  // stdout + stderr 合成一个行流（whisper 的进度与时间戳混在两边），
  // 行缓冲、退出码判定、错误详情都交给 process-runner。
  await spawnStream({ cmd: exe, args, label: 'whisper-cli', onLine })

  const srtPath = outPrefix + '.srt'
  if (!fs.existsSync(srtPath)) throw new Error('whisper 未产出 SRT 文件')
  return parseSrt(fs.readFileSync(srtPath, 'utf8'))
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