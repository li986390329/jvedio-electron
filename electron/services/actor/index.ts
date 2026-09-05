// 演员档案服务：多源调度 + 聚合（移植自 amane handlers/actor_scrape.py 的调度逻辑）
import { emptyAggregatedActor, mergeActorMetadata, type AggregatedActor } from './aggregator'
import { actorSourceRegistry } from './source'
import { GFriendsActorSource } from './sites/gfriends'
import { JavDbActorSource } from './sites/javdb'
import { MinnanoActorSource } from './sites/minnano'
import { ThePornDbActorSource } from './sites/theporndb'
import { WikidataActorSource } from './sites/wikidata'
import {
  ActorGender, sourceAllowsGender, type ActorFetchContext, type ActorMetadata, type ActorSource,
} from './types'
import { logService } from '../log-service'

// 注册顺序即默认优先级（对齐 amane：档案站优先，头像源次之）
actorSourceRegistry.register(MinnanoActorSource)
// actorSourceRegistry.register(JavDbActorSource)
// actorSourceRegistry.register(WikidataActorSource)
actorSourceRegistry.register(GFriendsActorSource)
actorSourceRegistry.register(ThePornDbActorSource)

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

  private getInstance(cls: new (ctx?: ActorFetchContext) => ActorSource, ctx: ActorFetchContext): ActorSource {
    let inst = this.instances.get(cls)
    if (!inst) {
      inst = new cls(ctx)
      this.instances.set(cls, inst)
      return inst
    }
    // 复用实例：只需更新请求上下文（UA/Cookie/代理/缓存目录）
    const anyInst = inst as { setContext?: (c: ActorFetchContext) => void }
    anyInst.setContext?.(ctx)
    return inst
  }

  /** 列出当前注册的档案源名（供前端展示可选站点） */
  sites(): { name: string; capabilities: string[]; genders: number[] }[] {
    return actorSourceRegistry.classes().map(cls => {
      const inst = this.getInstance(cls, {})
      return {
        name: inst.profile.name,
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

    // 查找名顺序：主名 → 别名（去重）
    const lookupNames: string[] = []
    for (const n of [trimmed, ...(opts.lookupNames || [])]) {
      const s = (n || '').trim()
      if (s && !lookupNames.includes(s)) lookupNames.push(s)
    }

    // 实例化（复用缓存实例）并按 profile 分类
    const all = actorSourceRegistry.classes().map(cls => this.getInstance(cls, ctx))
    // 显式指定数据源（如单选 minnano）：完全尊重用户选择，跳过性别/能力过滤
    const explicit = !!opts.sites?.length
    const selected = explicit
      ? opts.sites!
        .map(s => all.find(a => a.profile.name === s))
        .filter((a): a is ActorSource => Boolean(a))
      : all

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
