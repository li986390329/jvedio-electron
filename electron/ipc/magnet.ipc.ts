// magnet.ipc.ts：磁力 IPC（magnet:copy / magnet:list）
import type { IpcMain } from 'electron'
import { magnetService } from '../services/magnet-service'
import { DBConnection } from '../db/connection'
import { ipcHandle } from '../utils/ipc-utils'

export function registerMagnetIpc(ipcMain: IpcMain): void {
  ipcHandle(ipcMain, 'magnet:copy', async (_e, magnetLink: string) => {
    try {
      if (!magnetLink) return { ok: false, error: 'magnetLink required' }
      const ok = magnetService.copyToClipboard(magnetLink)
      return { ok, error: ok ? undefined : '写入剪贴板失败' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'magnet:list', async (_e, vidOrDataId: string | number) => {
    try {
      const db = DBConnection.getDatasDB()
      if (!db) return { ok: false, error: '数据库未打开' }
      const sql = `SELECT * FROM common_magnets WHERE VID = ? OR DataID = ? ORDER BY ReleaseDate DESC`
      const val = typeof vidOrDataId === 'number' ? vidOrDataId : (parseInt(vidOrDataId as string, 10) || 0)
      const rows = db.prepare(sql).all(
        typeof vidOrDataId === 'string' ? vidOrDataId : String(vidOrDataId),
        val
      ) as any[]
      return { ok: true, data: rows }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'magnet:parse', async (_e, link: string) => {
    try {
      if (!link) return { ok: false, error: 'link required' }
      return { ok: true, data: magnetService.parseMagnet(link) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
