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
      log.transports.file.level = this.isDebugBuild() ? 'debug' : 'info'
      log.transports.console.level = this.isDebugBuild() ? 'debug' : 'warn'
      log.transports.file.maxSize = 10 * 1024 * 1024 // 10MB 单文件
      LogService.initialized = true
    } catch (e) {
      console.error('LogService init failed:', e)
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
