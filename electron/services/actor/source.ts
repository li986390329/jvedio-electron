// 演员档案源基类 + 注册表 + HTTP 封装
// 移植自 amane/src/amane/crawlers/actor/{base,registry}.py。
import { HttpClient } from '../../utils/http-client'
import type { ActorFetchContext, ActorMetadata, ActorSource, ActorSourceProfile } from './types'
import { logService } from '../log-service'

/**
 * 演员档案源基类。
 * 默认 Template Method：fetch(name) → _search(name) → URL → _scrape(url)。
 * 纯头像源 / API 源直接 override fetch()。
 */
export abstract class BaseActorSource implements ActorSource {
  abstract readonly profile: ActorSourceProfile
  protected ctx: ActorFetchContext

  constructor(ctx: ActorFetchContext = {}) {
    this.ctx = ctx
  }

  /** 注入请求上下文（每次抓取前由服务层设置，便于复用实例） */
  setContext(ctx: ActorFetchContext): void {
    this.ctx = ctx
  }

  async fetch(name: string): Promise<ActorMetadata | null> {
    const url = await this._search(name)
    if (!url) return null
    return this._scrape(url)
  }

  protected async _search(_name: string): Promise<string | null> {
    return null
  }

  protected async _scrape(_url: string): Promise<ActorMetadata | null> {
    return null
  }

  // ---------- HTTP 便捷方法（统一带上 UA/Cookie/代理/超时）----------

  protected reqOpts(extraHeaders: Record<string, string> = {}) {
    const c = this.ctx
    const headers: Record<string, string> = {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7',
      ...(c.headers || {}),
      ...extraHeaders,
    }
    if (c.cookies) headers['Cookie'] = c.cookies
    return {
      timeout: c.timeout,
      headers,
      userAgent: c.userAgent,
      ignoreCert: c.ignoreCert ?? true,
      proxy: c.proxy,
      signal: c.signal,
    }
  }

  protected async get(url: string, extraHeaders: Record<string, string> = {}, retries = 2): Promise<string> {
    const r = await HttpClient.get(url, { ...this.reqOpts(extraHeaders), retries })
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
    return r.data
  }

  protected async getJson<T = any>(url: string, extraHeaders: Record<string, string> = {}, retries = 1): Promise<T> {
    const r = await HttpClient.getJson<T>(url, { ...this.reqOpts(extraHeaders), retries })
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
    return r.data
  }

  protected log(msg: string): void {
    logService.info('ActorSource', `[${this.profile.name}] ${msg}`)
  }
}

/** 按站点名注册与检索演员档案源；classes() 返回注册顺序（即默认优先级） */
export class ActorSourceRegistry {
  private entries: Map<string, new (ctx?: ActorFetchContext) => ActorSource> = new Map()

  register(cls: new (ctx?: ActorFetchContext) => ActorSource & { profile: ActorSourceProfile }): void {
    // 注册时需拿到 profile：用一个空 ctx 试实例化（构造函数不得发请求）
    const probe = new cls()
    this.entries.set(probe.profile.name, cls)
  }

  get(name: string): (new (ctx?: ActorFetchContext) => ActorSource) | undefined {
    return this.entries.get(name)
  }

  /** 注册顺序（即默认 profile / image 源优先级） */
  classes(): (new (ctx?: ActorFetchContext) => ActorSource)[] {
    return Array.from(this.entries.values())
  }

  sites(): string[] {
    return Array.from(this.entries.keys()).sort()
  }
}

export const actorSourceRegistry = new ActorSourceRegistry()
