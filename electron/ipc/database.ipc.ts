// database.ipc.ts：数据库管理 IPC（库列表/打开/创建/删除 + 导入旧库）
import type { IpcMain } from 'electron'
import { DBConnection } from '../db/connection'
import type { AppDatabasesRepo } from '../db/repositories/app-databases.repo'
import { AppDatabasesRepo as _AppDatabasesRepoCls } from '../db/repositories/app-databases.repo'
import { LegacyImporter as _LegacyImporterCls } from '../db/migration/legacy-importer'
import { LegacyCleanMigrator as _LegacyCleanMigratorCls } from '../db/migration/legacy-clean-migrator'
import log from 'electron-log'
import * as path from 'path'
import * as fs from 'fs'
import {ipcOk, ipcErr, safeSerialize, ipcHandle} from '../utils/ipc-utils'

const TAG = '[DB-IPC]'

export function registerDatabaseIpc(ipcMain: IpcMain): void {
  function getDbRepo(): AppDatabasesRepo {
    const db = DBConnection.getDatasDB()
    return new _AppDatabasesRepoCls(db)
  }

  ipcHandle(ipcMain, 'db:list', async () => {
    try {
      const repo = getDbRepo()
      const list = repo.list()
      // 【修复】app_databases.Count 在建库时被初始化为 0，且此前 updateCount() 从未被调用，
      //        导致启动页始终显示「共 0 条」而库里实际已有数据。
      //        这里在读取列表时，对每个库按 metadata 真实条数重算并持久化 Count。
      // 【P0 修复】只统计有本地路径的有效影片（无路径记录无法播放，不应计入展示数量）。
      const refreshed = (list || []).map((d: any) => {
        try {
          // 口径只在 app-databases.repo.countValid() 定义一次（此前这里内联了
          // 一份完全相同的 SQL —— 同一条规则两份定义，改一处就会对不上）
          const cnt = repo.countValid(d.DBId, d.DataType ?? 0)
          if (cnt !== Number(d.Count)) {
            repo.update(d.DBId, { Count: cnt })
          }
          return { ...d, Count: cnt }
        } catch {
          return d
        }
      })
      log.info(TAG, 'db:list count=', refreshed?.length || 0)
      return ipcOk(refreshed)
    } catch (e) {
      log.error(TAG, 'db:list failed', e)
      return ipcErr(e)
    }
  })

  ipcHandle(ipcMain, 'db:open', async (_e, dbId: string | number) => {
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

  /**
   * 更新数据库元信息（Name / ScanPath / Hide）
   *
   * 【修复】设置页「影片扫描数据源」此前把扫描目录写进 config 的 `ScanPaths.DB.<id>` 键，
   *        而扫描任务实际读的是 `app_databases.ScanPath`，两边不一致 → 配好的目录不生效。
   *        这里提供真正的库表更新通道。
   */
  ipcHandle(ipcMain, 'db:update', async (
    _e,
    dbId: string | number,
    fields: { Name?: string; ScanPath?: string | string[]; Hide?: number },
  ) => {
    try {
      const id = typeof dbId === 'string' ? parseInt(dbId, 10) : dbId
      if (isNaN(id)) return ipcErr('invalid dbId')
      if (!fields || typeof fields !== 'object') return ipcErr('fields required')

      const patch: Record<string, any> = {}
      if (typeof fields.Name === 'string' && fields.Name.trim()) patch.Name = fields.Name.trim()
      if (fields.ScanPath !== undefined) {
        patch.ScanPath = Array.isArray(fields.ScanPath)
          ? JSON.stringify(fields.ScanPath)
          : String(fields.ScanPath ?? '')
      }
      if (typeof fields.Hide === 'number') patch.Hide = fields.Hide
      if (!Object.keys(patch).length) return ipcErr('no updatable field')

      const repo = getDbRepo()
      repo.update(id, patch as any)
      log.info(TAG, 'db:update success id=', id, 'fields=', Object.keys(patch).join(','))
      return ipcOk(safeSerialize(repo.getById(id)))
    } catch (e) {
      log.error(TAG, 'db:update failed', e)
      return ipcErr(e)
    }
  })

  ipcHandle(ipcMain, 'db:create', async (_e, cfg: { Name: string; ScanPath?: string | string[]; DataType?: number }) => {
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

  ipcHandle(ipcMain, 'db:delete', async (_e, dbId: string | number) => {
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

  /**
   * 检测旧版 Jvedio 安装目录下的 app_datas.sqlite / app_configs.sqlite。
   * 对应导入对话框「自动检测」按钮（此前是纯前端 mock）。
   */
  ipcHandle(ipcMain, 'db:detectLegacy', async () => {
    try {
      const info = _LegacyImporterCls.detect()
      log.info(TAG, 'db:detectLegacy =>', JSON.stringify(info))
      return ipcOk(info) // info 可能为 null（未检测到）
    } catch (e) {
      log.error(TAG, 'db:detectLegacy failed', e)
      return ipcErr(e)
    }
  })

  ipcHandle(ipcMain, 'db:importLegacy', async (_e, opts: { datasPath: string; configsPath?: string; mode?: 'copy' | 'reference' }) => {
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

  /**
   * 清洗迁移旧版数据（丢弃失效的本地路径与远程图片地址，仅保留影片/演员信息）。
   * 对应启动页「恢复旧版数据 → 清洗迁移（推荐）」。
   */
  ipcHandle(ipcMain, 'db:migrateLegacy', async (_e, opts: { datasPath: string; targetDbId?: number }) => {
    log.info(TAG, 'db:migrateLegacy start opts=', JSON.stringify(opts))
    try {
      const datasPath = opts?.datasPath
      if (!datasPath || !fs.existsSync(datasPath)) {
        log.warn(TAG, 'db:migrateLegacy DB not found:', datasPath)
        return ipcErr(`DB file not found: ${datasPath}`)
      }
      const result = _LegacyCleanMigratorCls.migrate(datasPath, typeof opts?.targetDbId === 'number' ? opts.targetDbId : undefined)
      log.info(TAG, 'db:migrateLegacy finished ok=', result?.ok, 'dbId=', result?.dbId)
      return ipcOk(result)
    } catch (e) {
      log.error(TAG, 'db:migrateLegacy failed', e)
      return ipcErr(e)
    }
  })
}
