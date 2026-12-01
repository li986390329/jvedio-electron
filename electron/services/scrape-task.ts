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
import { downloadService, type DownloadConfig, type DownloadImageResult } from './download-service'
import { imagePathService } from './image-path-service'
import { actorProfileEmpty, buildActorFields, lookupNamesOf } from './actor-sync-service'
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

/**
 * 判断这次失败是否应计入「当天 3 次上限」。
 * 计入：番号查不到，以及站点/插件不支持（如 FC2 用 library 刮削）——都属当天无需再试的请求；
 * 不计入：网络错误、超时、403 等临时故障，仍可继续重试。
 * 当天累计 3 次后置 HideSync=1，次日自动恢复请求。
 */
function isDailyFailure(msg: string): boolean {
  const m = (msg || '').toLowerCase()
  return /未找到|不存在|not found|404|no (result|match)|无匹配|无结果|invalid vid|无效(的)?vid|未检索到|not supported|不支持|not implemented|不可用/.test(m)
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
  /** 演员资料未同步时是否自动补齐（默认取设置项 WindowConfig.Settings.AutoSyncActorInfo，缺省 true） */
  autoSyncActorInfo?: boolean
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
  /** 本次自动补齐了资料的演员数（演员档案原先为空） */
  actorProfiles: number
  previews: number
  /** 海报本地路径（已落盘或命中本地缓存） */
  posterPath?: string
  /** 缩略图本地路径 */
  thumbnailPath?: string
}

export class ScrapeTask extends AbstractTask {
  dataId: number
  dbId: number
  vid: string
  webType?: WebType
  overrideInfo: boolean
  downloadPreview: boolean
  /** 演员档案为空时是否自动补齐资料 */
  autoSyncActorInfo: boolean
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
    this.autoSyncActorInfo = opts.autoSyncActorInfo ?? true
    this.title = `刮削: ${this.vid || '#' + this.dataId}`
  }

  /** 持久化载荷：断点续传/重新刮削都要用到 */
  get payload(): any {
    return {
      dataId: this.dataId,
      dbId: this.dbId,
      vid: this.vid,
      webType: this.webType,
      overrideInfo: this.overrideInfo,
      downloadPreview: this.downloadPreview,
      autoSyncActorInfo: this.autoSyncActorInfo,
    }
  }

  // ========== 工具 ==========
  private async sleep(ms: number): Promise<void> {
    this.checkStatus()
    await new Promise<void>(r => setTimeout(r, ms))
    this.checkStatus()
  }

  /** 当天失败达到该次数后，当天不再请求（次日自动恢复） */
  private static readonly MAX_SCRAPE_FAILS = 3

  /**
   * 记录一次刮削失败：按「当天」累加 SyncFailCount，当天达到 MAX_SCRAPE_FAILS 才置 HideSync=1。
   *
   * 【语义】HideSync=1 表示「今天不再请求」，不是永久不同步：
   *  - 跨天首次失败时 SyncFailCount 重置为 1，HideSync 清零；
   *  - 扫描新增 / 批量刮削用 EFFECTIVE_HIDE_SQL 过滤，跨天自动重新入队；
   *  - 用户手动「重试已放弃」可在当天立即解封。
   * 失败日期用 SQLite 的 date('now','localtime')，与筛选 SQL 同一时钟，避免 UTC 跨日偏差。
   */
  private bumpSyncFail(): void {
    try {
      const db = DBConnection.getDatasDB()
      const row = db.prepare(`
        SELECT COALESCE(SyncFailCount,0) AS c, COALESCE(SyncFailDate,'') AS d,
               date('now','localtime') AS today
        FROM metadata WHERE DataID=?
      `).get(this.dataId) as { c: number; d: string; today: string } | undefined
      // 昨天（或老库无日期）的失败计数不算进今天
      const next = row?.d === row?.today ? Number(row?.c || 0) + 1 : 1
      const hide = next >= ScrapeTask.MAX_SCRAPE_FAILS ? 1 : 0
      db.prepare(`
        UPDATE metadata
           SET SyncFailCount=?, HideSync=?, SyncFailDate=date('now','localtime'),
               UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')
         WHERE DataID=?
      `).run(next, hide, this.dataId)
      if (hide) {
        logService.info('ScrapeTask', `[HideSync] DataID=${this.dataId} VID=${this.vid} 当天失败 ${next} 次，今天不再请求（次日自动恢复）`)
      } else {
        this.log(`刮削失败，今日累计失败 ${next}/${ScrapeTask.MAX_SCRAPE_FAILS} 次（达到上限后今天不再自动同步）`)
      }
    } catch (e: any) {
      this.log('记录刮削失败次数失败：' + (e?.message || e))
    }
  }

  /** 刮削成功：清零当天失败计数与「今天不再请求」标记 */
  private clearSyncFail(): void {
    try {
      const db = DBConnection.getDatasDB()
      db.prepare("UPDATE metadata SET SyncFailCount=0, HideSync=0, SyncFailDate='' WHERE DataID=?").run(this.dataId)
    } catch (e: any) {
      this.log('清零刮削失败计数失败：' + (e?.message || e))
    }
  }

  private readDownloadConfig(): DownloadConfig {
    let cfg: DownloadConfig
    try {
      cfg = { ...downloadService.getConfig(), ...ConfigService.read('DownloadConfig') }
    } catch {
      cfg = { ...downloadService.getConfig() }
    }
    // 【修复】用户在前端（扫描弹窗 / 右键同步）显式勾选「同时下载预览图」时，
    // 强制开启预览图下载，覆盖全局 DownloadConfig 中默认关闭的 DownloadPreviewImage，
    // 否则勾选不生效、预览图始终不下载。
    if (this.downloadPreview) cfg.DownloadPreviewImage = true
    return cfg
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
    return (await this.fetchImageWithPath(url, savePath, headers, proxy, label)).ok
  }

  /**
   * 同上，但额外返回最终落盘路径 + 是否命中本地缓存
   * 【P0 修复】downloadService 内部会先做「扩展名无关」的本地存在性检查，命中即跳过下载，
   * 因此这里拿到的 path 可能是已存在的旧文件，而不是本次 savePath。
   */
  private async fetchImageWithPath(
    url: string, savePath: string, headers: Record<string, string> | undefined,
    proxy: CrawlerHeader['proxy'], label: string,
  ): Promise<DownloadImageResult> {
    if (!savePath) {
      this.log(`${label} 保存路径为空，跳过`)
      return { ok: false, path: '', skipped: false, error: 'empty save path' }
    }
    const r = await downloadService.downloadImageWithPath({
      url, savePath, headers, proxy,
      onError: (msg) => this.log(`${label} 下载失败：${url} => ${msg}`),
    })
    if (r.skipped) this.log(`${label} 本地已存在，跳过下载：${r.path}`)
    return r
  }

  /**
   * 演员头像下载：统一走 downloadService.downloadActorImage
   * 【P0 修复】此前 scrape-task 用 resolveImagePath 落盘（RelativeToData 模式会落到视频目录），
   * 而 actor:sync 用 downloadService 落到 userData/Actresses，命名也不一致，
   * 导致同一演员头像被下载两遍。现在统一命名 + 下载前查本地。
   */
  private async fetchActorImage(
    actorId: number, actorName: string, url: string,
    headers: Record<string, string> | undefined, proxy: CrawlerHeader['proxy'],
  ): Promise<DownloadImageResult> {
    return downloadService.downloadActorImage({
      actorId, actorName, url,
      ext: extFromUrl(url),
      headers, proxy,
      onError: (msg) => this.log(`演员头像(${actorName}) 下载失败：${url} => ${msg}`),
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
    this.log(`开始刮削: DataID=${this.dataId} VID=${vid}${this.webType ? ` 站点=${this.webType}` : ' 自动选站'}${this.overrideInfo ? ' 强制覆盖' : ''}${this.downloadPreview ? ' 含预览图' : ''}`)

    const videoPath = video.Path || ''
    const hash = video.Hash || ''
    const downloadWhenTitleNull = this.readBool('WindowConfig.Settings.DownloadWhenTitleNull', false)

    // ② 抓取信息（C# GetDataInfo）
    let dict: CrawlerResult | null = null
    let header: CrawlerHeader = crawlerService.buildDefaultHeader()
    let skippedInfo = false

    if (this.overrideInfo || toDownload(video, downloadWhenTitleNull)) {
      this.setProgress(0, `1. 开始同步信息: ${vid}`)
      try {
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
      } catch (err: any) {
        // 查不到 / 站点不支持：累加当天失败次数，达 3 次后今天不再请求（次日自动恢复）。
        // 网络错误、超时等不计入，避免临时故障把影片挡在队列外。
        const msg = String(err?.message || err || '')
        if (isDailyFailure(msg)) {
          this.bumpSyncFail()
          this.log('已记录当天失败次数（达到 3 次后今天不再请求，次日自动恢复）')
        }
        throw err
      }

      await this.sleep(DELAY.INFO)
      // ③ 校验 + 写库 + DataCode + NFO（C# CheckDataInfo）
      this.setProgress(10, '2. 校验信息')
      await this.checkDataInfo(video, dict)
      // 刮削成功：清零失败计数并解除「不需要同步」标记
      this.clearSyncFail()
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
    let posterPath = ''
    if (cfg.DownloadPoster && imgs.big) {
      this.setProgress(20, '3. 开始同步海报图')
      await this.sleep(DELAY.BIG_IMAGE)
      const r = await this.fetchImageWithPath(
        imgs.big,
        this.imgPath(ImageType.Big, vid, hash, extFromUrl(imgs.big), videoPath),
        reqHeaders, reqProxy, '海报')
      poster = r.ok
      posterPath = r.path
    }
    this.setProgress(66, poster ? (posterPath ? '3.1 海报图就绪（本地）' : '3.1 同步海报图成功') : '3. 海报图跳过')

    this.checkStatus()

    // ⑤ 缩略图（C# DownloadThumbnail，delay 50ms）
    let thumbnail = false
    let thumbnailPath = ''
    if (cfg.DownloadThumbNail && imgs.small) {
      this.setProgress(70, '4. 开始同步缩略图')
      await this.sleep(DELAY.SMALL_IMAGE)
      const r = await this.fetchImageWithPath(
        imgs.small,
        this.imgPath(ImageType.Small, vid, hash, extFromUrl(imgs.small), videoPath),
        reqHeaders, reqProxy, '缩略图')
      thumbnail = r.ok
      thumbnailPath = r.path
    }
    this.setProgress(77, thumbnail ? (thumbnailPath ? '4.1 缩略图就绪（本地）' : '4.1 同步缩略图成功') : '4. 缩略图跳过')

    this.checkStatus()

    // ⑥ 演员入库 + 头像（C# DownloadActors）
    let actors = 0
    let actorImages = 0
    /** 本次入库的演员（带 ID，用于回填本地头像路径） */
    const actorEntries: { actorId: number; name: string }[] = []
    if (cfg.DownloadActor && imgs.actorNames.length) {
      this.setProgress(80, '5. 开始同步演员')
      for (let i = 0; i < imgs.actorNames.length; i++) {
        this.checkStatus()
        const name = imgs.actorNames[i]
        if (!name || !name.trim()) continue
        const url = imgs.actress[i]
        const actorId = actorRepo.getOrCreate(name.trim(), url ? { ImageUrl: url } : undefined)
        actorRepo.linkActor(actorId, this.dataId)
        actorEntries.push({ actorId, name: name.trim() })
        actors++
        if (url) {
          const r = await this.fetchActorImage(actorId, name.trim(), url, reqHeaders, reqProxy)
          if (r.ok && r.path) {
            actorImages++
            // 【P0 修复】头像本地路径入库，展示层优先用本地，避免再走远程防盗链地址
            try { actorRepo.update(actorId, { ImagePath: r.path }) } catch { /* 列缺失时静默 */ }
          }
        }
        this.setProgress(80 + Math.floor(((i + 1) / imgs.actorNames.length) * 8),
          `5. 演员 ${i + 1}/${imgs.actorNames.length}：${name}`)
      }
    }
    this.setProgress(88, `5. 演员完成（${actors} 位）`)

    this.checkStatus()

    // ⑥-b 演员资料自动补齐
    // 影片刮削只带来「演员名 + 影片页头像」，生日/身高/三围等档案字段仍然为空。
    // 这里检测每位演员的档案是否为空，为空则走多源聚合补一次（minnano/javdb/wikidata/gfriends/theporndb）。
    // 只对「档案完全空白」的演员触发，已部分同步的交给「演员页 → 同步演员信息」显式处理，
    // 避免每刮一部片都对每位演员跑一轮 5 站抓取而拖慢刮削。
    let actorProfiles = 0
    if (this.autoSyncActorInfo && actorEntries.length) {
      this.setProgress(88, '5.1 检查演员资料完整性…')
      for (const entry of actorEntries) {
        this.checkStatus()
        let actor: any
        try { actor = actorRepo.getById(entry.actorId) } catch { continue }
        if (!actor || !actorProfileEmpty(actor)) continue
        try {
          const ar = await crawlerService.fetchActor('auto', entry.name, header, {
            gender: Number(actor?.Gender) || 0,
            lookupNames: lookupNamesOf(actor),
            cacheDir: this.actorCacheDir(),
          })
          if (!ar.success) {
            this.log(`演员资料未命中：${entry.name}（${ar.error || '无结果'}）`)
            continue
          }
          const patch = buildActorFields(actor, ar, false)
          // 头像：影片页已给过一张就不重复下；没有则按聚合结果的候选地址补下
          const candidates = (ar.imageUrls?.length ? ar.imageUrls : (ar.imageUrl ? [ar.imageUrl] : []))
            .filter((u: string) => !!u).slice(0, 2)
          if (candidates.length) patch.ImageUrl = candidates[0]
          if (cfg.DownloadActor && candidates.length && !actor.ImagePath) {
            for (const url of candidates) {
              const rr = await this.fetchActorImage(entry.actorId, entry.name, url, reqHeaders, reqProxy)
              if (rr.ok) {
                if (rr.path) patch.ImagePath = rr.path
                break
              }
            }
          }
          if (Object.keys(patch).length) {
            try {
              actorRepo.update(entry.actorId, patch)
              actorProfiles++
              this.log(`演员资料已补齐：${entry.name}（${Object.keys(patch).length} 项）`)
            } catch (e: any) {
              this.log(`演员资料写库失败(${entry.name})：${e?.message || e}`)
            }
          }
        } catch (e: any) {
          this.log(`演员资料自动同步异常(${entry.name})：${e?.message || e}`)
        }
      }
      if (actorProfiles) this.setProgress(89, `5.2 已补齐 ${actorProfiles} 位演员资料`)
    }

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

    // ⑧ 本地图片路径回写数据库（P0 修复）
    //   此前 ImageUrls 只存远程 URL，渲染层被迫直接加载远程图（慢 / 易被防盗链 403），
    //   且磁盘上已有图片时也无法感知。这里把落盘结果写成 *_local 键，供展示层优先使用。
    try {
      // force=true：用本次刮削的磁盘结果覆盖旧的本地路径记录
      const synced = imagePathService.syncVideoLocalPaths(this.dataId, {
        actorList: actorEntries,
        force: true,
      })
      posterPath = synced.big || posterPath
      thumbnailPath = synced.small || thumbnailPath
    } catch (e: any) {
      this.log(`本地图片路径入库异常：${e?.message || e}`)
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
      actorProfiles,
      previews,
      posterPath,
      thumbnailPath,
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

  /** 演员源索引缓存目录（gFriends Filetree 落盘，避免每次全量拉取） */
  private actorCacheDir(): string {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { app } = require('electron')
      const base = app?.getPath?.('userData') || ''
      return base ? path.join(base, 'data', 'cache') : ''
    } catch {
      return ''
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
