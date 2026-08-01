// 图片路径解析，来源：Entity/Data/Video.cs:501-537（Video.GetImagePath）
// 支持 4 种 PathType：Absolute / RelativeToApp / RelativeToData / AbsoluteUrl
// + 6 种 ImageType 子目录

import path from 'path'
import fs from 'fs'
import { app } from 'electron'
import { ImageType, PathType } from '../types/enums'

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

  // Absolute / RelativeToApp：统一走 userData/data/pic/{子目录}
  let base: string
  if (pathType === PathType.Absolute) {
    base = absoluteBase || path.join(app.getPath('userData'), 'data', 'pic')
  } else {
    // RelativeToApp：旧版 CurrentUserFolder/pic
    base = path.join(app.getPath('userData'), 'data', 'pic')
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
  const base = baseDir || path.join(app.getPath('userData'), 'data', 'pic')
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

/** 给定路径 + 候选扩展名模糊查找（旧版支持 jpg/png/webp） */
export function findImageWithExt(basePathNoExt: string, candidates = ['.jpg', '.jpeg', '.png', '.webp', '.gif']): string {
  for (const ext of candidates) {
    const p = basePathNoExt + ext
    if (fs.existsSync(p)) return p
  }
  return ''
}
