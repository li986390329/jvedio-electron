// DownloadService：图片下载服务层（封面/缩略图/演员头像/预览图）
// 来源：Core/Tasks/DownloadManager.cs + DownLoadTask
import * as path from 'path'
import * as fs from 'fs'
import { app } from 'electron'
import { downloadManager } from './task/download-manager'
import { HttpClient, type HttpClientOptions } from '../utils/http-client'
import { resolveImagePath, IMAGE_TYPE_DIRS, findExistingImageFile, resolveActorImage, normalizeExt, sanitizeFileName, getActorImageDir, getPicBaseDir } from '../utils/path-resolver'
import { ImageType, PathType } from '../types/enums'

export interface DownloadImageOptions {
  url: string
  savePath?: string
  vid?: string
  hash?: string
  videoPath?: string
  imageType?: ImageType
  fileName?: string
  headers?: Record<string, string>
  timeout?: number
  skipExist?: boolean
  pathType?: PathType
  proxy?: HttpClientOptions['proxy']
  onError?: (msg: string) => void
}

export interface DownloadImageResult {
  ok: boolean
  /** 最终文件所在路径（命中本地缓存时是已存在的文件，下载成功时是 savePath） */
  path: string
  /** true = 本地已存在，本次未发起网络请求 */
  skipped: boolean
  error?: string
}

export interface BatchDownloadResult {
  url: string
  savePath: string
  success: boolean
  error?: string
}

export interface DownloadConfig {
  DownloadInfo: boolean
  DownloadThumbNail: boolean
  DownloadPoster: boolean
  DownloadPreviewImage: boolean
  DownloadActor: boolean
  OverrideInfo: boolean
}

const DEFAULT_CONFIG: DownloadConfig = {
  DownloadInfo: true,
  DownloadThumbNail: true,
  DownloadPoster: true,
  DownloadPreviewImage: true,
  DownloadActor: true,
  OverrideInfo: false
}

// ========== 图片下载熔断（circuit breaker）==========
// 批量补全时，某些图床（如 pics.dmm.co.jp）在受限网络下会持续 SSL 握手失败。
// 此前每张图默认重试 3 次（retries:2），失败把 Chromium net 栈的握手错误刷满控制台。
// 这里按 host 统计连续失败：到达阈值后进入冷却期，期间该 host 的图片直接跳过，
// 既避免刷屏，也把失败的图床对补全进度的影响降到最低。成功一次即清零。
interface HostFailState { fails: number; until: number }
const hostFailMap = new Map<string, HostFailState>()
const HOST_FAIL_THRESHOLD = 5
const HOST_FAIL_COOLDOWN_MS = 5 * 60 * 1000

function hostOf(u: string): string {
  try { return new URL(u).host } catch { return '' }
}
function isHostBanned(host: string): boolean {
  if (!host) return false
  const h = hostFailMap.get(host)
  if (!h) return false
  if (h.until > Date.now()) return true
  hostFailMap.delete(host) // 冷却结束，重置重新评估
  return false
}
function recordHostResult(host: string, ok: boolean): void {
  if (!host) return
  if (ok) { hostFailMap.delete(host); return }
  const h = hostFailMap.get(host) || { fails: 0, until: 0 }
  h.fails++
  if (h.fails >= HOST_FAIL_THRESHOLD) h.until = Date.now() + HOST_FAIL_COOLDOWN_MS
  hostFailMap.set(host, h)
}

// RelativeToApp 模式下的图片目录（可在设置页迁移；默认 <userData>/data/pic）
function picDir(): string {
  return getPicBaseDir()
}

function resolveSavePath(opts: Required<Pick<DownloadImageOptions, 'imageType'>> & Partial<Omit<DownloadImageOptions, 'imageType'>>): string {
  if (opts.savePath) return opts.savePath
  const pathType = opts.pathType ?? PathType.RelativeToApp

  // 演员头像：统一落到全局 Actresses 目录（与 resolveActorImage 保持一致）
  if (opts.imageType === ImageType.Actor && opts.fileName) {
    const ext = normalizeExt(path.extname(opts.fileName))
    const nameNoExt = path.basename(opts.fileName, path.extname(opts.fileName))
    return path.join(getActorImageDir(), sanitizeFileName(nameNoExt) + ext)
  }

  // 预览图 / 截图：按 VID 分子目录（对应 C# video.GetExtraImage() = ExtraPic/{VID}/）
  // 【修复】此前直接落 ExtraPic/{fileName}，所有影片的预览图会互相覆盖
  if (opts.imageType === ImageType.Preview || opts.imageType === ImageType.ScreenShot) {
    const base = picDir()
    const sub = IMAGE_TYPE_DIRS[opts.imageType]
    const ext = opts.fileName ? (path.extname(opts.fileName) || '.jpg') : '.jpg'
    const nameNoExt = opts.fileName
      ? path.basename(opts.fileName, path.extname(opts.fileName))
      : (opts.vid || opts.hash || 'unnamed')
    const group = opts.vid || opts.hash || ''
    const dir = group ? path.join(base, sub, group) : path.join(base, sub)
    return path.join(dir, nameNoExt + ext.toLowerCase())
  }

  return resolveImagePath({
    pathType,
    imageType: opts.imageType,
    vid: opts.vid,
    hash: opts.hash,
    videoPath: opts.videoPath,
    ext: opts.fileName ? path.extname(opts.fileName) || '.jpg' : '.jpg'
  })
}

export class DownloadService {
  private static instance: DownloadService | null = null
  private config: DownloadConfig = { ...DEFAULT_CONFIG }

  private constructor() {}

  static getInstance(): DownloadService {
    if (!DownloadService.instance) DownloadService.instance = new DownloadService()
    return DownloadService.instance
  }

  setConfig(cfg: Partial<DownloadConfig>): void {
    this.config = { ...this.config, ...cfg }
  }
  getConfig(): DownloadConfig { return { ...this.config } }

  /**
   * 下载单张图片（快速，不走任务队列，用于即时场景）
   */
  async downloadImage(opts: DownloadImageOptions): Promise<boolean> {
    return (await this.downloadImageWithPath(opts)).ok
  }

  /**
   * 下载单张图片，并返回最终落盘路径 + 是否命中本地缓存
   *
   * 【P0 修复】下载前先做「扩展名无关」的本地存在性检查：
   * 只要同名文件（任意常见扩展名）已存在且非空，就直接复用，不再二次下载。
   * 演员头像还会同时兼容新旧两套命名（{ActorID}_{姓名} 与 {姓名}），
   * 避免 scrape-task 与 actor:sync 因命名不一致重复下载同一张图。
   */
  async downloadImageWithPath(opts: DownloadImageOptions): Promise<DownloadImageResult> {
    if (!opts.url) return { ok: false, path: '', skipped: false, error: 'url required' }
    const skipExist = opts.skipExist ?? true
    let savePath = opts.savePath
    if (!savePath) {
      if (opts.imageType === undefined) {
        throw new Error('savePath or imageType required')
      }
      savePath = resolveSavePath({ imageType: opts.imageType, ...opts })
    }
    if (!savePath) return { ok: false, path: '', skipped: false, error: 'savePath required' }

    // ① 本地已存在 → 直接复用（扩展名无关）
    if (skipExist) {
      const found = findExistingImageFile(savePath)
      if (found) return { ok: true, path: found, skipped: true }
    }

    // ② 该 host 已被熔断（连续失败进入冷却）→ 直接跳过，避免刷屏与无谓等待
    const host = hostOf(opts.url)
    if (isHostBanned(host)) {
      const msg = `图片源 ${host} 临时熔断（连续失败），已跳过`
      opts.onError?.(msg)
      return { ok: false, path: '', skipped: false, error: msg }
    }

    try {
      // retries 降为 1：图床失败多为持续性（GFW/证书），多试也救不回，反而刷屏 + 拖慢进度
      const ok = await HttpClient.downloadImage(opts.url, savePath, {
        timeout: opts.timeout ?? 30,
        headers: opts.headers,
        proxy: opts.proxy,
        retries: 1
      })
      recordHostResult(host, ok)
      return { ok, path: ok ? savePath : '', skipped: false, error: ok ? undefined : 'download failed' }
    } catch (e: any) {
      recordHostResult(host, false)
      const msg = e?.message || String(e)
      opts.onError?.(msg)
      return { ok: false, path: '', skipped: false, error: msg }
    }
  }

  /**
   * 【P0 修复】演员头像统一下载入口：先查本地（新旧命名都认），命中即跳过
   */
  async downloadActorImage(opts: {
    actorId: number | string; actorName: string; url: string;
    ext?: string; headers?: Record<string, string>; proxy?: HttpClientOptions['proxy'];
    onError?: (msg: string) => void;
  }): Promise<DownloadImageResult> {
    if (!opts.url) return { ok: false, path: '', skipped: false, error: 'url required' }
    const { existing, target } = resolveActorImage(opts.actorId, opts.actorName, opts.ext)
    if (!target) return { ok: false, path: '', skipped: false, error: 'invalid actor image path' }
    if (existing) return { ok: true, path: existing, skipped: true }
    return this.downloadImageWithPath({
      url: opts.url,
      savePath: target,
      imageType: ImageType.Actor,
      headers: opts.headers,
      proxy: opts.proxy,
      onError: opts.onError,
    })
  }

  /**
   * 加入下载任务队列（适合大量批量下载，遵循防封策略）
   * 【P0 修复】入队前同样做本地存在性检查，已存在就不再创建下载任务
   * @returns 任务 ID；已存在时返回 'exists:' + 本地路径
   */
  queueImageDownload(opts: DownloadImageOptions): string {
    let savePath = opts.savePath
    if (!savePath) {
      if (opts.imageType === undefined) {
        throw new Error('savePath or imageType required')
      }
      savePath = resolveSavePath({ imageType: opts.imageType, ...opts })
    }
    if (!savePath) throw new Error('Failed to resolve save path')
    if ((opts.skipExist ?? true) && findExistingImageFile(savePath)) {
      return 'exists:' + savePath
    }
    return downloadManager.addImageDownload(opts.url, savePath)
  }

  /**
   * 批量下载图片（顺序提交到队列）
   */
  queueBatch(urls: string[], baseOpts: Omit<DownloadImageOptions, 'url' | 'savePath'> & {
    imageType: ImageType;
  }): string[] {
    const ids: string[] = []
    urls.forEach((url, idx) => {
      const ext = (url.match(/\.(\w{3,4})(?:\?|#|$)/) || [,'jpg'])[1].toLowerCase()
      const fileName = baseOpts.fileName
        ? baseOpts.fileName.replace(/\{i\}/g, String(idx + 1)) + '.' + ext
        : undefined
      ids.push(this.queueImageDownload({
          ...baseOpts,
          url,
          fileName
      }))
    })
    return ids
  }

  /**
   * 等待下载任务完成（轮询）
   */
  waitForTask(taskId: string, timeoutMs = 5 * 60 * 1000): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const start = Date.now()
      const t = setInterval(() => {
        const snap = downloadManager.listDownloads().find(s => s.id === taskId)
        if (!snap || snap.status === 2) { clearInterval(t); resolve(true) }
        else if (snap.status === 3 || snap.status === 4) { clearInterval(t); resolve(false) }
        else if (Date.now() - start > timeoutMs) { clearInterval(t); resolve(false) }
      }, 300)
    })
  }

  // ========== 业务便捷方法（批量刮削 7 步中的 3-6 步）==========
  /**
   * 步骤 3：下载封面大图（BigImage, delay 50ms）
   */
  async downloadPoster(bigUrl: string, opts: { vid?: string; hash?: string }, skipExist?: boolean): Promise<boolean> {
    if (!this.config.DownloadPoster || !bigUrl) return false
    await new Promise(r => setTimeout(r, 50))
    return this.downloadImage({
      url: bigUrl,
      imageType: ImageType.Big,
      vid: opts.vid,
      hash: opts.hash,
      skipExist
    })
  }

  /**
   * 步骤 4：下载缩略图（SmallImage, delay 50ms）
   */
  async downloadThumbnail(smallUrl: string, opts: { vid?: string; hash?: string }, skipExist?: boolean): Promise<boolean> {
    if (!this.config.DownloadThumbNail || !smallUrl) return false
    await new Promise(r => setTimeout(r, 50))
    return this.downloadImage({
      url: smallUrl,
      imageType: ImageType.Small,
      vid: opts.vid,
      hash: opts.hash,
      skipExist
    })
  }

  /**
   * 步骤 5：批量下载演员头像
   * 【P0 修复】本地已存在（含旧命名）时直接复用，不再二次下载
   */
  async downloadActors(actorImages: { actorId?: number | string; name: string; url?: string }[]): Promise<BatchDownloadResult[]> {
    if (!this.config.DownloadActor) return []
    const results: BatchDownloadResult[] = []
    for (const a of actorImages) {
      let savePath = ''
      try {
        if (a.url) {
          const r = await this.downloadActorImage({
            actorId: a.actorId ?? '',
            actorName: a.name,
            url: a.url,
          })
          savePath = r.path
          results.push({ url: a.url, savePath, success: r.ok, error: r.error })
        }
      } catch (e: any) {
        results.push({ url: a.url || '', savePath, success: false, error: e?.message })
      }
    }
    return results
  }

  /**
   * 步骤 6：下载预览图（ExtraImage, delay 500ms）
   */
  async downloadPreviews(urls: string[], opts: { vid?: string; hash?: string }): Promise<BatchDownloadResult[]> {
    if (!this.config.DownloadPreviewImage) return []
    await new Promise(r => setTimeout(r, 500))
    const results: BatchDownloadResult[] = []
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i]
      let savePath = ''
      try {
        savePath = resolveSavePath({
          imageType: ImageType.Preview,
          vid: opts.vid,
          hash: opts.hash,
          fileName: `preview-${String(i + 1).padStart(2, '0')}`
        })
        const r = await this.downloadImageWithPath({ url, savePath })
        savePath = r.path || savePath
        results.push({ url, savePath, success: r.ok, error: r.error })
      } catch (e: any) {
        results.push({ url, savePath, success: false, error: e?.message })
      }
    }
    return results
  }

  listTasks() { return downloadManager.listDownloads() }
  cancelTask(id: string): boolean { return downloadManager.cancelDownload(id) }
}

export const downloadService = DownloadService.getInstance()
