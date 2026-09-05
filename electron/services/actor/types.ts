// 演员档案元数据模型 + 源契约
// 移植自 amane/src/amane/crawlers/actor/{models,base}.py，适配 Electron/TS 与本地 DB 枚举。
// 与影片爬虫（CrawlerPlugin）隔离：演员档案站与影片站不是同一批，字段模型也不同。

/** 性别：与数据库 actor_info.Gender 对齐（0 未知 / 1 女 / 2 男） */
export enum ActorGender {
  Unknown = 0,
  Female = 1,
  Male = 2,
}

/** 源能力：档案（含生平字段）/ 仅头像 */
export type ActorSourceCapability = 'profile' | 'image'

/** 源声明：注册顺序即默认优先级 */
export interface ActorSourceProfile {
  /** 站点标识，如 minnano / javdb / wikidata / gfriends / theporndb */
  name: string
  baseUrl: string
  capabilities: ActorSourceCapability[]
  /** 该源覆盖的性别；空数组表示不覆盖任何性别（等价于禁用） */
  genders: ActorGender[]
}

/**
 * 单站演员刮削结果；字段均可选（头像源通常只填 imageUrls）。
 * 对应 amane 的 ActorMetadata。
 */
export interface ActorMetadata {
  name?: string
  aliases?: string[]
  gender?: ActorGender
  /** YYYY-MM-DD */
  birthday?: string
  birthplace?: string
  /** 身高 cm */
  height?: number
  /** 胸围 cm（对应 DB Chest） */
  bust?: number
  /** 腰围 cm（对应 DB Waist） */
  waist?: number
  /** 臀围 cm（对应 DB Hipline） */
  hip?: number
  /** 罩杯，单字母 */
  cup?: string
  /** 长简介（维基正文首段） */
  overview?: string
  /** 一句话描述（Wikidata description / disambiguation） */
  tagline?: string
  /** 头像候选，按质量降序（调用方取第一个可用者） */
  imageUrls?: string[]
  /** 外部站点 ID，如 { wikidata: 'Q123', javdb: 'aBcD' } */
  providerIds?: Record<string, string>
  /** 详情页 URL */
  sourceUrl?: string
  /** 源站相对路径（gFriends Content/...），便于溯源，不参与聚合 */
  contentPath?: string
  /** 数据来源站点名（聚合后回填） */
  source?: string
}

/**
 * 演员档案源：按名抓取。
 * 默认 Template Method：fetch → _search(name) → URL → _scrape(url)。
 * 纯头像源 / API 源直接 override fetch()。
 */
export interface ActorSource {
  readonly profile: ActorSourceProfile
  fetch(name: string): Promise<ActorMetadata | null>
}

/** 抓取时的请求上下文（代理/UA/Cookie/超时由 CrawlerHeader 携带） */
export interface ActorFetchContext {
  userAgent?: string
  cookies?: string
  headers?: Record<string, string>
  proxy?: {
    enabled: boolean
    type: 'http' | 'socks'
    host: string
    port: number
    username?: string
    password?: string
  }
  timeout?: number
  ignoreCert?: boolean
  /** ThePornDB API token；无 token 时该源自动跳过 */
  apiToken?: string
  /** gFriends Filetree 索引缓存目录；不传则不落盘缓存 */
  cacheDir?: string
  /** 取消信号：传入后，在途请求可被立即中止（批量同步取消用） */
  signal?: AbortSignal
}

/**
 * 判断源是否支持给定性别。
 * - 已知性别：只走覆盖该性别的源（避免男名误撞女-only 站）。
 * - 未知性别：允许任何“有声明的”源（声明的性别列表非空即视为可用），
 *   这样首次同步（多数演员 Gender=0）也能拿到 minnano 的三围 / gFriends 的头像，
 *   与各源“字段互补”的设计意图一致；纯女-only 站对男名基本搜不到，误命中风险低。
 */
export function sourceAllowsGender(profile: ActorSourceProfile, gender: ActorGender): boolean {
  const supported = profile.genders || []
  if (!supported.length) return false
  if (gender === ActorGender.Unknown) return supported.length > 0
  return supported.includes(gender)
}
