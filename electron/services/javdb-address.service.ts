// javdb-address.service.ts：JavDB 最新域名发现（独立于站点加速网关）
// ---------------------------------------------------------------------------------
// 数据源：https://javdb580.com/?locale=zh-CN 首页公告栏
//   <nav class="sub-header"><div class="content">
//     🔥 官方App: <a href="https://app.javdb581.com">app.javdb581.com</a> / ...,
//     最新域名: <a href="https://javdb581.com/">javdb581.com</a> /
//              <a href="https://javdb582.com/">javdb582.com</a>,
//     永久域名: <a href="https://javdb.com/">javdb.com</a>, ...
//
// 【设计红线 —— 不影响现有站点加速】
//   1. 本模块不 import site-gateway / site-accel-config，只负责「发现 + 解析 + 缓存」；
//      由 site-gateway 自行决定是否入池/预热；
//   2. 发现请求 skipGateway=true、quiet=true：失败不算域名失败、不冷却、不改路；
//   3. 只取「最新域名:」与「永久域名:」之间的链接，App/永久域名/App永久域名一律不要；
//   4. 空结果绝不写缓存；任何异常都吞掉并留日志，discover() 永不抛错给调用方。
import * as fs from 'fs'
import * as path from 'path'
import * as cheerio from 'cheerio'
import { app } from 'electron'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'

/** 公告栏所在页面（与发现栏 DB tab 同一数据源、同一会话身份） */
export const JAVDB_SOURCE_URL = 'https://javdb580.com/?locale=zh-CN'
/** 与 site-gateway javdb 族 primary 一致；预热/发现未出结果时业务行为与改动前相同 */
export const JAVDB_FALLBACK_BASE = 'https://javdb580.com'
/** 独立 partition/UA：与 javdb-view / javdb-browse 完全一致，但不在模块层互相 import */
const JAVDB_PARTITION = 'persist:javdb'
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const CACHE_FILE = 'javdb-addresses.json'
/** 发现结果保鲜期：6h 内的重复调用直接复用，避免每次启动都打境外站 */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const FETCH_TIMEOUT_SEC = 15

export interface JavdbAddressResult {
  /** 页面公告栏「最新域名:」段解析出的候选（origin 形式） */
  addresses: string[]
  /** 本次发现时间 */
  at: number
  /** 是否来自本地缓存 */
  fromCache: boolean
  /** 数据源失败原因（只记日志，不影响业务） */
  errors: string[]
}

interface CachedAddresses { addresses: string[]; at: number }

/** 由 site-gateway 预热后写入的「最快可用」顺序；未探测前为空，业务行为与改动前一致 */
let fastOrder: string[] = []

/** 当前 JavDB 首选根地址（预热完成前为内置 primary，零影响） */
export function javdbPreferredBase(): string {
  return fastOrder[0] || JAVDB_FALLBACK_BASE
}

/** 是否已完成有效预热探测（未探测时 fastOrder 为空，禁止把 fallback 当「最快地址」写回配置） */
export function javdbHasFastOrder(): boolean {
  return fastOrder.length > 0
}

/** 仅供 site-gateway 预热流程调用：写入经页面校验 + 延迟排序后的域名 */
export function setJavdbFastOrder(origins: string[]): void {
  const out: string[] = []
  for (const raw of origins || []) {
    const s = String(raw || '').trim().replace(/\/+$/, '')
    try {
      const u = new URL(s)
      if (!/^https?:$/i.test(u.protocol) || !plausibleHost(u.hostname.toLowerCase())) continue
      const base = `${u.protocol}//${u.hostname.toLowerCase()}`
      if (!out.includes(base)) out.push(base)
    } catch { /* 非法候选忽略 */ }
  }
  fastOrder = out
}

function plausibleHost(host: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host)
    && /\.[a-z]{2,}$/.test(host)
    && !/^(?:localhost|127\.0\.0\.1)$/.test(host)
}

/** 归一化候选为 origin：统一 https、剥路径/参数/尾标点，严格域名校验 */
export function normalizeJavdbAddress(raw: string): string | null {
  let s = String(raw || '').trim()
  if (!s) return null
  s = s.replace(/&nbsp;/gi, ' ').replace(/[。；，、！？）)\]】>"'`，,;:!\s]+$/g, '')
  if (!s) return null
  if (/^(?:www\.)/i.test(s)) s = `https://${s}`
  else if (!/^https?:\/\//i.test(s)) {
    if (!/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:\/\S*)?$/i.test(s)) return null
    s = `https://${s}`
  }
  let u: URL
  try { u = new URL(s) } catch { return null }
  if (!/^https?:$/i.test(u.protocol)) return null
  const host = u.hostname.toLowerCase()
  if (!plausibleHost(host)) return null
  return `https://${host}`
}

/** 公告栏的「最新域名」必须是 javdb 系域名；排除 app.* 与抢注/无关链接 */
function isLatestJavdbHost(host: string): boolean {
  return /^(?:www\.)?javdb\d*\.com$/i.test(host) || /^(?:www\.)?javdb\d+\.[a-z]{2,}$/i.test(host)
}

/**
 * 只解析 nav.sub-header .content 中「最新域名:」之后的链接，
 * 遇到「永久域名:」立即停止——App / 永久域名 / App永久域名 / 弹窗按钮都不会被抓到。
 */
export function parseJavdbLatestAddresses(html: string): string[] {
  if (!html || typeof html !== 'string') return []
  const $ = cheerio.load(html)
  const content = $('nav.sub-header .content').first()
  if (!content.length) return []
  const raw = content.html() || content.text() || ''
  const at = raw.indexOf('最新域名')
  if (at < 0) return []
  let segment = raw.slice(at + '最新域名'.length)
  const stop = segment.search(/永久域名/)
  if (stop >= 0) segment = segment.slice(0, stop)
  const out: string[] = []
  for (const m of segment.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    const base = normalizeJavdbAddress(m[1])
    if (!base) continue
    const host = new URL(base).hostname.toLowerCase()
    if (!isLatestJavdbHost(host)) continue
    if (!out.includes(base)) out.push(base)
  }
  return out
}

/** 页面必须是真正的 JavDB 同构站点：影片入口 /v/ + 品牌标题，避免抢注域名入池 */
export function isJavdbPage(html: string): boolean {
  if (!html || typeof html !== 'string') return false
  return /href="\/v\/[a-z0-9]+/i.test(html) && /javdb/i.test(html.slice(0, 2000))
}

// ============ 发现入口 + 本地缓存 ============

function cachePath(): string {
  return path.join(app.getPath('userData'), CACHE_FILE)
}

function readCache(): CachedAddresses | null {
  try {
    const f = cachePath()
    if (!fs.existsSync(f)) return null
    const obj = JSON.parse(fs.readFileSync(f, 'utf-8'))
    const at = Number(obj?.at) || 0
    const addresses = Array.isArray(obj?.addresses)
      ? (obj.addresses as unknown[]).map(v => normalizeJavdbAddress(String(v))).filter((v): v is string => !!v)
      : []
    if (!at || !addresses.length) return null
    return { addresses, at }
  } catch {
    return null
  }
}

function writeCache(addresses: string[]): void {
  try {
    const f = cachePath()
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, JSON.stringify({ addresses, at: Date.now() }, null, 2), 'utf-8')
  } catch (e: any) {
    logService.debug('JavdbAddress', `发现结果缓存写入失败：${e?.message || e}`)
  }
}

function failureText(e: unknown): string {
  return e instanceof Error ? e.message : String(e || '')
}

/**
 * 发现 JavDB 最新域名：公告栏单路来源。
 * force=true 跳过缓存（用户手动刷新/站点改版时使用）。
 * 失败只返回空数组（有旧缓存则降级旧缓存），绝不抛错。
 */
export async function discoverJavdbAddresses(opts: { force?: boolean } = {}): Promise<JavdbAddressResult> {
  const cached = readCache()
  const now = Date.now()
  if (!opts.force && cached && now - cached.at < CACHE_TTL_MS && cached.addresses.length) {
    return { addresses: cached.addresses, at: cached.at, fromCache: true, errors: [] }
  }

  const errors: string[] = []
  let addresses: string[] = []
  try {
    const res = await HttpClient.get(JAVDB_SOURCE_URL, {
      timeout: FETCH_TIMEOUT_SEC, retries: 1, quiet: true, ignoreCert: true, skipGateway: true,
      partition: JAVDB_PARTITION, useSessionCookies: true, userAgent: DESKTOP_UA,
      headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    })
    if (res.status >= 200 && res.status < 400) {
      addresses = parseJavdbLatestAddresses(String(res.data || ''))
    } else {
      errors.push(`公告页：HTTP ${res.status}`)
    }
  } catch (e) {
    errors.push(`公告页：${failureText(e)}`)
  }

  if (!addresses.length) {
    // 空结果绝不写缓存：保留旧缓存供下次降级，避免一次解析失败抹掉已知域名
    if (cached) return { addresses: cached.addresses, at: cached.at, fromCache: true, errors }
    return { addresses, at: now, fromCache: false, errors }
  }
  writeCache(addresses)
  logService.info('JavdbAddress', `最新域名发现完成：${addresses.join(', ')}`)
  if (errors.length) logService.debug('JavdbAddress', `部分来源失败：${errors.join(' | ')}`)
  return { addresses, at: now, fromCache: false, errors }
}
