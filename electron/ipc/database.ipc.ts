// database.ipc.ts：数据库管理 IPC（库列表/打开/创建/删除 + 导入旧库）
import type { IpcMain } from 'electron'
import { DBConnection } from '../db/connection'
import type { AppDatabasesRepo } from '../db/repositories/app-databases.repo'
import { AppDatabasesRepo as _AppDatabasesRepoCls } from '../db/repositories/app-databases.repo'
import { LegacyImporter as _LegacyImporterCls } from '../db/migration/legacy-importer'
import log from 'electron-log'
import * as path from 'path'
import * as fs from 'fs'
import { ipcOk, ipcErr, safeSerialize } from '../utils/ipc-utils'

const TAG = '[DB-IPC]'

export function registerDatabaseIpc(ipcMain: IpcMain): void {
  function getDbRepo(): AppDatabasesRepo {
    const db = DBConnection.getDatasDB()
    return new _AppDatabasesRepoCls(db)
  }

  ipcMain.handle('db:list', async () => {
    try {
      const repo = getDbRepo()
      const list = repo.list()
      log.info(TAG, 'db:list count=', list?.length || 0)
      return ipcOk(list)
    } catch (e) {
      log.error(TAG, 'db:list failed', e)
      return ipcErr(e)
    }
  })

  ipcMain.handle('db:open', async (_e, dbId: string | number) => {
    try {
      const id = typeof dbId === 'string' ? parseInt(dbId, 10) : dbId
      if (isNaN(id)) return ipcErr('invalid dbId')
      const repo = getDbRepo()
      const db = repo.getById(id)
      log.info(TAG, 'db:open id=', id, 'found=', !!db)
      return { ok: !!db, data: safeSerialize(db), error: db ? undefined : 'Not found' }
    } catch (e) {
      log.error(TAG, 'db:open failed', e)
      return ipcErr(e)
    }
  })

  ipcMain.handle('db:create', async (_e, cfg: { Name: string; ScanPath?: string | string[]; DataType?: number }) => {
    log.info(TAG, 'db:create request cfg=', JSON.stringify(cfg))
    try {
      if (!cfg?.Name?.trim()) return ipcErr('Name required')
      const repo = getDbRepo()
      const scanPathStr = Array.isArray(cfg.ScanPath) ? JSON.stringify(cfg.ScanPath) : (cfg.ScanPath || '')
      const id = repo.create({
        Name: cfg.Name,
        ScanPath: scanPathStr,
        DataType: cfg.DataType ?? 0,
        Hide: 0,
        Count: 0,
        ViewCount: 0,
        ImagePath: '',
        ExtraInfo: '',
      })
      const payload = {
        DBId: id,
        Name: cfg.Name,
        DataType: cfg.DataType ?? 0,
        ScanPath: scanPathStr
      }
      log.info(TAG, 'db:create success DBId=', id)
      return ipcOk(payload)
    } catch (e) {
      log.error(TAG, 'db:create failed', e)
      return ipcErr(e)
    }
  })

  ipcMain.handle('db:delete', async (_e, dbId: string | number) => {
    try {
      const id = typeof dbId === 'string' ? parseInt(dbId, 10) : dbId
      if (isNaN(id)) return ipcErr('invalid dbId')
      const db = DBConnection.getDatasDB()
      db.transaction(() => {
        const dataIds = db.prepare('SELECT DataID FROM metadata WHERE DBId=?').pluck().all(id) as number[]
        if (dataIds.length) {
          const ph = dataIds.map(() => '?').join(',')
          db.prepare(`DELETE FROM metadata_to_actor WHERE DataID IN (${ph})`).run(...dataIds)
          db.prepare(`DELETE FROM metadata_to_label WHERE DataID IN (${ph})`).run(...dataIds)
          db.prepare(`DELETE FROM metadata_to_tagstamp WHERE DataID IN (${ph})`).run(...dataIds)
          db.prepare(`DELETE FROM metadata_to_translation WHERE DataID IN (${ph})`).run(...dataIds)
          db.prepare(`DELETE FROM metadata_video WHERE DataID IN (${ph})`).run(...dataIds)
          db.prepare(`DELETE FROM metadata_picture WHERE DataID IN (${ph})`).run(...dataIds)
          db.prepare(`DELETE FROM metadata_comic WHERE DataID IN (${ph})`).run(...dataIds)
          db.prepare(`DELETE FROM metadata_game WHERE DataID IN (${ph})`).run(...dataIds)
          db.prepare(`DELETE FROM common_magnets WHERE DataID IN (${ph})`).run(...dataIds)
          db.prepare(`DELETE FROM metadata WHERE DataID IN (${ph})`).run(...dataIds)
        }
        const repo = getDbRepo()
        repo.delete(id)
      })()
      log.info(TAG, 'db:delete success id=', id)
      return ipcOk(true)
    } catch (e) {
      log.error(TAG, 'db:delete failed', e)
      return ipcErr(e)
    }
  })

  ipcMain.handle('db:importLegacy', async (_e, opts: { datasPath: string; configsPath?: string; mode?: 'copy' | 'reference' }) => {
    log.info(TAG, 'db:importLegacy start opts=', JSON.stringify(opts))
    try {
      const datasPath = opts?.datasPath
      if (!datasPath || !fs.existsSync(datasPath)) {
        log.warn(TAG, 'db:importLegacy DB not found:', datasPath)
        return ipcErr(`DB file not found: ${datasPath}`)
      }
      const importer = new _LegacyImporterCls()
      const result = await importer.import({
        datasPath,
        configsPath: opts?.configsPath,
        mode: opts.mode || 'copy',
        targetDir: DBConnection.getAppDataDir(),
      })
      log.info(TAG, 'db:importLegacy finished success=', result?.success, 'msg=', result?.message)
      return ipcOk(result)
    } catch (e) {
      log.error(TAG, 'db:importLegacy failed', e)
      return ipcErr(e)
    }
  })
}
