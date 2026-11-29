/** 磁盘分析 IPC：只读统计，一次调用返回全部影片的实时占用与汇总分布。 */
import type { IpcMain } from 'electron'
import { ipcHandle } from '../utils/ipc-utils'
import { getDiskAnalyzeService } from '../services/disk-analyze-service'

function obj(p: unknown): Record<string, any> {
  return p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, any> : {}
}

export function registerDiskIpc(ipcMain: IpcMain): void {
  const service = getDiskAnalyzeService()

  ipcHandle(ipcMain, 'disk:analyze', async (_e, raw) => {
    const p = obj(raw)
    for (const k of Object.keys(p)) {
      if (!['dbId', 'requestId'].includes(k)) throw new Error(`invalid-argument: ${k}`)
    }
    const dbId = Number(p.dbId)
    if (!Number.isSafeInteger(dbId) || dbId < 1) throw new Error('invalid-argument: dbId')
    const requestId = p.requestId === undefined ? '' : String(p.requestId)
    if (requestId.length > 80) throw new Error('invalid-argument: requestId')

    try {
      const data = await service.analyze(dbId, requestId)
      return { ok: true, data }
    } catch (e: any) {
      // 新请求顶替旧请求：明确返回分类码，渲染层据此静默丢弃旧结果。
      if (e?.message === 'STALE_REQUEST') return { ok: false, error: 'STALE_REQUEST' }
      throw e
    }
  })

  ipcHandle(ipcMain, 'disk:delete', async (_e, raw) => {
    const p = obj(raw)
    for (const k of Object.keys(p)) {
      if (!['dbId', 'dataIds'].includes(k)) throw new Error(`invalid-argument: ${k}`)
    }
    const dbId = Number(p.dbId)
    if (!Number.isSafeInteger(dbId) || dbId < 1) throw new Error('invalid-argument: dbId')
    if (!Array.isArray(p.dataIds) || p.dataIds.length < 1 || p.dataIds.length > 100) {
      throw new Error('invalid-argument: dataIds')
    }
    const dataIds = p.dataIds.map((v: unknown) => Number(v))
    if (dataIds.some((id: number) => !Number.isSafeInteger(id) || id < 1)) {
      throw new Error('invalid-argument: dataIds')
    }
    return { ok: true, data: await service.deleteMovies(dbId, [...new Set(dataIds)]) }
  })
}
