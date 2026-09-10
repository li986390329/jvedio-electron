// JavDB 演员档案：中文别名是该站相对其它档案源的独特字段
// 移植自 amane/src/amane/crawlers/actor/sites/javdb.py。
// 站点契约：详情页只为男优标注性别（zh「男優」/ en「Male」），女优无标记，未标注默认女。
import * as cheerio from 'cheerio'
import { BaseActorSource } from '../source'
import { ActorGender, type ActorMetadata, type ActorSourceProfile } from '../types'
import { absUrl, backgroundImageUrl, dedupePreserve, norm, normKey, parseGenderToken, splitNames } from '../utils'

const ACTOR_PATH_RE = /^\/actors\/([A-Za-z0-9]+)\/?$/
const ACTOR_INDEX_SLUGS = new Set(['censored', 'uncensored', 'western'])
const PLACEHOLDER_AVATAR_RE = /actor_unknow/i
// 影片数标注随语言变化：zh「N 部影片」/ en「N movie(s)」；不匹配会泄进 aliases
const FILM_COUNT_RE = /\d+\s*(?:部影片|movie\(s\))/i

export class JavDbActorSource extends BaseActorSource {
  readonly profile: ActorSourceProfile = {
    name: 'javdb',
    baseUrl: 'https://javdb580.com',
    capabilities: ['profile'],
    genders: [ActorGender.Female, ActorGender.Male],
  }

  protected async _search(name: string): Promise<string | null> {
    const url = `${this.profile.baseUrl}/search?q=${encodeURIComponent(name)}&f=actor&locale=zh`
    const html = await this.get(url, { Referer: `${this.profile.baseUrl}/` })
    const $ = cheerio.load(html)
    // 精确命中偶发落到详情页
    if ($('span[class*="actor-section-name"]').length) {
      const detail = $('link[rel="canonical"]').attr('href')
      return detail ? absUrl(detail, this.profile.baseUrl) : null
    }
    return pickJavDbSearchHit($, name, this.profile.baseUrl)
  }

  protected async _scrape(url: string): Promise<ActorMetadata | null> {
    const html = await this.get(url, { Referer: `${this.profile.baseUrl}/` })
    return parseJavDbActorDetail(html, url, this.profile.baseUrl)
  }
}

/**
 * 精确匹配 canonical 名或 title 别名；比较大小写不敏感。
 * 不回退首条，避免子串误伤。
 */
export function pickJavDbSearchHit($: cheerio.CheerioAPI, name: string, baseUrl: string): string | null {
  const needle = normKey(name)
  if (!needle) return null
  let hit: string | null = null
  $('div[class*="actor-box"] a[href]').each((_, a) => {
    if (hit) return false
    const href = $(a).attr('href') || ''
    const actorId = actorIdFromHref(href)
    if (!actorId) return undefined
    const strong = $(a).find('strong').first()
    const canonical = norm(strong.text() || '')
    const aliases = splitNames($(a).attr('title'))
    const names = [canonical, ...aliases].filter(Boolean)
    if (names.some(n => normKey(n) === needle)) {
      hit = absUrl(href, baseUrl)
      return false
    }
    return undefined
  })
  return hit
}

/** 解析演员详情页 HTML → ActorMetadata */
export function parseJavDbActorDetail(htmlText: string, pageUrl: string, baseUrl: string): ActorMetadata | null {
  const $ = cheerio.load(htmlText)
  const rawNames = $('span[class*="actor-section-name"]').first().text()
  const names = splitNames(rawNames)
  if (!names.length) return null
  const [name, ...extra] = names

  const aliases: string[] = [...extra]
  let gender: ActorGender | undefined
  $('span[class*="section-meta"]').each((_, meta) => {
    const raw = $(meta).text()
    for (const token of splitNames(raw)) {
      const g = parseGenderToken(token)
      if (g !== undefined) { gender = g; continue }
      if (FILM_COUNT_RE.test(token)) continue
      aliases.push(token)
    }
  })
  // javdb 站点契约：未标注性别即女优
  if (gender === undefined) gender = ActorGender.Female

  const imageUrls: string[] = []
  const style = $('div[class*="actor-avatar"] span[class*="avatar"]').first().attr('style') || ''
  const avatar = backgroundImageUrl(style)
  if (avatar && !PLACEHOLDER_AVATAR_RE.test(avatar)) {
    imageUrls.push(absUrl(avatar, baseUrl))
  }

  const source = $('link[rel="canonical"]').attr('href') || pageUrl
  const actorId = actorIdFromHref(source) || actorIdFromHref(pageUrl)

  return {
    name,
    aliases: dedupePreserve(aliases.filter(a => a !== name)),
    gender,
    imageUrls,
    providerIds: actorId ? { javdb: actorId } : {},
    sourceUrl: source,
  }
}

function actorIdFromHref(href: string): string | undefined {
  if (!href) return undefined
  let path = href
  if (href.includes('://')) {
    try { path = new URL(href).pathname } catch { return undefined }
  }
  const m = ACTOR_PATH_RE.exec(path)
  if (!m) return undefined
  const slug = m[1]
  if (ACTOR_INDEX_SLUGS.has(slug.toLowerCase())) return undefined
  return slug
}

export const javDbActorSource = new JavDbActorSource()
