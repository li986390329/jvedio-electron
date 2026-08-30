// ScrapeTask：单条影片的完整刮削链路
//   抓取信息 → 校验写库 → 存 ImageUrls/DataCode/NFO → 海报 → 缩略图 → 演员头像 → 预览图
// 对标 C#：Core/Net/DownLoadTask.cs:411-498（DoWork 七步）+ Video.cs:713（ParseDictInfo）
//
// 与 C# 的实现差异（有意为之）：
// - C# 用外部 DLL 插件 + 反射 ParseDictInfo（按属性名匹配 dict key），
//   这里用 Node 原生插件 + 显式字段映射，避免依赖属性名巧合。
//   ⚠️ C# 的反射写法会静默丢弃 dict 中的 "Year"（Video/MetaData 上叫 ReleaseYear），这里显式映射。
// - 延迟/进度/取消语义照搬 C#。

import * as path from 'path'
import * as fs from 'fs'
import { AbstractTask } from './task/task-dispatcher'
import { crawlerService, type CrawlerResult, type CrawlerHeader, type WebType } from './crawler-service'
import { downloadService, type DownloadConfig } from './download-service'
import { ConfigService } from './config-service'
import { logService } from './log-service'
import { DBConnection } from '../db/connection'
import { MetadataRepo as _MetadataRepoCls } from '../db/repositories/metadata.repo'
import { ActorRepo as _ActorRepoCls } from '../db/repositories/actor.repo'
import { UrlCodeRepo as _UrlCodeRepoCls } from '../db/repositories/url-code.repo'
import { resolveImagePath, getImageTypeDir, ensureImageDir } from '../utils/path-resolver'
import { ImageType, PathType } from '../types/enums'
import { saveNfo } from './nfo-service'

// ========== 防封延迟（C# DownLoadTask.cs:45-51 Delay 类，精确数值）==========
const DELAY = {
  INFO: 3000,          // 抓取信息后
  EXTRA_IMAGE: 500,    // 每张预览图之间
  BIG_IMAGE: 50,
  SMALL_IMAGE: 50,
  RANDOM_MAX: 3000,    // 任务结束后随机 0-3000ms（DownLoadTask.cs:494）
}

/** C# Video.ToDownload()（Video.cs:485-493）：判断这条是否还需要刮削 */
function toDownload(v: ScrapeVideoRow, downloadWhenTitleNull: boolean): boolean {
  if (downloadWhenTitleNull) return !v.Title
  return !v.Title || !v.WebUrl || !v.ImageUrls
}

/** 从 URL 取扩展名（C# Path.GetExtension(imageUrl)） */
function extFromUrl(url: string, fallback = '.jpg'): string {
  const m = url.match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i)
  return m ? ('.' + m[1].toLowerCase()) : fallback
}

/** metadata + metadata_video 联表行 */
export interface ScrapeVideoRow {
  DataID: number
  DBId: number
  Title: string
  Path: string
  Hash: string
  ReleaseDate?: string
  ReleaseYear?: number
  Rating?: number
  Genre?: string
  Country?: string
  VID?: string
  Series?: string
  Director?: string
  Studio?: string
  Duration?: number
  SubSection?: string
  ImageUrls?: string
  WebType?: string
  WebUrl?: string
}

export interface ScrapeTaskOptions {
  dataId: number
  dbId: number
  vid?: string
  webType?: WebType
  overrideInfo?: boolean      // 强制覆盖（C# DownloadConfig.OverrideInfo）
  downloadPreview?: boolean   // 是否下载预览图（C# DownloadPreview）
}

export interface ScrapeTaskResult {
  dataId: number
  vid: string
  title?: string
  skippedInfo: boolean        // 信息已存在，仅补图
  poster: boolean
  thumbnail: boolean
  actors: number              // 入库演员数
  actorImages: number
  previews: number
}

export class ScrapeTask extends AbstractTask {
  dataId: number
  dbId: number
  vid: string
  webType?: WebType
  overrideInfo: boolean
  downloadPreview: boolean
  result?: ScrapeTaskResult

  /** 信息已写库（对应 C# onDownloadSuccess），UI 可据此刷新卡片 */
  onInfoSaved?: (dataId: number) => void
  /** 单张预览图落盘（对应 C# onDownloadPreview） */
  onPreviewDownloaded?: (dataId: number, filePath: string) => void

  constructor(opts: ScrapeTaskOptions, id?: string) {
    super(id)
    this.dataId = opts.dataId
    this.dbId = opts.dbId
    this.vid = (opts.vid || '').trim()
    this.webType = opts.webType
    this.overrideInfo = opts.overrideInfo ?? false
    this.downloadPreview = opts.downloadPreview ?? false
    this.title = `刮削: ${this.vid || '#' + this.dataId}`
  }

  // ========== 工具 ==========
  private async sleep(ms: number): Promise<void> {
    this.checkStatus()
    await new Promise<void>(r => setTimeout(r, ms))
    this.checkStatus()
  }

  private readDownloadConfig(): DownloadConfig {
    try {
      const cfg = ConfigService.read('DownloadConfig')
      return { ...downloadService.getConfig(), ...cfg }
    } catch {
      return downloadService.getConfig()
    }
  }

  private repos() {
    const db = DBConnection.getDatasDB()
    return {
      db,
      metadataRepo: new _MetadataRepoCls(db) as InstanceType<typeof _MetadataRepoCls>,
      actorRepo: new _ActorRepoCls(db) as InstanceType<typeof _ActorRepoCls>,
      urlCodeRepo: new _UrlCodeRepoCls(db) as InstanceType<typeof _UrlCodeRepoCls>,
    }
  }

  /** 图片根目录模式（C# Settings.PicPathMode） */
  private pathType(): PathType {
    try {
      const n = Number(ConfigService.get('WindowConfig.Settings.PicPathMode', PathType.RelativeToApp))
      return isNaN(n) ? PathType.RelativeToApp : (n as PathType)
    } catch {
      return PathType.RelativeToApp
    }
  }

  /** 统一下载入口：带上爬虫 Header + 代理，失败时记日志（C# downLoader.DownloadImage） */
  private async fetchImage(
    url: string, savePath: string, headers: Record<string, string> | undefined,
    proxy: CrawlerHeader['proxy'], label: string,
  ): Promise<boolean> {
    if (!savePath) { this.log(`${label} 保存路径为空，跳过`); return false }
    return downloadService.downloadImage({
      url, savePath, headers, proxy,
      onError: (msg) => this.log(`${label} 下载失败：${url} => ${msg}`),
    })
  }

  private imgPath(imageType: ImageType, vid: string, hash: string, ext: string, videoPath: string): string {
    return resolveImagePath({
      pathType: this.pathType(),
      imageType,
      vid,
      hash,
      videoPath,
      ext,
    })
  }

  // ========== 第 2 步：校验并写库（C# CheckDataInfo，DownLoadTask.cs:345-409）==========
  private async checkDataInfo(video: ScrapeVideoRow, dict: CrawlerResult): Promise<void> {
    const { metadataRepo, urlCodeRepo } = this.repos()

    // 校验：必须有 Title（C# DownLoadTask.cs:360）
    if (!dict.Title) {
      throw new Error(dict.error || '刮削结果缺少 Title，判定为失败')
    }

    const fields: Record<string, any> = {}
    if (dict.Title) fields.Title = dict.Title
    if (dict.ReleaseDate) fields.ReleaseDate = dict.ReleaseDate
    // ⚠️ C# 反射写法会丢弃 Year（实体上叫 ReleaseYear），这里显式映射
    const year = dict.Year
      ?? (dict.ReleaseDate ? parseInt(dict.ReleaseDate.slice(0, 4), 10) : NaN)
    if (year && year >= 1900) fields.ReleaseYear = year
    if (dict.Rating !== undefined && !isNaN(dict.Rating)) fields.Rating = dict.Rating
    if (dict.Genre && dict.Genre.length) fields.Genre = dict.Genre.join(' ')
    if (dict.Country) fields.Country = dict.Country

    // metadata_video 字段
    if (dict.Series) fields.Series = dict.Series
    if (dict.Director) fields.Director = dict.Director
    if (dict.Studio) fields.Studio = dict.Studio
    if (dict.Duration) fields.Duration = dict.Duration
    if (dict.WebUrl) fields.WebUrl = dict.WebUrl
    if (dict.WebType) fields.WebType = dict.WebType

    // ImageUrls（C# Video.ParseImageUrlFromDict，Video.cs:741-759）
    // 同时写两套键：C# 原版 PascalCase + 渲染层 video.utils.ts:39-44 读取的小写键
    const merged = this.mergeImageUrls(video.ImageUrls, dict)
    fields.ImageUrls = JSON.stringify(merged)

    metadataRepo.update(this.dataId, fields)

    // DataCode → common_url_code（C# DownLoadTask.cs:390-398）
    if (dict.DataCode && dict.WebType) {
      urlCodeRepo.setMapping(video.VID || this.vid, dict.DataCode, dict.WebType, 'video')
    }

    this.log(`已写库：Title=${dict.Title} 字段数=${Object.keys(fields).length}`)
    logService.info('ScrapeTask', `[写库] DataID=${this.dataId} VID=${this.vid} Title=${dict.Title}`)

    // 保存 NFO（C# video.SaveNfo()，受 Settings.SaveInfoToNFO 控制）
    await this.saveNfoIfEnabled()
  }

  /** 合并已有 ImageUrls 与本次抓取结果 */
  private mergeImageUrls(existing: string | undefined, dict: CrawlerResult): Record<string, unknown> {
    let base: Record<string, unknown> = {}
    if (existing) {
      try {
        const parsed = JSON.parse(existing)
        if (parsed && typeof parsed === 'object') base = parsed
      } catch { /* 旧数据非 JSON，忽略 */ }
    }
    if (dict.BigImageUrl) { base.BigImageUrl = dict.BigImageUrl; base.bigimage = dict.BigImageUrl }
    if (dict.SmallImageUrl) { base.SmallImageUrl = dict.SmallImageUrl; base.smallimage = dict.SmallImageUrl }
    if (dict.ExtraImageUrl?.length) { base.ExtraImageUrl = dict.ExtraImageUrl; base.extraimage = dict.ExtraImageUrl }
    if (dict.ActressImageUrl?.length) { base.ActressImageUrl = dict.ActressImageUrl; base.actress = dict.ActressImageUrl }
    if (dict.ActorNames?.length) { base.ActorNames = dict.ActorNames; base.actor = dict.ActorNames }
    return base
  }

  /** 从 dict 取图片地址，dict 为空/缺字段时回落到 video.ImageUrls（C# GetInfoFromExist，DownLoadTask.cs:500-524） */
  private pickImages(dict: CrawlerResult | null, video: ScrapeVideoRow): {
    big: string; small: string; extra: string[]; actress: string[]; actorNames: string[]
  } {
    let stored: Record<string, any> = {}
    if (video.ImageUrls) {
      try { stored = JSON.parse(video.ImageUrls) || {} } catch { stored = {} }
    }
    const arr = (v: unknown): string[] => Array.isArray(v) ? v.filter(x => typeof x === 'string') : []
    return {
      big: (dict?.BigImageUrl as string) || stored.BigImageUrl || stored.bigimage || '',
      small: (dict?.SmallImageUrl as string) || stored.SmallImageUrl || stored.smallimage || '',
      extra: arr(dict?.ExtraImageUrl?.length ? dict.ExtraImageUrl : (stored.ExtraImageUrl || stored.extraimage)),
      actress: arr(dict?.ActressImageUrl?.length ? dict.ActressImageUrl : (stored.ActressImageUrl || stored.actress)),
      actorNames: arr(dict?.ActorNames?.length ? dict.ActorNames : (stored.ActorNames || stored.actor)),
    }
  }

  private async saveNfoIfEnabled(): Promise<void> {
    try {
      const enabled = ConfigService.get('WindowConfig.Settings.SaveInfoToNFO', false)
      if (!enabled) return
      const { db } = this.repos()
      const ok = saveNfoForDataId(db, this.dataId)
      if (ok) this.log('已保存 NFO')
      else this.log('NFO 保存失败（可能视频文件不存在）')
    } catch (e: any) {
      this.log(`NFO 保存异常：${e?.message || e}`)
    }
  }

  // ========== 主流程（C# DoWork，DownLoadTask.cs:411-498）==========
  protected async doWork(): Promise<void> {
    const { metadataRepo, actorRepo } = this.repos()
    const cfg = this.readDownloadConfig()
    downloadService.setConfig(cfg)

    this.setProgress(0, '1. 开始同步信息')

    // ① 取实体（C# videoMapper.SelectVideoByID）
    const video = metadataRepo.getById(this.dataId) as unknown as ScrapeVideoRow | undefined
    if (!video) throw new Error(`不存在 DataID=${this.dataId} 的资源`)

    const vid = (this.vid || video.VID || '').trim()
    if (!vid) throw new Error('同步信息需要 VID')
    this.vid = vid
    this.title = `刮削: ${vid}`

    const videoPath = video.Path || ''
    const hash = video.Hash || ''
    const downloadWhenTitleNull = this.readBool('WindowConfig.Settings.DownloadWhenTitleNull', false)

    // ② 抓取信息（C# GetDataInfo）
    let dict: CrawlerResult | null = null
    let header: CrawlerHeader = crawlerService.buildDefaultHeader()
    let skippedInfo = false

    if (this.overrideInfo || toDownload(video, downloadWhenTitleNull)) {
      this.setProgress(0, `1. 开始同步信息: ${vid}`)
      const r = this.webType
        ? await crawlerService.fetch(this.webType, { vid, header })
        : await crawlerService.autoFetch(vid, header)
      if (!r.success) throw new Error(r.error || '刮削失败')

      dict = r
      // 后续图片下载复用爬虫返回的 Header（C# headerCallBack，VideoDownLoader.cs:84）
      // 站点下发的 cookie 需要带上，否则 javbus 等防盗链站点会 403
      if (r.Header && Object.keys(r.Header).length) {
        header = { ...header, headers: { ...(header.headers || {}), ...r.Header } }
      }
      for (const l of r.logs || []) this.log(l)

      await this.sleep(DELAY.INFO)
      // ③ 校验 + 写库 + DataCode + NFO（C# CheckDataInfo）
      this.setProgress(10, '2. 校验信息')
      await this.checkDataInfo(video, dict)
      this.onInfoSaved?.(this.dataId)
    } else {
      skippedInfo = true
      this.log('该资源信息已同步，跳过信息下载，仅补图')
      this.setProgress(10, '2. 信息已存在，跳过')
    }

    // 图片地址：优先本次抓取结果，回落已存的 ImageUrls
    const imgs = this.pickImages(dict, video)
    const reqHeaders = header.headers
    const reqProxy = header.proxy

    // ④ 海报（C# DownloadPoster，delay 50ms）
    let poster = false
    if (cfg.DownloadPoster && imgs.big) {
      this.setProgress(20, '3. 开始同步海报图')
      await this.sleep(DELAY.BIG_IMAGE)
      poster = await this.fetchImage(
        imgs.big,
        this.imgPath(ImageType.Big, vid, hash, extFromUrl(imgs.big), videoPath),
        reqHeaders, reqProxy, '海报')
    }
    this.setProgress(66, poster ? '3.1 同步海报图成功' : '3. 海报图跳过')

    this.checkStatus()

    // ⑤ 缩略图（C# DownloadThumbnail，delay 50ms）
    let thumbnail = false
    if (cfg.DownloadThumbNail && imgs.small) {
      this.setProgress(70, '4. 开始同步缩略图')
      await this.sleep(DELAY.SMALL_IMAGE)
      thumbnail = await this.fetchImage(
        imgs.small,
        this.imgPath(ImageType.Small, vid, hash, extFromUrl(imgs.small), videoPath),
        reqHeaders, reqProxy, '缩略图')
    }
    this.setProgress(77, thumbnail ? '4.1 同步缩略图成功' : '4. 缩略图跳过')

    this.checkStatus()

    // ⑥ 演员入库 + 头像（C# DownloadActors）
    let actors = 0
    let actorImages = 0
    if (cfg.DownloadActor && imgs.actorNames.length) {
      this.setProgress(80, '5. 开始同步演员')
      for (let i = 0; i < imgs.actorNames.length; i++) {
        this.checkStatus()
        const name = imgs.actorNames[i]
        if (!name || !name.trim()) continue
        const url = imgs.actress[i]
        const actorId = actorRepo.getOrCreate(name.trim(), url ? { ImageUrl: url } : undefined)
        actorRepo.linkActor(actorId, this.dataId)
        actors++
        if (url) {
          const savePath = this.imgPath(ImageType.Actor, name.trim(), '', extFromUrl(url), videoPath)
          const ok = await this.fetchImage(url, savePath, reqHeaders, reqProxy, `演员头像(${name})`)
          if (ok) actorImages++
        }
        this.setProgress(80 + Math.floor(((i + 1) / imgs.actorNames.length) * 8),
          `5. 演员 ${i + 1}/${imgs.actorNames.length}：${name}`)
      }
    }
    this.setProgress(88, `5. 演员完成（${actors} 位）`)

    this.checkStatus()

    // ⑦ 预览图（C# DownloadPreviews，delay 500ms/张）
    let previews = 0
    if (cfg.DownloadPreviewImage && this.downloadPreview && imgs.extra.length) {
      // C# video.GetExtraImage()：ExtraPic/{VID}/ 目录
      const dataDir = videoPath ? path.dirname(videoPath) : ''
      const extraRoot = getImageTypeDir(this.pathType(), ImageType.Preview, dataDir)
      const saveDir = path.join(extraRoot, vid)
      ensureImageDir(saveDir)
      for (let i = 0; i < imgs.extra.length; i++) {
        this.checkStatus()
        const url = imgs.extra[i]
        const savePath = path.join(saveDir, path.basename(url.split('?')[0]))
        if (fs.existsSync(savePath) && fs.statSync(savePath).size > 0) {
          previews++
          continue
        }
        const ok = await this.fetchImage(url, savePath, reqHeaders, reqProxy, `预览图 ${i + 1}/${imgs.extra.length}`)
        if (ok) {
          previews++
          this.onPreviewDownloaded?.(this.dataId, savePath)
        }
        await this.sleep(DELAY.EXTRA_IMAGE)
      }
      this.setProgress(95, `6. 预览图完成（${previews}/${imgs.extra.length}）`)
    } else if (!this.downloadPreview) {
      this.setProgress(95, '6. 未设置下载预览图')
    }

    this.result = {
      dataId: this.dataId,
      vid,
      title: dict?.Title || video.Title,
      skippedInfo,
      poster,
      thumbnail,
      actors,
      actorImages,
      previews,
    }

    // 任务完成后的随机延迟（C# DownLoadTask.cs:494，防封）
    await this.sleep(Math.floor(Math.random() * DELAY.RANDOM_MAX))
    this.setProgress(100, '7. 同步所有内容完成')
    this.log(`完成：海报=${poster} 缩略图=${thumbnail} 演员=${actors} 预览=${previews}`)
  }

  private readBool(key: string, def: boolean): boolean {
    try {
      const v = ConfigService.get(key, def)
      return v === undefined || v === null ? def : !!v
    } catch {
      return def
    }
  }
}

// ========== NFO 导出（按 DataID，供刮削流程与 IPC 共用）==========
// 修正：nfo.ipc.ts 旧实现查询了 actor/actor_relation/genre_relation 等本库不存在的表，
// 被 try/catch 吞成 false。这里改用实际 schema：metadata + metadata_video + actor_info/metadata_to_actor + metadata_to_label
export function saveNfoForDataId(db: any, dataId: number): boolean {
  try {
    const row = db.prepare(`
      SELECT m.Path, m.Title, m.ReleaseDate, m.ReleaseYear, m.Rating, m.Genre, m.Country,
             v.VID, v.Series, v.Director, v.Studio, v.Duration, v.Plot, v.Outline, v.WebUrl, v.WebType, v.ImageUrls
      FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DataID=?
    `).get(dataId) as any
    if (!row || !row.Path) return false

    const nfoPath = row.Path.replace(/\.[^.]+$/, '.nfo')

    const actors = db.prepare(`
      SELECT ai.ActorName AS name FROM metadata_to_actor m2a
      INNER JOIN actor_info ai ON ai.ActorID=m2a.ActorID
      WHERE m2a.DataID=? ORDER BY m2a.ID ASC
    `).all(dataId) as { name: string }[]

    const labels = db.prepare(
      `SELECT LabelName FROM metadata_to_label WHERE DataID=? ORDER BY ID ASC`
    ).all(dataId) as { LabelName: string }[]

    let poster = ''
    let thumb = ''
    if (row.ImageUrls) {
      try {
        const o = JSON.parse(row.ImageUrls)
        poster = o.bigimage || o.BigImageUrl || ''
        thumb = o.smallimage || o.SmallImageUrl || ''
      } catch { /* 忽略非 JSON */ }
    }

    return saveNfo(nfoPath, {
      title: row.Title || '',
      num: row.VID || '',
      set: row.Series || '',
      studio: row.Studio || '',
      maker: row.Studio || '',
      director: row.Director || '',
      year: row.ReleaseYear || undefined,
      release: row.ReleaseDate || '',
      premiered: row.ReleaseDate || '',
      runtime: row.Duration || undefined,
      plot: row.Plot || '',
      outline: row.Outline || '',
      rating: row.Rating || undefined,
      poster,
      thumb,
      webtype: row.WebType || '',
      actors: actors.length ? actors : undefined,
      genre: row.Genre ? String(row.Genre).split(/[,，、;；\/\s]+/).filter(Boolean) : undefined,
      label: labels.length ? labels.map(l => l.LabelName) : undefined,
    })
  } catch (e: any) {
    logService.warn('ScrapeTask', `NFO 导出失败 DataID=${dataId}：${e?.message || e}`)
    return false
  }
}
