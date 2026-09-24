// video.ipc.ts：视频列表/详情/增删改 IPC
import type { IpcMain } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { DBConnection } from '../db/connection'
import { VALID_VIDEO_SQL } from '../db/video-scope'
import { findDuplicates } from '../services/duplicate-service'
import { MetadataRepo as _MetadataRepoCls } from '../db/repositories/metadata.repo'
import { MetadataVideoRepo as _MetadataVideoRepoCls } from '../db/repositories/metadata-video.repo'
import type { MetadataRepo } from '../db/repositories/metadata.repo'
import type { MetadataVideoRepo } from '../db/repositories/metadata-video.repo'
import type { VideoListQuery } from '../../src/types/video'
import { resolveImagePath, findImageWithExt, getImageTypeDir } from '../utils/path-resolver'
import { logService } from '../services/log-service'
import { imagePathService, LOCAL_KEYS, parseImageUrls } from '../services/image-path-service'
import { ImageType, PathType } from '../types/enums'
import { ConfigService } from '../services/config-service'

export function registerVideoIpc(ipcMain: IpcMain): void {
  function getRepos() {
    const db = DBConnection.getDatasDB()
    return {
      db,
      metadataRepo: new _MetadataRepoCls(db) as MetadataRepo,
      videoRepo: new _MetadataVideoRepoCls(db) as MetadataVideoRepo,
    }
  }

  /**
   * 给影片行补上自定义标签 LabelList。
   * 背景：详情页的标签写入 metadata_to_label 关联表，而 metadata 表自身的 Label 字段是另一处数据；
   * 列表/详情查询不会自动带出关联表，若不显式补，详情页新增的标签在卡片上永远为空、两边不一致。
   */
  function attachLabelLists(rows: any[]): void {
    const valid = (rows || []).filter(r => Number(r?.DataID) > 0)
    if (!valid.length) return
    const ids = valid.map(r => Number(r.DataID))
    try {
      const db = DBConnection.getDatasDB()
      const ph = ids.map(() => '?').join(',')
      const tagRows = db.prepare(
        `SELECT DataID, LabelName FROM metadata_to_label WHERE DataID IN (${ph}) ORDER BY DataID ASC, id ASC`
      ).all(...ids) as { DataID: number; LabelName: string }[]
      const map = new Map<number, string[]>()
      for (const r of tagRows) {
        const key = Number(r.DataID)
        const arr = map.get(key)
        if (arr) arr.push(String(r.LabelName))
        else map.set(key, [String(r.LabelName)])
      }
      for (const r of valid) r.LabelList = map.get(Number(r.DataID)) || []
    } catch { /* 补标签失败不影响列表本身 */ }
  }

  ipcMain.handle('video:list', async (_e, params: Partial<VideoListQuery> & {
    dbId?: number; page?: number; pageSize?: number;
    /** 是否顺带修复缺失的本地图片路径（默认 true） */
    repairLocalPaths?: boolean;
  }) => {
    try {
      if (typeof params.dbId !== 'number') return { ok: false, error: 'dbId required' }
      const { metadataRepo } = getRepos()
      const q: VideoListQuery = {
        dbId: params.dbId,
        dataType: params.dataType ?? 0,
        page: params.page ?? 1,
        pageSize: params.pageSize ?? 20,
        keyword: params.keyword,
        sortField: params.sortField ?? 'v.VID',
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
        classify: params.classify,
        classifyValue: params.classifyValue,
        actorName: params.actorName,
        // 默认隐藏无本地路径记录（迁移脏数据），显式 hideNoPath=false 才展示全部
        hideNoPath: params.hideNoPath !== false,
        // 刮削信息筛选：scraped=有刮削信息 / unscraped=无刮削信息（残缺）
        scraped: params.scraped,
        // 收藏/观看筛选
        favNot: params.favNot,
        watched: params.watched,
      }
      const result = metadataRepo.list(q)

      // 【P0 修复】本地图片路径入库：库里没记录但磁盘上已有图的，补齐 *_local 键
      // 只处理当前页且仅补空缺，命中后下次不再探测（syncVideoLocalPaths 内部有 updated 判定）
      try {
        if (params.repairLocalPaths !== false && Array.isArray(result?.list)) {
          for (const row of result.list as any[]) {
            const dataId = Number(row?.DataID)
            if (!dataId) continue
            const urls = parseImageUrls(row?.ImageUrls)
            if (urls[LOCAL_KEYS.big] && urls[LOCAL_KEYS.small]) continue
            const out = imagePathService.syncVideoLocalPaths(dataId, { force: false })
            // 回填内存行，保证本次列表就能用上本地路径（无需等下次刷新）
            if (out.urls) row.ImageUrls = JSON.stringify(out.urls)
          }
        }
      } catch { /* 修复失败不影响列表本身 */ }

      // 补自定义标签：卡片要展示详情页维护的标签，必须从 metadata_to_label 关联表带出
      try { attachLabelLists(result?.list as any[]) } catch { /* 补标签失败不影响列表本身 */ }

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
      // 详情页同样要读到 metadata_to_label 的标签（与列表口径一致）
      try { if (v) attachLabelLists([v]) } catch { /* 补标签失败不影响详情本身 */ }
      return { ok: !!v, data: v, error: v ? undefined : 'Not found' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 详情页需要的本地图片清单
   * 对应原版 Window_Details.xaml 的 BigImage + ThumbGrid(ExtraImage / ScreenShot)
   *
   * 【修复】DetailsView 的 screenshots 数组此前从未被赋值，缩略图带永远不显示；
   *        底部的「封面/截图」切换也没接任何数据。这里统一从落盘目录读取。
   *
   * @returns file:// URL（main.ts 已设 webSecurity:false，渲染层可直接用于 <img src>）
   */
  ipcMain.handle('video:images', async (_e, id: string | number) => {
    const dataId = typeof id === 'string' ? parseInt(id, 10) : id
    if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
    try {
      const db = DBConnection.getDatasDB()
      const row = db.prepare(`
        SELECT m.Path, m.Hash, v.VID, v.ImageUrls
        FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID
        WHERE m.DataID=?
      `).get(dataId) as { Path: string; Hash: string; VID: string; ImageUrls: string } | undefined
      if (!row) return { ok: false, error: 'Not found' }

      const vid = (row.VID || '').trim()
      const hash = (row.Hash || '').trim()
      const videoPath = row.Path || ''
      const nameKey = vid || hash
      if (!nameKey) return { ok: true, data: { big: '', small: '', extra: [], screenshot: [], gif: '' } }

      // 图片存储模式（C# Settings.PicPathMode）
      let pathType: PathType = PathType.RelativeToApp
      try {
        const n = Number(ConfigService.get('WindowConfig.Settings.PicPathMode', PathType.RelativeToApp))
        if (!isNaN(n)) pathType = n as PathType
      } catch { /* 用默认 */ }

      const toUrl = (p: string): string => p ? 'file:///' + p.replace(/\\/g, '/') : ''

      /** 按候选扩展名模糊定位单张图（海报/缩略图/GIF） */
      const pick = (imageType: ImageType): string => {
        const base = resolveImagePath({ pathType, imageType, vid, hash, videoPath, ext: '' })
        if (!base) return ''
        const found = findImageWithExt(base)
        return found ? toUrl(found) : ''
      }

      /** 列出目录内图片（预览图：ExtraPic/{VID}/；截图：ScreenShot/ 下以 VID 开头） */
      const listDir = (dir: string, prefix?: string): string[] => {
        try {
          if (!fs.existsSync(dir)) return []
          return fs.readdirSync(dir)
            .filter(f => /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(f))
            .filter(f => !prefix || f.toLowerCase().startsWith(prefix.toLowerCase()))
            .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
            .map(f => toUrl(path.join(dir, f)))
        } catch {
          return []
        }
      }

      const dataDir = videoPath ? path.dirname(videoPath) : ''
      // 预览图：C# video.GetExtraImage() = ExtraPic/{VID}/
      const extraDir = path.join(getImageTypeDir(pathType, ImageType.Preview, dataDir), nameKey)
      // 截图：ScreenShot/ 下以 VID 打头（ScreenShot.cs 命名 {VID}_ScreenShot-01.jpg）
      const shotDir = getImageTypeDir(pathType, ImageType.ScreenShot, dataDir)

      return {
        ok: true,
        data: {
          big: pick(ImageType.Big),
          small: pick(ImageType.Small),
          extra: listDir(extraDir),
          screenshot: listDir(shotDir, nameKey),
          gif: pick(ImageType.Gif),
        },
      }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 详情页「上一部 / 下一部」：同库内按 DataID 排序的相邻两条
   * 独立详情窗口是新的渲染进程，拿不到主窗口的 pinia 列表，因此由主进程查询。
   */
  ipcMain.handle('video:neighbors', async (_e, id: string | number) => {
    const dataId = typeof id === 'string' ? parseInt(id, 10) : id
    if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
    try {
      const db = DBConnection.getDatasDB()
      const row = db.prepare(`SELECT DBId FROM metadata WHERE DataID=?`).get(dataId) as { DBId: number } | undefined
      if (!row) return { ok: true, data: { prev: null, next: null } }
      // 翻页作用域必须与主列表一致：只遍历「有效视频」（有本地路径 + 所在磁盘在线）。
      // 否则会把不可播放的脏数据（无 Path / 移动硬盘已拔除）也算进总数与相邻的「上一部/下一部」，
      // 表现为「共 2621 部」而实际能播放只有 1192 部。
      const scope = VALID_VIDEO_SQL('m')
      const prev = db.prepare(`
        SELECT m.DataID, v.VID, m.Title FROM metadata m
        LEFT JOIN metadata_video v ON v.DataID=m.DataID
        WHERE m.DBId=? AND ${scope} AND m.DataID<? ORDER BY m.DataID DESC LIMIT 1
      `).get(row.DBId, dataId) as any
      const next = db.prepare(`
        SELECT m.DataID, v.VID, m.Title FROM metadata m
        LEFT JOIN metadata_video v ON v.DataID=m.DataID
        WHERE m.DBId=? AND ${scope} AND m.DataID>? ORDER BY m.DataID ASC LIMIT 1
      `).get(row.DBId, dataId) as any
      // 当前是第几部 / 共多少部（用于详情页顶部翻页器显示进度），口径与主列表统一
      const totalRow = db.prepare(
        `SELECT COUNT(*) AS c FROM metadata m WHERE m.DBId=? AND ${scope}`
      ).get(row.DBId) as { c: number } | undefined
      const beforeRow = db.prepare(
        `SELECT COUNT(*) AS c FROM metadata m WHERE m.DBId=? AND ${scope} AND m.DataID<=?`
      ).get(row.DBId, dataId) as { c: number } | undefined
      const total = Number(totalRow?.c || 0)
      const index = Math.min(total, Math.max(1, Number(beforeRow?.c || 1)))
      return { ok: true, data: { prev: prev ?? null, next: next ?? null, index, total } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 详情页「跳至第 N 部」：以当前影片所在的库为准，按 DataID 顺序取第 index 条。
   * index 为 1-based，超出范围返回失败（前端会提示并不跳转）。
   */
  ipcMain.handle('video:atIndex', async (_e, id: string | number, index: number) => {
    const dataId = typeof id === 'string' ? parseInt(id, 10) : id
    if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
    const target = Math.max(1, Math.floor(Number(index) || 1))
    try {
      const db = DBConnection.getDatasDB()
      const row = db.prepare(`SELECT DBId FROM metadata WHERE DataID=?`).get(dataId) as { DBId: number } | undefined
      if (!row) return { ok: false, error: 'video not found' }
      const hit = db.prepare(`
        SELECT m.DataID FROM metadata m
         WHERE m.DBId=? AND ${VALID_VIDEO_SQL('m')}
         ORDER BY m.DataID LIMIT 1 OFFSET ?
      `).get(row.DBId, target - 1) as { DataID: number } | undefined
      if (!hit) return { ok: false, error: 'index out of range' }
      return { ok: true, data: { DataID: hit.DataID, index: target } }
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

  /** 标记/取消标记影片「不需要同步」（右键菜单 → 扫描新增将跳过 HideSync=1 的影片） */
  ipcMain.handle('video:setHideSync', async (_e, id: string | number, hide: boolean) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      const { metadataRepo } = getRepos()
      metadataRepo.update(dataId, { HideSync: hide ? 1 : 0 })
      return { ok: true, data: metadataRepo.getById(dataId) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 设置影片标签（全量覆盖 metadata_to_label） */
  ipcMain.handle('video:setLabels', async (_e, id: string | number, labels: string[]) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      const db = DBConnection.getDatasDB()
      const tx = db.transaction(() => {
        db.prepare('DELETE FROM metadata_to_label WHERE DataID=?').run(dataId)
        for (const l of (labels || [])) {
          const name = (l || '').trim()
          if (name) db.prepare('INSERT OR IGNORE INTO metadata_to_label (DataID, LabelName) VALUES (?,?)').run(dataId, name)
        }
      })
      tx()
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 列出库内已存在的标签（去重 + 各自影片数），供详情页「添加标签」时快速复用，
   * 避免同一个标签被打出多种写法。只统计有效影片（DataType=0 且有本地路径）。
   */
  ipcMain.handle('label:list', async (_e, params?: { dbId?: number }) => {
    try {
      const db = DBConnection.getDatasDB()
      const dbId = Number((params as any)?.dbId) || 0
      const rows = dbId
        ? db.prepare(`
            SELECT l2m.LabelName AS name, COUNT(*) AS count FROM metadata_to_label l2m
            INNER JOIN metadata m ON m.DataID=l2m.DataID
            WHERE ${VALID_VIDEO_SQL('m')} AND m.DBId=?
            GROUP BY l2m.LabelName ORDER BY count DESC, name ASC
          `).all(dbId) as { name: string; count: number }[]
        : db.prepare(`
            SELECT l2m.LabelName AS name, COUNT(*) AS count FROM metadata_to_label l2m
            INNER JOIN metadata m ON m.DataID=l2m.DataID
            WHERE ${VALID_VIDEO_SQL('m')}
            GROUP BY l2m.LabelName ORDER BY count DESC, name ASC
          `).all() as { name: string; count: number }[]
      return { ok: true, data: rows }
    } catch (e: any) {
      logService.error('VideoIPC', `[label:list] 异常：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 加入自定义「清单」（基于 datas 库自定义表 custom_list 持久化） */
  ipcMain.handle('video:addToList', async (_e, id: string | number, listName: string) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      const name = (listName || '').trim()
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      if (!name) return { ok: false, error: 'listName required' }
      const db = DBConnection.getDatasDB()
      db.prepare('CREATE TABLE IF NOT EXISTS custom_list (DataID INTEGER NOT NULL, ListName TEXT NOT NULL, PRIMARY KEY (DataID, ListName))').run()
      db.prepare('INSERT OR IGNORE INTO custom_list (DataID, ListName) VALUES (?,?)').run(dataId, name)
      return { ok: true }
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

  /** 查重：按番号（VID）/ 文件 Hash 找出库内重复条目（只查不改） */
  ipcMain.handle('video:findDuplicates', async (_e, params?: { dbId?: number; mode?: 'vid' | 'hash' | 'both' }) => {
    try {
      const dbId = Number(params?.dbId) || 0
      if (!dbId) return { ok: false, error: 'dbId required' }
      const mode = params?.mode === 'vid' || params?.mode === 'hash' ? params.mode : 'both'
      const groups = findDuplicates(dbId, mode)
      return { ok: true, data: groups }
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

  /**
   * 分类浏览聚合：返回 { name, count }[]（类型/系列/工作室/导演/标签/出版商）
   * 供 LabelBrowser 展示真实分类（此前因 video.classify 未实现而显示假数据）
   */
  ipcMain.handle('video:classify', async (_e, params: { dbId?: number; classify?: string }) => {
    try {
      const dbId = Number(params?.dbId) || 0
      const classify = params?.classify
      if (!dbId || !classify) return { ok: false, error: 'dbId & classify required' }
      const db = DBConnection.getDatasDB()
      const out: { name: string; count: number }[] = []
      if (classify === 'Genre') {
        // 类型以空格分隔存储，按空格切分后聚合（只统计有本地路径的有效影片）
        const rows = db.prepare(`SELECT Genre FROM metadata WHERE DBId=? AND ${VALID_VIDEO_SQL('')} AND Genre<>''`).all(dbId) as { Genre: string }[]
        const map = new Map<string, number>()
        for (const r of rows) {
          for (const g of (r.Genre || '').split(/\s+/).map(s => s.trim()).filter(Boolean)) {
            map.set(g, (map.get(g) || 0) + 1)
          }
        }
        for (const [name, count] of map) out.push({ name, count })
      } else if (classify === 'Label') {
        const rows = db.prepare(`
          SELECT l.LabelName AS name, COUNT(*) AS count
          FROM metadata_to_label l JOIN metadata m ON m.DataID=l.DataID
          WHERE ${VALID_VIDEO_SQL('m')} AND m.DBId=? GROUP BY l.LabelName ORDER BY count DESC
        `).all(dbId) as { name: string; count: number }[]
        for (const r of rows) out.push({ name: r.name, count: Number(r.count) })
      } else {
        const col =
          classify === 'Series' ? 'Series' :
          classify === 'Studio' ? 'Studio' :
          classify === 'Director' ? 'Director' :
          classify === 'Publisher' ? 'Publisher' : ''
        if (!col) return { ok: false, error: 'unknown classify: ' + classify }
        const rows = db.prepare(`
          SELECT v.${col} AS name, COUNT(*) AS count
          FROM metadata m JOIN metadata_video v ON v.DataID=m.DataID
          WHERE ${VALID_VIDEO_SQL('m')} AND m.DBId=? AND v.${col}<>'' GROUP BY v.${col} ORDER BY count DESC
        `).all(dbId) as { name: string; count: number }[]
        for (const r of rows) out.push({ name: r.name, count: Number(r.count) })
      }
      return { ok: true, data: out }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
