// preview-source.service.ts：在线预览（三源预览大图，对齐 other-func2.js v3.0.7 的 Ka 模块）
// -------------------------------------------------------------------------------------
// 【2026-11-19】脚本 v3.0.7 把「在线预览」从预览链接改成了三源预览大图：
//   依次尝试 javfree → projectjav → javstore 三个源，每个源 = 搜索页找番号匹配的
//   详情页 → 详情页确认番号匹配 → 抽取预览大图 URL（-1080p/-demosaic 优先）。
//   展示：拿到 url 弹大图浮层；三个源都无图提示「未找到预览图」。
// 会话内内存缓存（脚本用 sessionStorage thumb_cache_v3_{code}，等价语义）。
import * as cheerio from 'cheerio'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'

/** 预览源顺序（脚本 dr.getSourceOrder() 可配置；应用固定默认顺序） */
const SOURCES = ['javfree', 'projectjav', 'javstore'] as const
type PreviewSource = typeof SOURCES[number]

/** 会话内缓存：code → 预览图 URL（脚本 thumb_cache_v3_{code} 等价） */
const sessionCache = new Map<string, string>()

function normalizeForCompare(s: string): string {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function isCodeMatched(haystack: string, code: string): boolean {
  const h = normalizeForCompare(haystack)
  const c = normalizeForCompare(code)
  return !!c && h.includes(c)
}

function pickMatchingDetailLink(links: Array<{ href: string; text: string }>, code: string): { href: string; text: string } | null {
  return links.find(a => isCodeMatched([a.href, a.text].join(' '), code)) || null
}

/** 详情页番号确认：title + h1/h2/h3/.entry-title/.movie-title/.post-title + body 前 5000 字符 */
function isDetailMatched(doc: cheerio.CheerioAPI, url: string, code: string): boolean {
  const title = doc('title').first().text() || ''
  const heads = [...doc('h1, h2, h3, .entry-title, .movie-title, .post-title').toArray()].map(el => doc(el).text() || '').join(' ')
  const bodyHead = (doc('body').first().text() || '').slice(0, 5000)
  return isCodeMatched([url, title, heads, bodyHead].join(' '), code)
}

function normalizePreviewUrl(u: string, base = ''): string {
  if (!u) return ''
  let out = /^https?:\/\//i.test(u) ? u : (base ? absUrl(u, base) : u)
  return out.replace(/^http:/, 'https:')
}

function absUrl(rel: string, base: string): string {
  try { return new URL(rel, base || undefined).href } catch { return rel }
}

/** FC2 纯数字码优先，否则原码（脚本 lookupCode） */
function lookupCode(code: string): string {
  const t = String(code || '').trim()
  const fc = t.match(/^(?:FC2[-_\s]?(?:PPV[-_\s]?)?|PPV[-_\s]?)(\d{6,9})$/i)
  return fc ? fc[1] : t
}

/** javfree 预览图筛选：URL 去查询串后与番号匹配，且是 -1080p / -demosaic / FC2 数字序列图 */
function isJavfreePreviewImage(u: string, code: string): boolean {
  const clean = String(u || '').split('?')[0]
  const c = lookupCode(code)
  const isFc2Digits = /^\d{6,9}$/.test(c)
  const fcRe = isFc2Digits ? new RegExp(`${c}_\\d+\\.(?:jpe?g|png|webp)$`, 'i') : null
  return isCodeMatched(clean, code)
    && (/-1080p\.(?:jpe?g|png|webp)$/i.test(clean)
      || /-demosaic\.(?:jpe?g|png|webp)$/i.test(clean)
      || (!!fcRe && fcRe.test(clean)))
}

/** javfree 选图：p > img[src] 里筛预览图，优先 -1080p → -demosaic → 序列第 1 张 */
function selectJavfreePreviewUrl(doc: cheerio.CheerioAPI, pageUrl: string, code: string): string {
  const candidates: string[] = [...doc('p > img[src]').toArray()]
    .map(el => normalizePreviewUrl(doc(el).attr('src') || '', pageUrl))
    .filter(u => isJavfreePreviewImage(u, code))
  return candidates.find(u => /-1080p\./i.test(u))
    || candidates.find(u => /-demosaic\./i.test(u))
    || candidates.find(u => /_1\.(?:jpe?g|png|webp)$/i.test(u))
    || ''
}

async function getText(url: string, extraHeaders: Record<string, string> = {}): Promise<string | null> {
  try {
    const r = await HttpClient.get(url, {
      timeout: 20, retries: 0, quiet: true,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...extraHeaders,
      },
    })
    if (!r || r.status < 200 || r.status >= 400 || !r.data) return null
    return String(r.data)
  } catch { return null }
}

/* ---------------- 三个源（对齐脚本 Ka.javfree / Ka.projectjav / Ka.javstore） ---------------- */

async function sourceJavfree(code: string): Promise<string | null> {
  try {
    const searchHtml = await getText(`https://javfree.me/search/${encodeURIComponent(code)}`)
    if (!searchHtml) return null
    const $ = cheerio.load(searchHtml)
    const links = [...$('.entry-title > a').toArray()].map(el => ({
      href: absUrl(String($(el).attr('href') || ''), 'https://javfree.me/'),
      text: $(el).text() || '',
    }))
    const detailUrl = pickMatchingDetailLink(links, code)?.href
    if (!detailUrl) return null
    const detailHtml = await getText(detailUrl)
    if (!detailHtml) return null
    const doc = cheerio.load(detailHtml)
    if (!isDetailMatched(doc, detailUrl, code)) return null
    return selectJavfreePreviewUrl(doc, detailUrl, code) || null
  } catch (e: any) {
    logService.warn('PreviewSource', `javfree 获取失败：${String(e?.message || e).slice(0, 80)}`)
    return null
  }
}

async function sourceProjectjav(code: string): Promise<string | null> {
  try {
    const searchUrl = `https://projectjav.com/?searchTerm=${encodeURIComponent(code)}`
    const searchHtml = await getText(searchUrl, {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    })
    if (!searchHtml) return null
    let doc = cheerio.load(searchHtml)
    // 搜索页可能直接 302 到详情页（脚本靠 finalUrl 判断；这里用「页面本身已匹配番号」等价判断）
    let detailUrl = isDetailMatched(doc, searchUrl, code) && /\/movie\//i.test(searchUrl) ? searchUrl : ''
    if (!detailUrl) {
      const links = [...doc('a[href*="/movie/"]').toArray()].map(el => ({
        href: absUrl(String(doc(el).attr('href') || ''), 'https://projectjav.com'),
        text: doc(el).text() || '',
      }))
      const hit = pickMatchingDetailLink(links, code)
      if (!hit) return null
      detailUrl = hit.href
    }
    const detailHtml = detailUrl === searchUrl ? searchHtml : await getText(detailUrl, {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    })
    if (!detailHtml) return null
    doc = cheerio.load(detailHtml)
    if (!isDetailMatched(doc, detailUrl, code)) return null
    // 截图链接：.thumbnail a[data-featherlight="image"]（href 优先，img src 去查询串兜底）
    const shotEl = [...doc('.col-md-12.thumbnail a[data-featherlight="image"], .thumbnail a[data-featherlight="image"]').toArray()]
      .find(el => isCodeMatched([
        doc.html(el as any) || '',
        doc(el).closest('.thumbnail').text() || '',
        detailUrl,
      ].join(' '), code))
    if (shotEl) {
      const href = String(doc(shotEl).attr('href') || '').trim()
      if (href) return normalizePreviewUrl(href, detailUrl)
      const imgSrc = (String(doc(shotEl).find('img').first().attr('src') || '')).replace(/\?.*$/, '')
      if (imgSrc) return normalizePreviewUrl(imgSrc, detailUrl)
    }
    return null
  } catch (e: any) {
    logService.warn('PreviewSource', `projectjav 获取失败：${String(e?.message || e).slice(0, 80)}`)
    return null
  }
}

async function sourceJavstore(code: string): Promise<string | null> {
  try {
    const searchHtml = await getText(`https://javstore.net/search?q=${encodeURIComponent(code)}`)
    if (!searchHtml) return null
    const $ = cheerio.load(searchHtml)
    // 候选详情链接：域内非搜索页，路径是 .html 或 /数字 开头；路径去符号后含番号
    const candidates: string[] = []
    $('a[href]').each((_, a) => {
      const href = String($(a).attr('href') || '')
      if (!href) return
      const abs = absUrl(href, 'https://javstore.net/')
      let host = '', pathname = ''
      try { const u = new URL(abs); host = u.hostname; pathname = u.pathname } catch { return }
      if (!/javstore\.net$/i.test(host)) return
      if (/^\/search(?:[/?#]|$)/i.test(pathname)) return
      const last = decodeURIComponent(pathname.split('/').pop() || '').toLowerCase().replace(/-/g, '')
      if ((/\.html$/i.test(pathname) || /^\/\d+[-/]/.test(pathname)) && last.includes(normalizeForCompare(code)) && !candidates.includes(abs)) {
        candidates.push(abs)
      }
    })
    if (!candidates.length) return null
    for (const detailUrl of candidates.slice(0, 6)) {
      const detailHtml = await getText(detailUrl)
      if (!detailHtml) continue
      const doc = cheerio.load(detailHtml)
      if (!isDetailMatched(doc, detailUrl, code)) continue
      // 抽图：a 文本含 CLICK HERE 的外链优先；否则 _s.jpg 缩略图升位 _l.jpg
      let hit = ''
      for (const a of doc('a').toArray()) {
        if (doc(a).text().includes('CLICK HERE')) {
          const u = String(doc(a).attr('href') || doc(a).attr('data-href') || '').trim()
          if (u) { hit = u; break }
        }
      }
      if (!hit) {
        const sEl = doc('img[src*="_s.jpg"]').first()
        const s = String(sEl.attr('src') || '')
        if (s) hit = s.startsWith('http') ? s : absUrl(s, detailUrl)
        if (hit) hit = hit.replace(/_s\.jpg$/, '_l.jpg')
      }
      if (hit) return normalizePreviewUrl(hit, detailUrl)
    }
    return null
  } catch (e: any) {
    logService.warn('PreviewSource', `javstore 获取失败：${String(e?.message || e).slice(0, 80)}`)
    return null
  }
}

const SOURCE_IMPL: Record<PreviewSource, (code: string) => Promise<string | null>> = {
  javfree: sourceJavfree,
  projectjav: sourceProjectjav,
  javstore: sourceJavstore,
}

/**
 * 在线预览（三源预览大图）：依次尝试 javfree → projectjav → javstore。
 * @returns { url, source } 或 null（三源都无图）
 */
export async function fetchPreviewImage(vid: string): Promise<{ url: string; source: PreviewSource } | null> {
  const code = lookupCode(vid)
  if (!code) return null
  const cached = sessionCache.get(code)
  if (cached) return { url: cached, source: 'cache' as PreviewSource }
  for (const src of SOURCES) {
    try {
      const url = await SOURCE_IMPL[src](code)
      if (url) {
        sessionCache.set(code, url)
        logService.info('PreviewSource', `在线预览命中：${src} → ${url.slice(0, 80)}`)
        return { url, source: src }
      }
      logService.info('PreviewSource', `${src} 无结果，尝试下一个来源`)
    } catch (e: any) {
      logService.warn('PreviewSource', `${src} 异常：${String(e?.message || e).slice(0, 80)}`)
    }
  }
  return null
}
