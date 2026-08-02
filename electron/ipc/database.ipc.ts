// database.ipc.ts：数据库管理 IPC（库列表/打开/创建/删除 + 导入旧库）
import type { IpcMain } from 'electron'
import { DBConnection } from '../db/connection'
import type { AppDatabasesRepo } from '../db/repositories/app-databases.repo'
import * as path from 'path'
import * as fs from 'fs'

export function registerDatabaseIpc(ipcMain: IpcMain): void {
  function getDbRepo(): AppDatabasesRepo {
    const db = DBConnection.getDatasDB()
    const { AppDatabasesRepo } = require('../db/repositories/app-databases.repo')
    return new AppDatabasesRepo(db)
  }

  ipcMain.handle('db:list', async () => {
    try {
      const repo = getDbRepo()
      return { ok: true, data: repo.list() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('db:open', async (_e, dbId: string | number) => {
    try {
      const id = typeof dbId === 'string' ? parseInt(dbId, 10) : dbId
      if (isNaN(id)) return { ok: false, error: 'invalid dbId' }
      const repo = getDbRepo()
      const db = repo.getById(id)
      return { ok: !!db, data: db, error: db ? undefined : 'Not found' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('db:create', async (_e, cfg: { Name: string; ScanPath?: string | string[]; DataType?: number }) => {
    try {
      if (!cfg?.Name?.trim()) return { ok: false, error: 'Name required' }
      const repo = getDbRepo()
      const id = repo.create({
        Name: cfg.Name,
        ScanPath: Array.isArray(cfg.ScanPath) ? JSON.stringify(cfg.ScanPath) : (cfg.ScanPath || ''),
        DataType: cfg.DataType ?? 0,
        Hide: 0,
        Count: 0,
        ViewCount: 0,
        ImagePath: '',
        ExtraInfo: '',
      })
      return { ok: true, data: { DBId: id, ...cfg } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('db:delete', async (_e, dbId: string | number) => {
    try {
      const id = typeof dbId === 'string' ? parseInt(dbId, 10) : dbId
      if (isNaN(id)) return { ok: false, error: 'invalid dbId' }
      // 1. 级联删除 metadata 下此 DBId 的所有条目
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
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('db:importLegacy', async (_e, opts: { datasPath: string; configsPath?: string; mode?: 'copy' | 'reference' }) => {
    try {
      const datasPath = opts?.datasPath
      if (!datasPath || !fs.existsSync(datasPath)) return { ok: false, error: `DB file not found: ${datasPath}` }
      const { LegacyImporter } = require('../db/migration/legacy-importer')
      const importer = new (LegacyImporter as any)()
      const result = await importer.import({
        datasPath,
        configsPath: opts?.configsPath,
        mode: opts.mode || 'copy',
        targetDir: DBConnection.getAppDataDir(),
      })
      return { ok: true, data: result }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
