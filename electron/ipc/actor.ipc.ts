// actor.ipc.ts：演员相关 IPC
//   - actor:list      （已在 stats.ipc.ts 实现，这里不重复）
//   - actor:sync      同步演员信息：逐演员抓取资料 → 写库 → 下载头像，并通过
//                     actor:syncProgress 事件实时推送进度（供演员页进度框使用）
// 对标 C#：Core/UserControls/ActorList.xaml.cs 的 DownLoadSelectedActor（原版为 todo，
//        此处按 ActorInfo 字段模型完整实现：生日/年龄/身高/体重/罩杯/血型/国家/出生地/爱好/头像/主页）
import type { BrowserWindow, IpcMain } from 'electron'
import * as path from 'path'
import { crawlerService, type ActorSite } from '../services/crawler-service'
import {
  ACTOR_EDITABLE_FIELDS as EDITABLE_FIELDS,
  buildActorFields,
  isDefaultField,
  lookupNamesOf,
} from '../services/actor-sync-service'
import { ActorRepo } from '../db/repositories/actor.repo'
import { DBConnection } from '../db/connection'
import { VALID_VIDEO_SQL } from '../db/video-scope'
import { downloadService } from '../services/download-service'
import { imagePathService } from '../services/image-path-service'
import { logService } from '../services/log-service'
import { configService, type ActorSourceSetting } from '../services/config-service'
import { actorSourceSettings } from '../services/actor'
import { setActorSourcesReloader } from '../services/server-address-sync.service'
import { httpPing } from '../utils/net-ping'
import { getR18Config, testR18Connection } from '../services/r18'
import { ipcHandle } from '../utils/ipc-utils'

/** 取消标志：actor:cancel 置位，actor:sync 主循环每次迭代读取，命中即停止后续抓取/写库 */
let actorSyncAbort = false
/** 当前同步的取消控制器：取消时 abort()，使在途的 net 请求立即中止 */
let actorSyncController: AbortController | null = null

export interface ActorSyncOptions {
  /** 指定站点；'auto' = 多源聚合（minnano/javdb/wikidata/gfriends/theporndb 字段互补），
   *  也可显式指定某影片站（bus/db/library/fc2）或某演员档案源 */
  site?: ActorSite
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

/** 演员源索引缓存目录（gFriends Filetree 落盘，避免每次全量拉取） */
function actorCacheDir(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron')
    const base = app?.getPath?.('userData') || ''
    return base ? path.join(base, 'data', 'cache') : ''
  } catch {
    return ''
  }
}

export function registerActorIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null = () => null): void {
  // 启动时先载入演员数据源配置，保证用户配的镜像地址 / 启用状态立即生效
  try { actorSourceSettings.load(configService.get('ActorSources') as ActorSourceSetting[] | undefined) } catch { /* ignore */ }
  // 【2026-12-05】站点加速把 javdb 行最快地址写回 ActorSources 后，让内存 store 立即
  // 重载（回调由 server-address-sync 注入调用，本模块负责提供重载实现，保持依赖解耦）
  try {
    setActorSourcesReloader(() => {
      try { actorSourceSettings.load(configService.get('ActorSources') as ActorSourceSetting[] | undefined) } catch { /* ignore */ }
    })
  } catch { /* ignore */ }

  /**
   * 演员信息数据源配置（设置页「演员信息数据源」增删改查）
   * - get：返回已保存配置，并与内置默认项合并（新增内置源不会丢）
   * - set：保存后立即生效，下次同步即使用新地址 / 新的启用状态
   */
  ipcHandle(ipcMain, 'actor:sources:get', async (): Promise<{ ok: boolean; data?: ActorSourceSetting[]; error?: string }> => {
    try {
      actorSourceSettings.load(configService.get('ActorSources') as ActorSourceSetting[] | undefined)
      // 回填一次：库里没存过的内置源补进去，避免设置页看不到
      configService.set('ActorSources', actorSourceSettings.all())
      return { ok: true, data: actorSourceSettings.all() }
    } catch (e: any) {
      logService.error('ActorIPC', `[actor:sources:get] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'actor:sources:set', async (
    _e, list: ActorSourceSetting[],
  ): Promise<{ ok: boolean; data?: ActorSourceSetting[]; error?: string }> => {
    try {
      if (!Array.isArray(list)) return { ok: false, error: 'list required' }
      const clean: ActorSourceSetting[] = list
        .filter(s => s && typeof s.name === 'string' && s.name.trim())
        .map(s => ({
          name: String(s.name).trim(),
          baseUrl: String(s.baseUrl || '').trim(),
          enabled: s.enabled !== false,
          capabilities: (Array.isArray(s.capabilities) && s.capabilities.length
            ? s.capabilities : ['profile']) as ('profile' | 'image')[],
          apiToken: s.apiToken ? String(s.apiToken) : '',
          note: s.note ? String(s.note) : '',
          // 连通性结果与默认标记需要随配置持久化，供主页面读取
          available: typeof s.available === 'number' ? s.available : 0,
          isDefault: s.isDefault === true,
          // 【2026-12-05】加速跟随标记必须透传：面板保存若丢掉 baseSource，
          // 「手动锁定」会被重置为跟随，站点加速下次同步就覆盖用户手改的地址
          baseSource: s.baseSource === 'manual' ? 'manual' : 'accel',
          autoSyncedAt: typeof s.autoSyncedAt === 'string' ? s.autoSyncedAt : '',
        }))
      configService.set('ActorSources', clean)
      actorSourceSettings.load(clean)
      logService.info('ActorIPC', `[actor:sources:set] 已保存 ${clean.length} 个演员数据源`)
      return { ok: true, data: actorSourceSettings.all() }
    } catch (e: any) {
      logService.error('ActorIPC', `[actor:sources:set] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 演员数据源连通性检测（对标 C# 设置页「测试」）
   * - r18（postgres:// 或 name=r18）：复用 R18Config 测试本地 PG 连接，不发起 HTTP 请求；
   * - 其余 HTTP(S) 站点：轻量探活。
   * 返回 { ok, status, latencyMs, error }。
   */
  ipcHandle(ipcMain, 'actor:testSource', async (
    _e, params?: { name?: string; baseUrl?: string; cookies?: string },
  ): Promise<{ ok: boolean; data?: { ok: boolean; healthy?: boolean; status: number; latencyMs: number; error?: string } }> => {
    const name = String(params?.name || '').trim()
    const baseUrl = (params?.baseUrl || '').trim()
    try {
      if (name === 'r18' || /^postgres:\/\//i.test(baseUrl)) {
        const cfg = getR18Config()
        const r = await testR18Connection(cfg)
        const ok = r.ok === true
        logService.info('ActorIPC', `[actor:testSource] name=${name} 类型=PG 可用=${ok}`)
        return { ok: true, data: { ok, healthy: ok, status: ok ? 1 : 0, latencyMs: 0, error: r.error } }
      }
      if (!/^https?:\/\//i.test(baseUrl)) {
        return { ok: false, data: { ok: false, healthy: false, status: 0, latencyMs: 0, error: '地址不是合法的 http(s) URL' } }
      }
      const r = await httpPing(baseUrl, { cookies: params?.cookies, timeout: 10 })
      logService.info('ActorIPC', `[actor:testSource] name=${name} url=${baseUrl} 可用=${r.ok} 健康=${r.healthy} status=${r.status} 耗时=${r.latencyMs}ms`)
      return { ok: true, data: r }
    } catch (e: any) {
      logService.error('ActorIPC', `[actor:testSource] 异常 name=${name}：${e?.message || e}`)
      return { ok: true, data: { ok: false, healthy: false, status: 0, latencyMs: 0, error: e?.message || String(e) } }
    }
  })

  ipcHandle(ipcMain, 'actor:sync', async (
    _e,
    params?: {
      dbId?: number
      actorIds?: number[]
      site?: ActorSite
      /** 未指定 actorIds 时，仅同步资料缺失的演员（无头像/无主页/无身高/无生日/无罩杯） */
      onlyMissing?: boolean
      options?: ActorSyncOptions
    },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const db = DBConnection.getDatasDB()
      const repo = new ActorRepo(db)
      const header = crawlerService.buildDefaultHeader()
      // 注意：前端把站点放在 options.site 里下发（见 ActorView.onSyncConfirm），
      // 这里既要兼容顶层 params.site，也要读取 options.site，否则单选数据源会被忽略、回退成 auto。
      const site: ActorSite = params?.site || (params?.options && (params.options as any).site) || 'auto'
      const opts = params?.options || {}
      const override = opts.overrideInfo ?? false
      const wantImage = opts.downloadImage ?? true

      // ---- 解析要同步的演员 ID 列表 ----
      let ids: number[] = []
      if (params?.actorIds && params.actorIds.length) {
        ids = params.actorIds.map(Number).filter(Boolean)
      } else {
        const dbId = Number(params?.dbId) || 0
        // onlyMissing：资料缺失的演员（无头像本地路径、无远程头像、无主页、无身高、无生日、无罩杯、无三围）
        const missingFilter = params?.onlyMissing
          ? ` AND (IFNULL(ai.ImagePath,'')='' AND IFNULL(ai.ImageUrl,'')='' OR ai.WebUrl='' OR ai.Height=0 OR ai.Birthday='' OR ai.Cup='Z' OR ai.Chest=0 OR ai.Waist=0 OR ai.Hipline=0)`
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
      actorSyncController = new AbortController() // 用于取消时立即中止在途请求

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

        // 多源聚合抓取：把 DB 里已存的别名一并作为查找名，提高命中率（amane.get_actor_lookup_names）
        const r = await crawlerService.fetchActor(site, actor.ActorName, header, {
          gender: Number((actor as any).Gender) || 0,
          lookupNames: lookupNamesOf(actor),
          cacheDir: actorCacheDir(),
          signal: actorSyncController?.signal,
        })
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
        // 字段映射统一由 actor-sync-service 提供，与「影片刮削后自动补齐演员」共用同一份逻辑
        const fields: Record<string, any> = buildActorFields(actor, r, override)
        /** 本次命中的本地头像路径（用于进度提示） */
        let localAvatar = ''

        // 头像：ImageUrl 保留远程地址（离线存档/重新下载用）；
        // ImagePath 记录本地落盘路径，展示层优先用本地、本地缺失才回退远程。
        // 【P0 修复】下载前先查本地（含旧命名 {姓名}.jpg），已存在则跳过，不再二次下载。
        if (wantImage) {
          const local = imagePathService.syncActorLocalPath(actor.ActorID, actor.ActorName)
          if (local.path) fields.ImagePath = local.path
        }

        // 头像候选按「头像源优先 + 站内质量降序」排列，逐个尝试直到成功
        const candidates = ((r.imageUrls?.length ? r.imageUrls : (r.imageUrl ? [r.imageUrl] : [])))
          .filter((u: string) => !!u).slice(0, 4)
        if (candidates.length) {
          // 沿用 consider() 的语义：不覆盖已有有效值；覆盖模式下抓到空值也不写
          if (candidates[0]) {
            const canWrite = override
              ? !isDefaultField('ImageUrl', candidates[0])
              : isDefaultField('ImageUrl', (actor as any).ImageUrl)
            if (canWrite) fields.ImageUrl = candidates[0]
          }
          if (wantImage) {
            for (const url of candidates) {
              if (actorSyncAbort) break
              try {
                const res = await downloadService.downloadActorImage({
                  actorId: actor.ActorID,
                  actorName: actor.ActorName,
                  url,
                  ext: extFromUrl(url),
                  headers: header.headers,
                  proxy: header.proxy,
                  onError: (m) => logService.warn('ActorIPC', `[头像下载] ${actor.ActorName}: ${m}`),
                })
                if (res.ok) {
                  if (!res.skipped) imageCount++
                  if (res.path) { fields.ImagePath = res.path; localAvatar = res.path }
                  break // 首个可用头像即止（已存在则 skipped，不重复下载）
                }
              } catch (e: any) {
                logService.warn('ActorIPC', `[头像下载异常] ${actor.ActorName}: ${e?.message || e}`)
              }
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
          imagePath: localAvatar || fields.ImagePath || '',
        })
        emit({
          phase: 'item', current: i + 1, total, name: actor.ActorName,
          ok: Object.keys(fields).length > 0,
          message: Object.keys(fields).length
            ? `已更新 ${Object.keys(fields).length} 项${localAvatar ? '，头像已就绪（本地）' : (r.imageUrl && wantImage ? '，头像已下载' : '')}`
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

  /** 取消当前正在进行的演员同步（立即中止在途请求 + 主循环下一轮停止） */
  ipcHandle(ipcMain, 'actor:cancel', async (): Promise<{ ok: boolean }> => {
    actorSyncAbort = true
    actorSyncController?.abort() // 立即中止在途的 net 请求，避免再等数十秒超时
    return { ok: true }
  })

  // ========== 演员详情 / 编辑 / 新增 / 删除 ==========

  /**
   * 演员详情：基本信息 + 作品数 + 关联影片
   * 头像返回 imagePath（本地）/ imageUrl（远程）两份，渲染层优先用本地
   */
  ipcHandle(ipcMain, 'actor:get', async (
    _e, params?: { actorId?: number; dbId?: number },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const actorId = Number(params?.actorId) || 0
      if (!actorId) return { ok: false, error: 'actorId required' }
      const db = DBConnection.getDatasDB()
      const repo = new ActorRepo(db)
      const actor = repo.getById(actorId)
      if (!actor) return { ok: false, error: '演员不存在' }

      // 头像本地路径：DB 有记录就用；没有则重新探测磁盘并回写（兼容手动拷入的图片）
      let imagePath = String((actor as any).ImagePath || '')
      if (!imagePath) {
        imagePath = imagePathService.syncActorLocalPath(actorId, actor.ActorName).path
      }

      const dbId = Number(params?.dbId) || 0
      // 【P0 修复】作品数只统计有本地路径的有效影片（无路径脏数据无法播放）
      const countSql = `SELECT COUNT(*) AS c FROM metadata_to_actor m2a
        INNER JOIN metadata m ON m.DataID=m2a.DataID WHERE m2a.ActorID=? AND ${VALID_VIDEO_SQL('m')}`
        + (dbId ? ' AND m.DBId=?' : '')
      const cnt = dbId
        ? (db.prepare(countSql).get(actorId, dbId) as { c: number })
        : (db.prepare(countSql).get(actorId) as { c: number })

      return {
        ok: true,
        data: { ...actor, ImagePath: imagePath, VideoCount: Number(cnt?.c ?? 0) },
      }
    } catch (e: any) {
      logService.error('ActorIPC', `[actor:get] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 新增演员（手动录入）
   * 同名已存在时返回既有 ID，避免重复建卡
   */
  ipcHandle(ipcMain, 'actor:create', async (
    _e, params?: { name?: string } & Record<string, any>,
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const name = String(params?.name ?? params?.ActorName ?? '').trim()
      if (!name) return { ok: false, error: '演员姓名不能为空' }
      const db = DBConnection.getDatasDB()
      const repo = new ActorRepo(db)
      const exist = repo.getByName(name)
      if (exist) {
        return { ok: false, error: `演员「${name}」已存在`, data: { actorId: exist.ActorID } }
      }
      const fields: Record<string, any> = {}
      for (const k of EDITABLE_FIELDS) {
        if (params?.[k] === undefined) continue
        fields[k] = params[k]
      }
      fields.ActorName = name
      // 头像本地路径：若用户手填了本地路径，校验后入库
      const actorId = repo.getOrCreate(name, fields)
      // getOrCreate 在已存在时会忽略 init，这里补一次显式更新
      delete (fields as any).ActorName
      if (Object.keys(fields).length) {
        try { repo.update(actorId, fields) } catch (e: any) {
          logService.warn('ActorIPC', `[actor:create] 字段写入失败：${e?.message || e}`)
        }
      }
      const created = repo.getById(actorId)
      return { ok: true, data: created }
    } catch (e: any) {
      logService.error('ActorIPC', `[actor:create] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 编辑演员信息（白名单字段） */
  ipcHandle(ipcMain, 'actor:update', async (
    _e, params?: { actorId?: number; fields?: Record<string, any> },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const actorId = Number(params?.actorId) || 0
      if (!actorId) return { ok: false, error: 'actorId required' }
      const db = DBConnection.getDatasDB()
      const repo = new ActorRepo(db)
      const exist = repo.getById(actorId)
      if (!exist) return { ok: false, error: '演员不存在' }

      const input = params?.fields || {}
      const fields: Record<string, any> = {}
      for (const k of EDITABLE_FIELDS) {
        if (input[k] === undefined) continue
        fields[k] = input[k]
      }
      // 改名时做重名校验
      const newName = String(fields.ActorName ?? '').trim()
      if (newName && newName !== exist.ActorName) {
        const dup = repo.getByName(newName)
        if (dup && dup.ActorID !== actorId) return { ok: false, error: `演员「${newName}」已存在` }
        fields.ActorName = newName
      }
      if (!Object.keys(fields).length) return { ok: true, data: repo.getById(actorId) }
      repo.update(actorId, fields)
      return { ok: true, data: repo.getById(actorId) }
    } catch (e: any) {
      logService.error('ActorIPC', `[actor:update] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 删除演员（同时解除与影片的关联） */
  ipcHandle(ipcMain, 'actor:delete', async (
    _e, params?: { actorIds?: number[] },
  ): Promise<{ ok: boolean; data?: { deleted: number }; error?: string }> => {
    try {
      const ids = (params?.actorIds || []).map(Number).filter(Boolean)
      if (!ids.length) return { ok: false, error: 'actorIds required' }
      const db = DBConnection.getDatasDB()
      const repo = new ActorRepo(db)
      repo.deleteByIds(ids)
      return { ok: true, data: { deleted: ids.length } }
    } catch (e: any) {
      logService.error('ActorIPC', `[actor:delete] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 演员参演影片（用于详情面板「作品列表」） */
  ipcHandle(ipcMain, 'actor:videos', async (
    _e, params?: { actorId?: number; dbId?: number; page?: number; pageSize?: number },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const actorId = Number(params?.actorId) || 0
      if (!actorId) return { ok: false, error: 'actorId required' }
      const db = DBConnection.getDatasDB()
      const dbId = Number(params?.dbId) || 0
      const page = Math.max(1, Number(params?.page) || 1)
      const pageSize = Math.max(1, Math.min(200, Number(params?.pageSize) || 60))

      // 【P0 修复】只返回有本地路径的有效影片
      const where = [VALID_VIDEO_SQL('m'), 'm2a.ActorID=@actorId']
      const args: Record<string, any> = { actorId, lm: pageSize, of: (page - 1) * pageSize }
      if (dbId) { where.push('m.DBId=@dbId'); args.dbId = dbId }
      const ws = `WHERE ${where.join(' AND ')}`

      // COUNT(DISTINCT)：一部片可能有多条 metadata_video，避免重复计数
      const totalRow = db.prepare(`
        SELECT COUNT(DISTINCT m.DataID) AS c FROM metadata_to_actor m2a
        INNER JOIN metadata m ON m.DataID=m2a.DataID ${ws}
      `).get(args) as { c: number }

      const rows = db.prepare(`
        SELECT m.DataID, m.Title, m.ReleaseDate, m.ReleaseYear, m.Rating, m.Grade, m.Path,
               v.VID, v.ImageUrls, v.WebUrl
        FROM metadata_to_actor m2a
        INNER JOIN metadata m ON m.DataID=m2a.DataID
        LEFT JOIN metadata_video v ON v.DataID=m.DataID
        ${ws}
        ORDER BY m.DataID DESC LIMIT @lm OFFSET @of
      `).all(args) as any[]

      return { ok: true, data: { total: Number(totalRow?.c ?? 0), list: rows } }
    } catch (e: any) {
      logService.error('ActorIPC', `[actor:videos] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 修复本地图片路径：把磁盘上已存在、但库里没记录的图片路径补写进库
   * 用于升级前已下载过的图片 / 手动拷入的图片 / 刮削中断留下的缺口
   */
  ipcHandle(ipcMain, 'images:syncLocalPaths', async (
    _e, params?: { dbId?: number; dataIds?: number[]; force?: boolean; actors?: boolean },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const videos = imagePathService.backfillVideos({
        dbId: params?.dbId, dataIds: params?.dataIds,
        force: params?.force, onlyMissing: !params?.force,
      })
      let actors: { total: number; updated: number; withImage: number } | undefined
      if (params?.actors !== false) {
        actors = imagePathService.backfillActors({ force: params?.force, onlyMissing: !params?.force })
      }
      return { ok: true, data: { videos, actors } }
    } catch (e: any) {
      logService.error('ActorIPC', `[images:syncLocalPaths] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
