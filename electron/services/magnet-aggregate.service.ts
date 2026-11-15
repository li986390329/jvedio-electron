// magnet-aggregate.service.ts：磁力聚合搜索（T3+，移植 other-func2.js 的引擎实现）
// ---------------------------------------------------------------
// 【2026-11-12】从脚本 3.0.1.1 的磁力聚合引擎逐个还原（omag/u3c3/btsearch/
// sukebei/u9a9/sokitty 六引擎，各站 HTML/API 结构照抄脚本选择器）：
//   · 每引擎并发搜索 → 行结构 {title, maglink, size, date, src}
//   · 按 btih 哈希聚合去重（base32→hex），同一条磁力标注「来自 N 站」
//   · btsearch 走带 MD5 签名的 /api/search（key=long2ice，与脚本一致）
//   · omag 是慢引擎：搜索结果还要逐条抓详情页拿 magnet（脚本同款）
//   · 结果按 hash 聚合后缓存 24h（streaming-cache 同款持久化模式）
// JavDB 引擎未纳入：需要 javdb.com 登录态 Cookie，主进程无 session。
import * as crypto from 'crypto'
import * as cheerio from 'cheerio'
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'

export interface MagnetItem {
  title: string
  maglink: string
  size: string
  date: string
  /** 引擎详情页链接（可点开看文件列表） */
  src: string
  /** 文件数（btsearch/omag 有） */
  files?: string
}

export interface MagnetEngineResult {
  name: string
  url: string
  /** pending=排队 loading=搜索中 ok/empty=完成 error=失败（进度事件也用这套状态） */
  status: 'ok' | 'empty' | 'error' | 'skipped' | 'pending' | 'loading'
  count: number
  error?: string
}

export interface MagnetSearchResult {
  /** 每引擎原始行（同一 hash 可能多行，分属不同引擎——分源 tab 数据源） */
  rows: MagnetRow[]
  engines: MagnetEngineResult[]
  /** 本次结果是否来自本地库（未发网络请求） */
  fromLocal: boolean
  /** 本地数据的最近搜索时间（ms），无数据为 0 */
  searchedAt: number
}

export interface MagnetProgress {
  vid: string
  engine: string
  status: 'pending' | 'loading' | 'ok' | 'empty' | 'error' | 'timeout' | 'aborted' | 'start' | 'skipped'
  count?: number
  error?: string
  done?: number
  total?: number
}

const ENGINE_TIMEOUT_SEC = 9
const OMAG_DETAIL_TIMEOUT_SEC = 6
const TOTAL_BUDGET_MS = 30_000
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const ITEMS_PER_ENGINE = 20

interface EngineDef {
  name: string
  host: () => string
  fetch: (kw: string, host: string, signal: AbortSignal) => Promise<{ url: string; items: MagnetItem[] }>
  slow?: boolean
}

/* ---------------- 脚本等价工具 ---------------- */

const B32 = 'abcdefghijklmnopqrstuvwxyz234567'
function base32ToHex(v: string): string {
  let bits = ''
  for (const ch of String(v || '').toLowerCase()) {
    const idx = B32.indexOf(ch)
    if (idx < 0) return ''
    bits += idx.toString(2).padStart(5, '0')
  }
  let hex = ''
  for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
  return hex
}
/** magnet 链接 → 40 位 hex btih（base32 自动转换），聚合去重的 key */
function hashOf(maglink: string): string {
  const m = String(maglink || '').match(/urn:btih:([a-z2-7]{32}|[a-f0-9]{40})(?![a-z0-9])/i)
  if (!m) return ''
  const v = m[1].toLowerCase()
  return v.length === 40 ? v : base32ToHex(v)
}
/** "1.5 GiB" → 字节数（排序用） */
function parseSize(text: string): number {
  const m = String(text || '').match(/([\d.,]+)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB|B)/i)
  if (!m) return 0
  const n = Number(m[1].replace(/,/g, ''))
  const unit: Record<string, number> = { b: 1, kb: 1024, kib: 1024, mb: 1048576, mib: 1048576, gb: 1073741824, gib: 1073741824, tb: 1099511627776, tib: 1099511627776 }
  return Number.isFinite(n) ? Math.round(n * (unit[m[2].toLowerCase()] || 1)) : 0
}
function parseDate(text: string): number {
  const t = String(text || '').trim()
  if (!t) return 0
  const m = t.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/)
  if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const p = Date.parse(t)
  return Number.isFinite(p) ? p : 0
}
/** 脚本 magnetTitleMatchesKeyword：标题宽松匹配番号（字母前缀 + 去零数字） */
function titleMatchesKeyword(title: string, kw: string): boolean {
  const t = String(title || '').toUpperCase()
  const k = String(kw || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!t || !k) return false
  const m = k.match(/^([A-Z]{2,15})0*(\d{2,10})$/)
  if (m) {
    const num = m[2].replace(/^0+(?=\d)/, '')
    return new RegExp(`(?:^|[^A-Z0-9])${m[1]}[\\s._-]*0*${num}(?!\\d)`, 'i').test(t)
  }
  return t.replace(/[^A-Z0-9]/g, '').includes(k)
}

/* ---------------- 引擎实现（照抄脚本选择器） ---------------- */

async function getText(url: string, referer: string, signal: AbortSignal): Promise<string | null> {
  try {
    const r = await HttpClient.get(url, {
      timeout: ENGINE_TIMEOUT_SEC, retries: 0, signal, quiet: true,
      headers: {
        Referer: referer,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    })
    if (!r || r.status < 200 || r.status >= 400) return null
    return String(r.data || '')
  } catch {
    return null
  }
}

/** ØMagnet 详情页拿 magnet（慢：每条结果一次请求） */
async function fetchOmagMagnet(detailUrl: string, referer: string, signal: AbortSignal): Promise<{ maglink: string; files: string }> {
  try {
    const r = await HttpClient.get(detailUrl, {
      timeout: OMAG_DETAIL_TIMEOUT_SEC, retries: 0, signal, quiet: true,
      headers: { Referer: referer, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    })
    if (!r || r.status < 200 || r.status >= 400) return { maglink: '', files: '' }
    const $ = cheerio.load(String(r.data || ''))
    const input = $('#input-magnet').attr('value') || ''
    const anchor = $('a[href^="magnet:"]').attr('href') || ''
    const raw = input || anchor
    const maglink = /^(?:magnet:\?xt=urn:btih:)(?:[a-f0-9]{40}|[a-z2-7]{32})(?:[&]|$)/i.test(raw) ? raw : ''
    const files = $('table.table-hover.file-list thead th:first-child').text().match(/Files\s*\(\s*(\d+)\s*\)/i)?.[1] || ''
    return { maglink, files }
  } catch {
    return { maglink: '', files: '' }
  }
}

const ENGINES: EngineDef[] = [
  {
    name: 'Sukebei',
    host: () => 'sukebei.nyaa.si',
    fetch: async (kw, host, signal: AbortSignal) => {
      const base = `https://${host}`
      const url = `${base}/?f=0&c=0_0&q=${kw}`
      const html = await getText(url, base, signal)
      if (html == null) return { url, items: [] }
      const $ = cheerio.load(html)
      const items: MagnetItem[] = []
      $('tr.default, tr.success').each((_, tr) => {
        const el = $(tr)
        const title = el.find('td:nth-child(2)>a:nth-child(1)').attr('title') || ''
        const maglink = el.find('td:nth-child(3)>a:last-child').attr('href') || ''
        if (!title || !maglink) return
        items.push({
          title,
          maglink,
          size: el.find('td:nth-child(4)').text().trim(),
          date: el.find('td:nth-child(5)').text().trim(),
          src: base + (el.find('td:nth-child(2)>a:nth-child(1)').attr('href') || ''),
        })
      })
      return { url, items }
    },
  },
  {
    name: 'U3C3',
    host: () => 'www.u3c3.com',
    fetch: async (kw, host, signal: AbortSignal) => {
      const base = `https://${host}`
      const home = await getText(base + '/', base, signal)
      if (home == null) return { url: base, items: [] }
      // 首页 script 里的 search21 函数藏着 search2 签名值（脚本同款）
      const nmefafej = home.match(/^\s*var\s+nmefafej\s*=\s*["']([^"']+)["'];?/m)?.[1] || ''
      if (!nmefafej) return { url: base, items: [] }
      const url = `${base}/?search2=${encodeURIComponent(nmefafej)}&search=${encodeURIComponent(kw)}`
      const html = await getText(url, base, signal)
      if (html == null) return { url, items: [] }
      const $ = cheerio.load(html)
      const flat = String(kw || '').toUpperCase().replace(/[-_\s]/g, '')
      const items: MagnetItem[] = []
      $('table.torrent-list tbody tr.default, table.torrent-list tbody tr.success').each((_, tr) => {
        const el = $(tr)
        const a = el.find('td:nth-child(2) a[href*="/view?id="]')
        const mag = el.find('td:nth-child(3) a[href^="magnet:"]').attr('href') || ''
        const title = a.attr('title')?.trim() || a.text().trim() || ''
        if (!title || !mag) return
        if (flat && !title.toUpperCase().replace(/[-_\s]/g, '').includes(flat)) return
        const href = a.attr('href') || ''
        items.push({
          title, maglink: mag,
          size: el.find('td:nth-child(4)').text().trim(),
          date: el.find('td:nth-child(5)').text().trim(),
          src: href ? new URL(href, base).href : url,
        })
      })
      return { url, items }
    },
  },
  {
    name: 'U9A9',
    host: () => 'u9a9.com',
    fetch: async (kw, host, signal: AbortSignal) => {
      const base = `https://${host}`
      const url = `${base}/?type=2&search=${encodeURIComponent(kw)}`
      const html = await getText(url, base + '/', signal)
      if (html == null) return { url, items: [] }
      const $ = cheerio.load(html)
      const items: MagnetItem[] = []
      $('table.torrent-list tbody tr.default, table.torrent-list tbody tr.success').each((_, tr) => {
        const el = $(tr)
        const a = el.find('td:nth-child(2)>a:nth-child(1)')
        const mag = el.find('td:nth-child(3)>a[href^="magnet:"]').attr('href') || ''
        const title = a.attr('title') || a.text().trim() || ''
        if (!title || !mag) return
        if (!titleMatchesKeyword(title, kw)) return
        const href = a.attr('href') || ''
        items.push({
          title, maglink: mag,
          size: el.find('td:nth-child(4)').text().trim(),
          date: el.find('td:nth-child(5)').text().trim(),
          src: href ? (href.startsWith('http') ? href : new URL(href, base).href) : url,
        })
      })
      return { url, items }
    },
  },
  {
    name: 'SoKitty',
    host: () => 'w1.sokitty.me',
    fetch: async (kw, host, signal: AbortSignal) => {
      const base = `https://${host}`
      const url = `${base}/search?key=${encodeURIComponent(kw)}`
      const html = await getText(url, base + '/', signal)
      if (html == null) return { url, items: [] }
      const $ = cheerio.load(html)
      const flat = String(kw || '').toUpperCase().replace(/[-_\s]/g, '')
      const items: MagnetItem[] = []
      $('.panel.search-panel').each((_, p) => {
        const el = $(p)
        const a = el.find('h3.panel-title > a.list-title')
        const href = a.attr('href') || ''
        if (!href.startsWith('/bt/')) return
        const hash = href.replace('/bt/', '')
        if (!hash) return
        const title = a.text().trim()
        if (!flat || !title.toUpperCase().replace(/[-_\s]/g, '').includes(flat)) return
        const info = [...el.find('.panel-footer .info-item')]
        items.push({
          title,
          maglink: `magnet:?xt=urn:btih:${hash}`,
          size: $(info[0]).text().trim(),
          date: $(info[2]).text().trim(),
          src: base + href,
        })
      })
      return { url, items }
    },
  },
  {
    name: 'BTSearch',
    host: () => 'btsearch.love',
    fetch: async (kw, host, signal: AbortSignal) => {
      const base = `https://${host}`
      const url = `${base}/search?keyword=${encodeURIComponent(kw)}`
      const params: Record<string, string> = {
        keyword: kw, limit: '10', offset: '0', mode: '', time: '', sort: 'size', sort_type: 'desc', size: '',
      }
      const api = `${base}/api/search?${new URLSearchParams(params).toString()}`
      // 脚本 buildBTSearchHeaders：x-sign = MD5(sorted params + "&key=long2ice").toUpperCase()
      const ts = Math.floor(Date.now() / 1000).toString()
      const nonce = crypto.randomBytes(6).toString('hex').slice(0, 8)
      const parts = [`timestamp=${ts}`, `nonce=${nonce}`, ...Object.keys(params).map(k => `${k}=${params[k]}`)]
      const sign = crypto.createHash('md5').update(`${parts.sort().join('&')}&key=long2ice`).digest('hex').toUpperCase()
      let body: string | null = null
      try {
        const r = await HttpClient.get(api, {
          timeout: ENGINE_TIMEOUT_SEC, retries: 0, quiet: true,
          headers: {
            Accept: 'application/json, text/plain, */*',
            Referer: url,
            'x-timestamp': ts,
            'x-nonce': nonce,
            'x-sign': sign,
          },
        })
        if (r && r.status >= 200 && r.status < 400) body = String(r.data || '')
      } catch { /* 落到空结果 */ }
      if (body == null) return { url, items: [] }
      let parsed: any
      try { parsed = JSON.parse(body) } catch { return { url, items: [] } }
      const rows: any[] = Array.isArray(parsed?.data) ? parsed.data : Array.isArray(parsed?.data?.data) ? parsed.data.data : []
      const items: MagnetItem[] = []
      for (const row of rows.slice(0, ITEMS_PER_ENGINE)) {
        const title = String(row?.name || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
        const hash = String(row?.hash || '').replace(/^magnet:\?xt=urn:btih:/i, '').replace(/[^a-z0-9]/gi, '')
        if (!/^[a-f0-9]{32,40}$/i.test(hash)) continue
        items.push({
          title: title || `magnet:?xt=urn:btih:${hash}`,
          maglink: `magnet:?xt=urn:btih:${hash}`,
          size: String(row?.size || ''),
          date: String(row?.created_at || row?.created_time || row?.date || ''),
          src: row?.id ? `${base}/torrent/${encodeURIComponent(row.id)}?keyword=${encodeURIComponent(kw)}` : url,
        })
      }
      return { url, items }
    },
  },
  {
    // 慢引擎：搜索结果还要逐条抓详情页拿 magnet（放最后，失败不拖累其他引擎）
    name: 'ØMagnet',
    host: () => 'xn--mag-zna.net',
    slow: true,
    fetch: async (kw, host, signal: AbortSignal) => {
      const base = `https://${host}`
      const url = `${base}/search?q=${encodeURIComponent(kw)}`
      const html = await getText(url, base + '/', signal)
      if (html == null) return { url, items: [] }
      const $ = cheerio.load(html)
      const rows: Array<{ title: string; size: string; date: string; src: string }> = []
      $('tr').each((_, tr) => {
        const el = $(tr)
        const a = el.find('td.result-title a[href^="/!"]')
        const href = a.attr('href') || ''
        if (!a.length || !href) return
        const meta = [...el.find('.result-meta > div')].map(d => $(d).text().trim())
        rows.push({
          title: a.text().trim(),
          size: meta[0] || '',
          date: meta[1] || '',
          src: new URL(href, base).href,
        })
      })
      const items: MagnetItem[] = []
      for (const row of rows.slice(0, 8)) {
        const { maglink, files } = await fetchOmagMagnet(row.src, url, signal)
        if (maglink) items.push({ title: row.title, maglink, size: row.size, date: row.date, src: row.src, files })
      }
      return { url, items }
    },
  },
]

/** 同一 VID 的新搜索会取消旧的，避免换片/连点堆积连接 */
const running = new Map<string, AbortController>()

/* ---------------- 持久化入库（SQLite datas 库） + 本地优先 + 增量 upsert ----------------
 * 【2026-11-12 按用户需求重做】
 *   · 每引擎的原始结果按 (VID, Engine, Hash) 入库——同一条磁力在不同引擎的
 *     记录各自保留（分源 tab 需要），同引擎重搜到则更新字段与时间戳（增量）
 *   · 打开详情：本地有数据 → 直接返回（零网络），UI 标识「本地 + 搜索时间」
 *   · 「重新搜索」：联网搜索 → 结果逐条 upsert（旧数据保留，新数据加入）
 *   · 旧的 JSON 文件缓存废弃，改走数据库 */
import { DBConnection } from '../db/connection'

export interface MagnetRow extends MagnetItem {
  engine: string
  hash: string
  /** 该行最近一次被搜到的时间（ms） */
  updatedAt: number
}

export interface MagnetSearchResult {
  /** 每引擎原始行（同一 hash 可能多行，分属不同引擎——分源 tab 数据源） */
  rows: MagnetRow[]
  engines: MagnetEngineResult[]
  /** 本次结果是否来自本地库（未发网络请求） */
  fromLocal: boolean
  /** 本地数据的最近搜索时间（ms），无数据为 0 */
  searchedAt: number
}

let tableEnsured = false
function ensureTable(): void {
  if (tableEnsured) return
  tableEnsured = true
  DBConnection.getDatasDB().exec(`
    CREATE TABLE IF NOT EXISTS magnet_search_results (
      ID INTEGER PRIMARY KEY AUTOINCREMENT,
      VID TEXT NOT NULL,
      Engine TEXT NOT NULL,
      Hash TEXT NOT NULL,
      Title TEXT DEFAULT '',
      MagnetLink TEXT NOT NULL,
      Size TEXT DEFAULT '',
      SizeBytes INTEGER DEFAULT 0,
      ReleaseDate TEXT DEFAULT '',
      DateTs INTEGER DEFAULT 0,
      DetailUrl TEXT DEFAULT '',
      Files TEXT DEFAULT '',
      UpdateDate INTEGER NOT NULL,
      UNIQUE(VID, Engine, Hash)
    )
  `)
  DBConnection.getDatasDB().exec(
    'CREATE INDEX IF NOT EXISTS idx_msr_vid ON magnet_search_results(VID)',
  )
}

interface DbRow {
  Engine: string
  Hash: string
  Title: string
  MagnetLink: string
  Size: string
  SizeBytes: number
  ReleaseDate: string
  DateTs: number
  DetailUrl: string
  Files: string
  UpdateDate: number
}

function readRows(vid: string): DbRow[] {
  ensureTable()
  return DBConnection.getDatasDB()
    .prepare('SELECT Engine, Hash, Title, MagnetLink, Size, SizeBytes, ReleaseDate, DateTs, DetailUrl, Files, UpdateDate FROM magnet_search_results WHERE VID = ? ORDER BY UpdateDate DESC, SizeBytes DESC')
    .all(vid.toLowerCase()) as unknown as DbRow[]
}

function toRow(item: MagnetItem, engine: string): { hash: string; row: Omit<DbRow, 'UpdateDate'> & { UpdateDate?: number } } | null {
  const hash = hashOf(item.maglink)
  if (!hash) return null
  return {
    hash,
    row: {
      Engine: engine,
      Hash: hash,
      Title: item.title || '',
      MagnetLink: item.maglink,
      Size: item.size || '',
      SizeBytes: parseSize(item.size),
      ReleaseDate: item.date || '',
      DateTs: parseDate(item.date),
      DetailUrl: item.src || '',
      Files: item.files || '',
    },
  }
}

/** 增量 upsert：同 (vid, engine, hash) 更新字段与时间戳，新 hash 插入 */
function upsertEngineRows(vid: string, engine: string, items: MagnetItem[]): number {
  ensureTable()
  const db = DBConnection.getDatasDB()
  const now = Date.now()
  const stmt = db.prepare(`
    INSERT INTO magnet_search_results
      (VID, Engine, Hash, Title, MagnetLink, Size, SizeBytes, ReleaseDate, DateTs, DetailUrl, Files, UpdateDate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(VID, Engine, Hash) DO UPDATE SET
      Title = excluded.Title,
      MagnetLink = excluded.MagnetLink,
      Size = excluded.Size,
      SizeBytes = excluded.SizeBytes,
      ReleaseDate = excluded.ReleaseDate,
      DateTs = excluded.DateTs,
      DetailUrl = excluded.DetailUrl,
      Files = excluded.Files,
      UpdateDate = excluded.UpdateDate
  `)
  let n = 0
  const tx = db.transaction((itemsArg: MagnetItem[]) => {
    for (const it of itemsArg) {
      const parsed = toRow(it, engine)
      if (!parsed) continue
      stmt.run(vid.toLowerCase(), engine, parsed.hash, parsed.row.Title, parsed.row.MagnetLink,
        parsed.row.Size, parsed.row.SizeBytes, parsed.row.ReleaseDate, parsed.row.DateTs,
        parsed.row.DetailUrl, parsed.row.Files, now)
      n += 1
    }
  })
  tx(items)
  return n
}

/** 库行 → 渲染层行 */
function dbRowToMagnetRow(r: DbRow): MagnetRow {
  return {
    title: r.Title, maglink: r.MagnetLink, size: r.Size, date: r.ReleaseDate,
    src: r.DetailUrl, files: r.Files || undefined,
    engine: r.Engine, hash: r.Hash, updatedAt: r.UpdateDate,
  }
}

/** 本地数据的引擎统计（分源 tab 与 chips 数据源） */
function enginesFromRows(rows: DbRow[]): MagnetEngineResult[] {
  const byEngine = new Map<string, number>()
  for (const r of rows) byEngine.set(r.Engine, (byEngine.get(r.Engine) || 0) + 1)
  return [...byEngine.entries()].map(([name, count]) => ({ name, url: '', status: 'ok' as const, count }))
}

/** 并发搜索全部引擎 → 增量入库 → 返回库内全量（本地优先 + 增量更新） */
export async function searchMagnetAggregate(
  vid: string,
  opts: { force?: boolean } = {},
  onProgress?: (ev: MagnetProgress) => void,
): Promise<MagnetSearchResult> {
  const key = String(vid || '').trim().toLowerCase()
  if (!key) return { rows: [], engines: [], fromLocal: false, searchedAt: 0 }

  // ① 本地优先：库里有该番号数据且非强制 → 直接返回（零网络），标识「本地」
  const localRows = readRows(key)
  if (localRows.length && !opts.force) {
    const searchedAt = Math.max(...localRows.map(r => r.UpdateDate))
    return {
      rows: localRows.map(dbRowToMagnetRow),
      engines: enginesFromRows(localRows),
      fromLocal: true,
      searchedAt,
    }
  }

  // ② 联网搜索（force 重搜或本地无数据）：6 引擎并发 → 增量 upsert
  const kw = key.toUpperCase()
  running.get(key)?.abort()
  const controller = new AbortController()
  running.set(key, controller)
  const budget = TOTAL_BUDGET_MS
  const timer = setTimeout(() => controller.abort(), budget)
  const engines: MagnetEngineResult[] = ENGINES.map(e => ({ name: e.name, url: '', status: 'pending', count: 0 }))
  // 引擎结果桶：**请求局部**——模块级共享会让并发请求互相 clear/踩踏，
  // 出现「进度事件显示有结果、最终响应 items 为空」的错位
  const engineBuckets = new Map<string, MagnetItem[]>()
  const emit = (ev: MagnetProgress): void => {
    try { onProgress?.(ev) } catch { /* ignore */ }
  }
  emit({ vid: key, engine: '', status: 'start', done: 0, total: ENGINES.length })

  try {
    await Promise.all(ENGINES.map(async (eng, i) => {
      const host = eng.host()
      engines[i].status = 'loading'
      emit({ vid: key, engine: eng.name, status: 'loading', done: 0, total: ENGINES.length })
      try {
        const r = await eng.fetch(kw, host, controller.signal)
        if (controller.signal.aborted) return
        engineBuckets.set(eng.name, r.items)
        engines[i] = {
          name: eng.name, url: r.url,
          status: r.items.length ? 'ok' : 'empty',
          count: r.items.length,
        }
      } catch (e: any) {
        if (controller.signal.aborted) return
        engines[i] = { name: eng.name, url: `https://${host}`, status: 'error', count: 0, error: String(e?.message || e).slice(0, 80) }
      }
      const doneNow = engines.filter(x => x.status !== 'pending' && x.status !== 'loading').length
      emit({ vid: key, engine: eng.name, status: engines[i].status, count: engines[i].count, done: doneNow, total: ENGINES.length })
    }))
  } finally {
    clearTimeout(timer)
    if (running.get(key) === controller) running.delete(key)
  }

  // ③ 增量入库：每引擎逐条 upsert（旧数据保留，新 hash 加入，已有 hash 刷新时间戳）
  let added = 0
  for (const eng of ENGINES) {
    const bucket = engineBuckets.get(eng.name) || []
    if (bucket.length) added += upsertEngineRows(key, eng.name, bucket)
  }

  // ④ 返回库内全量（本地旧数据 + 本轮新数据 = 增量合并视图）
  const allRows = readRows(key)
  const searchedAt = allRows.length ? Math.max(...allRows.map(r => r.UpdateDate)) : Date.now()
  const usable = engines.some(e => e.status === 'ok' || e.status === 'empty')
  if (!usable && !allRows.length) {
    // 全引擎失败且库为空：返回失败状态（不假装有数据）
    logService.info('MagnetAggregate', `${key} 搜索失败且本地无数据`)
    return { rows: [], engines, fromLocal: false, searchedAt: 0 }
  }
  logService.info('MagnetAggregate', `${key} 搜索完成：新入库 ${added} 条，库内共 ${allRows.length} 条`)
  // 顺手清 90 天未更新的行（防表无限增长；有效数据会被下次搜索刷新时间戳）
  try {
    DBConnection.getDatasDB()
      .prepare('DELETE FROM magnet_search_results WHERE UpdateDate < ?')
      .run(Date.now() - 90 * 24 * 60 * 60 * 1000)
  } catch { /* 清理失败不影响返回 */ }
  return { rows: allRows.map(dbRowToMagnetRow), engines, fromLocal: false, searchedAt }
}
