/* ============================================================
   进程执行唯一真源（process-runner）
   ------------------------------------------------------------
   以前 ffmpeg-service / subtitle-service / subtitle-engine 各自写了一份
   execFile 包装 + spawn 流式 + 同步探测，参数各不相同（maxBuffer 有 10MB、
   32MB、4MB 三份，windowsHide 有的给有的没给），错误消息格式也不统一。

   这里提供四类能力，凡是「跑一次外部命令」都应该走它：
     - runFile     异步一次性执行，收集全部输出
     - runFileSync 同步执行（探测用），永不抛
     - canRun      能否执行（版本哨兵 + 超时）
     - spawnStream 流式执行（进度/取消/看门狗）
     - runShell    shell 字符串（cmd /d /s /c）

   不适用（不要硬套）：长期驻留或 detached 的子进程 —— mpv-service 的播放器、
   video-service 的外部播放器启动。它们要持有句柄/脱离父进程，见各自文件的注释。
   ============================================================ */
import * as childProcess from 'child_process'
import * as path from 'path'

/** ffprobe 的 -show_streams 与 ffmpeg -encoders 都很长，默认给足 */
const DEFAULT_MAX_BUFFER = 32 * 1024 * 1024
/** 取消标志轮询间隔：ffmpeg 不响应 stdin，只能靠 kill */
const STOP_POLL_MS = 400
/** 错误消息里附带的 stderr 尾部长度（字符） */
const DEFAULT_TAIL_CHARS = 8000

export interface ExecResult {
  stdout: string
  stderr: string
}

export interface SyncResult {
  stdout: string
  stderr: string
  /** null = 被 timeout 或未启动 */
  status: number | null
  error?: Error
}

/** 统一的取消错误：上层一律用 `e?.name !== 'TaskCanceledError'` 区分 */
export function canceledError(message = 'CANCELED'): Error {
  const err = new Error(message)
  err.name = 'TaskCanceledError'
  return err
}

/**
 * 异步执行一次文件命令，收集全部 stdout / stderr。
 * stdout 可能很大时用 opts.maxBuffer 放宽；失败时 reject，并把 stderr 挂在 err 上。
 */
export function runFile(
  cmd: string,
  args: string[],
  opts: { timeoutMs?: number; maxBuffer?: number; cwd?: string } = {}
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    try {
      childProcess.execFile(
        cmd,
        args,
        {
          timeout: opts.timeoutMs || 0,
          windowsHide: true,
          maxBuffer: opts.maxBuffer || DEFAULT_MAX_BUFFER,
          ...(opts.cwd ? { cwd: opts.cwd } : {}),
        },
        (err, stdout, stderr) => {
          const out = String(stdout || '')
          const errout = String(stderr || '')
          if (err) reject(Object.assign(err as Error, { stderr: errout, stdout: out }))
          else resolve({ stdout: out, stderr: errout })
        }
      )
    } catch (e) {
      reject(e as Error)
    }
  })
}

/**
 * 同步执行一次文件命令（用于探测）。
 * 一律不抛：判定成功与否请看 status / error。
 */
export function runFileSync(
  cmd: string,
  args: string[],
  opts: { timeoutMs?: number; maxBuffer?: number; cwd?: string } = {}
): SyncResult {
  try {
    const r = childProcess.spawnSync(cmd, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: opts.timeoutMs || 0,
      maxBuffer: opts.maxBuffer || DEFAULT_MAX_BUFFER,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
    })
    return {
      stdout: String(r.stdout || ''),
      stderr: String(r.stderr || ''),
      status: typeof r.status === 'number' ? r.status : null,
      error: r.error as Error | undefined,
    }
  } catch (e) {
    return { stdout: '', stderr: '', status: null, error: e as Error }
  }
}

/**
 * 探测某个可执行文件能否跑起来（`cmd -version` 这类哨兵由调用方拼进 args）。
 * error、非零退出、超时都算不可用。
 */
export function canRun(cmd: string, args: string[], timeoutMs = 8000): Promise<boolean> {
  return new Promise((resolve) => {
    if (!cmd) return resolve(false)
    let settled = false
    const done = (v: boolean): void => { if (!settled) { settled = true; resolve(v) } }
    try {
      const p = childProcess.spawn(cmd, args, { windowsHide: true, stdio: 'ignore' })
      const timer = setTimeout(() => { try { p.kill() } catch { /* ignore */ } done(false) }, timeoutMs)
      p.on('error', () => { clearTimeout(timer); done(false) })
      p.on('close', (code) => { clearTimeout(timer); done(code === 0) })
    } catch { done(false) }
  })
}

export interface SpawnStreamOptions {
  cmd: string
  args: string[]
  /** 错误消息里用的名字，如 'ffmpeg' / 'whisper-cli'；缺省取文件名 */
  label?: string
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** 返回 true → kill 子进程并抛 TaskCanceledError（内部 400ms 轮询） */
  shouldStop?: () => boolean
  /** 总执行看门狗（毫秒）；0 = 不限 */
  timeoutMs?: number
  /** 原始输出回调。ffmpeg -progress 是跨行的 key=value 块，必须整块给 */
  onStdout?: (text: string) => void
  onStderr?: (text: string) => void
  /** 逐行回调（stdout + stderr 合并成一个行流），适合日志型输出 */
  onLine?: (line: string) => void
  /** 保留多少字符的 stderr 尾部用于错误消息；0 = 不保留 */
  tailChars?: number
}

/**
 * 流式执行子进程：串起取消轮询、看门狗、行缓冲、stderr 尾剪。
 * 成功 resolve，失败 reject（取消 → TaskCanceledError）。
 */
export function spawnStream(o: SpawnStreamOptions): Promise<void> {
  const label = o.label || path.basename(o.cmd) || o.cmd
  const tailChars = o.tailChars ?? DEFAULT_TAIL_CHARS
  return new Promise<void>((resolve, reject) => {
    let done = false
    let killed = false
    let stderrTail = ''
    let lineBuf = ''
    let watchdog: NodeJS.Timeout | null = null
    let stopTimer: NodeJS.Timeout | null = null

    const finish = (err?: Error): void => {
      if (done) return
      done = true
      if (watchdog) clearTimeout(watchdog)
      if (stopTimer) clearInterval(stopTimer)
      err ? reject(err) : resolve()
    }
    const kill = (): void => { killed = true; try { proc.kill('SIGKILL') } catch { /* ignore */ } }

    let proc: childProcess.ChildProcess
    try {
      proc = childProcess.spawn(o.cmd, o.args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(o.cwd ? { cwd: o.cwd } : {}),
        ...(o.env ? { env: o.env } : {}),
      })
    } catch (e: any) {
      finish(new Error(`无法启动 ${label}(${o.cmd})：${e?.message || e}`))
      return
    }

    if (o.timeoutMs && o.timeoutMs > 0) {
      watchdog = setTimeout(() => {
        kill()
        finish(new Error(`${label} 执行超时（约 ${Math.round((o.timeoutMs as number) / 1000)}s），已强制终止`))
      }, o.timeoutMs)
    }
    if (o.shouldStop) {
      stopTimer = setInterval(() => { if (o.shouldStop?.()) kill() }, STOP_POLL_MS)
    }

    const pushLines = (text: string): void => {
      if (!o.onLine) return
      lineBuf += text
      const parts = lineBuf.split(/\r?\n/)
      lineBuf = parts.pop() ?? ''
      for (const p of parts) o.onLine(p)
    }

    proc.stdout?.setEncoding('utf8')
    proc.stderr?.setEncoding('utf8')
    proc.stdout?.on('data', (d: string) => {
      const text = String(d)
      try { o.onStdout?.(text) } catch { /* 解析失败不能拖垮进程读取 */ }
      pushLines(text)
    })
    proc.stderr?.on('data', (d: string) => {
      const text = String(d)
      if (tailChars > 0) {
        stderrTail += text
        if (stderrTail.length > tailChars) stderrTail = stderrTail.slice(-tailChars)
      }
      try { o.onStderr?.(text) } catch { /* ignore */ }
      pushLines(text)
    })
    proc.on('error', (e) => finish(new Error(`无法启动 ${label}(${o.cmd})：${e.message}`)))
    proc.on('close', (code) => {
      // 收尾：没换行结尾的最后一行也要送出去（缓冲区可能还压着半行）
      if (o.onLine && lineBuf.trim()) o.onLine(lineBuf)
      if (killed) { finish(canceledError()); return }
      if (code === 0) { finish(); return }
      const tail = stderrTail.split('\n').filter(Boolean).slice(-4).join(' | ')
      finish(new Error(`${label} 退出码 ${code}${tail ? '：' + tail : ''}`))
    })
  })
}

/**
 * 执行一整条 shell 字符串（用于用户配置的命令模板）。
 *
 * 必须用 exec 而不是 spawn('cmd', ...)：cmd 在 `/c` 后若是双引号开头会剥掉
 * 第一对引号，`"C:\...\python.exe" "tr.py" ...` 会被解析错（实测 spawn 两种
 * 写法都失败）。exec 内部走 `cmd /d /s /c "<整串>"` 才是安全的。
 * 代价：拿不到流式输出，只能等结束后解析。
 */
export function runShell(
  cmd: string,
  opts: { timeoutMs?: number; maxBuffer?: number; cwd?: string } = {}
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    childProcess.exec(
      cmd,
      {
        windowsHide: true,
        timeout: opts.timeoutMs || 0,
        maxBuffer: opts.maxBuffer || 64 * 1024 * 1024,
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
      },
      (err, stdout, stderr) => {
        const out = String(stdout || '')
        const errout = String(stderr || '')
        if (err) reject(Object.assign(err as Error, { stderr: errout, stdout: out }))
        else resolve({ stdout: out, stderr: errout })
      }
    )
  })
}
