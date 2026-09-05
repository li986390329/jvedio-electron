// ImagePathService：本地图片「存在性检查 + 路径入库」的统一入口
//
// 解决三个 P0 问题：
//  1. 刮削下载图片前，先检查本地是否已有该资源（扩展名无关 + 演员头像新旧命名兼容），有则跳过
//  2. 图片落盘（或命中本地缓存）后，把本地绝对路径写回数据库：
//     - 影片：metadata_video.ImageUrls 里的 bigimage_local / smallimage_local / actor_local
//     - 演员：actor_info.ImagePath
//  3. 展示层据此「优先本地路径，本地不存在再回退远程 URL」
//
// 对标 C#：原版靠约定路径直接读盘（Video.GetImagePath），没有入库这一步；
//          Electron 版渲染层无法直接访问文件系统，因此把本地路径落库，由渲染层转 file:// URL。

import * as path from 'path'
import { DBConnection } from '../db/connection'
import { ConfigService } from './config-service'
import { logService } from './log-service'
import {
  resolveImagePath, findExistingImageFile, resolveActorImage, isFileReady, normalizeExt,
} from '../utils/path-resolver'
import { ImageType, PathType } from '../types/enums'

/** ImageUrls JSON 中存放本地路径的键（与远程 bigimage/smallimage 并列，互不覆盖） */
export const LOCAL_KEYS = {
  big: 'bigimage_local',
  small: 'smallimage_local',
  /** { 演员名: 本地绝对路径 } */
  actor: 'actor_local',
} as const

export interface LocalImageKey {
  vid?: string
  hash?: string
  videoPath?: string
  pathType?: PathType
}

/** 读取图片存储模式（C# Settings.PicPathMode） */
export function readPathType(): PathType {
  try {
    const n = Number(ConfigService.get('WindowConfig.Settings.PicPathMode', PathType.RelativeToApp))
    return isNaN(n) ? PathType.RelativeToApp : (n as PathType)
  } catch {
    return PathType.RelativeToApp
  }
}

/**
 * 解析某类图片的本地绝对路径（已存在才返回，扩展名无关）
 * 封面/缩略图以 VID 为主键，VID 缺失时回落 Hash
 */
export function resolveLocalImage(imageType: ImageType, key: LocalImageKey): string {
  const pathType = key.pathType ?? readPathType()
  const vid = (key.vid || '').trim()
  const hash = (key.hash || '').trim()
  if (!vid && !hash) return ''
  const base = resolveImagePath({
    pathType,
    imageType,
    vid,
    hash,
    videoPath: key.videoPath || '',
    ext: '',
  })
  if (!base) return ''
  return findExistingImageFile(base)
}

/** 解析演员头像本地路径：{ActorID}_{姓名} 优先，兼容旧版 {姓名} / {ActorID} */
export function resolveLocalActorImage(actorId: number | string, actorName: string): string {
  return resolveActorImage(actorId, actorName).existing
}

/** 解析 ImageUrls JSON（坏数据返回 {}） */
export function parseImageUrls(raw: unknown): Record<string, any> {
  if (!raw) return {}
  if (typeof raw === 'object') return { ...(raw as Record<string, any>) }
  try {
    const o = JSON.parse(String(raw))
    return o && typeof o === 'object' ? o : {}
  } catch {
    return {}
  }
}

export interface VideoLocalPaths {
  big: string
  small: string
  /** { 演员名: 本地路径 } */
  actors: Record<string, string>
}

export interface SyncResult {
  updated: boolean
  big: string
  small: string
  actors: number
  /** 合并后的完整 ImageUrls 对象（供调用方直接回填，省一次读库） */
  urls?: Record<string, any>
}

export interface BackfillResult {
  total: number
  updated: number
  big: number
  small: number
  actorPaths: number
  actorsWithImage: number
}

export class ImagePathService {
  private static instance: ImagePathService | null = null
  private constructor() {}
  static getInstance(): ImagePathService {
    if (!ImagePathService.instance) ImagePathService.instance = new ImagePathService()
    return ImagePathService.instance
  }

  /**
   * 探测某影片在磁盘上实际存在的本地图片
   * （不写库，纯探测；actorNames 给定时顺带探测演员头像）
   */
  detectVideoImages(key: LocalImageKey, actorList: { actorId?: number; name: string }[] = []): VideoLocalPaths {
    const big = resolveLocalImage(ImageType.Big, key)
    const small = resolveLocalImage(ImageType.Small, key)
    const actors: Record<string, string> = {}
    for (const a of actorList) {
      const n = (a.name || '').trim()
      if (!n) continue
      const p = resolveLocalActorImage(a.actorId ?? '', n)
      if (p) actors[n] = p
    }
    return { big, small, actors }
  }

  /**
   * 把某影片的本地图片路径写回 metadata_video.ImageUrls（只补空缺，不覆盖已有值）
   * @param force true 时用磁盘最新结果覆盖已记录的本地路径
   */
  syncVideoLocalPaths(
    dataId: number,
    opts: { actorList?: { actorId?: number; name: string }[]; force?: boolean } = {},
  ): SyncResult {
    const db = DBConnection.getDatasDB()
    const row = db.prepare(`
      SELECT v.ImageUrls, m.Path, m.Hash, v.VID
      FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DataID=?
    `).get(dataId) as { ImageUrls?: string; Path?: string; Hash?: string; VID?: string } | undefined
    if (!row) return { updated: false, big: '', small: '', actors: 0 }

    const found = this.detectVideoImages(
      { vid: row.VID, hash: row.Hash, videoPath: row.Path },
      opts.actorList || [],
    )
    const urls = parseImageUrls(row.ImageUrls)
    let changed = false

    const put = (k: string, v: string): void => {
      if (!v) return
      if (urls[k] !== v && (opts.force || !urls[k])) { urls[k] = v; changed = true }
    }
    put(LOCAL_KEYS.big, found.big)
    put(LOCAL_KEYS.small, found.small)

    let actorCount = 0
    if (Object.keys(found.actors).length) {
      const merged = { ...(parseImageUrls(urls[LOCAL_KEYS.actor])), ...found.actors }
      const before = JSON.stringify(urls[LOCAL_KEYS.actor] || {})
      const after = JSON.stringify(merged)
      if (before !== after) { urls[LOCAL_KEYS.actor] = merged; changed = true }
      actorCount = Object.keys(merged).length
    }

    if (changed) {
      db.prepare(`UPDATE metadata_video SET ImageUrls=? WHERE DataID=?`).run(JSON.stringify(urls), dataId)
    }
    return { updated: changed, big: found.big, small: found.small, actors: actorCount, urls }
  }

  /** 写回演员头像的本地路径（actor_info.ImagePath） */
  syncActorLocalPath(actorId: number, actorName?: string, force = false): { updated: boolean; path: string } {
    const db = DBConnection.getDatasDB()
    const row = db.prepare(`SELECT ActorID, ActorName, ImagePath FROM actor_info WHERE ActorID=?`).get(actorId) as
      { ActorID: number; ActorName: string; ImagePath?: string } | undefined
    if (!row) return { updated: false, path: '' }
    if (row.ImagePath && isFileReady(row.ImagePath) && !force) {
      return { updated: false, path: row.ImagePath }
    }
    const found = resolveLocalActorImage(row.ActorID, actorName || row.ActorName)
    if (!found) return { updated: false, path: row.ImagePath || '' }
    if (row.ImagePath === found) return { updated: false, path: found }
    db.prepare(`UPDATE actor_info SET ImagePath=?, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE ActorID=?`)
      .run(found, actorId)
    return { updated: true, path: found }
  }

  /**
   * 批量回填：把磁盘上已存在、但数据库里还没记录的本地图片路径补写进库
   * 用于修复「升级前已下载过图片 / 手动拷入图片 / 刮削中断」产生的数据缺口
   */
  backfillVideos(params: { dbId?: number; dataIds?: number[]; force?: boolean; onlyMissing?: boolean } = {}): BackfillResult {
    const db = DBConnection.getDatasDB()
    const where: string[] = ['m.DataType=0']
    const args: any[] = []
    if (params.dbId) { where.push('m.DBId=?'); args.push(params.dbId) }
    if (params.dataIds?.length) {
      where.push(`m.DataID IN (${params.dataIds.map(() => '?').join(',')})`)
      args.push(...params.dataIds)
    }
    const rows = db.prepare(`
      SELECT m.DataID, m.Path, m.Hash, v.VID, v.ImageUrls
      FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID
      WHERE ${where.join(' AND ')}
    `).all(...args) as { DataID: number; Path?: string; Hash?: string; VID?: string; ImageUrls?: string }[]

    const res: BackfillResult = { total: rows.length, updated: 0, big: 0, small: 0, actorPaths: 0, actorsWithImage: 0 }

    for (const r of rows) {
      try {
        // onlyMissing：库里已记录过本地路径且文件仍在的，跳过（省一次 IO）
        if (params.onlyMissing && !params.force) {
          const urls = parseImageUrls(r.ImageUrls)
          const hasBig = !!urls[LOCAL_KEYS.big] && isFileReady(String(urls[LOCAL_KEYS.big]))
          const hasSmall = !!urls[LOCAL_KEYS.small] && isFileReady(String(urls[LOCAL_KEYS.small]))
          if (hasBig && hasSmall) continue
        }
        // 该影片关联的演员（用于回填演员头像路径）
        const actors = db.prepare(`
          SELECT ai.ActorID, ai.ActorName FROM actor_info ai
          INNER JOIN metadata_to_actor m2a ON m2a.ActorID=ai.ActorID
          WHERE m2a.DataID=?
        `).all(r.DataID) as { ActorID: number; ActorName: string }[]

        const out = this.syncVideoLocalPaths(r.DataID, {
          actorList: actors.map(a => ({ actorId: a.ActorID, name: a.ActorName })),
          force: params.force,
        })
        if (out.big) res.big++
        if (out.small) res.small++
        if (out.updated) res.updated++
        res.actorPaths += out.actors

        for (const a of actors) {
          const o = this.syncActorLocalPath(a.ActorID, a.ActorName, !!params.force)
          if (o.path) res.actorsWithImage++
        }
      } catch (e: any) {
        logService.warn('ImagePathService', `[backfill] DataID=${r.DataID} 失败：${e?.message || e}`)
      }
    }
    return res
  }

  /** 批量回填演员头像本地路径 */
  backfillActors(params: { force?: boolean; onlyMissing?: boolean } = {}): { total: number; updated: number; withImage: number } {
    const db = DBConnection.getDatasDB()
    const rows = db.prepare(`SELECT ActorID, ActorName, ImagePath FROM actor_info`).all() as
      { ActorID: number; ActorName: string; ImagePath?: string }[]
    let updated = 0
    let withImage = 0
    for (const r of rows) {
      try {
        if (params.onlyMissing && r.ImagePath && isFileReady(r.ImagePath) && !params.force) {
          withImage++
          continue
        }
        const o = this.syncActorLocalPath(r.ActorID, r.ActorName, !!params.force)
        if (o.updated) updated++
        if (o.path) withImage++
      } catch (e: any) {
        logService.warn('ImagePathService', `[backfill-actor] ${r.ActorName} 失败：${e?.message || e}`)
      }
    }
    return { total: rows.length, updated, withImage }
  }
}

export const imagePathService = ImagePathService.getInstance()

/** 从 URL 取扩展名（默认 .jpg） */
export function extFromUrl(url: string, fallback = '.jpg'): string {
  const m = String(url || '').match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i)
  return normalizeExt(m ? '.' + m[1] : '', fallback)
}

/** 绝对路径 → file:// URL（渲染层可直接用于 <img src>，main.ts 已设 webSecurity:false） */
export function toFileUrl(absPath: string): string {
  if (!absPath) return ''
  if (/^file:\/\//i.test(absPath)) return absPath
  return 'file:///' + encodeURI(path.resolve(absPath).replace(/\\/g, '/')).replace(/#/g, '%23')
}
