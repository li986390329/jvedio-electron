// video.ipc.ts：视频列表/详情/增删改 IPC
import type { IpcMain } from 'electron'
import { DBConnection } from '../db/connection'
import { MetadataRepo as _MetadataRepoCls } from '../db/repositories/metadata.repo'
import { MetadataVideoRepo as _MetadataVideoRepoCls } from '../db/repositories/metadata-video.repo'
import type { MetadataRepo } from '../db/repositories/metadata.repo'
import type { MetadataVideoRepo } from '../db/repositories/metadata-video.repo'
import type { VideoListQuery } from '../../src/types/video'

export function registerVideoIpc(ipcMain: IpcMain): void {
  function getRepos() {
    const db = DBConnection.getDatasDB()
    return {
      db,
      metadataRepo: new _MetadataRepoCls(db) as MetadataRepo,
      videoRepo: new _MetadataVideoRepoCls(db) as MetadataVideoRepo,
    }
  }

  ipcMain.handle('video:list', async (_e, params: Partial<VideoListQuery> & { dbId?: number; page?: number; pageSize?: number }) => {
    try {
      if (typeof params.dbId !== 'number') return { ok: false, error: 'dbId required' }
      const { metadataRepo } = getRepos()
      const q: VideoListQuery = {
        dbId: params.dbId,
        dataType: params.dataType ?? 0,
        page: params.page ?? 1,
        pageSize: params.pageSize ?? 20,
        keyword: params.keyword,
        sortField: params.sortField ?? 'DataID',
        sortOrder: params.sortOrder ?? 'DESC',
        actorId: params.actorId,
        labelName: params.labelName,
        tagId: params.tagId,
        favoriteOnly: params.favoriteOnly,
        videoType: params.videoType,
        releaseYearFrom: params.releaseYearFrom,
        releaseYearTo: params.releaseYearTo,
        gradeFrom: params.gradeFrom,
        gradeTo: params.gradeTo,
        filterField: params.filterField,
        filterValue: params.filterValue,
      }
      const result = metadataRepo.list(q)
      return { ok: true, data: result }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('video:get', async (_e, id: string | number) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      const { metadataRepo } = getRepos()
      const v = metadataRepo.getById(dataId)
      return { ok: !!v, data: v, error: v ? undefined : 'Not found' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('video:update', async (_e, id: string | number, data: Record<string, any>) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      if (!data || typeof data !== 'object') return { ok: false, error: 'data required' }
      const { metadataRepo } = getRepos()
      metadataRepo.update(dataId, data)
      return { ok: true, data: metadataRepo.getById(dataId) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('video:delete', async (_e, ids: string | number | (string | number)[]) => {
    try {
      const idArr = Array.isArray(ids) ? ids : [ids]
      const dataIds = idArr.map(i => typeof i === 'string' ? parseInt(i, 10) : i).filter(i => !isNaN(i))
      if (!dataIds.length) return { ok: false, error: 'no valid ids' }
      const { metadataRepo } = getRepos()
      metadataRepo.deleteByIds(dataIds)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('video:insert', async (_e, data: { meta: Record<string, any>; video?: Record<string, any> }) => {
    try {
      if (!data?.meta || typeof data.meta !== 'object') return { ok: false, error: 'meta required' }
      const { metadataRepo } = getRepos()
      const id = metadataRepo.insert(data.meta, data.video || {})
      return { ok: true, data: { DataID: id, ...data.meta, ...data.video } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('video:toggleFavorite', async (_e, id: string | number, fav: boolean) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      const { metadataRepo } = getRepos()
      metadataRepo.toggleFavorite(dataId, !!fav)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('video:markWatched', async (_e, id: string | number) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      const { metadataRepo } = getRepos()
      metadataRepo.markWatched(dataId)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
