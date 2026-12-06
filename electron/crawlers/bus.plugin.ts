// JavBus 站点爬虫插件（独立文件，主服务通过 CrawlerPlugin 接口加载）
// 来源：Document/爬虫插件示例/bus/* + 旧版 crawler-service.ts 中内联实现
import * as cheerio from 'cheerio'
import type { CrawlerPlugin, CrawlerResult, CrawlerHeader, WebType, ActorCrawlResult } from './contract'
import { HttpClient } from '../utils/http-client'
import { logService } from '../services/log-service'

/**
 * JavBus 年龄验证 Cookie（2026-11-24 实测）：没有 dv=1 时详情页/演员页会落到
 * Age Verification 页面，解析结果为空。刮削链路的 header.cookies 来自地址配置，
 * 用户可能留空或写成 dv=0 —— 这里统一兜底为 dv=1，且只在缺失时补，
 * 用户自己配的 remember_me / cf_clearance 等 Cookie 原样保留。
 */
export const JAVBUS_AGE_COOKIE = 'dv=1; over18=18'

export function javbusHeaders(header: CrawlerHeader): Record<string, string> {
  const h: Record<string, string> = { ...(header.headers || {}) }
  const raw = String(header.cookies || h.Cookie || h.cookie || '').trim()
  let cookie = raw
  if (/(^|;\s*)dv\s*=/i.test(cookie)) {
    cookie = cookie.replace(/(^|;\s*)dv\s*=\s*[^;]*/i, '$1dv=1')
  } else {
    cookie = cookie ? `${cookie}; ${JAVBUS_AGE_COOKIE}` : JAVBUS_AGE_COOKIE
  }
  if (!/(^|;\s*)over18\s*=/i.test(cookie)) cookie += '; over18=18'
  h.Cookie = cookie
  delete h.cookie
  return h
}

export class JavBusPlugin implements CrawlerPlugin {
  webType: WebType = 'bus'
  pluginID: string = 'bus'
  baseUrl: string
  name: string = 'JavBus'
  version: string = '1.0.0'

  constructor(baseUrl = 'https://www.javbus.com') {
    this.baseUrl = baseUrl
  }

  isAvailable(dataInfo: { vid: string }): string | null {
    if (!dataInfo.vid) return 'VID is empty'
    if (/^FC2/i.test(dataInfo.vid)) return 'FC2 not supported by bus'
    return null
  }

  private detailUrl(vid: string): string {
    return `${this.baseUrl}/${encodeURIComponent(vid.toUpperCase())}`
  }

  async getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult> {
    const logs: string[] = []
    const url = this.detailUrl(dataInfo.vid)
    const t0 = Date.now()
    const push = (m: string): void => { logs.push(m); logService.info('CrawlerBus', m) }
    push(`[开始] 刮削 VID=${dataInfo.vid} URL=${url}`)
    push(`[请求配置] 超时=${header.timeout ?? 10}s 代理=${header.proxy?.enabled ? `${header.proxy.type}://${header.proxy.host}:${header.proxy.port}` : '未配置'}`)
    try {
      const resp = await HttpClient.get(url, {
        timeout: header.timeout,
        headers: javbusHeaders(header),
        userAgent: header.userAgent,
        ignoreCert: header.ignoreCert,
        proxy: header.proxy,          // 【修复】此前遗漏：代理配置未传给 HttpClient → 直连被墙站点导致挂起
        retries: 2
      })
      push(`[响应] HTTP ${resp.status}（${Date.now() - t0}ms，${String(resp.data).length}B）`)
      if (resp.status !== 200) {
        push(`[失败] 非 200 状态码，跳过解析`)
        return { success: false, error: `HTTP ${resp.status}`, logs, StatusCode: resp.status, WebUrl: url, WebType: this.webType }
      }
      const $ = cheerio.load(resp.data)
      const info: CrawlerResult = {
        success: true, logs,
        WebUrl: url, WebType: this.webType,
        DataCode: dataInfo.vid.toUpperCase(),
        ActorNames: [], ActressImageUrl: [],
        Genre: [], ExtraImageUrl: [],
      }

      info.Title = $('h3').first().text().trim() || undefined
      if (info.Title) push(`[解析] Title=${info.Title}`)
      else push('[解析] 未找到 h3 Title')

      const bigImg = $('.bigImage img').attr('src') || $('a.bigImage img').attr('src')
      if (bigImg) { info.BigImageUrl = bigImg; push(`[解析] BigImageUrl=${bigImg}`) }

      $('.info p').each((_, p) => {
        const text = $(p).text().replace(/\s+/g, ' ').trim()
        if (/^識別碼:/i.test(text)) info.DataCode = text.split(':')[1]?.trim() || info.DataCode
        else if (/^發行日期:/i.test(text)) {
          const d = text.split(':')[1]?.trim()
          if (d) { info.ReleaseDate = d; const y = parseInt(d.slice(0, 4), 10); if (y >= 1900) info.Year = y }
        } else if (/^長度:/i.test(text)) {
          const m = text.match(/(\d+)/)
          if (m) info.Duration = parseInt(m[1], 10)
        } else if (/^導演:/i.test(text)) info.Director = text.split(':')[1]?.trim() || undefined
        else if (/^製作商:/i.test(text)) info.Studio = $('p:contains("製作商") a').text().trim() || text.split(':')[1]?.trim() || undefined
        else if (/^發行商:/i.test(text)) info.Series = $('p:contains("發行商") a').text().trim() || text.split(':')[1]?.trim() || undefined
        else if (/^系列:/i.test(text)) info.Series = info.Series || $('p:contains("系列") a').text().trim() || text.split(':')[1]?.trim() || undefined
        else if (/^評分:/i.test(text)) {
          const m = text.match(/([\d.]+)/)
          if (m) info.Rating = parseFloat(m[1])
        }
      })

      $('p .genre, span.genre').each((_, g) => {
        const t = $(g).text().trim()
        if (t && info.Genre!.indexOf(t) === -1) info.Genre!.push(t)
      })

      $('.star-name, .avatar-box a').each((_, el) => {
        const name = $(el).text().trim()
        if (name && !info.ActorNames!.includes(name)) info.ActorNames!.push(name)
      })
      $('.avatar-box img').each((_, el) => {
        const src = $(el).attr('src')
        if (src && /^https?:/.test(src) && !info.ActressImageUrl!.includes(src)) info.ActressImageUrl!.push(src)
      })

      $('#sample-waterfall img, #sample-box img').each((_, el) => {
        const src = $(el).attr('src')
        if (src && /^https?:/.test(src)) info.ExtraImageUrl!.push(src)
      })

      push(`[解析完成] 字段数: Title=${info.Title ? 1 : 0} BigImg=${info.BigImageUrl ? 1 : 0} Date=${info.ReleaseDate || '-'} 演员=${info.ActorNames!.length} 类型=${info.Genre!.length} 样图=${info.ExtraImageUrl!.length} 总耗时=${Date.now() - t0}ms`)
      if (!info.Title && !info.BigImageUrl) {
        push('[失败] 页面解析为空（可能被拦截/封禁或 VID 无效），仅 Title/BigImageUrl 均为空时判定')
        return { success: false, error: 'Page parse empty, maybe blocked or invalid VID', logs, WebUrl: url, WebType: this.webType }
      }
      return info
    } catch (e: any) {
      const dur = Date.now() - t0
      push(`[异常] 请求失败（${dur}ms）：${e?.message || String(e)}`)
      return { success: false, error: e?.message || String(e), logs, WebUrl: url, WebType: this.webType }
    }
  }

  // ========== 演员资料抓取（同步演员信息功能，对标 C# ActorInfo 字段）==========
  private actressUrl(name: string): string {
    return `${this.baseUrl}/actresses/${encodeURIComponent(name)}`
  }

  async getActorInfo(header: CrawlerHeader, data: { name: string }): Promise<ActorCrawlResult> {
    const logs: string[] = []
    const name = (data.name || '').trim()
    const t0 = Date.now()
    const push = (m: string): void => { logs.push(m); logService.info('CrawlerBus', m) }

    if (!name) {
      return { success: false, error: '演员名为空', logs, webType: this.webType }
    }
    const url = this.actressUrl(name)
    push(`[演员] 开始抓取 name=${name} URL=${url}`)

    const reqHeaders: Record<string, string> = {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7',
      'Referer': `${this.baseUrl}/`,
      ...javbusHeaders(header),
    }

    try {
      const resp = await HttpClient.get(url, {
        timeout: header.timeout,
        headers: reqHeaders,
        userAgent: header.userAgent,
        ignoreCert: header.ignoreCert,
        proxy: header.proxy,
        retries: 2,
      })
      push(`[演员] HTTP ${resp.status}（${Date.now() - t0}ms，${String(resp.data).length}B）`)
      if (resp.status !== 200) {
        return { success: false, error: `HTTP ${resp.status}`, logs, webUrl: url, webType: this.webType }
      }

      const $ = cheerio.load(resp.data)
      const result: ActorCrawlResult = {
        success: true, logs, name, webUrl: url, webType: this.webType,
      }

      // 头像：.avatar-box img（JavBus 演员页大图）
      const img = $('.avatar-box img').first().attr('src') || $('a.avatar-box img').first().attr('src')
      if (img) result.imageUrl = /^https?:/i.test(img) ? img : `${this.baseUrl}${img}`
      if (result.imageUrl) push(`[演员] 头像=${result.imageUrl}`)

      // 生平字段：JavBus 演员页偶有 <p class="bio"> / <div class="info"> 文本，
      // 这里做尽力而为的解析（字段缺失时保持未定义，由调用方决定是否覆盖）
      const text = $('.info, .bio, .profile, #waterfall .avatar-box + div').first().text().replace(/\s+/g, ' ').trim()
      if (text) {
        const tryNum = (re: RegExp): number | undefined => {
          const m = text.match(re)
          if (m) { const n = parseInt(m[1], 10); if (!isNaN(n)) return n }
          return undefined
        }
        const height = tryNum(/(\d{2,3})\s*cm/i)
        if (height) result.height = height
        const weight = tryNum(/(\d{2,3})\s*kg/i)
        if (weight) result.weight = weight
        const age = tryNum(/(\d{2})\s*岁/i)
        if (age) result.age = age
        const m = text.match(/罩杯[:：]?\s*([A-Za-z])/i) || text.match(/([A-Z])\s*cup/i)
        if (m) result.cup = m[1].toUpperCase()
        const bt = text.match(/血型[:：]?\s*([ABOAB]+)/i)
        if (bt) result.bloodType = bt[1].toUpperCase()
        const bd = text.match(/生日[:：]?\s*(\d{4}[-/年]\d{1,2}[-/月]\d{1,2})/)
        if (bd) result.birthday = bd[1].replace(/[年月]/g, '-').replace(/\//g, '-')
        const bp = text.match(/出生[地地][:：]?\s*([^\s;；]+)/)
        if (bp) result.birthplace = bp[1].trim()
        const c = text.match(/国籍[:：]?\s*([^\s;；]+)/)
        if (c) result.country = c[1].trim()
        const h = text.match(/爱好[:：]?\s*([^\s;；]+)/)
        if (h) result.hobby = h[1].trim()
      }

      if (!result.imageUrl) {
        push(`[演员] 仅找到生平文本或未解析到头像，按成功返回（字段：${JSON.stringify({
          height: result.height, weight: result.weight, cup: result.cup,
          bloodType: result.bloodType, birthday: result.birthday,
        })})`)
      }
      push(`[演员] 抓取完成 耗时=${Date.now() - t0}ms`)
      return result
    } catch (e: any) {
      const dur = Date.now() - t0
      push(`[演员异常] ${dur}ms：${e?.message || String(e)}`)
      return { success: false, error: e?.message || String(e), logs, webUrl: url, webType: this.webType }
    }
  }
}

export const busPlugin = new JavBusPlugin()
