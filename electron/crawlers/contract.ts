// crawlers/contract.ts：爬虫插件契约（纯类型，零依赖）
//
// 【为什么这些类型要从 services/crawler-service.ts 搬出来】
// 原先插件们（`crawlers/*.plugin.ts`）、插件出口（`crawlers/index.ts`）都从
// crawler-service.ts 取 CrawlerPlugin 等类型，而 crawler-service 又要从 crawlers/index
// 取插件实例 —— 两边互相 import，构成 7 个循环依赖。
//
// 循环依赖的代价不是「报错」（ESM/TS 大多能跑），而是**初始化顺序变得不可预测**：
// crawler-service 顶层就要 `const crawlerService = CrawlerService.getInstance()`，
// 谁先被 require 决定它拿到的 builtinPlugins 是不是已经填好，这类问题只在特定
// 调用顺序下复现，极难查。
//
// 抽一层零依赖的契约即可打破：插件只依赖类型（编译后消失），
// crawler-service 依赖「类型 + 插件实例」，依赖图变成单向。

/** 支持的站点类型（同时也是插件的 webType 字段） */
export type WebType = 'bus' | 'db' | 'library' | 'fc2' | 'r18'

export interface CrawlerHeader {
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
  timeout?: number  // 秒
  ignoreCert?: boolean
}

export interface CrawlerResult {
  success: boolean
  error?: string
  logs?: string[]
  Title?: string
  Plot?: string
  ReleaseDate?: string
  Year?: number
  Duration?: number
  Studio?: string
  Publisher?: string
  Series?: string
  Director?: string
  Genre?: string[]
  Country?: string
  Rating?: number
  ActorNames?: string[]
  ActorIds?: string[]
  ActressImageUrl?: string[]
  BigImageUrl?: string
  SmallImageUrl?: string
  ExtraImageUrl?: string[]
  WebUrl?: string
  WebType?: string
  DataCode?: string
  StatusCode?: number
  Header?: Record<string, string>
  Magnets?: { Link: string; Title: string; Size?: number }[]
}

export interface ActorCrawlResult {
  success: boolean
  error?: string
  logs?: string[]
  /** 演员名（站点侧标准化后的名字） */
  name?: string
  /** 头像远程地址 */
  imageUrl?: string
  /** 生日，形如 1990-01-01 */
  birthday?: string
  /** 年龄 */
  age?: number
  /** 身高 cm */
  height?: number
  /** 体重 kg */
  weight?: number
  /** 血型，如 A/B/O/AB */
  bloodType?: string
  /** 罩杯，单字母 A~Z */
  cup?: string
  /** 国家 */
  country?: string
  /** 民族 */
  nation?: string
  /** 出生地 */
  birthplace?: string
  /** 爱好 */
  hobby?: string
  /** 性别：1 女 2 男 0 未知（与数据库 Gender 枚举对齐） */
  gender?: number
  /** 三围，形如 "B-W-H" */
  measurements?: string
  /** 站点演员页 URL */
  webUrl?: string
  /** 来源站点（多源聚合时为命中的源，用 + 连接） */
  webType?: string

  // ===== 以下为多源聚合（移植 amane）新增字段 =====
  /** 别名（各源 name + aliases 并集） */
  aliases?: string[]
  /** 胸围 cm（对应 DB Chest） */
  bust?: number
  /** 腰围 cm（对应 DB Waist） */
  waist?: number
  /** 臀围 cm（对应 DB Hipline） */
  hip?: number
  /** 长简介（维基正文首段） */
  overview?: string
  /** 一句话描述（Wikidata description） */
  tagline?: string
  /** 头像候选（按源优先级 + 质量降序），调用方取第一个可用者 */
  imageUrls?: string[]
  /** 站点 → 详情页 URL */
  sourceUrls?: Record<string, string>
  /** 外部站点 ID，如 { wikidata: 'Q123', javdb: 'aBcD' } */
  providerIds?: Record<string, string>
  /** 字段 → 来源站点，便于排查「这个值从哪来」 */
  fieldSources?: Record<string, string>
  /** 命中的站点列表 */
  hits?: string[]
}

/** 一个站点插件需要实现的全部接口 */
export interface CrawlerPlugin {
  webType: WebType
  baseUrl: string
  pluginID: string
  isAvailable(dataInfo: { vid: string }): string | null
  getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult>
  /**
   * 按演员名抓取演员资料（头像 + 生平字段）。
   * 可选实现：未实现的站点不会入选 autoFetch 的演员抓取候选。
   */
  getActorInfo?(header: CrawlerHeader, data: { name: string }): Promise<ActorCrawlResult>
}

export interface BatchProgress { current: number; total: number; currentVid: string }
