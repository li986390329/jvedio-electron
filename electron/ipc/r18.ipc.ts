// R18 镜像数据源 IPC：测试连接 + 试查番号。
//
// r18 的连接信息（Host/Port/User/Password/Database…）走通用 config:get/config:set 持久化，
// 这里只提供「测试连接」与「试查」两个动作，不涉及写库。
import type { IpcMain } from 'electron'
import {
  getR18Config, getR18Database, toCrawlerResult, testR18Connection,
  type R18Config,
} from '../services/r18'
import { logService } from '../services/log-service'
import { ipcHandle } from '../utils/ipc-utils'

export function registerR18Ipc(ipcMain: IpcMain): void {
  // 测试连接：可传表单配置临时验证（不污染单例与已保存配置），不传则用已保存配置
  ipcHandle(ipcMain, 'r18:test', async (_e, cfg?: Partial<R18Config>) => {
    const base = getR18Config()
    const config = { ...base, ...(cfg || {}) } as R18Config
    return testR18Connection(config)
  })

  // 试查番号：基于已启用且已配置的数据源，返回映射后的 CrawlerResult
  ipcHandle(ipcMain, 'r18:lookup', async (_e, vid: string) => {
    const v = (vid || '').trim()
    if (!v) return { ok: false, error: '番号为空' }
    const db = getR18Database()
    if (!db) return { ok: false, error: 'R18 未启用或未配置' }
    try {
      const repo = db.repository()
      const detail = await repo.getDetail(v)
      if (!detail) return { ok: false, error: `r18 镜像中未找到 ${v}` }
      const cfg = getR18Config()
      const result = toCrawlerResult(detail, v, cfg.Language)
      return { ok: true, result }
    } catch (e: any) {
      logService.error('R18', `[lookup] 异常 vid=${v}: ${e?.message || String(e)}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
