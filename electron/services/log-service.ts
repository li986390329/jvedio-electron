// LogService：electron-log 封装，按日文件（对应 PathManager.LogPath）
// 来源：Core/Logs/Logger.cs
import path from 'path'
import fs from 'fs'
import log from 'electron-log'
import { app } from 'electron'

export interface LogEntry {
  time: string
  level: 'debug' | 'info' | 'warn' | 'error' | 'fatal'
  module: string
  message: string
  stack?: string
}

export class LogService {
  private static initialized = false
  private static instance: LogService | null = null
  private static stdoutHooked = false

  private constructor() {
    this.ensureInitialized()
  }

  static getInstance(): LogService {
    if (!LogService.instance) LogService.instance = new LogService()
    return LogService.instance
  }

  private ensureInitialized(): void {
    if (LogService.initialized) return
    try {
      const logDir = this.getLogDir()
      if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true })
      // 日志路径：{userData}/data/log/{yyyy-MM-dd}.log（与 PathManager.LogPath 对齐）
      log.transports.file.resolvePathFn = (): string => {
        const d = new Date()
        const pad = (n: number) => String(n).padStart(2, '0')
        const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
        return path.join(logDir, `${date}.log`)
      }
      // 关键修复：开发模式下 console 级别为 debug，生产也为 info（避免吞掉 info 日志）
      const fileLevel = this.isDebugBuild() ? 'debug' : 'info'
      const consoleLevel = this.isDebugBuild() ? 'debug' : 'info'
      log.transports.file.level = fileLevel
      log.transports.console.level = consoleLevel
      try { (log.transports.console as any).eol = '\n' } catch {}
      try {
        (log.transports.console as any).format =
          '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}'
      } catch {}
      log.transports.file.maxSize = 10 * 1024 * 1024 // 10MB 单文件

      // 兜底管道：捕获 log 事件，同步写 process.stdout/stderr，确保终端一定能看到
      this.hookStdoutFallback()

      LogService.initialized = true
    } catch (e) {
      console.error('LogService init failed:', e)
    }
  }

  /**
   * 在 electron-log 的 hook 或原始方法上挂一层，确保每次 log 都同步写 stdout/stderr
   * 避免某些 electron-log 版本或 transports 配置下，console 被吞
   */
  private hookStdoutFallback(): void {
    if (LogService.stdoutHooked) return
    LogService.stdoutHooked = true
    try {
      const L: any = log
      // 方案一：通过 hooks 数组（electron-log 5.x 风格）
      if (Array.isArray(L.hooks)) {
        L.hooks.push((message: any) => {
          try {
            const line = this.formatForStdout(message)
            const stream = message?.level === 'error' ? process.stderr : process.stdout
            stream.write(line + '\n')
          } catch {}
          return message
        })
      }
      // 方案二：直接包装原 info/warn/error 方法，确保不丢
      const wrap = (lvl: 'debug' | 'info' | 'warn' | 'error', orig: any) => {
        return function(this: any, ...args: any[]) {
          try {
            const line = `[${new Date().toISOString().slice(0,19)}] [${lvl.toUpperCase()}] ${
              args.map(x => typeof x === 'object' ? JSON.stringify(x) : String(x)).join(' ')
            }`
            const stream = lvl === 'error' ? process.stderr : process.stdout
            stream.write(line + '\n')
          } catch {}
          return orig.apply(this, args)
        }
      }
      if (typeof (L as any).info === 'function') (L as any).info  = wrap('info',  (L as any).info)
      if (typeof (L as any).warn === 'function') (L as any).warn  = wrap('warn',  (L as any).warn)
      if (typeof (L as any).error=== 'function') (L as any).error = wrap('error', (L as any).error)
      if (typeof (L as any).debug=== 'function') (L as any).debug = wrap('debug', (L as any).debug)
    } catch {}
  }

  private formatForStdout(message: any): string {
    try {
      const ts = new Date().toISOString().replace('T', ' ').slice(0, 19)
      const lvl = (message?.level || 'LOG').toUpperCase()
      const data = Array.isArray(message?.data) ? message.data : []
      const text = data.map((x: any) =>
        typeof x === 'object' ? JSON.stringify(x) : String(x)
      ).join(' ')
      return `[${ts}] [${lvl}] ${text}`
    } catch {
      return String(message)
    }
  }

  private isDebugBuild(): boolean {
    try {
      return !app.isPackaged || process.env.DEBUG === 'true'
    } catch { return true }
  }

  private getLogDir(): string {
    try {
      return path.join(app.getPath('userData'), 'data', 'log')
    } catch {
      return path.join(process.cwd(), 'logs')
    }
  }

  getLogFilePath(): string {
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    return path.join(this.getLogDir(), `${date}.log`)
  }

  private write(level: LogEntry['level'], module: string, message: string, e?: Error): void {
    this.ensureInitialized()
    const entry: LogEntry = {
      time: new Date().toISOString(),
      level, module, message,
      stack: e?.stack
    }
    const line = `[${entry.time}] [${level.toUpperCase()}] [${module}] ${message}${e ? '\n' + e.stack : ''}`
    try {
      switch (level) {
        case 'debug': log.debug(line); break
        case 'info':  log.info(line);  break
        case 'warn':  log.warn(line);  break
        case 'error': log.error(line); break
        case 'fatal': log.error(line); break
      }
    } catch {
      // fallback 到 console
      console.log(line)
    }
  }

  debug(module: string, message: string): void {
    if (!this.isDebugBuild()) return
    this.write('debug', module, message)
  }
  info(module: string, message: string): void {
    this.write('info', module, message)
  }
  warn(module: string, message: string): void {
    this.write('warn', module, message)
  }
  error(module: string, message: string, e?: Error): void {
    this.write('error', module, message, e)
  }
  fatal(module: string, message: string, e?: Error): void {
    this.write('fatal', module, message, e)
  }

  readLogs(limit = 100, _level?: string): LogEntry[] {
    const entries: LogEntry[] = []
    try {
      const file = this.getLogFilePath()
      if (!fs.existsSync(file)) return []
      const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/).filter(Boolean)
      const reg = /^\[([^\]]+)\]\s*\[([^\]]+)\]\s*\[([^\]]+)\]\s*(.*)$/
      for (const l of lines.slice(-limit)) {
        const m = l.match(reg)
        if (!m) continue
        const [, time, level, module, message] = m
        entries.push({
          time, level: (level.toLowerCase() as any), module, message
        })
      }
    } catch {}
    return entries
  }

  clearLogs(): void {
    try {
      const dir = this.getLogDir()
      if (!fs.existsSync(dir)) return
      const files = fs.readdirSync(dir).filter(f => /\.log$/i.test(f))
      for (const f of files) {
        try { fs.unlinkSync(path.join(dir, f)) } catch {}
      }
    } catch {}
  }
}

export const logService = LogService.getInstance()
