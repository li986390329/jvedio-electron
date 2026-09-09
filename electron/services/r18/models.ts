/**
 * r18.dev 查询结果的宽松读模型。
 *
 * 移植自 amane `crawlers/r18dev/models.py`。
 *
 * 设计要点（鲁棒性）：字段一律可选 + 默认值。r18 是外部不可控的只读镜像，某列变 NULL
 * 或暂时缺失时降级为空，而非抛错。真正的 schema 漂移（列被删/改名/类型不兼容）由
 * `repository.schemaProbes()` 在连接期校验拦截。
 *
 * 这些模型只覆盖 repository.ts 显式 SELECT 的列 —— 那组 SQL 是我们与 r18 schema 的唯一契约。
 */

/** 语言偏好：null = 日文优先带回退；'ja' / 'en' = 仅取对应语言 */
export type R18Language = 'ja' | 'en' | null | undefined

/** 演员 / 导演的多语言名 */
export interface R18Person {
  id: number | null
  name_romaji: string | null
  name_kanji: string | null
  name_kana: string | null
  /** 演员头像相对路径（derived_actress.image_url，如 'mitani_akari.jpg'）；映射时补全为 DMM CDN */
  image_url?: string | null
}

/** maker / label / series / category 的 en/ja 名 */
export interface R18Named {
  id: number | null
  name_en: string | null
  name_ja: string | null
}

/** derived_video 主行（仅 repository 用到的列） */
export interface R18Video {
  content_id: string
  service_code: string | null
  dvd_id: string | null
  title_en: string | null
  title_ja: string | null
  comment_en: string | null
  comment_ja: string | null
  runtime_mins: number | null
  release_date: string | null
  sample_url: string | null
  jacket_full_url: string | null
  jacket_thumb_url: string | null
  gallery_full_first: string | null
  gallery_full_last: string | null
  gallery_thumb_first: string | null
  gallery_thumb_last: string | null
}

/** 聚合后的完整结果 —— 主行 + 关联实体。mapper 据此产出 CrawlerResult */
export interface R18VideoDetail {
  video: R18Video
  maker: R18Named | null
  label: R18Named | null
  series: R18Named | null
  actresses: R18Person[]
  actors: R18Person[]
  directors: R18Person[]
  categories: R18Named[]
  trailer_url: string | null
}

/** 按语言偏好返回最合适的名字：JP = kanji → kana；EN = romaji；未指定 = kanji → kana → romaji */
export function bestPersonName(p: R18Person | null | undefined, language?: R18Language): string | null {
  if (!p) return null
  if (language === 'ja') return p.name_kanji || p.name_kana || null
  if (language === 'en') return p.name_romaji || null
  return p.name_kanji || p.name_kana || p.name_romaji || null
}

/** 按语言偏好返回最合适的名字：JP = name_ja；EN = name_en；未指定 = name_ja → name_en */
export function bestNamedName(n: R18Named | null | undefined, language?: R18Language): string | null {
  if (!n) return null
  if (language === 'ja') return n.name_ja || null
  if (language === 'en') return n.name_en || null
  return n.name_ja || n.name_en || null
}

/** 宽松行映射：任何非法值都降级为默认值，不抛错 */
export function toR18Video(row: Record<string, any>): R18Video {
  return {
    content_id: String(row.content_id ?? ''),
    service_code: str(row.service_code),
    dvd_id: str(row.dvd_id),
    title_en: str(row.title_en),
    title_ja: str(row.title_ja),
    comment_en: str(row.comment_en),
    comment_ja: str(row.comment_ja),
    runtime_mins: num(row.runtime_mins),
    release_date: dateStr(row.release_date),
    sample_url: str(row.sample_url),
    jacket_full_url: str(row.jacket_full_url),
    jacket_thumb_url: str(row.jacket_thumb_url),
    gallery_full_first: str(row.gallery_full_first),
    gallery_full_last: str(row.gallery_full_last),
    gallery_thumb_first: str(row.gallery_thumb_first),
    gallery_thumb_last: str(row.gallery_thumb_last),
  }
}

export function toR18Named(row: Record<string, any>): R18Named {
  return { id: num(row.id), name_en: str(row.name_en), name_ja: str(row.name_ja) }
}

export function toR18Person(row: Record<string, any>): R18Person {
  return {
    id: num(row.id),
    name_romaji: str(row.name_romaji),
    name_kanji: str(row.name_kanji),
    name_kana: str(row.name_kana),
    image_url: str(row.image_url),
  }
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v)
  return s.length ? s : null
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** PG 的 date 列经 pg 驱动返回 Date 对象（本地时区），统一成 YYYY-MM-DD */
function dateStr(v: unknown): string | null {
  if (!v) return null
  if (v instanceof Date) {
    const y = v.getFullYear()
    const m = String(v.getMonth() + 1).padStart(2, '0')
    const d = String(v.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  const s = String(v).trim()
  // 形如 2022-06-07（PG 也可能返回带时间的串，只取日期部分）
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : (s || null)
}
