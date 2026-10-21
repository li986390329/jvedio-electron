// settings.ipc.ts：config + log 通道
import type { IpcMain } from 'electron'
import { ConfigService } from '../services/config-service'
import { logService } from '../services/log-service'
import { ipcHandle } from '../utils/ipc-utils'

export function registerSettingsIpc(ipcMain: IpcMain): void {
  // ========== config ==========
  ipcHandle(ipcMain, 'config:get', async (_e, key: string) => {
    try {
      if (!key) return { ok: false, error: 'key required' }
      const val = ConfigService.get(key)
      return { ok: true, data: val }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'config:set', async (_e, key: string, value: any) => {
    try {
      if (!key) return { ok: false, error: 'key required' }
      ConfigService.set(key, value)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'config:getAll', async () => {
    try {
      return { ok: true, data: ConfigService.getAll() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // ========== log ==========
  ipcHandle(ipcMain, 'log:list', async (_e, limit = 100, level?: string) => {
    try {
      return { ok: true, data: logService.readLogs(limit, level) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'log:clear', async () => {
    try {
      logService.clearLogs()
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
