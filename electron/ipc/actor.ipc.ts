// actor.ipc.ts：演员相关 IPC
//   - actor:list      （已在 stats.ipc.ts 实现，这里不重复）
//   - actor:sync      同步演员信息：逐演员抓取资料 → 写库 → 下载头像，并通过
//                     actor:syncProgress 事件实时推送进度（供演员页进度框使用）
// 对标 C#：Core/UserControls/ActorList.xaml.cs 的 DownLoadSelectedActor（原版为 todo，
//        此处按 ActorInfo 字段模型完整实现：生日/年龄/身高/体重/罩杯/血型/国家/出生地/爱好/头像/主页）
import type { BrowserWindow, IpcMain } from 'electron'
import * as path from 'path'
import { crawlerService, type WebType } from '../services/crawler-service'
import { ActorRepo } from '../db/repositories/actor.repo'
import { DBConnection } from '../db/connection'
import { downloadService } from '../services/download-service'
import { ImageType } from '../types/enums'
import { logService } from '../services/log-service'

/** 取消标志：actor:cancel 置位，actor:sync 主循环每次迭代读取，命中即停止后续抓取/写库 */
let actorSyncAbort = false

export interface ActorSyncOptions {
  /** 指定站点；'auto' 依次尝试 library → db → bus → fc2 中实现了 getActorInfo 的插件 */
  site?: WebType | 'auto'
  /** 是否下载头像到本地 Actresses 目录 */
  downloadImage?: boolean
  /** 是否覆盖已有字段（默认 false：仅填补空缺/默认值） */
  overrideInfo?: boolean
}

/** 从 URL 取扩展名（默认 .jpg） */
function extFromUrl(url: string, fallback = '.jpg'): string {
  try {
    const m = new URL(url).pathname.match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i)
    return m ? '.' + m[1].toLowerCase() : fallback
  } catch {
    const m = url.match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i)
    return m ? '.' + m[1].toLowerCase() : fallback
  }
}

/** 字段是否为「空/默认值」：字符串空、Cup='Z'、数值 0 */
function isDefaultField(k: string, v: unknown): boolean {
  if (typeof v === 'string') {
    const s = v.trim()
    return s === '' || (k === 'Cup' && s.toUpperCase() === 'Z')
  }
  if (typeof v === 'number') return v === 0
  return false
}

export function registerActorIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null = () => null): void {
  ipcMain.handle('actor:sync', async (
    _e,
    params?: {
      dbId?: number
      actorIds?: number[]
      site?: WebType | 'auto'
      /** 未指定 actorIds 时，仅同步资料缺失的演员（无头像/无主页/无身高/无生日/无罩杯） */
      onlyMissing?: boolean
      options?: ActorSyncOptions
    },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const db = DBConnection.getDatasDB()
      const repo = new ActorRepo(db)
      const header = crawlerService.buildDefaultHeader()
      const site: WebType | 'auto' = params?.site || 'auto'
      const opts = params?.options || {}
      const override = opts.overrideInfo ?? false
      const wantImage = opts.downloadImage ?? true

      // ---- 解析要同步的演员 ID 列表 ----
      let ids: number[] = []
      if (params?.actorIds && params.actorIds.length) {
        ids = params.actorIds.map(Number).filter(Boolean)
      } else {
        const dbId = Number(params?.dbId) || 0
        const missingFilter = params?.onlyMissing
          ? ` AND (ai.ImageUrl='' OR ai.WebUrl='' OR ai.Height=0 OR ai.Birthday='' OR ai.Cup='Z')`
          : ''
        const sql = dbId
          ? `SELECT DISTINCT ai.ActorID FROM actor_info ai
             INNER JOIN metadata_to_actor m2a ON m2a.ActorID=ai.ActorID
             INNER JOIN metadata m ON m.DataID=m2a.DataID
             WHERE m.DataType=0 AND m.DBId=?${missingFilter}`
          : `SELECT DISTINCT ai.ActorID FROM actor_info ai
             INNER JOIN metadata_to_actor m2a ON m2a.ActorID=ai.ActorID
             INNER JOIN metadata m ON m.DataID=m2a.DataID
             WHERE m.DataType=0${missingFilter}`
        const rows = dbId ? db.prepare(sql).all(dbId) : db.prepare(sql).all()
        ids = (rows as any[]).map(r => Number(r.ActorID))
      }

      const win = getMainWindow()
      const total = ids.length
      const emit = (p: any): void => {
        if (win && !win.isDestroyed()) win.webContents.send('actor:syncProgress', p)
      }
      emit({ phase: 'start', total, current: 0, message: `准备同步 ${total} 位演员` })

      actorSyncAbort = false // 新一轮同步，清除上次的取消请求

      const itemResults: any[] = []
      let success = 0, failed = 0, skipped = 0
      let updatedFields = 0
      let imageCount = 0

      for (let i = 0; i < ids.length; i++) {
        if (actorSyncAbort) break // 收到取消请求：停止后续抓取/写库
        const id = ids[i]
        const actor = repo.getById(id)
        if (!actor) { skipped++; continue }

        emit({
          phase: 'fetch', current: i + 1, total,
          name: actor.ActorName, message: `抓取「${actor.ActorName}」资料…`,
        })

        const r = await crawlerService.fetchActor(site, actor.ActorName, header)
        if (actorSyncAbort) break // 抓取过程中收到取消：不写库，直接停止
        if (!r.success) {
          failed++
          itemResults.push({ actorId: id, name: actor.ActorName, ok: false, message: r.error || '抓取失败' })
          emit({
            phase: 'item', current: i + 1, total, name: actor.ActorName, ok: false,
            message: r.error || '抓取失败',
          })
          continue
        }

        // ---- 组装要写库的字段（尊重覆盖策略）----
        const fields: Record<string, any> = {}
        const consider = (k: string, v: any): void => {
          if (v === undefined || v === null || v === '') return
          if (!override && !isDefaultField(k, (actor as any)[k])) return // 已有有效值且不覆盖 → 跳过
          if (override && isDefaultField(k, v)) return // 覆盖模式下，抓到默认值也不写
          fields[k] = v
        }
        consider('Birthday', r.birthday)
        consider('Age', r.age)
        consider('Height', r.height)
        consider('Weight', r.weight)
        consider('BloodType', r.bloodType)
        consider('Cup', r.cup)
        consider('Country', r.country)
        consider('Nation', r.nation)
        consider('BirthPlace', r.birthplace)
        consider('Hobby', r.hobby)
        consider('Gender', r.gender)
        consider('WebUrl', r.webUrl)
        consider('WebType', r.webType)

        // 头像：Display 用远程 URL（与 scrape-task 的 getOrCreate({ImageUrl:url}) 约定一致）；
        // 同时下载到本地 Actresses 目录做离线存档。
        if (r.imageUrl) {
          consider('ImageUrl', r.imageUrl)
          if (wantImage) {
            try {
              const ext = extFromUrl(r.imageUrl)
              const fileName = `${actor.ActorID}_${actor.ActorName}${ext}`
              const ok = await downloadService.downloadImage({
                url: r.imageUrl,
                imageType: ImageType.Actor,
                fileName,
                headers: header.headers,
                proxy: header.proxy,
                onError: (m) => logService.warn('ActorIPC', `[头像下载] ${actor.ActorName}: ${m}`),
              })
              if (ok) { imageCount++; fields.ImageUrl = r.imageUrl }
            } catch (e: any) {
              logService.warn('ActorIPC', `[头像下载异常] ${actor.ActorName}: ${e?.message || e}`)
            }
          }
        }

        if (Object.keys(fields).length) {
          repo.update(id, fields)
          updatedFields += Object.keys(fields).length
          success++
        } else {
          skipped++
        }
        itemResults.push({
          actorId: id, name: actor.ActorName, ok: Object.keys(fields).length > 0,
          fields: Object.keys(fields), imageDownloaded: !!(r.imageUrl && wantImage),
        })
        emit({
          phase: 'item', current: i + 1, total, name: actor.ActorName,
          ok: Object.keys(fields).length > 0,
          message: Object.keys(fields).length
            ? `已更新 ${Object.keys(fields).length} 项${r.imageUrl && wantImage ? '，头像已下载' : ''}`
            : '无可更新字段',
        })
      }

      const canceled = actorSyncAbort
      const summary = {
        total, success, failed, skipped, updatedFields, imageCount,
        results: itemResults, canceled,
      }
      if (canceled) {
        emit({ phase: 'canceled', total, current: Math.min(success + failed + skipped, total), message: `同步已取消：完成 ${success}/${total}` })
      } else {
        emit({ phase: 'done', total, current: total, ok: true, message: `同步完成：成功 ${success}，失败 ${failed}，跳过 ${skipped}，下载头像 ${imageCount}` })
      }
      return { ok: true, data: summary }
    } catch (e: any) {
      logService.error('ActorIPC', `[actor:sync] 异常：${e?.message || e}`)
      const win = getMainWindow()
      if (win && !win.isDestroyed()) {
        win.webContents.send('actor:syncProgress', { phase: 'error', message: e?.message || String(e) })
      }
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 取消当前正在进行的演员同步（主循环下一轮检测到标志即停止） */
  ipcMain.handle('actor:cancel', async (): Promise<{ ok: boolean }> => {
    actorSyncAbort = true
    return { ok: true }
  })
}
