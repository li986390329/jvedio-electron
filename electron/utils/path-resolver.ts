// 图片路径解析，来源：Entity/Data/Video.cs:501-537（Video.GetImagePath）
// 支持 4 种 PathType：Absolute / RelativeToApp / RelativeToData / AbsoluteUrl
// + 6 种 ImageType 子目录

import path from 'path'
import fs from 'fs'
import { app } from 'electron'
import { ImageType, PathType } from '../types/enums'
import { resourcePaths } from '../services/resource-paths'
import { PICTURE_EXT_PROBE_ORDER } from './media-extensions'

/** 图片根目录（可在设置页迁移；默认 <userData>/data/pic） */
export function getPicBaseDir(): string {
  return resourcePaths.getPicDir()
}

// ---- RelativeToApp / Absolute 模式使用的子目录（PicPaths，旧版 PathManager）----
export const IMAGE_TYPE_DIRS: Record<number, string> = {
  [ImageType.Big]:        'BigPic',
  [ImageType.Small]:      'SmallPic',
  [ImageType.Preview]:    'ExtraPic',
  [ImageType.ScreenShot]: 'ScreenShot',
  [ImageType.Gif]:        'Gif',
  [ImageType.Actor]:      'Actresses',
}

// ---- RelativeToData 模式（相对视频路径，旧版配置可设）----
export const IMAGE_TYPE_REL_DATA_DIRS: Record<number, string> = {
  [ImageType.Big]:        './fanart',
  [ImageType.Small]:      './poster',
  [ImageType.Preview]:    './.preview',
  [ImageType.ScreenShot]: './.screenshot',
  [ImageType.Gif]:        './Gif',
  [ImageType.Actor]:      './.actor',
}

export interface ImagePathResolveOptions {
  pathType: number     // PathType 枚举
  imageType: number    // ImageType 枚举
  vid?: string         // 优先用 VID 作文件名
  hash?: string        // VID 为空用 Hash
  videoPath?: string   // RelativeToData 模式需要
  ext?: string         // 默认 .jpg
  absoluteBase?: string // PathType.Absolute 模式下的基路径（由配置提供）
}

/**
 * 解析图片存储/查找路径
 * 对应 Video.GetImagePath（Video.cs:501-537）
 */
export function resolveImagePath(opts: ImagePathResolveOptions): string {
  const { pathType, imageType, vid, hash, videoPath, ext, absoluteBase } = opts
  const extension = ext || '.jpg'
  const baseName = (vid && vid.trim()) ? vid : (hash || '')
  if (!baseName && pathType !== PathType.AbsoluteUrl) return ''
  const fileName = `${baseName}${extension}`

  // AbsoluteUrl：原样返回（由调用方处理）
  if (pathType === PathType.AbsoluteUrl) {
    return fileName  // 调用方会拼 URL
  }

  // RelativeToData：相对视频文件所在目录
  if (pathType === PathType.RelativeToData) {
    if (!videoPath) return ''
    const dir = path.dirname(videoPath)
    const sub = IMAGE_TYPE_REL_DATA_DIRS[imageType] || IMAGE_TYPE_DIRS[imageType] || 'ExtraPic'
    return path.join(dir, sub, fileName)
  }

  // Absolute / RelativeToApp：统一走「图片目录」/{子目录}
  // 【可配置】base 由 ResourcePaths 决定（默认 <userData>/data/pic，可在设置页迁移）
  let base: string
  if (pathType === PathType.Absolute) {
    base = absoluteBase || getPicBaseDir()
  } else {
    // RelativeToApp：旧版 CurrentUserFolder/pic
    base = getPicBaseDir()
  }
  const sub = imageType === ImageType.Actor
    ? 'Actresses'
    : (IMAGE_TYPE_DIRS[imageType] || 'ExtraPic')
  return path.join(base, sub, fileName)
}

/** 获取某种 ImageType 所在目录（绝对路径），用于批量扫描/创建目录 */
export function getImageTypeDir(
  pathType: number,
  imageType: number,
  dataDir: string,
  baseDir?: string,
): string {
  if (pathType === PathType.RelativeToData) {
    const sub = IMAGE_TYPE_REL_DATA_DIRS[imageType] || IMAGE_TYPE_DIRS[imageType]
    return path.join(dataDir, sub)
  }
  const base = baseDir || getPicBaseDir()
  const sub = imageType === ImageType.Actor
    ? 'Actresses'
    : (IMAGE_TYPE_DIRS[imageType] || 'ExtraPic')
  return path.join(base, sub)
}

/** 确保目录存在 */
export function ensureImageDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
}

/** 将绝对路径转换为 Stored 形式（存入 DB 的相对/绝对形式），对应旧版配置规则 */
export function buildStoredPath(
  absPath: string,
  baseDir: string,
  dataDir: string,
  pathType: number,
): string {
  if (pathType === PathType.Absolute) return absPath
  if (pathType === PathType.RelativeToApp) return path.relative(baseDir, absPath)
  if (pathType === PathType.RelativeToData) return path.relative(dataDir, absPath)
  return absPath
}

/**
 * 给定路径 + 候选扩展名模糊查找
 * 候选顺序见 utils/media-extensions.ts 的 PICTURE_EXT_PROBE_ORDER（按出现概率排，含 webp/tif）
 */
export function findImageWithExt(
  basePathNoExt: string,
  candidates: readonly string[] = PICTURE_EXT_PROBE_ORDER,
): string {
  for (const ext of candidates) {
    const p = basePathNoExt + ext
    if (isFileReady(p)) return p
  }
  return ''
}

/** 文件存在且非空（0 字节的残file视为不存在，避免把失败下载当成功） */
export function isFileReady(p: string): boolean {
  try {
    if (!fs.existsSync(p)) return false
    return fs.statSync(p).size > 0
  } catch {
    return false
  }
}

/**
 * 「扩展名无关」地判断目标图片是否已在本地存在。
 * 例：savePath=BigPic/ABC-123.jpg，本地实际是 ABC-123.png → 返回 BigPic/ABC-123.png。
 * 用于下载前的去重检查，避免同一资源因站点改用不同扩展名而被反复下载。
 */
export function findExistingImageFile(filePath: string): string {
  if (!filePath) return ''
  if (isFileReady(filePath)) return filePath
  const ext = path.extname(filePath)
  // 无扩展名时，整串就是「去扩展名的基路径」，按候选扩展名逐个试
  const base = ext ? filePath.slice(0, -ext.length) : filePath
  return findImageWithExt(base)
}

/** 文件名安全化（去掉 Windows/Unix 非法字符） */
export function sanitizeFileName(name: string): string {
  return String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim()
}

/** 规范化扩展名（带点、小写、合法；非法则回落 .jpg） */
export function normalizeExt(ext: string, fallback = '.jpg'): string {
  const e = String(ext || '').trim().toLowerCase()
  if (/^\.[a-z0-9]{2,5}$/.test(e)) return e
  const noDot = e.replace(/^\./, '')
  if (/^[a-z0-9]{2,5}$/.test(noDot)) return '.' + noDot
  return fallback
}

/**
 * 演员头像目录：全局共享，固定为 userData/data/pic/Actresses。
 * 【重要】不随 PicPathMode 变化——旧代码里 scrape-task 走 resolveImagePath（RelativeToData 时落到视频目录下），
 * 而 download-service 固定落 userData，导致同一演员头像被下载两遍。这里统一收敛。
 */
export function getActorImageDir(): string {
  return path.join(getPicBaseDir(), IMAGE_TYPE_DIRS[ImageType.Actor])
}

/** 演员头像的候选文件名（不含扩展名）：新版 {ActorID}_{姓名}，兼容旧版 {姓名} / {ActorID} */
export function actorImageNameCandidates(actorId: number | string, actorName: string): string[] {
  const safe = sanitizeFileName(actorName)
  const out: string[] = []
  const idKey = String(actorId || '').trim()
  if (idKey && safe) out.push(`${idKey}_${safe}`)
  if (safe) out.push(safe)
  if (idKey) out.push(idKey)
  return Array.from(new Set(out))
}

/**
 * 解析演员头像：返回已存在的本地路径 + 规范落盘路径
 * @returns existing 已存在的本地文件（可能为空）；target 本次应落盘的位置
 */
export function resolveActorImage(
  actorId: number | string, actorName: string, ext = '.jpg',
): { existing: string; target: string } {
  const dir = getActorImageDir()
  const names = actorImageNameCandidates(actorId, actorName)
  if (!names.length) return { existing: '', target: '' }
  const target = path.join(dir, names[0] + normalizeExt(ext))
  for (const n of names) {
    const found = findImageWithExt(path.join(dir, n))
    if (found) return { existing: found, target }
  }
  return { existing: '', target }
}
