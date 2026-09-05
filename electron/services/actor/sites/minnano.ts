// minnano-av.com 演员详情解析：名字行、三围（T/B/W/H + 罩杯）、生日、出身地
// 移植自 amane/src/amane/crawlers/actor/sites/minnano.py。
// 该源是本项目中唯一稳定提供「三围」的档案源（JavBus/JavLibrary 页面均无此数据）。
import * as cheerio from 'cheerio'
import { BaseActorSource } from '../source'
import { ActorGender, type ActorMetadata, type ActorSourceProfile } from '../types'
import {
  absUrl, dedupePreserve, norm, normalizeCalendarDate, splitActorAliases, stableUrl,
} from '../utils'

// 名字行: ``名前（かな / ローマ字）``；kana 排除括号字符以免注记组被吞入读音
const NAME_RE = /^(.+?)\s*[（(]\s*([^/（）()]+?)\s*\/\s*([^）)]+?)\s*[）)]\s*$/
const FIGURE_RE = /T\s*(\d+)\s*\/\s*B\s*(\d+)\s*(?:\(\s*(?:<[^>]+>)?([A-Z]+)(?:カップ)?(?:<\/[^>]+>)?\s*\))?\s*\/\s*W\s*(\d+)\s*\/\s*H\s*(\d+)/i
const CUP_RE = /([A-Z]+)カップ/i
const ACTRESS_HREF_RE = /actress\d+\.html/i

export class MinnanoActorSource extends BaseActorSource {
  readonly profile: ActorSourceProfile = {
    name: 'minnano',
    baseUrl: 'https://www.minnano-av.com',
    capabilities: ['profile'],
    genders: [ActorGender.Female],
  }

  protected async _search(name: string): Promise<string | null> {
    const url = `${this.profile.baseUrl}/search_result.php?search_scope=actress&search_word=${encodeURIComponent(name)}&search=Go`
    const html = await this.get(url, { Referer: `${this.profile.baseUrl}/` })
    const $ = cheerio.load(html)

    // 精确命中时常 302 到详情页（HttpClient 跟随重定向后 HTML 已是详情）
    if ($('div.act-profile').length) {
      const detail =
        $('link[rel="canonical"]').attr('href') ||
        $('meta[property="og:url"]').attr('content') ||
        ''
      if (detail) return absUrl(detail, this.profile.baseUrl)
      // 回退：从头像路径抠 id
      const img = $('div[class*="thumb"] img[src*="p_actress"]').first().attr('src') || ''
      const m = /\/(\d+)\.jpg/.exec(img)
      if (m) return `${this.profile.baseUrl}/actress${m[1]}.html`
      return null
    }

    // 从搜索列表取首个合理命中：精确名 > 首条演员行
    let exact: string | null = null
    let first: string | null = null
    $('table[class*="tbllist"][class*="actress"] tr').each((_, row) => {
      const $r = $(row)
      const title = $r.find('h2[class*="ttl"] a').first().text().trim()
      const href = $r.find('h2[class*="ttl"] a').first().attr('href') || ''
      if (!href || !ACTRESS_HREF_RE.test(href)) return
      const clean = href.split('?', 1)[0]
      const u = absUrl(clean, this.profile.baseUrl)
      if (!first) first = u
      if (title && title === name) { exact = u; return false }
      return undefined
    })
    return exact || first
  }

  protected async _scrape(url: string): Promise<ActorMetadata | null> {
    const html = await this.get(url, { Referer: `${this.profile.baseUrl}/` })
    return parseMinnanoDetail(html, url, this.profile.baseUrl)
  }
}

/** 解析详情页 HTML → ActorMetadata（供爬虫与单测复用） */
export function parseMinnanoDetail(htmlText: string, pageUrl: string, baseUrl: string): ActorMetadata | null {
  const $ = cheerio.load(htmlText)
  const profile = $('div[class*="act-profile"]').first()
  if (!profile.length) return null

  const rawName = profile.find('h2').first().text()
  if (!rawName) return null
  const [name, nameAliases] = parseNameLine(rawName)

  // 別名 行（可重复）：每行一个旧名 + 读音，与名字行同构解析
  const aliases: string[] = [...nameAliases]
  profile.find('tr').each((_, row) => {
    const $r = $(row)
    const key = $r.find('td span').first().text().trim()
    if (key !== '別名') return
    const rawAlias = $r.find('td p').first().text().trim()
    const [aliasName, aliasReadings] = parseNameLine(rawAlias)
    if (aliasName) {
      aliases.push(aliasName, ...aliasReadings)
    }
  })

  const fields = profileFields($, profile)
  const birthday = normalizeCalendarDate(fields['生年月日'] || '')
  const birthplace = collapseWs(fields['出身地'] || '') || undefined
  const figure = parseFigure(fields['サイズ'] || '')

  const image =
    $('meta[property="og:image"]').attr('content') ||
    $('div[class*="thumb"] img[src*="p_actress"]').first().attr('src') ||
    ''
  const imageUrls = image ? [stableUrl(absUrl(image, baseUrl))] : []

  const sourceUrl =
    $('link[rel="canonical"]').attr('href') ||
    $('meta[property="og:url"]').attr('content') ||
    pageUrl

  return {
    name,
    aliases: dedupePreserve(aliases.filter(a => a && a !== name)),
    birthday,
    birthplace,
    height: figure.height,
    bust: figure.bust,
    waist: figure.waist,
    hip: figure.hip,
    cup: figure.cup,
    imageUrls,
    providerIds: sourceUrl ? { minnano: sourceUrl } : {},
    sourceUrl,
  }
}

/** 名字行 → [规范名, 读音别名]；无括号时原样返回 */
function parseNameLine(raw: string): [string, string[]] {
  const text = norm(raw)
  const m = NAME_RE.exec(text)
  if (!m) return [text, []]
  const name = stripAnnotations(m[1].trim())
  const readings = [m[2], m[3]].map(s => (s || '').trim()).filter(Boolean)
  return [name, readings]
}

/** 剥离名字段尾部的注记括号（如 ``相川美羽(tenshigao)``），注记不进别名 */
function stripAnnotations(name: string): string {
  let current = name
  for (let guard = 0; guard < 8; guard++) {
    const [stripped] = splitActorAliases(current)
    if (stripped === current) return current
    current = stripped
  }
  return current
}

/** 提取「键 → 值」：键为 td 下的 span 文本，值为随后的 td/p 文本 */
function profileFields($: cheerio.CheerioAPI, profile: cheerio.Cheerio<any>): Record<string, string> {
  const out: Record<string, string> = {}
  profile.find('tr').each((_, row) => {
    const $r = $(row)
    const key = $r.find('td span').first().text().trim()
    if (!key) return
    let val = ($r.find('td p').first().text() || $r.find('td').first().text() || '').trim()
    if (!val) return
    // 去掉开头重复的 key 文本
    if (val.startsWith(key)) val = val.slice(key.length).trim()
    out[key] = val
  })
  return out
}

function collapseWs(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** ``T165 / B85(C) / W58 / H86`` → 身高/胸围/腰围/臀围/罩杯 */
function parseFigure(raw: string): {
  height?: number; bust?: number; waist?: number; hip?: number; cup?: string
} {
  const text = norm(raw).replace(/<[^>]+>/g, '')
  const m = FIGURE_RE.exec(text)
  const cupM = CUP_RE.exec(text)
  let cup = (m && m[3]) || (cupM && cupM[1]) || undefined
  if (cup) cup = cup.toUpperCase()
  if (!m) return { cup }
  return {
    height: Number(m[1]),
    bust: Number(m[2]),
    waist: Number(m[4]),
    hip: Number(m[5]),
    cup,
  }
}

export const minnanoActorSource = new MinnanoActorSource()
