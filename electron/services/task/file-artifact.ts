/* ============================================================
   任务产出物协议（file-artifact）
   ------------------------------------------------------------
   压缩 / 截断 / 下载这几类任务都要解决同一组问题，以前各写了一份：
     - 临时文件放在哪（必须和最终落点同目录，最后一步才是原子改名而不是跨盘复制数 GB）
     - 源目录写不进去时退到哪（Defender「受控文件夹访问」会拦 ffmpeg.exe）
     - ffmpeg 已经跑完、只是卡在最后改名时，下次「继续」怎么跳过重跑（.ready.json 标记）
     - 怎么把产物搬到位（同盘 rename / 跨盘流式拷贝，不能留半截文件）

   这里把它们收成一份协议，三个 manager 只保留各自的业务字段。
   顺带修掉一个耦合：以前 trim-manager / download-manager 都从 compress-manager
   import 这些工具（截断/下载任务依赖压缩任务，没道理），现在统一从本文件取。
   ============================================================ */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** 「该临时文件已是完整成品」标记的后缀（与临时文件同目录、同名 + 该后缀） */
export const READY_SUFFIX = '.ready.json'

/** 跨盘拷贝时写 .jvpart，避免目标位置出现半截文件 */
const PART_SUFFIX = '.jvpart'

/* ---------------- 临时文件命名 ---------------- */

/**
 * 临时输出文件路径。必须与**最终输出**同目录，
 * 这样最后一步只是原子改名，而不是跨盘复制数 GB。
 */
export function tempOutputFor(input: string, opts: { suffix?: string; outputDir?: string } = {}): string {
  const ext = path.extname(input)
  const base = path.basename(input, ext)
  const dir = opts.outputDir && opts.outputDir.trim() ? opts.outputDir.trim() : path.dirname(input)
  return path.join(dir, `${base}.${opts.suffix || 'jvtmp'}${ext || '.mp4'}`)
}

/**
 * 回退输出目录：源目录写不进去（Defender「受控文件夹访问」等）时使用。
 * 优先用指定的输出目录（通常与最终目标同盘），否则退到系统临时目录
 * ——注意后者跨盘时，最后就位会退化成一次完整的复制。
 */
export function fallbackTempFor(input: string, opts: {
  suffix?: string
  outputDir?: string
  /** 系统临时目录下的子目录名，如 'jvedio-compress' */
  tmpSubDir: string
}): string {
  const ext = path.extname(input) || '.mp4'
  const base = path.basename(input, ext)
  const tmpDir = path.join(os.tmpdir(), opts.tmpSubDir)
  const candidates = [
    opts.outputDir && opts.outputDir.trim() ? opts.outputDir.trim() : '',
    tmpDir,
  ].filter(Boolean)
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.accessSync(dir, fs.constants.W_OK)
      return path.join(dir, `${base}.${opts.suffix || 'jvtmp'}${ext}`)
    } catch { /* 换下一个候选 */ }
  }
  return path.join(tmpDir, `${base}.${opts.suffix || 'jvtmp'}${ext}`)
}

/** 准备临时输出文件：清掉残留（残留被占用时换个名字，避免 ffmpeg 直接失败） */
export function prepareTempFile(target: string): string {
  try {
    if (fs.existsSync(target)) fs.unlinkSync(target)
  } catch {
    const ext = path.extname(target)
    target = target.slice(0, target.length - ext.length) + `.${Date.now()}` + ext
  }
  return target
}

/* ---------------- 完成标记（断点续作） ---------------- */

export interface ReadyMarker {
  input: string
  /** 写标记时临时文件的实际体积；复用前会与现值比对 */
  size: number
  inputSize: number
  outputSize: number
  durationSec: number
  at: number
  /** 任务自带的一致性字段（如 startSec+mode、presetId） */
  extra: Record<string, unknown>
}

export interface WriteReadyMarkerInput {
  input: string
  inputSize?: number
  outputSize?: number
  durationSec?: number
  extra?: Record<string, unknown>
}

/** 标记「该临时文件已是完整成品」，使失败后「继续」能跳过 ffmpeg 直接落盘 */
export function writeReadyMarker(tmp: string, meta: WriteReadyMarkerInput): void {
  try {
    fs.writeFileSync(
      `${tmp}${READY_SUFFIX}`,
      JSON.stringify({
        input: meta.input,
        size: fs.statSync(tmp).size,
        inputSize: Number(meta.inputSize) || 0,
        outputSize: Number(meta.outputSize) || 0,
        durationSec: Number(meta.durationSec) || 0,
        extra: meta.extra || {},
        at: Date.now(),
      })
    )
  } catch { /* 标记写不了不影响主流程，只是失去断点续作能力 */ }
}

/**
 * 读取标记并校验：临时文件与标记都要在、体积要吻合，
 * 业务字段由 match 判定（避免把上一次其它参数的半成品当成成品直接落盘）。
 */
export function readReadyMarker(
  tmp: string,
  match?: (m: ReadyMarker) => boolean
): ReadyMarker | null {
  try {
    if (!tmp || !fs.existsSync(tmp)) return null
    const markerPath = `${tmp}${READY_SUFFIX}`
    if (!fs.existsSync(markerPath)) return null
    const m = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    if (!m) return null
    const size = fs.statSync(tmp).size
    if (!size || size !== Number(m.size)) return null
    const full: ReadyMarker = {
      input: String(m.input || ''),
      size,
      inputSize: Number(m.inputSize) || 0,
      outputSize: Number(m.outputSize) || 0,
      durationSec: Number(m.durationSec) || 0,
      at: Number(m.at) || 0,
      extra: m.extra || {},
    }
    if (match && !match(full)) return null
    return full
  } catch {
    return null
  }
}

/** 落盘就位后清掉标记（成品已就位，不再需要续作） */
export function clearReadyMarker(tmp: string): void {
  try {
    const p = `${tmp}${READY_SUFFIX}`
    if (fs.existsSync(p)) fs.unlinkSync(p)
  } catch { /* ignore */ }
}

/* ---------------- 落盘 ---------------- */

export function safeSize(p: string): number {
  try { return fs.statSync(p).size } catch { return 0 }
}

/** 目标是否被其它进程占用（播放器占着源文件时 rename 会 EPERM/EBUSY） */
export function isBusyError(e: any): boolean {
  const c = String(e?.code || '')
  return c === 'EPERM' || c === 'EBUSY' || c === 'EACCES'
}

/**
 * 判断 ffmpeg 报错是否属于「输出文件写不进去」。
 * Windows 上最常见的是 Defender「受控文件夹访问」拦住了 ffmpeg.exe，
 * 此时 Node 自己仍然有写权限 → 可以退到系统临时目录出片，再由 Node 搬回去。
 */
export function isOutputWriteError(msg: string): boolean {
  return /permission denied|access is denied|read-only|read only|error opening output|error opening output files|invalid argument|no space left|not enough space/i.test(String(msg || ''))
}

/**
 * 把 src 放到 dst：同盘用 rename（原子），跨盘用「先复制到 .jvpart 再改名」。
 * 不直接用 copyFileSync 覆盖目标，避免中途失败留下半截文件。
 */
export function placeFile(src: string, dst: string): void {
  try {
    fs.renameSync(src, dst)
    return
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e
  }
  const part = `${dst}${PART_SUFFIX}`
  try { if (fs.existsSync(part)) fs.unlinkSync(part) } catch { /* ignore */ }
  fs.copyFileSync(src, part)
  fs.renameSync(part, dst)
  try { fs.unlinkSync(src) } catch { /* ignore */ }
}

/**
 * placeFile 的异步版本：同盘仍是瞬间 rename；跨盘时改为**分块流式拷贝 + 进度回调**，
 * 绝不调用会阻塞主进程的 copyFileSync —— 否则数 GB 文件搬移时整个 Electron 主进程被卡死
 * （界面假死、进度条停在 98%）。
 *
 * @param onProgress 跨盘拷贝进度回调，frac ∈ [0,1]
 * @param shouldStop 返回 true 时中断拷贝（取消场景），抛 CANCELED
 * @param throttleMs 进度回调最小间隔
 */
export async function placeFileAsync(
  src: string, dst: string,
  onProgress?: (frac: number) => void,
  shouldStop?: () => boolean,
  throttleMs = 200,
): Promise<void> {
  // 同盘：原子改名，瞬间完成
  try {
    fs.renameSync(src, dst)
    return
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e
  }
  // 跨盘：异步流式拷贝，拷贝期间主线程可继续响应（进度 / 取消）
  const part = `${dst}${PART_SUFFIX}`
  try { if (fs.existsSync(part)) fs.unlinkSync(part) } catch { /* ignore */ }
  const total = safeSize(src)
  let copied = 0
  let lastReport = 0
  let stopped = false
  await new Promise<void>((resolve, reject) => {
    const rs = fs.createReadStream(src)
    const ws = fs.createWriteStream(part)
    let errored: Error | null = null
    const fail = (err: Error) => {
      if (errored) return
      errored = err
      try { rs.destroy() } catch { /* ignore */ }
      try { ws.destroy() } catch { /* ignore */ }
      reject(err)
    }
    rs.on('error', fail)
    ws.on('error', fail)
    rs.on('data', (chunk: string | Buffer) => {
      copied += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
      // 取消：立即中断，留 .jvpart 由调用方清理
      if (shouldStop && shouldStop()) {
        stopped = true
        try { rs.destroy() } catch { /* ignore */ }
        try { ws.destroy() } catch { /* ignore */ }
        reject(new Error('CANCELED'))
        return
      }
      const now = Date.now()
      if (onProgress && total > 0 && now - lastReport >= throttleMs) {
        lastReport = now
        onProgress(Math.min(1, copied / total))
      }
    })
    rs.pipe(ws)
    ws.on('finish', () => {
      if (errored || stopped) return
      if (onProgress) onProgress(1)
      resolve()
    })
  })
  // 拷贝完成 → 改名就位 → 删除源；任一环失败都尽力回滚 .jvpart
  try {
    fs.renameSync(part, dst)
  } catch (e: any) {
    try { if (fs.existsSync(part)) fs.unlinkSync(part) } catch { /* ignore */ }
    throw e
  }
  try { if (fs.existsSync(src)) fs.unlinkSync(src) } catch { /* ignore */ }
}
