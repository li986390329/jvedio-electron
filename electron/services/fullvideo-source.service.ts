// fullvideo-source.service.ts：完整正片播放（T4，移植 other-func2.js JAVDB_FULL_VIDEO）
// ---------------------------------------------------------------
// 【2026-11-14】MissAV 单引擎试水（脚本 resolve/parsePlayerDocument/unpackPlayerScript
// 全链路还原）。后续可扩展 123AV 等第二来源（脚本 resolveWithFallback 的片源2）。
//
// 解析链（脚本等价）：
//   ① slug = getMissavSlug(vid)（FC2/无码特殊站/普通番号，小写）
//   ② 候选 = [slug] 或 [slug-uncensored-leak|slug-chinese-subtitle, slug]（按画质偏好）
//   ③ 逐候选抓 https://missav123.com/cn/{slug}（预算 5s/页）
//   ④ 页面须含 video.player；提取含 dvd_id 的内联 script 且 dvd_id 与 slug 匹配
//   ⑤ unpackPlayerScript：MissAV 用 Dean Edwards packer 压缩（p,a,c,k,d 签名），
//     按 radix 进制数字 token 替换关键词表还原明文
//   ⑥ 从明文提取 source/source1280/source842 → 取最高清
// 播放交给 mpv（原生 HLS + --http-header-fields 带 Referer/Origin）。
import * as cheerio from 'cheerio'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'

export interface FullVideoResult {
  /** 正片流地址（HLS m3u8） */
  url: string
  /** mpv 拉流需要的 HTTP 头 */
  headers: { Referer: string; Origin: string }
  slug: string
  /** 备用清晰度地址（source/source842） */
  alternatives: string[]
}

const MISSAV_BASE = 'https://missav123.com/cn/'
const ORIGIN = 'https://missav123.com'
const PAGE_BUDGET_MS = 5_000

/** 番号 → MissAV slug（脚本 getMissavSlug 等价） */
export function getMissavSlug(vid: string): string {
  const t = String(vid || '').trim().toLowerCase()
  if (!t) return ''
  const fc2 = t.match(/^fc2[-_ ]?(?:ppv[-_ ]?)?(\d{6,9})$/)
  if (fc2) return `fc2-ppv-${fc2[1]}`
  const gachi = t.match(/^gachi[-_](\d+)$/)
  if (gachi) return `gachi${gachi[1]}`
  const special = t.match(/^(\d{6})([_-])(\d{2,3})$/)
  if (special) {
    const [, id, sep, tail] = special
    const host = tail.length === 2 ? 'musume' : tail === '100' ? 'pacopacomama' : sep === '_' ? 'pondo' : 'caribbeancom'
    return `${host}-${id}${sep}${tail}`
  }
  return t.replace(/^10musume-/, 'musume-').replace(/^1pondo-/, 'pondo-').replace(/^heyzo_/, 'heyzo-')
}

/** slug 候选：无码/中字偏好在普通番号后追加变体（脚本 candidates 等价） */
export function slugCandidates(vid: string, preference: 'censored' | 'uncensored' | 'chinese-subtitle' | '' = ''): string[] {
  const slug = getMissavSlug(vid)
  // 脚本校验：slug 形态合法性（合法才可能命中 MissAV 页面）
  if (!/^[a-z0-9][a-z0-9_-]{1,79}$/.test(slug)) return []
  const isPlainDmm = slug === String(vid || '').trim().toLowerCase()
    && /^[a-z]{2,10}-\d{2,5}$/.test(slug)
    && !slug.startsWith('heyzo-')
  if (!isPlainDmm || preference === 'censored') return [slug]
  const suffix = preference === 'uncensored' ? 'uncensored-leak' : 'chinese-subtitle'
  return [`${slug}-${suffix}`, slug]
}

/**
 * 【脚本 unpackPlayerScript 等价】Dean Edwards packer 解包：
 * 匹配 `}('packed', radix, count, 'kw0|kw1'.split('|')` 尾段，按 radix 进制
 * 数字 token（\b{token}\b）替换为关键词表项，还原 eval 前的明文脚本。
 */
export function unpackPlayerScript(src: string): string {
  const m = String(src || '').match(
    /\}\('((?:\\.|[^'\\])*)',\s*(\d+),\s*(\d+),\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/,
  )
  if (!m) return src
  const radix = Number(m[2])
  const count = Number(m[3])
  if (radix < 2 || radix > 36 || count > 500) return src
  const keywords = m[4].split('|')
  let body = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\')
  for (let i = count - 1; i >= 0; i -= 1) {
    if (keywords[i]) body = body.replace(new RegExp(`\\b${i.toString(radix)}\\b`, 'g'), keywords[i])
  }
  return body
}

/** 【脚本 parsePlayerDocument 等价】页面 → 正片 HLS 地址 */
export function parsePlayerDocument(html: string, slug: string): { hls: string; alternatives: string[] } | null {
  const $ = cheerio.load(html)
  if (!$('video.player').length) return null
  // 内联 script：须引用 video.player 且带 dvd_id（校验与 slug 一致，防错页）
  const script = [...$('script')]
    .map(el => $(el).text() || '')
    .find(t => /document\.querySelector\(['"]video\.player['"]\)/.test(t) && /dvd_id:\s*['"]/.test(t))
  if (!script) return null
  if (script.match(/dvd_id:\s*['"]([^'"]+)['"]/i)?.[1]?.toLowerCase() !== slug) return null
  const unpacked = unpackPlayerScript(script)
  const sources: Record<string, string> = {}
  for (const [, key, url] of unpacked.matchAll(
    /\b(source|source1280|source842)\s*=\s*['"](https:\/\/[^'"]+)['"]/gi,
  )) {
    try { sources[key.toLowerCase()] = new URL(url).href } catch { /* 非法 URL 跳过 */ }
  }
  const best = sources.source1280 || sources.source842 || sources.source
  if (!best) return null
  const alternatives = [...new Set([sources.source, sources.source842, sources.source1280].filter(Boolean).filter(u => u !== best))]
  return { hls: best, alternatives }
}

async function fetchPage(url: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const r = await HttpClient.get(url, {
      timeout: Math.max(3, Math.ceil(PAGE_BUDGET_MS / 1000)),
      retries: 0, signal, quiet: true,
      headers: { Accept: 'text/html' },
    })
    if (!r || r.status < 200 || r.status >= 400) return null
    return String(r.data || '')
  } catch { return null }
}

/** 解析正片：逐候选抓 MissAV 页面 → HLS 地址 + mpv 拉流头 */
export async function resolveFullVideo(
  vid: string,
  opts: { preference?: 'censored' | 'uncensored' | 'chinese-subtitle' | '' } = {},
): Promise<FullVideoResult> {
  const slugs = slugCandidates(vid, opts.preference || '')
  if (!slugs.length) throw new Error(`番号 ${vid} 无法构造 MissAV 页面地址`)
  for (const slug of slugs) {
    const html = await fetchPage(`${MISSAV_BASE}${slug}`)
    if (html == null) {
      logService.info('FullVideo', `页面不可达：${slug}`)
      continue
    }
    const parsed = parsePlayerDocument(html, slug)
    if (!parsed?.hls) {
      logService.info('FullVideo', `页面无正片流：${slug}`)
      continue
    }
    logService.info('FullVideo', `${vid} → ${parsed.hls}（slug=${slug}，备用 ${parsed.alternatives.length} 条）`)
    return {
      url: parsed.hls,
      headers: { Referer: `${MISSAV_BASE}${slug}`, Origin: ORIGIN },
      slug,
      alternatives: parsed.alternatives,
    }
  }
  throw new Error('MissAV 未找到可播放的正片流（页面不可达或该番号无正片）')
}
