// CrawlerService：Node 原生实现爬虫（替代外部 DLL 插件）
// 来源：Core/Net/VideoDownLoader.cs + Plugins/Crawler/* + Crawler/CrawlerServer.cs
import { builtinPlugins } from '../crawlers'
import { getR18Config } from './r18'
import { downloadService as _downloadService } from './download-service'
import { ConfigService as _ConfigService } from './config-service'
import { logService } from './log-service'
import { HttpClient } from '../utils/http-client'
import {
  actorProfileService, hasAnyField,
  type ActorFetchContext, type AggregatedActor,
} from './actor'

/**
 * 演员档案源名（与影片插件 WebType 是两套命名空间）。
 * 移植自 amane crawlers/actor：档案站与影片站不是同一批，字段模型也不同。
 */
export type ActorSourceName = 'minnano' | 'wikidata' | 'gfriends' | 'theporndb' | 'javdb' | 'r18'
export type ActorSite = WebType | ActorSourceName | 'auto'
export const ACTOR_SOURCE_NAMES: ActorSourceName[] = ['minnano', 'wikidata', 'gfriends', 'theporndb', 'javdb', 'r18']

/** 聚合结果 → Electron 的 ActorCrawlResult（供 actor.ipc 消费） */
function aggregatedToCrawlResult(name: string, agg: AggregatedActor, hits: string[]): ActorCrawlResult {
  const firstSourceUrl = Object.values(agg.sourceUrls)[0] || ''
  return {
    success: true,
    name: name || agg.aliases[0] || '',
    aliases: agg.aliases,
    gender: agg.gender,
    birthday: agg.birthday,
    birthplace: agg.birthplace,
    height: agg.height,
    bust: agg.bust,
    waist: agg.waist,
    hip: agg.hip,
    cup: agg.cup,
    overview: agg.overview,
    tagline: agg.tagline,
    imageUrl: agg.imageUrls[0],
    imageUrls: agg.imageUrls,
    webUrl: firstSourceUrl,
    webType: hits.join('+') || '',
    sourceUrls: agg.sourceUrls,
    providerIds: agg.providerIds,
    fieldSources: agg.fieldSources,
    hits,
    measurements: agg.bust && agg.waist && agg.hip ? `${agg.bust}-${agg.waist}-${agg.hip}` : undefined,
  }
}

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

// ========== 默认 UA & 请求封装（兼容导出，供插件使用）==========
export const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export function httpGet(url: string, header: CrawlerHeader = {}): Promise<{ data: string; status: number; headers: any }> {
  // 统一走 HttpClient（保证代理/超时/重试/日志一致）
  return HttpClient.get(url, {
    timeout: header.timeout,
    headers: header.cookies ? { Cookie: header.cookies, ...(header.headers || {}) } : header.headers,
    userAgent: header.userAgent,
    ignoreCert: header.ignoreCert,
    proxy: header.proxy,
    retries: 2
  })
}

// ========== 服务层 ==========
export class CrawlerService {
  private static instance: CrawlerService | null = null
  private plugins: Map<WebType, CrawlerPlugin> = new Map()

  private constructor() {
    // 从独立目录 crawlers/ 加载内置插件
    for (const p of builtinPlugins) {
      this.registerPlugin(p)
    }
  }

  static getInstance(): CrawlerService {
    if (!CrawlerService.instance) CrawlerService.instance = new CrawlerService()
    return CrawlerService.instance
  }

  registerPlugin(p: CrawlerPlugin): void {
    this.plugins.set(p.webType, p)
  }

  unregisterPlugin(webType: WebType): boolean {
    return this.plugins.delete(webType)
  }

  getPlugin(webType: WebType): CrawlerPlugin | undefined {
    return this.plugins.get(webType)
  }

  listPlugins(): CrawlerPlugin[] {
    return Array.from(this.plugins.values())
  }

  listSupportedSites(): { site: WebType; name: string; version: string; enabled: boolean; pluginID: string; baseUrl: string }[] {
    const map: Record<WebType, string> = { bus: 'JavBus', db: 'JavDB', library: 'JavLibrary', fc2: 'FC2', r18: 'R18 (PG)' }
    const result: any[] = []
    for (const p of this.plugins.values()) {
      const anyP = p as any
      result.push({
        site: p.webType,
        name: map[p.webType] || anyP.name || p.webType,
        version: anyP.version || '1.0.0',
        enabled: true,
        pluginID: p.pluginID,
        baseUrl: p.baseUrl
      })
    }
    return result
  }

  detectSiteByVID(vid: string): WebType | null {
    if (!vid) return null
    if (/^FC2/i.test(vid)) return 'fc2'
    return 'library'
  }

  async fetch(site: WebType, data: { vid: string; header?: CrawlerHeader }): Promise<CrawlerResult> {
    const t0 = Date.now()
    const plugin = this.plugins.get(site)
    logService.info('CrawlerService', `[fetch] site=${site} vid=${data.vid}`)
    if (!plugin) {
      logService.error('CrawlerService', `[fetch] Plugin ${site} not implemented`)
      return { success: false, error: `Plugin ${site} not implemented` }
    }
    const reason = plugin.isAvailable({ vid: data.vid })
    if (reason) {
      logService.warn('CrawlerService', `[fetch] ${site} 不可用：${reason}`)
      return { success: false, error: reason }
    }
    const header = data.header || this.buildDefaultHeader()
    const r = await plugin.getInfo(header, { vid: data.vid })
    logService.info('CrawlerService', `[fetch] ${site} vid=${data.vid} 结果=${r.success ? '成功' : '失败'} 耗时=${Date.now() - t0}ms${r.error ? ` 错误=${r.error}` : ''}`)
    return r
  }

  async autoFetch(vid: string, header?: CrawlerHeader): Promise<CrawlerResult> {
    // 对每个 enabled 的插件按顺序尝试，成功一个立即返回。
    // r18 是本地 PG 镜像（~4ms 命中，覆盖 190 万部），按 R18Config.PreferFirst 决定优先或兜底；
    // 关闭则不入列（isAvailable 也会拦，但提前过滤更高效）。
    const baseOrder: WebType[] = ['library', 'db', 'bus', 'fc2']
    const order: WebType[] = getR18Config().PreferFirst ? ['r18', ...baseOrder] : [...baseOrder, 'r18']
    const detected = this.detectSiteByVID(vid)
    const tries: WebType[] = detected
      ? [detected, ...order.filter(o => o !== detected)]
      : order
    const hdr = header || this.buildDefaultHeader()
    logService.info('CrawlerService', `[autoFetch] vid=${vid} 尝试顺序=${tries.join(',')}`)
    let lastErr: CrawlerResult | null = null
    for (const site of tries) {
      const p = this.plugins.get(site)
      if (!p) continue
      const reason = p.isAvailable({ vid })
      if (reason) { logService.debug('CrawlerService', `[autoFetch] ${site} 跳过：${reason}`); continue }
      const t0 = Date.now()
      logService.info('CrawlerService', `[autoFetch] 尝试 ${site} vid=${vid}`)
      const r = await p.getInfo(hdr, { vid })
      logService.info('CrawlerService', `[autoFetch] ${site} 结果=${r.success ? '成功' : '失败'} 耗时=${Date.now() - t0}ms${r.error ? ` 错误=${r.error}` : ''}`)
      if (r.success) return r
      lastErr = r
    }
    logService.error('CrawlerService', `[autoFetch] 所有站点均未能抓取 VID=${vid}，最后错误=${lastErr?.error || '未知'}`)
    return lastErr || { success: false, error: `所有站点均未能抓取 VID=${vid}` }
  }

  /**
   * 多源聚合抓取演员档案（移植 amane handlers/actor_scrape.py）。
   *
   * 与 fetchActor 的区别：fetchActor 是「首个成功即返回」，本方法按源优先级
   * 访问全部可用源，再按字段填空合并——minnano 给三围、wikidata 给生日/简介、
   * gfriends 给头像，互补而非互斥。
   */
  async fetchActorAggregated(
    name: string,
    header?: CrawlerHeader,
    opts: {
      /** 已知性别（0 未知 / 1 女 / 2 男），用于跳过不覆盖该性别的站点 */
      gender?: number
      /** 额外查找名（DB 已存别名），逐个尝试直到命中 */
      lookupNames?: string[]
      /** 限定/排序站点；不传则用注册表默认优先级 */
      sites?: string[]
      /** gFriends 索引缓存目录 */
      cacheDir?: string
      /** ThePornDB API token */
      apiToken?: string
      /** 取消信号：批量同步取消时立即中止在途请求 */
      signal?: AbortSignal
    } = {},
  ): Promise<ActorCrawlResult> {
    const hdr = header || this.buildDefaultHeader()
    const t0 = Date.now()
    const ctx: ActorFetchContext = {
      userAgent: hdr.userAgent,
      cookies: hdr.cookies,
      headers: hdr.headers,
      proxy: hdr.proxy,
      timeout: hdr.timeout,
      ignoreCert: hdr.ignoreCert,
      cacheDir: opts.cacheDir,
      apiToken: opts.apiToken,
      signal: opts.signal,
    }
    try {
      const r = await actorProfileService.fetchProfile(name, ctx, {
        gender: (opts.gender ?? 0) as 0 | 1 | 2,
        lookupNames: opts.lookupNames,
        sites: opts.sites,
      })
      if (!hasAnyField(r.actor)) {
        logService.info('CrawlerService', `[fetchActorAggregated] 所有演员源均无结果 name=${name} 耗时=${Date.now() - t0}ms`)
        return {
          success: false,
          error: `所有演员档案源均未命中「${name}」`,
          hits: r.hits,
        }
      }
      logService.info(
        'CrawlerService',
        `[fetchActorAggregated] name=${name} 命中源=${r.hits.join(',') || '无'} ` +
        `字段来源=${JSON.stringify(r.actor.fieldSources)} 头像=${r.actor.imageUrls.length} 耗时=${Date.now() - t0}ms`,
      )
      return aggregatedToCrawlResult(name, r.actor, r.hits)
    } catch (e: any) {
      logService.error('CrawlerService', `[fetchActorAggregated] 异常 name=${name}：${e?.message || e}`)
      return { success: false, error: e?.message || String(e) }
    }
  }

  /** 列出可用的演员档案源（供前端勾选） */
  listActorSources(): { name: string; capabilities: string[]; genders: number[] }[] {
    return actorProfileService.sites()
  }

  /**
   * 按演员名抓取资料。
   * - site='auto'：先走多源聚合（minnano/javdb/wikidata/gfriends/theporndb 字段互补），
   *   全部未命中再回退到影片插件的 getActorInfo（JavLibrary/JavBus），保证不弱于旧行为。
   * - site 为影片 WebType（bus/db/library/fc2）：只用对应插件（尊重显式指定）。
   * - site 为演员源名：只用该源。
   */
  async fetchActor(
    site: ActorSite,
    name: string,
    header?: CrawlerHeader,
    opts: {
      gender?: number
      lookupNames?: string[]
      cacheDir?: string
      apiToken?: string
      /** 取消信号：批量同步取消时立即中止在途请求 */
      signal?: AbortSignal
    } = {},
  ): Promise<ActorCrawlResult> {
    const hdr = header || this.buildDefaultHeader()
    const t0 = Date.now()

    // 显式指定演员档案源
    if (ACTOR_SOURCE_NAMES.includes(site as ActorSourceName)) {
      return this.fetchActorAggregated(name, hdr, { ...opts, sites: [site] })
    }
    // 显式指定影片站点 → 旧路径（尊重用户选择）
    // if (site !== 'auto') {
    //   return this.fetchActorFromPlugins([site as WebType], name, hdr)
    // }

    // auto：多源聚合优先，失败回退插件
    const agg = await this.fetchActorAggregated(name, hdr, opts)
    if (agg.success) return agg
    logService.info('CrawlerService', `[fetchActor] 多源聚合未命中，回退影片插件 name=${name}`)
    return this.fetchActorFromPlugins(['library', 'db', 'bus', 'fc2'], name, hdr)
      .then(r => {
        logService.info('CrawlerService', `[fetchActor] name=${name} 最终${r.success ? '成功' : '失败'} 耗时=${Date.now() - t0}ms`)
        return r
      })
  }

  /** 依次尝试影片插件的 getActorInfo，首个成功即返回 */
  private async fetchActorFromPlugins(
    tries: WebType[], name: string, hdr: CrawlerHeader,
  ): Promise<ActorCrawlResult> {
    let lastErr: ActorCrawlResult | null = null
    for (const s of tries) {
      const p = this.plugins.get(s)
      if (!p || typeof p.getActorInfo !== 'function') continue
      try {
        const r = await p.getActorInfo(hdr, { name })
        if (r.success) {
          logService.info('CrawlerService', `[fetchActor] ${s} 成功 name=${name}`)
          return r
        }
        lastErr = r
      } catch (e: any) {
        lastErr = { success: false, error: e?.message || String(e) }
      }
    }
    return lastErr || { success: false, error: `所有站点均未能抓取演员=${name}` }
  }

  async fetchBatch(items: { vid: string; webType?: WebType }[], header?: CrawlerHeader,
    onProgress?: (p: BatchProgress) => void,
    perItemDelay = [50, 3050] as [number, number]
  ): Promise<CrawlerResult[]> {
    const results: CrawlerResult[] = []
    logService.info('CrawlerService', `[fetchBatch] 开始，共 ${items.length} 条`)
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      onProgress?.({ current: i + 1, total: items.length, currentVid: it.vid })
      const webType: WebType = (it.webType as WebType) || this.detectSiteByVID(it.vid) || 'bus'
      try {
        const r = webType && it.webType
          ? await this.fetch(webType, { vid: it.vid, header })
          : await this.autoFetch(it.vid, header)
        results.push(r)
      } catch (e: any) {
        results.push({ success: false, error: e?.message || String(e) })
      }
      logService.info('CrawlerService', `[fetchBatch] ${i + 1}/${items.length} vid=${it.vid} => ${results[i].success ? '成功' : '失败: ' + (results[i].error || '')}`)
      if (i < items.length - 1) {
        const [lo, hi] = perItemDelay
        const delay = lo + Math.random() * (hi - lo)
        await new Promise(r => setTimeout(r, delay))
      }
    }
    return results
  }

  async downloadImage(url: string, savePath: string, opts?: { headers?: Record<string, string>; timeout?: number }): Promise<boolean> {
    // 复用 download-service（静态 import，Vite 打包时会被分析）
    try {
      return await _downloadService.downloadImage({
        url, savePath,
        headers: opts?.headers,
        timeout: opts?.timeout,
        skipExist: false
      })
    } catch {
      return false
    }
  }

  buildDefaultHeader(): CrawlerHeader {
    try {
      const proxyCfg = (_ConfigService as any).read?.('ProxyConfig') ?? (_ConfigService as any).get?.('ProxyConfig', {}) ?? {}
      const ignoreCert = (_ConfigService as any).get?.('WindowConfig.Settings.IgnoreCertVal', true)
      const proxyEnabled = proxyCfg.ProxyMode === 2 && proxyCfg.Server
      const modeDesc = proxyCfg.ProxyMode === 2 ? '自定义' : proxyCfg.ProxyMode === 1 ? '系统（未实现自动转发，将直连）' : '关闭'
      logService.info('CrawlerService', `[header] 代理模式=${proxyCfg.ProxyMode ?? 0}(${modeDesc}) Server=${proxyCfg.Server || '无'} HttpTimeout=${proxyCfg.HttpTimeout ?? '默认10'} => 代理${proxyEnabled ? '启用' : '未启用（直连）'}`)
      return {
        userAgent: DEFAULT_UA,
        timeout: proxyCfg.HttpTimeout || 10,
        ignoreCert: ignoreCert === undefined ? true : !!ignoreCert,
        proxy: proxyEnabled ? {
          enabled: true,
          type: proxyCfg.ProxyType === 1 ? 'socks' : 'http',
          host: proxyCfg.Server!,
          port: proxyCfg.Port || (proxyCfg.ProxyType === 1 ? 1080 : 8080),
          username: proxyCfg.UserName || undefined,
          password: proxyCfg.Password || undefined,
        } : undefined
      }
    } catch (e: any) {
      logService.warn('CrawlerService', `[header] 读取配置失败，使用默认：${e?.message || e}`)
      return { userAgent: DEFAULT_UA, timeout: 10, ignoreCert: true }
    }
  }
}

export const crawlerService = CrawlerService.getInstance()
