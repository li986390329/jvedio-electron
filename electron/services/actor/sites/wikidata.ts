// Wikidata 搜索 + 维基百科页面简介解析
// 移植自 amane/src/amane/crawlers/actor/sites/wikipedia.py。
// 价值：生日 / 出身地 / 性别 / 简介 是 JavBus、JavLibrary 都没有、且 Wikidata 质量最高的字段。
import * as cheerio from 'cheerio'
import { BaseActorSource } from '../source'
import {
  ActorGender, type ActorFetchContext, type ActorMetadata, type ActorSourceProfile,
} from '../types'
import { norm, normalizeCalendarDate } from '../utils'

// 描述关键词：拉丁短语子串（大小写不敏感）/ CJK 限定 AV 语境。
// CJK 不能收裸的 女優/女优/男優（日语 女優 = 普通女演员，多语言搜索会带进普通演员）。
const AV_KEYWORDS = [
  'av idol', 'av actress', 'av actor', 'adult actress', 'adult actor', 'adult model',
  'porn actress', 'porn actor', 'pornographic', 'japanese idol', 'gravure',
  'av女優', 'av女优', 'av男優', 'av男优', 'avアイドル', 'av監督', 'アダルト', '成人映画', '成人影片',
]
// 英文描述里行业词与角色词分离出现时兜底（如 "Japanese adult video actress"）
const AV_INDUSTRY_RE = /\b(?:av|adult|porn|xxx)\b/i
const AV_ROLE_RE = /\b(?:actress|actor|idol|model|star)\b/i

// 多语言搜索顺序：ja 标签最全（日本 AV 从业者），zh 次之，en 兜底
const SEARCH_LANGUAGES = ['ja', 'zh', 'en']
const SEARCH_CANDIDATE_LIMIT = 5

// Wikidata P106 职业中 AV 相关条目
const AV_OCCUPATIONS = new Set([
  'Q1079215', // AV女優 / AV idol
  'Q8380347', // AV男優
  'Q488111',  // ポルノ俳優
])

// Wikidata P21（sex or gender）→ ActorGender
const P21_GENDER: Record<string, ActorGender> = {
  Q6581072: ActorGender.Female,
  Q6581097: ActorGender.Male,
}

const LABEL_LANGS = ['ja', 'zh', 'zh-cn', 'zh-tw', 'en']

export class WikidataActorSource extends BaseActorSource {
  readonly profile: ActorSourceProfile = {
    name: 'wikidata',
    baseUrl: 'https://www.wikidata.org',
    capabilities: ['profile'],
    genders: [ActorGender.Female, ActorGender.Male],
  }

  /** 多语言搜索候选 → 逐候选校验实体（全语言描述 / P106 职业）→ 构建元数据 */
  override async fetch(name: string): Promise<ActorMetadata | null> {
    const candidates = await this.wikidataSearch(name)
    for (const [qid, desc] of candidates) {
      const entity = await this.entityData(qid)
      if (!entity) continue
      if (isAvEntity(entity)) {
        return this.buildMetadata(qid, entity, desc)
      }
    }
    return null
  }

  /** 多语言 wbsearchentities；描述命中 AV 关键词者按语言顺序去重。单语言失败不阻断。 */
  private async wikidataSearch(name: string): Promise<[string, string | undefined][]> {
    const out = new Map<string, string | undefined>()
    for (const lang of SEARCH_LANGUAGES) {
      const url =
        `${this.profile.baseUrl}/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}` +
        `&language=${lang}&uselang=${lang}&limit=${SEARCH_CANDIDATE_LIMIT}&format=json`
      let data: any
      try {
        data = await this.getJson(url, {}, 1)
      } catch {
        continue // 单语言失败不阻断
      }
      const items = data?.search
      if (!Array.isArray(items)) continue
      for (const item of items) {
        const qid = item?.id
        if (typeof qid !== 'string' || !qid.startsWith('Q') || out.has(qid)) continue
        const desc = String(item?.description || '')
        if (!matchAvKeyword(desc)) continue
        out.set(qid, desc || undefined)
      }
    }
    return Array.from(out.entries())
  }

  private async entityData(qid: string): Promise<any | null> {
    const url = `${this.profile.baseUrl}/wiki/Special:EntityData/${qid}.json`
    try {
      const data = await this.getJson(url, {}, 1)
      const entity = data?.entities?.[qid]
      return entity && typeof entity === 'object' ? entity : null
    } catch {
      return null
    }
  }

  private async buildMetadata(qid: string, entity: any, tagline: string | undefined): Promise<ActorMetadata> {
    const labels: Record<string, any> = entity.labels && typeof entity.labels === 'object' ? entity.labels : {}
    const preferred = preferLabel(labels)
    const aliases = labelAliases(labels).filter(a => a !== preferred)
    let birthday = claimTime(entity, 'P569')
    const gender = claimGender(entity)
    const imageUrl = claimCommonsImage(entity)
    const providerIds = providerIdsOf(qid, entity)
    const sitelinks: Record<string, any> = entity.sitelinks && typeof entity.sitelinks === 'object' ? entity.sitelinks : {}

    let overview: string | undefined
    let birthplace: string | undefined
    let sourceUrl: string | undefined
    const wikiUrl = preferWikiUrl(sitelinks)
    if (wikiUrl) {
      sourceUrl = wikiUrl
      try {
        const page = await this.get(wikiUrl, {}, 1)
        const parsed = parseWikiPage(page)
        overview = parsed.overview
        birthplace = parsed.birthplace
        if (!birthday) birthday = parsed.birthday
      } catch { /* 维基页面不可达时退回 Wikidata 数据 */ }
    }
    if (!sourceUrl) sourceUrl = `https://www.wikidata.org/wiki/${qid}`

    // tagline：搜索 description 优先，否则实体 descriptions
    if (!tagline) {
      const descs: Record<string, any> = entity.descriptions && typeof entity.descriptions === 'object' ? entity.descriptions : {}
      for (const lang of ['zh', 'zh-cn', 'zh-tw', 'ja', 'en']) {
        const v = descs[lang]?.value
        if (v) { tagline = String(v); break }
      }
    }

    return {
      name: preferred,
      aliases,
      gender,
      birthday,
      birthplace,
      overview,
      tagline,
      imageUrls: imageUrl ? [imageUrl] : [],
      providerIds,
      sourceUrl,
    }
  }
}

// ============ 纯函数（便于单测）============

export function matchAvKeyword(description: string): boolean {
  const lower = (description || '').toLowerCase()
  if (AV_KEYWORDS.some(k => lower.includes(k.toLowerCase()))) return true
  return Boolean(AV_INDUSTRY_RE.test(description) && AV_ROLE_RE.test(description))
}

/** 全语言描述关键词命中，或 P106 职业含 AV 相关条目 */
export function isAvEntity(entity: any): boolean {
  return descriptionsMatch(entity) || occupationMatch(entity)
}

function descriptionsMatch(entity: any): boolean {
  const descs = entity?.descriptions
  if (!descs || typeof descs !== 'object') return false
  return Object.values(descs).some(
    (d: any) => d && typeof d.value === 'string' && matchAvKeyword(d.value),
  )
}

function occupationMatch(entity: any): boolean {
  const entries = entity?.claims?.P106
  if (!Array.isArray(entries)) return false
  return entries.some((e: any) => {
    const value = e?.mainsnak?.datavalue?.value
    return value && typeof value === 'object' && AV_OCCUPATIONS.has(String(value.id))
  })
}

function preferLabel(labels: Record<string, any>): string | undefined {
  for (const lang of LABEL_LANGS) {
    const v = labels[lang]?.value
    if (v) return String(v)
  }
  for (const item of Object.values(labels)) {
    const v = (item as any)?.value
    if (v) return String(v)
  }
  return undefined
}

function labelAliases(labels: Record<string, any>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const lang of LABEL_LANGS) {
    const v = norm(labels[lang]?.value)
    if (v && !seen.has(v)) { seen.add(v); out.push(v) }
  }
  return out
}

/** 取 time 类型 claim（P569 出生日期）→ YYYY-MM-DD */
function claimTime(entity: any, pid: string): string | undefined {
  const entries = entity?.claims?.[pid]
  if (!Array.isArray(entries) || !entries.length) return undefined
  const time = entries[0]?.mainsnak?.datavalue?.value?.time
  if (typeof time !== 'string') return undefined
  // +1994-08-26T00:00:00Z
  const m = /^[+-]?(\d{4})-(\d{2})-(\d{2})/.exec(time)
  if (!m) return undefined
  return `${m[1]}-${m[2]}-${m[3]}`
}

function claimGender(entity: any): ActorGender | undefined {
  const entries = entity?.claims?.P21
  if (!Array.isArray(entries) || !entries.length) return undefined
  const qid = entries[0]?.mainsnak?.datavalue?.value?.id
  return typeof qid === 'string' ? P21_GENDER[qid] : undefined
}

/** Wikidata P18（commonsMedia）→ Commons Special:FilePath 直链 */
function claimCommonsImage(entity: any): string | undefined {
  const entries = entity?.claims?.P18
  if (!Array.isArray(entries) || !entries.length) return undefined
  const filename = entries[0]?.mainsnak?.datavalue?.value
  if (typeof filename !== 'string' || !filename.trim()) return undefined
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(filename.trim())}`
}

function providerIdsOf(qid: string, entity: any): Record<string, string> {
  const out: Record<string, string> = { wikidata: qid }
  const mapping: Record<string, string> = {
    P345: 'imdb', P4985: 'tmdb', P2002: 'twitter', P2003: 'instagram', P9781: 'fanza',
  }
  for (const [pid, key] of Object.entries(mapping)) {
    const entries = entity?.claims?.[pid]
    if (!Array.isArray(entries) || !entries.length) continue
    const val = entries[0]?.mainsnak?.datavalue?.value
    if (typeof val === 'string' && val) out[key] = val
  }
  return out
}

function preferWikiUrl(sitelinks: Record<string, any>): string | undefined {
  const order: [string, string][] = [
    ['jawiki', 'https://ja.wikipedia.org/wiki/'],
    ['zhwiki', 'https://zh.wikipedia.org/wiki/'],
    ['enwiki', 'https://en.wikipedia.org/wiki/'],
  ]
  for (const [key, prefix] of order) {
    const title = sitelinks[key]?.title
    if (title) return prefix + encodeURIComponent(String(title).replace(/ /g, '_'))
  }
  return undefined
}

/** 维基页面 → [简介, 出身地, 生日] */
export function parseWikiPage(htmlText: string): {
  overview?: string; birthplace?: string; birthday?: string
} {
  const $ = cheerio.load(htmlText)
  let overview: string | undefined
  $('.mw-parser-output p').each((_, p) => {
    const text = $(p).text().replace(/\s+/g, ' ').trim()
    if (text.length > 40) { overview = text; return false }
    return undefined
  })

  let birthplace: string | undefined
  let birthday: string | undefined
  $('table.infobox tr, .infobox tr').each((_, row) => {
    const $r = $(row)
    const label = ($r.find('th').first().text() || '').trim()
    const value = ($r.find('td').first().text() || '').trim()
    if (!label || !value) return undefined
    if (label.includes('出身') && !birthplace) {
      birthplace = value.replace(/\s+/g, ' ')
    }
    if ((label.includes('生年') || label.includes('出生')) && !birthday) {
      birthday = normalizeCalendarDate(value)
    }
    return undefined
  })
  return { overview, birthplace, birthday }
}

export const wikidataActorSource = new WikidataActorSource()
/** 导出便于外部复用上下文构造 */
export type { ActorFetchContext }
