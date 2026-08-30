// DownloadService：图片下载服务层（封面/缩略图/演员头像/预览图）
// 来源：Core/Tasks/DownloadManager.cs + DownLoadTask
import * as path from 'path'
import * as fs from 'fs'
import { app } from 'electron'
import { downloadManager } from './task/download-manager'
import { HttpClient, type HttpClientOptions } from '../utils/http-client'
import { resolveImagePath, IMAGE_TYPE_DIRS } from '../utils/path-resolver'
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

// RelativeToApp 模式下的图片目录
function picDir(): string {
  return path.join(app.getPath('userData'), 'data', 'pic')
}

function resolveSavePath(opts: Required<Pick<DownloadImageOptions, 'imageType'>> & Partial<Omit<DownloadImageOptions, 'imageType'>>): string {
  if (opts.savePath) return opts.savePath
  const pathType = opts.pathType ?? PathType.RelativeToApp

  // 演员头像特殊处理（旧版 Actresses/{演员名}.jpg）
  if (opts.imageType === ImageType.Actor && opts.fileName) {
    const base = picDir()
    const sub = IMAGE_TYPE_DIRS[ImageType.Actor]
    const ext = path.extname(opts.fileName) || '.jpg'
    const nameNoExt = path.basename(opts.fileName, ext)
    return path.join(base, sub, nameNoExt + ext.toLowerCase())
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
    if (!opts.url) return false
    const skipExist = opts.skipExist ?? true
    let savePath = opts.savePath
    if (!savePath) {
      if (opts.imageType === undefined) {
        throw new Error('savePath or imageType required')
      }
      savePath = resolveSavePath({ imageType: opts.imageType, ...opts })
    }
    if (!savePath) return false
    if (skipExist && fs.existsSync(savePath) && fs.statSync(savePath).size > 0) {
      return true
    }
    try {
      return await HttpClient.downloadImage(opts.url, savePath, {
        timeout: opts.timeout ?? 30,
        headers: opts.headers,
        proxy: opts.proxy,
        retries: 2
      })
    } catch (e: any) {
      opts.onError?.(e?.message || String(e))
      return false
    }
  }

  /**
   * 加入下载任务队列（适合大量批量下载，遵循防封策略）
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
   */
  async downloadActors(actorImages: { name: string; url?: string }[]): Promise<BatchDownloadResult[]> {
    if (!this.config.DownloadActor) return []
    const results: BatchDownloadResult[] = []
    for (const a of actorImages) {
      let savePath = ''
      try {
        if (a.url) {
          savePath = resolveSavePath({
            imageType: ImageType.Actor,
            fileName: a.name
          })
          const ok = await this.downloadImage({ url: a.url, savePath })
          results.push({ url: a.url, savePath, success: ok })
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
        const ok = await this.downloadImage({ url, savePath })
        results.push({ url, savePath, success: ok })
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
