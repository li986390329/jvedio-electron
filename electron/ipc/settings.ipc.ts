// settings.ipc.ts：config + magnet 通道
import type { IpcMain } from 'electron'
import { ConfigService } from '../services/config-service'
import { magnetService } from '../services/magnet-service'
import { logService } from '../services/log-service'

export function registerSettingsIpc(ipcMain: IpcMain): void {
  // ========== config ==========
  ipcMain.handle('config:get', async (_e, key: string) => {
    try {
      if (!key) return { ok: false, error: 'key required' }
      const val = ConfigService.get(key)
      return { ok: true, data: val }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('config:set', async (_e, key: string, value: any) => {
    try {
      if (!key) return { ok: false, error: 'key required' }
      ConfigService.set(key, value)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('config:getAll', async () => {
    try {
      return { ok: true, data: ConfigService.getAll() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // ========== magnet ==========
  ipcMain.handle('magnet:copy', async (_e, magnetLink: string) => {
    try {
      if (!magnetLink) return { ok: false, error: 'magnetLink required' }
      const ok = magnetService.copyToClipboard(magnetLink)
      return { ok, error: ok ? undefined : 'Invalid magnet link' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('magnet:parse', async (_e, magnetLink: string) => {
    try {
      if (!magnetLink) return { ok: false, error: 'magnetLink required' }
      return { ok: true, data: magnetService.parseMagnet(magnetLink) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // ========== log ==========
  ipcMain.handle('log:list', async (_e, limit = 100, level?: string) => {
    try {
      return { ok: true, data: logService.readLogs(limit, level) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('log:clear', async () => {
    try {
      logService.clearLogs()
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
