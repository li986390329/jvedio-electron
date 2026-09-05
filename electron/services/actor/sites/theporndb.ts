// ThePornDB 演员档案：Stash-box GraphQL searchPerformer
// 移植自 amane/src/amane/crawlers/actor/sites/theporndb.py。
// 需要 api_token（ThePornDB 账号 → API Key）；未配置时本源自动跳过，不影响其它源。
import { HttpClient } from '../../../utils/http-client'
import { BaseActorSource } from '../source'
import { ActorGender, type ActorMetadata, type ActorSourceProfile } from '../types'
import { norm, normKey, positiveInt } from '../utils'

// Stash 客户端 PerformerFragment 子集。不用顶层 cup_size 等较新字段，以免旧 stash-box 拒查询。
const PERFORMER_FIELDS = `
    id name aliases gender birth_date country height disambiguation
    deleted merged_into_id
    measurements { cup_size band_size waist hip }
    images { url width height }
    urls { url type }
`

const SEARCH_QUERY = `
query SearchPerformer($term: String!) {
  searchPerformer(term: $term) {
    ${PERFORMER_FIELDS}
  }
}`

const FIND_QUERY = `
query FindPerformer($id: ID!) {
  findPerformer(id: $id) {
    ${PERFORMER_FIELDS}
  }
}`

const GENDER_MAP: Record<string, ActorGender> = {
  FEMALE: ActorGender.Female,
  MALE: ActorGender.Male,
}

// stash-box URL.type → provider_ids 键
const URL_TYPE_KEYS: Record<string, string> = {
  iafd: 'iafd', freeones: 'freeones', indexxx: 'indexxx', twitter: 'twitter',
  instagram: 'instagram', imdb: 'imdb', wikidata: 'wikidata', wikipedia: 'wikipedia',
  fanza: 'fanza', manyvids: 'manyvids', onlyfans: 'onlyfans',
  'official homepage': 'homepage', homepage: 'homepage', official: 'homepage',
}

const MERGE_HOPS = 4

export class ThePornDbActorSource extends BaseActorSource {
  readonly profile: ActorSourceProfile = {
    name: 'theporndb',
    baseUrl: 'https://theporndb.net/graphql',
    capabilities: ['profile'],
    genders: [ActorGender.Female, ActorGender.Male],
  }

  /** 无 token 不发请求 */
  override async fetch(name: string): Promise<ActorMetadata | null> {
    const token = this.ctx.apiToken
    if (!token || !name.trim()) return null

    const headers = { Authorization: `Bearer ${token}` }
    const payload = await this.gql(SEARCH_QUERY, { term: name }, headers)
    if (!payload) return null
    const results = payload.searchPerformer
    if (!Array.isArray(results)) return null
    const hit = pickPerformer(results, name)
    if (!hit) return null
    const resolved = await this.followMerge(hit, headers)
    return resolved ? performerToMetadata(resolved) : null
  }

  /** deleted 条目跟 merged_into_id；无合并目标则丢弃。环/过深视为未命中。 */
  private async followMerge(hit: any, headers: Record<string, string>): Promise<any | null> {
    let current: any = hit
    const seen = new Set<string>()
    for (let i = 0; i < MERGE_HOPS; i++) {
      if (!current) return null
      const pid = String(current.id || '').trim()
      if (pid) {
        if (seen.has(pid)) return null
        seen.add(pid)
      }
      if (current.deleted !== true) return current
      const mergeId = String(current.merged_into_id || '').trim()
      if (!mergeId) return null
      const payload = await this.gql(FIND_QUERY, { id: mergeId }, headers)
      const found = payload?.findPerformer
      current = found && typeof found === 'object' ? found : null
    }
    return null
  }

  private async gql(query: string, variables: Record<string, any>, headers: Record<string, string>): Promise<any | null> {
    const data = await HttpClient.postJson(this.profile.baseUrl, { query, variables }, {
      timeout: this.ctx.timeout,
      headers: { ...headers, ...(this.ctx.headers || {}) },
      userAgent: this.ctx.userAgent,
      ignoreCert: this.ctx.ignoreCert ?? true,
      proxy: this.ctx.proxy,
      retries: 1,
    })
    if (!data || typeof data !== 'object') return null
    const payload = data.data
    return payload && typeof payload === 'object' ? payload : null
  }
}

/** 精确匹配 canonical 名或 aliases；比较 NFKC + casefold。不回退首条，避免模糊搜索误伤。 */
export function pickPerformer(results: any[], name: string): any | null {
  const needle = normKey(name)
  if (!needle) return null
  for (const item of results) {
    if (!item || typeof item !== 'object') continue
    if (performerNames(item).some(n => normKey(n) === needle)) return item
  }
  return null
}

/** GraphQL Performer → ActorMetadata；无名则 null */
export function performerToMetadata(perf: any): ActorMetadata | null {
  const name = norm(perf?.name)
  if (!name) return null

  const rawAliases = perf?.aliases
  const aliasSrc = Array.isArray(rawAliases) ? rawAliases : []
  const aliases = aliasSrc
    .filter(a => a)
    .map(a => norm(String(a)))
    .filter(a => a && a !== name)

  const meas = perf?.measurements && typeof perf.measurements === 'object' ? perf.measurements : {}
  const performerId = String(perf?.id || '').trim()
  const birthday = perf?.birth_date
  const tagline = norm(perf?.disambiguation) || undefined

  return {
    name,
    aliases: dedupe(aliases),
    gender: GENDER_MAP[String(perf?.gender || '')],
    birthday: typeof birthday === 'string' ? birthday : undefined,
    birthplace: norm(perf?.country) || undefined,
    height: positiveInt(perf?.height),
    bust: positiveInt(meas.band_size),
    waist: positiveInt(meas.waist),
    hip: positiveInt(meas.hip),
    cup: norm(meas.cup_size) || undefined,
    tagline,
    imageUrls: imageUrls(perf),
    providerIds: providerIds(perf, performerId),
    sourceUrl: performerId ? `https://theporndb.net/performers/${performerId}` : undefined,
  }
}

/** 按图片面积降序（大图优先） */
function imageUrls(perf: any): string[] {
  const images = Array.isArray(perf?.images) ? perf.images.filter((i: any) => i && typeof i === 'object') : []
  const ranked = images.slice().sort((a: any, b: any) => imageArea(b) - imageArea(a))
  const urls: string[] = []
  for (const img of ranked) {
    const url = norm(img.url)
    if (url && !urls.includes(url)) urls.push(url)
  }
  return urls
}

function imageArea(img: any): number {
  return (positiveInt(img?.width) || 0) * (positiveInt(img?.height) || 0)
}

function providerIds(perf: any, performerId: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (performerId) out.theporndb = performerId
  const rawUrls = perf?.urls
  if (!Array.isArray(rawUrls)) return out
  for (const item of rawUrls) {
    if (!item || typeof item !== 'object') continue
    const url = norm(item.url)
    if (!url || url.toLowerCase().includes('theporndb.net')) continue
    const key = URL_TYPE_KEYS[normKey(item.type)]
    if (!key || key in out) continue
    out[key] = url
  }
  return out
}

function performerNames(perf: any): string[] {
  const names = [String(perf?.name || '')]
  const aliases = perf?.aliases
  if (Array.isArray(aliases)) names.push(...aliases.filter(Boolean).map((a: any) => String(a)))
  return names.filter(n => norm(n))
}

function dedupe(values: string[]): string[] {
  const out: string[] = []
  for (const v of values) if (v && !out.includes(v)) out.push(v)
  return out
}

export const thePornDbActorSource = new ThePornDbActorSource()
