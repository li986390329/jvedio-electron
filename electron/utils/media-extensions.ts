// media-extensions.ts：媒体文件扩展名的单一真源
//
// 这份集合原先散在三处且互不一致：
//   - services/scan-service.ts 的 VIDEO_EXT / PICTURE_EXT（扫描真正用的一套）
//   - utils/http-client.ts 的 VIDEO_EXTENSIONS / IMAGE_EXTENSIONS（全项目零调用，已删）
//   - utils/path-resolver.ts 的 findImageWithExt 默认候选（5 项，缺 tif/tiff/ico）
// 只要有两份，改其中一份就必然漏掉另一处的判断（多少个文件算图片、能不能解析封面
// 就取决于这里），所以集中到这个零依赖模块，其它位置一律从这里取。
//
// 来源对照：C# ScanTask.cs:24-25 DEFAULT_VIDEO_EXT / DEFAULT_IMAGE_EXT
// 注意：C# 的 PICTURE_EXTENSIONS 是运行时可写的静态属性（允许用户在设置里改），
//       Electron 版目前没有对应的配置入口，因此这里就是最终值。
//
// 一律带前导点、小写。

import * as path from 'path'

const toExtSet = (list: string[]): ReadonlySet<string> =>
  new Set(list.map((e) => '.' + e.toLowerCase()))

/** 视频扩展名（72 项，ScanTask.cs DEFAULT_VIDEO_EXT） */
export const VIDEO_EXT: ReadonlySet<string> = toExtSet([
  '3g2', '3gp', '3gp2', '3gpp', 'amr', 'amv', 'asf', 'avi', 'bdmv', 'bik', 'd2v', 'divx', 'drc', 'dsa', 'dsm', 'dss', 'dsv', 'evo',
  'f4v', 'flc', 'fli', 'flic', 'flv', 'hdmov', 'ifo', 'ivf', 'm1v', 'm2p', 'm2t', 'm2ts', 'm2v', 'm4b', 'm4p', 'm4v', 'mkv', 'mp2v',
  'mp4', 'mp4v', 'mpe', 'mpeg', 'mpg', 'mpls', 'mpv2', 'mpv4', 'mov', 'mts', 'ogm', 'ogv', 'pss', 'pva', 'qt', 'ram', 'ratdvd', 'rm',
  'rmm', 'rmvb', 'roq', 'rpm', 'smil', 'smk', 'swf', 'tp', 'tpr', 'ts', 'vob', 'vp6', 'webm', 'wm', 'wmp', 'wmv',
])

/**
 * 图片扩展名（10 项）
 *
 * C# 默认只有 png/jpg/jpeg/bmp/jpe/ico/gif 七项 —— 这些是当年封面站常见的格式。
 * Electron 版补了三项现状里躲不开的格式：
 *   - webp：当前多数站点封面已是 webp，缺它会导致「明明下载成功却匹配不上本地封面」
 *   - tif / tiff：扫描源里的无损图，不加则整批图片被判为 NotInExtension 直接跳过
 *
 * 提示：这里的「算图片」与渲染层「能不能 <img> 显示」不是一回事，
 *      Chromium 解不了 tif/tiff（见 src/utils/image.utils.ts 的 BROWSER_DECODABLE_EXT）。
 */
export const PICTURE_EXT: ReadonlySet<string> = toExtSet([
  'png', 'jpg', 'jpeg', 'bmp', 'jpe', 'ico', 'gif', 'webp', 'tif', 'tiff',
])

/**
 * 磁盘上「同一张图的不同扩展名」探测顺序。
 *
 * 用于 findImageWithExt：封面存盘时用的是下载当时的扩展名，站点后来全换成另一种格式后，
 * 同一份资源在库里可能是 .png、重新拉下来的却是 .webp。顺序按实际出现概率排 ——
 * 常见格式在前能省掉后面的 stat，罕见格式（ico/tif）放末尾不影响体感。
 */
export const PICTURE_EXT_PROBE_ORDER: readonly string[] = [
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.jpe', '.ico', '.tif', '.tiff',
]

/** 取小写扩展名（带前导点）；无扩展名返回 '' */
export function lowerExt(fileName: string): string {
  if (!fileName) return ''
  return path.extname(fileName).toLowerCase()
}

/**
 * 文件名是否算图片（按扩展名判定）。
 *
 * 之前 `video.ipc.ts` 与 `video-ops.ipc.ts` 各内联了一个只含 6 项的正则
 * `/\.(jpg|jpeg|png|webp|gif|bmp)$/i` 来「列出目录里的图片」，与这里的集合
 * 是两套口径：往 PICTURE_EXT 里加格式时那两处不会跟着变，于是同一个目录
 * 「扫描认为有 10 张图、界面只列出 6 张」。统一走这里。
 */
export function hasPictureExt(fileName: string): boolean {
  return PICTURE_EXT.has(lowerExt(fileName))
}
