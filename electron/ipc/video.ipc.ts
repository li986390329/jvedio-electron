// video.ipc.ts：视频列表/详情/增删改 IPC
import type { BrowserWindow, IpcMain } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { DBConnection } from '../db/connection'
import { VALID_VIDEO_SQL, splitMultiValue } from '../db/video-scope'
import { hasPictureExt } from '../utils/media-extensions'
import { findDuplicates } from '../services/duplicate-service'
import { MetadataRepo as _MetadataRepoCls } from '../db/repositories/metadata.repo'
import { MetadataVideoRepo as _MetadataVideoRepoCls } from '../db/repositories/metadata-video.repo'
import type { MetadataRepo } from '../db/repositories/metadata.repo'
import type { MetadataVideoRepo } from '../db/repositories/metadata-video.repo'
import type { VideoListQuery } from '../../src/types/video'
import { resolveImagePath, findImageWithExt, getImageTypeDir } from '../utils/path-resolver'
import { logService } from '../services/log-service'
import { recordWatched } from '../services/watch-state.service'
import { imagePathService, LOCAL_KEYS, parseImageUrls } from '../services/image-path-service'
import { ImageType, PathType } from '../types/enums'
import { ConfigService } from '../services/config-service'
import { locateInBrowse, browseAt } from '../services/detail-browse.service'
import type { BrowseRow } from '../services/detail-browse.service'
import { ipcHandle } from '../utils/ipc-utils'

export function registerVideoIpc(
  ipcMain: IpcMain,
  getMainWindow: () => BrowserWindow | null = () => null,
): void {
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

  ipcHandle(ipcMain, 'video:list', async (_e, params: Partial<VideoListQuery> & {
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
        releaseDateFrom: params.releaseDateFrom,
        releaseDateTo: params.releaseDateTo,
        gradeFrom: params.gradeFrom,
        gradeTo: params.gradeTo,
        filterField: params.filterField,
        filterValue: params.filterValue,
        classify: params.classify,
        classifyValue: params.classifyValue,
        // 自定义清单（custom_list.ListName）：侧栏「我的清单」点进来时的筛选。
        // 【坑】此前这里逐字段重建 q，漏掉 listName —— 前端 filters 里有值、
        // 后端永远收不到，表现为「点了清单却显示整库」。凡是新增筛选项都必须
        // 同步补进这个字面量，否则前端有、后端无。
        listName: params.listName,
        actorName: params.actorName,
        // 文件大小区间（字节）：前端以 MB 输入并已换算，repo 直接比 m.Size
        sizeFrom: params.sizeFrom,
        sizeTo: params.sizeTo,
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

  ipcHandle(ipcMain, 'video:get', async (_e, id: string | number) => {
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
  ipcHandle(ipcMain, 'video:images', async (_e, id: string | number) => {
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
            .filter(f => hasPictureExt(f))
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

      // 截图有两种落盘形态，必须都认：
      //   新版：ScreenShot/{VID}_ScreenShot-01.jpg（散落在根目录、按 VID 前缀过滤）
      //   旧版：ScreenShot/{VID}/ScreenShot-00.jpg（每个番号一个子目录）
      // 只认前者会让旧数据整类显示「没有截图」（实测 1212 部里 1204 部被误判）。
      let shots = listDir(shotDir, nameKey)
      if (!shots.length) shots = listDir(path.join(shotDir, nameKey))

      return {
        ok: true,
        data: {
          big: pick(ImageType.Big),
          small: pick(ImageType.Small),
          extra: listDir(extraDir),
          screenshot: shots,
          gif: pick(ImageType.Gif),
        },
      }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 详情页「上一部 / 下一部」。
   *
   * 优先走「主窗口网格当前的排序 + 筛选」（detail-browse.service 复现的有序序列），
   * 这样用户看到的网格是按番号倒序 / 评分排序 / 某个演员筛选时，翻页就按同样的顺序走，
   * 而不是按入库顺序（DataID）跳到一部毫不相干的片子上。
   *
   * 只有没有上下文（从演员窗口打开详情）、或当前影片已不在网格结果里
   * （打开详情后主窗口改了筛选 / 换了库）时，才回退到「同库按 DataID 顺序」的旧逻辑。
   */
  ipcHandle(ipcMain, 'video:neighbors', async (_e, id: string | number) => {
    const dataId = typeof id === 'string' ? parseInt(id, 10) : id
    if (isNaN(dataId)) return { ok: false, error: 'invalid id' }

    // ① 网格序列命中：顺序、总数、邻居全部以网格为准
    try {
      const hit = locateInBrowse(dataId)
      if (hit) {
        const pack = (r: BrowseRow | null) => (r ? { DataID: Number(r.DataID), VID: r.VID || '', Title: r.Title || '' } : null)
        return {
          ok: true,
          data: { prev: pack(hit.prev), next: pack(hit.next), index: hit.index, total: hit.total, scoped: true },
        }
      }
    } catch { /* 定位失败不影响下面的兜底 */ }

    // ② 兜底：同库按 DataID 顺序
    try {
      const db = DBConnection.getDatasDB()
      const row = db.prepare(`SELECT DBId FROM metadata WHERE DataID=?`).get(dataId) as { DBId: number } | undefined
      if (!row) return { ok: true, data: { prev: null, next: null } }
      // 翻页作用域必须与主列表一致：只遍历「有效视频」（有本地路径 + 所在磁盘在线）。
      // 否则会把不可播放的脏数据（无 Path / 移动硬盘已拔除）也算进总数与相邻的「上一部/下一部」，
      // 表现为「共 2621 部」而实际能播放只有 1192 部。
      //
      // 【兜底】若当前影片自己就不在有效集合里（例如它所在磁盘已离线），
      // 仍用有效集合算邻居就会自相矛盾：prev/next 来自一个「不含当前影片」的集合，
      // 极端情况下会同时为空（显示成「已是第一部」+「已是最后一部」）。
      // 这时退化为同库全部影片，保证翻页集合一定包含当前这条。
      const currentValid = db.prepare(
        `SELECT 1 AS x FROM metadata m WHERE m.DataID=? AND ${VALID_VIDEO_SQL('m')}`
      ).get(dataId)
      const scope = currentValid ? VALID_VIDEO_SQL('m') : `m.DataType=0`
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
      return { ok: true, data: { prev: prev ?? null, next: next ?? null, index, total, scoped: false } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 详情页「跳至第 N 部」：与 video:neighbors 同一口径 ——
   * 有网格上下文时按网格顺序取第 N 条，否则按同库 DataID 顺序。
   * index 为 1-based，超出范围返回失败（前端会提示并不跳转）。
   */
  ipcHandle(ipcMain, 'video:atIndex', async (_e, id: string | number, index: number) => {
    const dataId = typeof id === 'string' ? parseInt(id, 10) : id
    if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
    const target = Math.max(1, Math.floor(Number(index) || 1))

    // ① 网格序列：与网格里看到的第 N 个一致
    try {
      const hit = browseAt(target)
      if (hit) return { ok: true, data: { DataID: hit.DataID, index: hit.index } }
    } catch { /* 落到兜底 */ }

    // ② 兜底：同库按 DataID 顺序
    try {
      const db = DBConnection.getDatasDB()
      const row2 = db.prepare(`SELECT DBId FROM metadata WHERE DataID=?`).get(dataId) as { DBId: number } | undefined
      if (!row2) return { ok: false, error: 'video not found' }
      // 与 video:neighbors 保持同一口径（含「当前影片不在有效集合内」时的退避）
      const currentValid = db.prepare(
        `SELECT 1 AS x FROM metadata m WHERE m.DataID=? AND ${VALID_VIDEO_SQL('m')}`
      ).get(dataId)
      const scope = currentValid ? VALID_VIDEO_SQL('m') : `m.DataType=0`
      const hit = db.prepare(`
        SELECT m.DataID FROM metadata m
         WHERE m.DBId=? AND ${scope}
         ORDER BY m.DataID LIMIT 1 OFFSET ?
      `).get(row2.DBId, target - 1) as { DataID: number } | undefined
      if (!hit) return { ok: false, error: 'index out of range' }
      return { ok: true, data: { DataID: hit.DataID, index: target } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'video:update', async (_e, id: string | number, data: Record<string, any>) => {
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
  ipcHandle(ipcMain, 'video:setHideSync', async (_e, id: string | number, hide: boolean) => {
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
  ipcHandle(ipcMain, 'video:setLabels', async (_e, id: string | number, labels: string[]) => {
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
  ipcHandle(ipcMain, 'label:list', async (_e, params?: { dbId?: number }) => {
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

  /**
   * 自定义清单表：建表 + 补列。
   * 【坑】老库里 custom_list 是两列版本（DataID, ListName），而
   *       CREATE TABLE IF NOT EXISTS 对已存在的表什么都不做 —— 只建不补的话，
   *       带 AddDate 的 INSERT 会抛 no column named AddDate，整个「加入清单」静默失效。
   *       所以建完必须再按 PRAGMA table_info 幂等补列（schema 的 EXTRA_COLUMNS
   *       只覆盖启动时那一次，这里是 IPC 路径上的即时兜底）。
   */
  function ensureCustomList(db: any): void {
    db.prepare(`CREATE TABLE IF NOT EXISTS custom_list (
      DataID INTEGER NOT NULL, ListName TEXT NOT NULL, AddDate TEXT,
      PRIMARY KEY (DataID, ListName)
    )`).run()
    try {
      const cols = (db.prepare('PRAGMA table_info(custom_list)').all() as { name: string }[])
        .map(r => r.name)
      if (!cols.includes('AddDate')) db.exec('ALTER TABLE custom_list ADD COLUMN AddDate TEXT')
    } catch { /* 补列失败不阻塞：没有 AddDate 也能存，只是少一个排序依据 */ }
  }

  /** 加入自定义「清单」（基于 datas 库自定义表 custom_list 持久化） */
  ipcHandle(ipcMain, 'video:addToList', async (_e, id: string | number, listName: string) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      const name = (listName || '').trim()
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      if (!name) return { ok: false, error: 'listName required' }
      const db = DBConnection.getDatasDB()
      ensureCustomList(db)
      db.prepare('INSERT OR IGNORE INTO custom_list (DataID, ListName, AddDate) VALUES (?,?,?)')
        .run(dataId, name, new Date().toISOString().slice(0, 19).replace('T', ' '))
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 移出自定义清单（取消勾选） */
  ipcHandle(ipcMain, 'video:removeFromList', async (_e, id: string | number, listName: string) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      const name = (listName || '').trim()
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      if (!name) return { ok: false, error: 'listName required' }
      const db = DBConnection.getDatasDB()
      ensureCustomList(db)
      db.prepare('DELETE FROM custom_list WHERE DataID=? AND ListName=?').run(dataId, name)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 列出库内所有自定义清单（名称 + 影片数）。
   * 【背景】此前只有 addToList 一条写入通路，没有任何读取/查询入口 ——
   *        用户把影片加进清单后，界面上再也找不到它在哪个清单、也看不回来。
   *        这里给出清单总览，侧栏据此渲染「我的清单」导航组。
   */
  ipcHandle(ipcMain, 'video:listLists', async (_e, params?: { dbId?: number }) => {
    try {
      const dbId = Number(params?.dbId) || 0
      const db = DBConnection.getDatasDB()
      ensureCustomList(db)
      // LEFT JOIN：允许「空清单」（建了还没装片，占一条 DataID=0 的哨兵行）也出现在侧栏。
      // 用 INNER JOIN 会让空清单直接消失，用户刚建完就找不到。
      // 计数只算有效影片（有本地路径 / 磁盘在线），与列表口径一致。
      const rows = db.prepare(`
        SELECT cl.ListName AS name, COUNT(m.DataID) AS count
        FROM custom_list cl
        LEFT JOIN metadata m ON m.DataID=cl.DataID
          AND ${VALID_VIDEO_SQL('m')} AND (?=0 OR m.DBId=?)
        GROUP BY cl.ListName
        ORDER BY count DESC, name ASC
      `).all(dbId, dbId) as { name: string; count: number }[]
      return { ok: true, data: rows.map(r => ({ name: String(r.name), count: Number(r.count) })) }
    } catch (e: any) {
      return { ok: false, data: [], error: e?.message || String(e) }
    }
  })

  /**
   * 新建一个（空的）清单。
   * custom_list 的主键是 (DataID, ListName)，没有独立清单表，
   * 因此「空清单」用一条 DataID=0 的哨兵行占位 —— DataID 从 1 起自增，
   * 0 永远不会撞上真实影片，计数时自然为 0。
   */
  ipcHandle(ipcMain, 'video:createList', async (_e, name: string) => {
    try {
      const n = (name || '').trim()
      if (!n) return { ok: false, error: 'name required' }
      const db = DBConnection.getDatasDB()
      ensureCustomList(db)
      db.prepare('INSERT OR IGNORE INTO custom_list (DataID, ListName, AddDate) VALUES (0,?,?)')
        .run(n, new Date().toISOString().slice(0, 19).replace('T', ' '))
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 某部影片当前所在的全部清单名（供「管理清单」对话框回显勾选） */
  ipcHandle(ipcMain, 'video:listsOf', async (_e, id: string | number) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      if (isNaN(dataId)) return { ok: false, data: [], error: 'invalid id' }
      const db = DBConnection.getDatasDB()
      ensureCustomList(db)
      const rows = db.prepare('SELECT ListName FROM custom_list WHERE DataID=? ORDER BY ListName')
        .all(dataId) as { ListName: string }[]
      return { ok: true, data: rows.map(r => String(r.ListName)) }
    } catch (e: any) {
      return { ok: false, data: [], error: e?.message || String(e) }
    }
  })

  /** 重命名清单（批量改 ListName） */
  ipcHandle(ipcMain, 'video:renameList', async (_e, oldName: string, newName: string) => {
    try {
      const from = (oldName || '').trim()
      const to = (newName || '').trim()
      if (!from || !to) return { ok: false, error: 'name required' }
      const db = DBConnection.getDatasDB()
      ensureCustomList(db)
      const r = db.prepare('UPDATE OR IGNORE custom_list SET ListName=? WHERE ListName=?').run(to, from)
      return { ok: true, data: { changed: Number(r?.changes || 0) } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 删除整个清单（只解除关联，不动影片本身） */
  ipcHandle(ipcMain, 'video:deleteList', async (_e, name: string) => {
    try {
      const n = (name || '').trim()
      if (!n) return { ok: false, error: 'name required' }
      const db = DBConnection.getDatasDB()
      ensureCustomList(db)
      const r = db.prepare('DELETE FROM custom_list WHERE ListName=?').run(n)
      return { ok: true, data: { removed: Number(r?.changes || 0) } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'video:delete', async (_e, ids: string | number | (string | number)[]) => {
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
  ipcHandle(ipcMain, 'video:findDuplicates', async (_e, params?: { dbId?: number; mode?: 'vid' | 'hash' | 'both' }) => {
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

  ipcHandle(ipcMain, 'video:insert', async (_e, data: { meta: Record<string, any>; video?: Record<string, any> }) => {
    try {
      if (!data?.meta || typeof data.meta !== 'object') return { ok: false, error: 'meta required' }
      const { metadataRepo } = getRepos()
      const id = metadataRepo.insert(data.meta, data.video || {})
      return { ok: true, data: { DataID: id, ...data.meta, ...data.video } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'video:toggleFavorite', async (_e, id: string | number, fav: boolean) => {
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

  /**
   * 手动标记已看（留给将来「右键 → 标记已看」这类显式操作）。
   *
   * ⚠ 自动链路**不走这里**：内置播放器起播且进度 >0 时由 mpv-service 直接调
   * watch-state.service.recordWatched()，因为「打开详情页 / 打开播放窗口」都不算看过。
   * 两处共用同一个写入口，避免 SQL 与判定口径分叉。
   * 写库成功后广播 video:watched，主窗口就地更新缓存的列表角标。
   */
  ipcHandle(ipcMain, 'video:markWatched', async (_e, id: string | number) => {
    try {
      const dataId = typeof id === 'string' ? parseInt(id, 10) : id
      if (isNaN(dataId)) return { ok: false, error: 'invalid id' }
      const payload = recordWatched(dataId)
      if (!payload) return { ok: false, error: 'DataID 不存在或写库失败' }
      try {
        const win = getMainWindow()
        if (win && !win.isDestroyed()) win.webContents.send('video:watched', payload)
      } catch { /* 广播失败不影响已经写库的结果 */ }
      return { ok: true, data: payload }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 分类浏览聚合：返回 { name, count }[]（类型/系列/工作室/导演/标签/出版商）
   * 供 LabelBrowser 展示真实分类（此前因 video.classify 未实现而显示假数据）
   */
  ipcHandle(ipcMain, 'video:classify', async (_e, params: { dbId?: number; classify?: string }) => {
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
          // 必须与侧栏计数（stats:side 的 AllGenreCount）用同一份拆分规则，
          // 否则「侧栏写 193 个、点进来只有 189 项」这种对不上账的问题还会再犯
          for (const g of splitMultiValue(r.Genre)) map.set(g, (map.get(g) || 0) + 1)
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
