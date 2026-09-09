// 演员档案服务：多源调度 + 聚合（移植自 amane handlers/actor_scrape.py 的调度逻辑）
import { emptyAggregatedActor, mergeActorMetadata, type AggregatedActor } from './aggregator'
import { actorSourceRegistry } from './source'
import { GFriendsActorSource } from './sites/gfriends'
import { JavDbActorSource } from './sites/javdb'
import { MinnanoActorSource } from './sites/minnano'
import { R18ActorSource } from './sites/r18'
import { ThePornDbActorSource } from './sites/theporndb'
import { WikidataActorSource } from './sites/wikidata'
import {
  ActorGender, sourceAllowsGender, type ActorFetchContext, type ActorMetadata, type ActorSource,
} from './types'
import { logService } from '../log-service'
import { CONFIG_DEFAULTS, type ActorSourceSetting } from '../config-service'

// 注册顺序即默认优先级（对齐 amane：档案站优先，头像源次之）
//
// 【设置页「演员信息数据源」】原先 JavDb / Wikidata 被注释掉（硬编码不可用），
// 现在全部注册进来，改由配置里的 enabled 控制是否参与同步：
// 默认仅 minnano / gfriends / theporndb 启用，行为与此前一致；
// 用户在设置页勾选后即可启用，并能改 baseUrl 指向镜像。
actorSourceRegistry.register(MinnanoActorSource)
actorSourceRegistry.register(JavDbActorSource)
actorSourceRegistry.register(WikidataActorSource)
actorSourceRegistry.register(GFriendsActorSource)
actorSourceRegistry.register(ThePornDbActorSource)
// R18 演员源：复用本地 PG 镜像的 derived_actress；默认关闭，需在设置页「演员信息数据源」勾选启用，
// 且要求 R18 影片源已启用（共用 R18Config 连接）。
actorSourceRegistry.register(R18ActorSource)

/**
 * 演员数据源配置（设置页「演员信息数据源」增删改查的结果）
 * 由 actor.ipc 的 actor:sources:set 在读取/保存配置时调用 load() 灌入。
 */
class ActorSourceSettingsStore {
  private list: ActorSourceSetting[] = [...CONFIG_DEFAULTS.ActorSources]

  /** 载入配置（缺省项回落到内置默认值，保证新增站点不会丢失） */
  load(list: ActorSourceSetting[] | undefined | null): void {
    const merged = [...CONFIG_DEFAULTS.ActorSources]
    for (const s of list || []) {
      if (!s?.name) continue
      const i = merged.findIndex(m => m.name === s.name)
      if (i >= 0) merged[i] = { ...merged[i], ...s }
      else merged.push(s)
    }
    this.list = merged
  }

  all(): ActorSourceSetting[] { return this.list }

  /** 未在任何配置里出现的站点视为启用（避免新增内置源被静默屏蔽） */
  isEnabled(name: string): boolean {
    const hit = this.list.find(s => s.name === name)
    return hit ? hit.enabled !== false : true
  }

  /** 自定义 baseUrl（镜像）；未配置则用源自带的地址 */
  baseUrlOf(name: string, fallback: string): string {
    const hit = this.list.find(s => s.name === name)
    const u = (hit?.baseUrl || '').trim()
    return u || fallback
  }

  /** 需要鉴权站点的 Token（如 theporndb） */
  tokenOf(name: string): string | undefined {
    return (this.list.find(s => s.name === name)?.apiToken || '').trim() || undefined
  }
}

export const actorSourceSettings = new ActorSourceSettingsStore()

export interface ActorProfileFetchOptions {
  /** 已知性别，用于跳过不覆盖该性别的站点（未知性别只走双向站） */
  gender?: ActorGender
  /** 额外查找名（DB 里已存的别名），逐个尝试直到命中 */
  lookupNames?: string[]
  /** 限制并指定站点顺序；不传则用注册表顺序 */
  sites?: string[]
  /** 每个站点的失败是否记日志（默认 true） */
  verbose?: boolean
  /** 取消信号：取消时立即停止后续站点抓取 */
  signal?: AbortSignal
}

export interface ActorProfileAttempt {
  site: string
  ok: boolean
  /** 命中的查找名 */
  matchedName?: string
  error?: string
}

export interface ActorProfileResult {
  actor: AggregatedActor
  /** 命中的站点（按优先级） */
  hits: string[]
  attempts: ActorProfileAttempt[]
  /** 因性别覆盖被跳过的站点 */
  skippedByGender: string[]
}

/** 判断是否有任何实质字段（决定成败） */
export function hasAnyField(agg: AggregatedActor): boolean {
  return Boolean(
    agg.imageUrls.length ||
    agg.birthday || agg.birthplace || agg.height || agg.bust || agg.waist ||
    agg.hip || agg.cup || agg.overview || agg.tagline ||
    agg.gender !== ActorGender.Unknown ||
    Object.keys(agg.providerIds).length || Object.keys(agg.sourceUrls).length,
  )
}

class ActorProfileService {
  /**
   * 源实例缓存：gFriends 的 Filetree 索引是一次性大文件（数 MB），
   * 必须跨演员复用实例，否则同步 N 个演员就会重复拉取 N 次索引。
   */
  private instances = new Map<Function, ActorSource>()

  /**
   * 把设置页配的 baseUrl 覆盖到源实例上（支持换镜像）。
   * 实例是复用的，所以每次取用都要重新套用一次，改完设置立即生效。
   */
  private applySettings(inst: ActorSource): ActorSource {
    const custom = actorSourceSettings.baseUrlOf(inst.profile.name, inst.profile.baseUrl)
    if (custom && custom !== inst.profile.baseUrl) {
      ;(inst.profile as { baseUrl: string }).baseUrl = custom
    }
    return inst
  }

  private getInstance(cls: new (ctx?: ActorFetchContext) => ActorSource, ctx: ActorFetchContext): ActorSource {
    let inst = this.instances.get(cls)
    if (!inst) {
      inst = this.applySettings(new cls(ctx))
      this.instances.set(cls, inst)
      return inst
    }
    // 复用实例：只需更新请求上下文（UA/Cookie/代理/缓存目录）
    const anyInst = inst as { setContext?: (c: ActorFetchContext) => void }
    anyInst.setContext?.(ctx)
    return this.applySettings(inst)
  }

  /** 列出当前注册的档案源名（供前端展示可选站点） */
  sites(): { name: string; baseUrl: string; enabled: boolean; capabilities: string[]; genders: number[] }[] {
    return actorSourceRegistry.classes().map(cls => {
      const inst = this.applySettings(this.getInstance(cls, {}))
      return {
        name: inst.profile.name,
        baseUrl: inst.profile.baseUrl,
        enabled: actorSourceSettings.isEnabled(inst.profile.name),
        capabilities: inst.profile.capabilities,
        genders: inst.profile.genders,
      }
    })
  }

  /**
   * 抓取演员档案：按优先级访问各源，逐个查找名尝试，最后字段级聚合。
   * 不会因单站失败而整体失败——只要任一源有结果即返回。
   */
  async fetchProfile(
    name: string,
    ctx: ActorFetchContext = {},
    opts: ActorProfileFetchOptions = {},
  ): Promise<ActorProfileResult> {
    const verbose = opts.verbose !== false
    const trimmed = (name || '').trim()
    if (!trimmed) {
      return { actor: emptyAggregatedActor(), hits: [], attempts: [], skippedByGender: [] }
    }

    // theporndb 等需要 Token 的源：把设置页填的 Token 注入请求上下文（只有该源会读这个字段）
    if (!ctx.apiToken) {
      const token = actorSourceSettings.tokenOf('theporndb')
      if (token) ctx.apiToken = token
    }

    // 查找名顺序：主名 → 别名（去重）
    const lookupNames: string[] = []
    for (const n of [trimmed, ...(opts.lookupNames || [])]) {
      const s = (n || '').trim()
      if (s && !lookupNames.includes(s)) lookupNames.push(s)
    }

    // 是否用户显式指定了站点（显式指定时不再按「启用/性别」剔除，完全尊重用户选择）
    const explicit = !!opts.sites?.length

    // 实例化（复用缓存实例）+ 套用设置页配的镜像地址，再按 profile 分类
    const all = actorSourceRegistry.classes().map(cls => this.applySettings(this.getInstance(cls, ctx)))
    // 设置页里被禁用的数据源直接剔除；用户显式指定站点时尊重其选择，不做启用过滤
    const available = explicit ? all : all.filter(s => actorSourceSettings.isEnabled(s.profile.name))
    // 显式指定数据源（如单选 minnano）：完全尊重用户选择，跳过性别/能力过滤
    const selected = explicit
      ? opts.sites!
        .map(s => available.find(a => a.profile.name === s))
        .filter((a): a is ActorSource => Boolean(a))
      : available

    const gender = opts.gender ?? ActorGender.Unknown
    const eligible: ActorSource[] = []
    const skippedByGender: string[] = []
    if (explicit) {
      // 用户显式选择：不再按性别剔除，保证“单选某源”真正生效
      eligible.push(...selected)
    } else {
      for (const s of selected) {
        if (sourceAllowsGender(s.profile, gender)) eligible.push(s)
        else skippedByGender.push(s.profile.name)
      }
    }

    const profileSites = eligible.filter(s => s.profile.capabilities.includes('profile')).map(s => s.profile.name)
    const imageSites = eligible.filter(s => s.profile.capabilities.includes('image')).map(s => s.profile.name)

    const results: Record<string, ActorMetadata | null> = {}
    const attempts: ActorProfileAttempt[] = []
    const hits: string[] = []

    for (const source of eligible) {
      if (opts.signal?.aborted) break // 取消：立即停止后续站点抓取
      const site = source.profile.name
      let meta: ActorMetadata | null = null
      let matchedName: string | undefined
      let lastError: string | undefined
      for (const lookupName of lookupNames) {
        try {
          meta = await source.fetch(lookupName)
        } catch (e: any) {
          lastError = e?.message || String(e)
          meta = null
          // 取消信号触发：立即停止整个抓取，不再尝试其它别名/站点
          if (opts.signal?.aborted || /已被取消|已取消|abort|AbortError|ERR_ABORTED/i.test(lastError || '')) break
          continue
        }
        if (meta) { matchedName = lookupName; break }
      }
      if (opts.signal?.aborted) break // 取消：源内已结束，跳出站点循环
      results[site] = meta
      if (meta) {
        hits.push(site)
        attempts.push({ site, ok: true, matchedName })
        if (verbose) logService.info('ActorProfile', `[${site}] 命中 name=${matchedName}`)
      } else {
        attempts.push({ site, ok: false, error: lastError })
        if (verbose) {
          logService.info('ActorProfile', `[${site}] 未命中 name=${trimmed}${lastError ? ` 错误=${lastError}` : ''}`)
        }
      }
    }

    const actor = mergeActorMetadata(results, { profileSites, imageSites })
    return { actor, hits, attempts, skippedByGender }
  }
}

export const actorProfileService = new ActorProfileService()

// ============ 与 Electron 既有 ActorCrawlResult 的适配 ============
export { ActorGender } from './types'
export type {
  ActorFetchContext, ActorMetadata, ActorSource, ActorSourceProfile,
} from './types'
export { mergeActorMetadata, mergeRowsFillEmpty, emptyAggregatedActor } from './aggregator'
export type { AggregatedActor } from './aggregator'
export { actorSourceRegistry } from './source'
export { ageFromBirthday, normalizeCalendarDate, dedupePreserve, splitActorAliases } from './utils'
