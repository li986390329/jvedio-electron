/* ============================================================
   filename-fix.ipc.ts —— 文件名与番号不一致的批量修正
   暴露到 preload: api.filenameFix.*
   ============================================================ */
import type { IpcMain } from 'electron'
import { scanFilenameIssues, applyFilenameFix } from '../services/filename-fix-service'
import { logService } from '../services/log-service'
import { ipcHandle } from '../utils/ipc-utils'

export function registerFilenameFixIpc(ipcMain: IpcMain): void {
  /** 扫描不一致项；dbId 不传则扫全部库 */
  ipcHandle(ipcMain, 'filenameFix:scan', async (_e, params?: { dbId?: number }) => {
    try {
      const dbId = Number(params?.dbId) || undefined
      const list = scanFilenameIssues(dbId)
      const need = list.filter(i => i.status === 'ok').length
      logService.info('FilenameFixIPC', `[scan] dbId=${dbId || '全部'} 共 ${list.length} 条，可修正 ${need} 条`)
      return { ok: true, data: list }
    } catch (e: any) {
      logService.error('FilenameFixIPC', `[scan] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 执行批量改名：改本地文件 + 同步更新库内地址 */
  ipcHandle(ipcMain, 'filenameFix:apply', async (_e, items?: { dataId: number; oldPath: string; newPath: string }[]) => {
    try {
      const list = Array.isArray(items) ? items : []
      const res = applyFilenameFix(list)
      const ok = res.filter(r => r.ok).length
      logService.info('FilenameFixIPC', `[apply] 提交 ${list.length} 条，成功 ${ok} 条`)
      return { ok: true, data: res }
    } catch (e: any) {
      logService.error('FilenameFixIPC', `[apply] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
