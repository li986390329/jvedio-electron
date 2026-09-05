// 演员多源聚合：按站点顺序标量填空，头像源优先拼接 image_urls
// 移植自 amane/src/amane/aggregate/actor.py。
import { ActorGender, type ActorMetadata } from './types'
import { dedupePreserve } from './utils'

/** 标量人物字段：先到先得（空才填） */
const SCALAR_FIELDS = [
  'gender', 'birthday', 'birthplace', 'height', 'bust', 'waist', 'hip',
  'cup', 'overview', 'tagline',
] as const

export type ScalarField = typeof SCALAR_FIELDS[number]

/** 多源合并后的演员元数据 */
export interface AggregatedActor {
  aliases: string[]
  gender: ActorGender
  birthday?: string
  birthplace?: string
  height?: number
  /** 胸围（DB Chest） */
  bust?: number
  /** 腰围（DB Waist） */
  waist?: number
  /** 臀围（DB Hipline） */
  hip?: number
  cup?: string
  overview?: string
  tagline?: string
  imageUrls: string[]
  providerIds: Record<string, string>
  /** 站点 → 详情页 URL */
  sourceUrls: Record<string, string>
  /** 字段 → 来源站点，便于排查「这个值从哪来」 */
  fieldSources: Record<string, string>
  /** 有结果的站点整份快照，可回写 ExtraInfo 做缓存 */
  raw: Record<string, ActorMetadata>
}

export function emptyAggregatedActor(): AggregatedActor {
  return {
    aliases: [],
    gender: ActorGender.Unknown,
    imageUrls: [],
    providerIds: {},
    sourceUrls: {},
    fieldSources: {},
    raw: {},
  }
}

/** 标量空位：gender 的 Unknown 视为可被填空覆盖 */
function scalarEmpty(field: string, value: unknown): boolean {
  if (field === 'gender') return value === undefined || value === null || value === ActorGender.Unknown
  return value === undefined || value === null || value === ''
}

/**
 * 按站点顺序合并演员结果。
 * - 标量：profileSites 顺序填空，记入 fieldSources
 * - aliases：各站 name + aliases 并集（先到先得）。站点显示名不当身份
 * - providerIds / sourceUrls：并集（先到先得）
 * - imageUrls：imageSites 优先，再档案站附图，去重保序
 */
export function mergeActorMetadata(
  results: Record<string, ActorMetadata | null | undefined>,
  opts: { profileSites: string[]; imageSites: string[] },
): AggregatedActor {
  const out = emptyAggregatedActor()

  for (const site of opts.profileSites) {
    const meta = results[site]
    if (!meta) continue
    out.raw[site] = meta
    for (const field of SCALAR_FIELDS) {
      const current = (out as any)[field]
      const value = (meta as any)[field]
      if (scalarEmpty(field, current) && !scalarEmpty(field, value)) {
        (out as any)[field] = value
        out.fieldSources[field] = site
      }
    }
    if (meta.name || meta.aliases?.length) {
      out.aliases = dedupePreserve([...out.aliases, ...(meta.name ? [meta.name] : []), ...(meta.aliases || [])])
    }
    if (meta.providerIds) {
      for (const [k, v] of Object.entries(meta.providerIds)) {
        if (!(k in out.providerIds)) out.providerIds[k] = v
      }
    }
    if (meta.sourceUrl && !(site in out.sourceUrls)) out.sourceUrls[site] = meta.sourceUrl
  }

  const imageOrder = [...opts.imageSites, ...opts.profileSites.filter(s => !opts.imageSites.includes(s))]
  const images: string[] = []
  for (const site of imageOrder) {
    const meta = results[site]
    if (!meta) continue
    if (!(site in out.raw)) out.raw[site] = meta
    if (meta.sourceUrl && !(site in out.sourceUrls)) out.sourceUrls[site] = meta.sourceUrl
    if (meta.imageUrls?.length) images.push(...meta.imageUrls)
  }
  out.imageUrls = dedupePreserve(images)
  if (out.imageUrls.length && !out.fieldSources.imageUrls) {
    for (const site of imageOrder) {
      const meta = results[site]
      if (meta?.imageUrls?.length) { out.fieldSources.imageUrls = site; break }
    }
  }

  return out
}

/**
 * 将 source 填入 target 空位（与 DB 既有演员行合并用）。
 * 保证「不覆盖已有值」，只补空缺。
 */
export function mergeRowsFillEmpty(target: AggregatedActor, source: AggregatedActor): AggregatedActor {
  for (const field of SCALAR_FIELDS) {
    if (scalarEmpty(field, (target as any)[field]) && !scalarEmpty(field, (source as any)[field])) {
      (target as any)[field] = (source as any)[field]
      const src = source.fieldSources[field]
      if (src) target.fieldSources[field] = src
    }
  }
  target.aliases = dedupePreserve([...target.aliases, ...source.aliases])
  target.imageUrls = dedupePreserve([...target.imageUrls, ...source.imageUrls])
  for (const [k, v] of Object.entries(source.providerIds)) {
    if (!(k in target.providerIds)) target.providerIds[k] = v
  }
  for (const [k, v] of Object.entries(source.sourceUrls)) {
    if (!(k in target.sourceUrls)) target.sourceUrls[k] = v
  }
  for (const [site, payload] of Object.entries(source.raw)) {
    if (!(site in target.raw)) target.raw[site] = payload
  }
  for (const [field, site] of Object.entries(source.fieldSources)) {
    if (!(field in target.fieldSources)) target.fieldSources[field] = site
  }
  return target
}
