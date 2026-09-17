// 自动扫描调度器 AutoScanScheduler
// 按配置（每天固定时间 / 每隔 N 小时）把「勾选了自动扫描的目录」丢给 ScanManager 后台执行。
// 设计要点：
//  1. 只用一个 30s 轮询定时器做「到点判断」，真正的扫描由 ScanManager 异步跑，
//     调度器本身不做任何同步 IO，不会阻塞主进程；
//  2. 扫描期间（scanManager.isRunning()）跳过，多个库串行执行，避免并发写库；
//  3. 上次运行时间落盘到 userData/auto-scan-state.json，重启后不会重复触发；
//  4. 状态变化通过 'scan:auto' 事件推给渲染进程，设置页可实时看到「下次运行时间」。
import * as fs from 'fs'
import * as path from 'path'
import type { BrowserWindow } from 'electron'
import { app } from 'electron'
import { configService } from './config-service'
import { scanService } from './scan-service'
import { scanManager } from './task/scan-manager'
import type { ScanProgress } from './task/scan-manager'
import { logService } from './log-service'

export type AutoScanMode = 'daily' | 'interval'

export interface AutoScanStatus {
  enabled: boolean
  mode: AutoScanMode
  /** daily 模式触发时间 HH:mm */
  time: string
  /** interval 模式间隔小时 */
  intervalHours: number
  /** 扫描入库后是否顺带同步未刮削影片 */
  autoSync: boolean
  /** 上次运行时间（ISO） */
  lastRunAt: string
  /** 上次运行摘要 */
  lastResult: string
  lastError: string
  /** 下次运行时间（ISO），未启用为空 */
  nextRunAt: string
  running: boolean
  /** 当前勾选了自动扫描的目录数 */
  folderCount: number
}

interface AutoScanConfig {
  AutoScanEnabled: boolean
  AutoScanMode: AutoScanMode
  AutoScanTime: string
  AutoScanIntervalHours: number
  AutoScanAutoSync: boolean
}

interface PersistedState {
  lastRunAt?: string
  lastResult?: string
  lastError?: string
}

const TICK_MS = 30_000

function pad2(n: number): string { return String(n).padStart(2, '0') }

/** 'HH:mm' → 当天该时刻的 Date；解析失败返回 null */
function parseClock(base: Date, hhmm: string): Date | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim())
  if (!m) return null
  const h = Math.min(23, Math.max(0, parseInt(m[1], 10)))
  const mi = Math.min(59, Math.max(0, parseInt(m[2], 10)))
  const d = new Date(base)
  d.setHours(h, mi, 0, 0)
  return d
}

/**
 * 纯函数：计算下次自动扫描时间（便于隔离测试）
 * - daily：取当天的 time 时刻；① 今天已跑过 → 明天；② 尚未到点 → 今天该时刻；
 *   ③ 已过点且今天没跑过（比如那时电脑是关的）→ 立即补跑一次。
 * - interval：上次运行 + N 小时；从未跑过 → 等到当天的 time 时刻（与 daily 一致），
 *   避免刚启用就被立刻触发一次全量扫描。
 * 未启用返回 null。
 */
export function computeNextRunAt(
  cfg: { enabled: boolean; mode: AutoScanMode; time: string; intervalHours: number },
  lastRunAt: string,
  now: Date = new Date(),
): Date | null {
  if (!cfg.enabled) return null
  const todaySlot = parseClock(now, cfg.time)
  if (!todaySlot) return null
  const tomorrowSlot = new Date(todaySlot.getTime() + 86_400_000)
  const last = lastRunAt ? new Date(lastRunAt).getTime() : NaN

  // 间隔模式：只认「上次运行 + N 小时」，与当天的固定时刻无关
  if (cfg.mode === 'interval') {
    if (Number.isNaN(last)) return todaySlot.getTime() > now.getTime() ? todaySlot : tomorrowSlot
    return new Date(last + Math.max(1, cfg.intervalHours) * 3600_000)
  }

  // 每天固定时间：今天的时间点已经跑过 → 明天
  if (!Number.isNaN(last) && last >= todaySlot.getTime()) return tomorrowSlot
  // 未到点 → 今天该时刻；已过点（且今天没跑过）→ 立即补跑
  return todaySlot.getTime() > now.getTime() ? todaySlot : now
}

class AutoScanScheduler {
  private timer: ReturnType<typeof setInterval> | null = null
  private getWindow: (() => BrowserWindow | null) | null = null
  private running = false
  private lastRunAt = ''
  private lastResult = ''
  private lastError = ''
  private started = false

  /** 读取配置（合并默认值，兼容老配置缺键） */
  private readConfig(): AutoScanConfig {
    const raw = configService.get('ScanConfig') as AutoScanConfig | undefined
    return {
      AutoScanEnabled: !!raw?.AutoScanEnabled,
      AutoScanMode: raw?.AutoScanMode === 'interval' ? 'interval' : 'daily',
      AutoScanTime: /^\d{1,2}:\d{2}$/.test(String(raw?.AutoScanTime || '')) ? String(raw?.AutoScanTime) : '03:00',
      AutoScanIntervalHours: Math.max(1, Number(raw?.AutoScanIntervalHours) || 6),
      AutoScanAutoSync: !!raw?.AutoScanAutoSync,
    }
  }

  /** 状态落盘路径（取不到 userData 时退回内存态） */
  private statePath(): string {
    try {
      return path.join(app.getPath('userData'), 'auto-scan-state.json')
    } catch {
      return ''
    }
  }

  private loadState(): void {
    const p = this.statePath()
    if (!p) return
    try {
      if (!fs.existsSync(p)) return
      const s = JSON.parse(fs.readFileSync(p, 'utf8')) as PersistedState
      this.lastRunAt = s.lastRunAt || ''
      this.lastResult = s.lastResult || ''
      this.lastError = s.lastError || ''
    } catch { /* ignore */ }
  }

  private saveState(): void {
    const p = this.statePath()
    if (!p) return
    try {
      const payload: PersistedState = {
        lastRunAt: this.lastRunAt, lastResult: this.lastResult, lastError: this.lastError,
      }
      fs.writeFileSync(p, JSON.stringify(payload, null, 2), 'utf8')
    } catch { /* ignore */ }
  }

  /** 启动调度（幂等） */
  start(getWindow: () => BrowserWindow | null): void {
    if (this.started) return
    this.started = true
    this.getWindow = getWindow
    this.loadState()
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    // 启动后先判断一次：若上次运行已过期（比如关机错过了时间点）则补跑
    setTimeout(() => void this.tick(), 5_000)
    logService.info('AutoScan', `调度器已启动（模式=${this.readConfig().AutoScanEnabled ? '启用' : '停用'}）`)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.started = false
  }

  /** 计算下次运行时间；未启用/无法计算返回 null */
  private computeNextRun(cfg: AutoScanConfig): Date | null {
    return computeNextRunAt(
      {
        enabled: cfg.AutoScanEnabled,
        mode: cfg.AutoScanMode,
        time: cfg.AutoScanTime,
        intervalHours: cfg.AutoScanIntervalHours,
      },
      this.lastRunAt,
    )
  }

  private folderCount(): number {
    try {
      return scanService.listAutoScanFolders().reduce((n, g) => n + g.folders.length, 0)
    } catch { return 0 }
  }

  status(): AutoScanStatus {
    const cfg = this.readConfig()
    const next = this.computeNextRun(cfg)
    return {
      enabled: cfg.AutoScanEnabled,
      mode: cfg.AutoScanMode,
      time: cfg.AutoScanTime,
      intervalHours: cfg.AutoScanIntervalHours,
      autoSync: cfg.AutoScanAutoSync,
      lastRunAt: this.lastRunAt,
      lastResult: this.lastResult,
      lastError: this.lastError,
      nextRunAt: next ? next.toISOString() : '',
      running: this.running,
      folderCount: this.folderCount(),
    }
  }

  /** 更新配置（只写传入的字段） */
  updateConfig(patch: Partial<AutoScanConfig>): AutoScanStatus {
    const cur = this.readConfig()
    const next: AutoScanConfig = { ...cur, ...patch }
    if (next.AutoScanMode !== 'daily' && next.AutoScanMode !== 'interval') next.AutoScanMode = 'daily'
    if (!/^\d{1,2}:\d{2}$/.test(next.AutoScanTime)) next.AutoScanTime = cur.AutoScanTime
    next.AutoScanIntervalHours = Math.max(1, Math.floor(Number(next.AutoScanIntervalHours) || 1))
    try {
      configService.set('ScanConfig.AutoScanEnabled', next.AutoScanEnabled)
      configService.set('ScanConfig.AutoScanMode', next.AutoScanMode)
      configService.set('ScanConfig.AutoScanTime', next.AutoScanTime)
      configService.set('ScanConfig.AutoScanIntervalHours', next.AutoScanIntervalHours)
      configService.set('ScanConfig.AutoScanAutoSync', next.AutoScanAutoSync)
    } catch (e) {
      logService.error('AutoScan', `保存自动扫描配置失败：${e instanceof Error ? e.message : String(e)}`)
    }
    this.push()
    return this.status()
  }

  /** 到点检查：到点且空闲则触发一次后台扫描 */
  private async tick(): Promise<void> {
    const cfg = this.readConfig()
    if (!cfg.AutoScanEnabled) return
    if (this.running || scanManager.isRunning()) return
    const next = this.computeNextRun(cfg)
    if (!next || Date.now() < next.getTime()) return
    await this.runNow('定时')
  }

  /**
   * 立即执行一次后台扫描（用户点「立即扫描」或定时到点）。
   * 全程 await，但调度器不持有主线程：扫描内部按目录/批次周期性让出事件循环。
   */
  async runNow(reason = '手动'): Promise<{ ok: boolean; error?: string; scanned?: number }> {
    if (this.running) return { ok: false, error: '自动扫描正在运行' }
    if (scanManager.isRunning()) return { ok: false, error: '已有扫描任务在运行' }

    const groups = scanService.listAutoScanFolders()
    const total = groups.reduce((n, g) => n + g.folders.length, 0)
    if (!total) {
      this.lastError = '没有勾选了「自动扫描」的目录'
      this.saveState()
      this.push()
      return { ok: false, error: this.lastError }
    }

    const cfg = this.readConfig()
    const scanCfg = configService.get('ScanConfig') as any
    const minFileSizeMB = Number(scanCfg?.MinFileSize || 0)

    this.running = true
    this.lastError = ''
    this.push()
    logService.info('AutoScan', `${reason}触发自动扫描：${groups.length} 个库 / ${total} 个目录`)

    let added = 0, updated = 0, found = 0
    const win = this.getWindow?.() ?? null
    const push = (p: ScanProgress) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('scan:progress', {
          progress: p.progress, msg: p.message, phase: p.phase, currentFile: p.currentFile,
          totalFound: p.totalFound, newAdded: p.newAdded, updated: p.updated,
          skipped: p.skipped, syncedQueued: p.syncedQueued, auto: true,
        })
      }
    }

    try {
      for (const g of groups) {
        if (scanManager.isRunning()) {
          logService.warn('AutoScan', '检测到已有扫描任务，自动扫描让行')
          this.lastError = '已有扫描任务在运行，本次跳过'
          break
        }
        try {
          const r = await scanManager.start({
            scanPaths: g.folders,
            dbId: g.dbId,
            dataType: 0,
            minFileSize: minFileSizeMB > 0 ? minFileSizeMB * 1024 * 1024 : 0,
            fetchVID: scanCfg?.FetchVID !== false,
            scanNfo: scanCfg?.ScanNfo !== false,
            autoSync: !!cfg.AutoScanAutoSync,
            autoSyncOptions: cfg.AutoScanAutoSync ? { onlyNew: true } : undefined,
          }, push)
          added += r.newAdded || 0
          updated += r.updated || 0
          found += r.totalFound || 0
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          logService.error('AutoScan', `库#${g.dbId} 扫描失败：${msg}`)
          this.lastError = msg
        }
      }
      this.lastRunAt = new Date().toISOString()
      this.lastResult = `发现 ${found} 个文件，新增 ${added}，更新 ${updated}`
      this.saveState()
      logService.info('AutoScan', `自动扫描完成：${this.lastResult}`)
      return { ok: true, scanned: total }
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e)
      this.lastRunAt = new Date().toISOString()
      this.saveState()
      return { ok: false, error: this.lastError }
    } finally {
      this.running = false
      this.push()
    }
  }

  /** 推算出的下次运行时间（供 UI 显示） */
  nextRunText(): string {
    const s = this.status()
    if (!s.enabled) return '未启用'
    if (s.running) return '正在扫描…'
    if (!s.nextRunAt) return '—'
    const d = new Date(s.nextRunAt)
    const now = new Date()
    const sameDay = d.toDateString() === now.toDateString()
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    return sameDay ? `今天 ${hm}` : `次日 ${hm}`
  }

  /** 推送状态到渲染进程 */
  private push(): void {
    const win = this.getWindow?.() ?? null
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('scan:auto', this.status()) } catch { /* ignore */ }
    }
  }
}

export const autoScanScheduler = new AutoScanScheduler()
