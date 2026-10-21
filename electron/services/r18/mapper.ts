/**
 * r18 详情 → CrawlerResult 映射。
 *
 * 移植自 amane `crawlers/r18dev/mapper.py`。
 *
 * ## 图片 URL 补全
 *
 * r18.dev dump 中所有图片 URL 均为**无域名、无扩展名**的相对路径
 * （如 `digital/video/1hbad00051/1hbad00051pl`）。映射时补全为 DMM 绝对 URL：
 * - `digital/video/`、`digital/amateur/` → `awsimgsrc.dmm.co.jp/pics_dig`（DMM Digital 同源高清 CDN）
 * - 其余（`mono/movie/`、`digital/e-book/` 等）→ `pics.dmm.co.jp`（通用标准分辨率）
 * - 统一追加 `.jpg`
 *
 * ## 与 amane 的差异
 *
 * amane 的 MediaMetadata 支持多候选 URL（高清失败自动回落标准），而 electron 的
 * CrawlerResult 每个字段只接受单个字符串，故这里取首选候选（高清优先）。
 */

import type { CrawlerResult } from '../../crawlers/contract'
import type { R18VideoDetail } from './models'
import { bestNamedName, bestPersonName, type R18Language } from './models'

const CDN_HIGH_RES = 'https://awsimgsrc.dmm.co.jp/pics_dig'
const CDN_STANDARD = 'https://pics.dmm.co.jp'

/** r18.dev 详情页 URL 模板（content_id 即 DMM 站内 ID） */
const R18_DEV_URL = 'https://r18.dev/videos/vod/movies/detail/-/id='

// ===== 图片 URL 补全 =====

/** 相对路径 → 绝对 URL（digital 走高清 CDN，其余走标准 CDN） */
function imageUrl(path: string | null | undefined): string | undefined {
  if (!path) return undefined
  const base = path.startsWith('digital/video/') || path.startsWith('digital/amateur/')
    ? CDN_HIGH_RES
    : CDN_STANDARD
  return `${base}/${path}.jpg`
}

const GALLERY_NUM_RE = /-(\d+)$/

/**
 * 演员头像相对路径 → 绝对 URL。
 * derived_actress.image_url 存的是裸文件名（如 'mitani_akari.jpg'），对应 DMM 标准 CDN 的
 * mono/actjpgs 目录（与视频 jacket 的 pics_dmm.co.jp 同源）。已是完整 http(s) 则原样返回。
 * 注：DMM 演员图 CDN 路径为最佳推断，命中失败会被下载环节优雅跳过，不影响刮削。
 */
function actressImageUrl(path: string | null | undefined): string | undefined {
  if (!path) return undefined
  const s = String(path).trim()
  if (/^https?:\/\//i.test(s)) return s
  return `https://pics.dmm.co.jp/mono/actjpgs/${s}`
}

/** 提取 gallery 路径末尾的数字编号，失败返回 null */
function parseGalleryNum(path: string): number | null {
  const m = GALLERY_NUM_RE.exec(path)
  return m ? parseInt(m[1], 10) : null
}

/**
 * 从首尾 gallery 路径生成完整的 gallery URL 列表。
 *
 * r18.dev 仅存 gallery 首尾路径，图片按顺序编号（如 -1 至 -12），中间项连续。
 * 编号异常（last < first，含 `-0` 结尾的单图标记）时仅保留 first。
 */
function generateGallery(first: string | null | undefined, last: string | null | undefined): string[] {
  if (!first) return []
  const firstNum = parseGalleryNum(first)
  if (firstNum === null) {
    const single = imageUrl(first)
    return single ? [single] : []
  }
  const lastNum = last ? parseGalleryNum(last) : null
  if (lastNum === null || lastNum < firstNum) {
    const single = imageUrl(first)
    return single ? [single] : []
  }
  const base = first.replace(GALLERY_NUM_RE, '')
  const out: string[] = []
  for (let n = firstNum; n <= lastNum; n++) {
    out.push(`${CDN_STANDARD}/${base}-${n}.jpg`)
  }
  return out
}

// ===== 主映射 =====

/**
 * r18 聚合详情 → electron 的 CrawlerResult。
 *
 * @param detail repository 产出的聚合详情
 * @param number 调用方传入的规范化番号（而非 content_id），与其它爬虫保持一致
 * @param language 语言偏好：'ja' 仅日文、'en' 仅英文、未指定为日文优先带回退
 */
export function toCrawlerResult(
  detail: R18VideoDetail,
  number: string,
  language?: R18Language,
): CrawlerResult {
  const v = detail.video

  // 标题与简介
  let title: string | null
  let plot: string | null
  if (language === 'ja') {
    title = v.title_ja
    plot = v.comment_ja
  } else if (language === 'en') {
    title = v.title_en
    plot = v.comment_en
  } else {
    title = v.title_ja || v.title_en
    plot = v.comment_ja || v.comment_en
  }

  const actorNames: string[] = []
  for (const p of [...detail.actresses, ...detail.actors]) {
    const n = bestPersonName(p, language)
    if (n && !actorNames.includes(n)) actorNames.push(n)
  }

  const directorNames: string[] = []
  for (const p of detail.directors) {
    const n = bestPersonName(p, language)
    if (n && !directorNames.includes(n)) directorNames.push(n)
  }

  const genre: string[] = []
  for (const c of detail.categories) {
    const n = bestNamedName(c, language)
    if (n && !genre.includes(n)) genre.push(n)
  }

  // 图片：jacket_full（pl，大图）→ BigImageUrl；jacket_thumb（ps，小图）→ SmallImageUrl
  const big = imageUrl(v.jacket_full_url) || imageUrl(v.jacket_thumb_url)
  const small = imageUrl(v.jacket_thumb_url)

  // Gallery：full 优先，回退 thumb
  let extra = generateGallery(v.gallery_full_first, v.gallery_full_last)
  if (!extra.length) extra = generateGallery(v.gallery_thumb_first, v.gallery_thumb_last)

  // 演员头像：从 r18 actress 的 image_url 补全 DMM CDN（仅 actress，actor 维通常无图）
  const actressImages: string[] = []
  for (const p of detail.actresses) {
    const u = actressImageUrl(p.image_url)
    if (u && !actressImages.includes(u)) actressImages.push(u)
  }

  const year = v.release_date ? parseInt(v.release_date.slice(0, 4), 10) : NaN

  return {
    success: true,
    WebType: 'r18',
    WebUrl: v.content_id ? `${R18_DEV_URL}${encodeURIComponent(v.content_id)}` : undefined,
    // DataCode 用标准番号（dvd_id）而非 content_id：与其它站点口径一致，供 common_url_code 复用
    DataCode: (v.dvd_id || number || '').toUpperCase() || undefined,
    Title: title || undefined,
    Plot: plot || undefined,
    ReleaseDate: v.release_date || undefined,
    Year: year >= 1900 ? year : undefined,
    Duration: v.runtime_mins ?? undefined,
    Studio: bestNamedName(detail.maker, language) || undefined,
    Publisher: bestNamedName(detail.label, language) || undefined,
    // Series 优先取真实系列，缺失时回落到 label（与 JavLibrary 插件「Series=发行商」口径接近）
    Series: bestNamedName(detail.series, language) || bestNamedName(detail.label, language) || undefined,
    Director: directorNames[0],
    Genre: genre,
    ActorNames: actorNames,
    ActorIds: [],
    ActressImageUrl: actressImages,
    BigImageUrl: big,
    SmallImageUrl: small,
    ExtraImageUrl: extra,
  }
}
