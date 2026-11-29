/* ============================================================
   detail-image-cache —— 详情 payload 的「已落盘图片」同步回填
   ------------------------------------------------------------
   背景：详情图在后台下载（discovery-service.cacheDetailThumbs），文件名固定为
     imgcache/{key}/cover.<ext> / {i}_thumb.<ext> / {i}_full.<ext>
   但后台批次完成后，当前已打开的面板拿到的是**抓取瞬间的 payload 副本**：
   副本里的 URL 还是远程地址（javsee.bond 被墙 → 封面/缩略图一片灰）。

   这里把「扫描本地文件 → 改写 URL」做成纯函数，供两条路径共用：
     1. 返回 payload 前同步回填（缓存命中 / force 刷新都立刻有图）；
     2. 后台批次完成后比对 URL 签名，变了就推 discovery:detailUpdated。

   只认**存在且非空**的文件；远程地址（含 file:// 旧值）不会被凭空改写。
   ============================================================ */
import * as fs from 'fs'
import * as path from 'path'
import { pathToFileURL } from 'url'
import type { VideoDetail } from '../services/discovery-detail-parser'

const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp']

/** 该 stem 是否已有可用本地图；有则返回 file:// URL，否则 '' */
export function localImageUrl(dir: string, stem: string): string {
  for (const ext of IMAGE_EXTS) {
    const file = path.join(dir, `${stem}.${ext}`)
    try {
      if (fs.statSync(file).size > 0) return pathToFileURL(file).href
    } catch { /* 不存在 / 读不到：试下一个扩展名 */ }
  }
  return ''
}

/**
 * 把 imgcache/{key} 里已落盘的图就地写回 detail。
 * @returns 实际改写的 URL 条数（0 表示一张都没命中，无需推送更新）
 */
export function applyLocalDetailImages(dir: string, detail: VideoDetail | null | undefined): number {
  if (!detail) return 0
  let changed = 0
  const cover = localImageUrl(dir, 'cover')
  if (cover && cover !== detail.coverUrl) { detail.coverUrl = cover; changed++ }
  const thumbs = detail.thumbs || []
  for (let i = 0; i < thumbs.length; i++) {
    const t = thumbs[i]
    const thumb = localImageUrl(dir, `${i}_thumb`)
    const full = localImageUrl(dir, `${i}_full`)
    if (thumb && thumb !== t.thumb) { t.thumb = thumb; changed++ }
    if (full && full !== t.full) { t.full = full; changed++ }
  }
  return changed
}

/** 图片 URL 签名：后台批次前后比对，决定是否值得打扰渲染层 */
export function detailImageSignature(detail: VideoDetail | null | undefined): string {
  if (!detail) return ''
  const out: string[] = [detail.coverUrl || '']
  for (const t of detail.thumbs || []) out.push(t.thumb || '', t.full || '')
  return out.join('|')
}
