// javlib-address.service.ts：JavLibrary 防屏蔽地址发现（独立于站点加速网关）
// ---------------------------------------------------------------------------------
// 与 javbus 的「首页防屏蔽地址」不同，JavLibrary 的现行地址公布在两处外部来源：
//   ① https://www.c99i.com/cn/publictopic.php?id=13483
//      管理员置顶帖的隐藏 textarea.bbtext 中，形如「目前可以使用 https://www.h103n.com 。」
//   ② https://zlibz.com/text
//      返回一张 320x60 的高对比度 GIF，图里只有一段网址文字（如 f101w → www.f101w.com）。
//
// 【设计红线 —— 不影响现有站点加速】
//   1. 本模块不 import site-gateway / site-accel-config，绝不反向写网关状态；
//      只负责「发现 + 解析 + 缓存」，由 site-gateway 自行决定是否入池/预热。
//   2. 所有网络请求 skipGateway=true、quiet=true：发现失败不算域名失败、不冷却、不改路；
//   3. 空结果绝不写缓存（避免一次解析失败把旧地址永久覆盖为空）；
//   4. 任何异常都吞掉并留日志，discover() 永不抛错给调用方。
//
// 图片识别不引入 tesseract 等重型 OCR 依赖：该图是纯白底黑字、字符彼此分离，
// 用「投影分割 + 归一化位图 + 紧凑字形模板匹配」即可稳定识别 a-z0-9（模板在
// javlib-glyph-templates.ts，4 种常见无衬线字体，运行时零字体文件依赖）。
import * as fs from 'fs'
import * as path from 'path'
import * as cheerio from 'cheerio'
import { app, nativeImage } from 'electron'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'
import { JAVLIB_GLYPH_TEMPLATES } from './javlib-glyph-templates'

/** 管理员置顶帖（含隐藏 textarea.bbtext 全文） */
export const JAVLIB_TOPIC_URL = 'https://www.c99i.com/cn/publictopic.php?id=13483'
/** 图片形式的现行地址（当前为 GIF；PNG 等由 Electron nativeImage 兜底解码） */
export const JAVLIB_IMAGE_URL = 'https://zlibz.com/text'
/** 预热/发现未出结果时使用的永久域名，与 site-gateway FAMILIES 的 primary 一致 */
export const JAVLIB_FALLBACK_BASE = 'https://www.c99i.com'

const CACHE_FILE = 'javlib-addresses.json'
/** 发现结果保鲜期：6h 内的重复调用直接复用，避免每次启动都打境外站 */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const FETCH_TIMEOUT_SEC = 15
const GLYPH_W = 16
const GLYPH_H = 24
/** 模板渲染基准字号下数字/大写字母的高度（用于区分 0 与 o 等） */
const TEMPLATE_REF_H = 35

export interface JavlibAddressResult {
  /** 主题页「目前可以使用」后解析出的地址 */
  topic: string[]
  /** 图片 OCR 出的地址 */
  image: string[]
  /** 两路合并去重后的完整候选（origin 形式，如 https://www.f101w.com） */
  addresses: string[]
  /** 本次发现时间 */
  at: number
  /** 是否来自本地缓存 */
  fromCache: boolean
  /** 各数据源失败原因（只记日志，不影响业务） */
  errors: string[]
}

interface CachedAddresses {
  addresses: string[]
  at: number
}

interface GrayImage { width: number; height: number; gray: Uint8Array }
interface GlyphBox { x0: number; x1: number; y0: number; y1: number }

/** 由 site-gateway 预热后写入的「最快可用」顺序；未探测前为空，业务行为与改动前一致 */
let fastOrder: string[] = []

/** 当前 JavLibrary 首选根地址（预热完成前为永久域名，零影响） */
export function javlibPreferredBase(): string {
  return fastOrder[0] || JAVLIB_FALLBACK_BASE
}

/** 是否已完成有效预热探测（未探测时 fastOrder 为空，禁止把 fallback 当「最快地址」写回配置） */
export function javlibHasFastOrder(): boolean {
  return fastOrder.length > 0
}

/** 仅供 site-gateway 预热流程调用：写入经页面校验 + 延迟排序后的域名 */
export function setJavlibFastOrder(origins: string[]): void {
  const out: string[] = []
  for (const raw of origins || []) {
    // 保留用户镜像原有的 http/https（normalizeJavlibAddress 会强制 https，不适合这里）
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

/** 严格的域名判定：至少两级、TLD 为字母，排除 IP / localhost */
function plausibleHost(host: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host)
    && /\.[a-z]{2,}$/.test(host)
    && !/^(?:localhost|127\.0\.0\.1)$/.test(host)
}

/** 归一化候选为 origin：统一 https、剥路径/参数/尾标点，严格域名校验 */
export function normalizeJavlibAddress(raw: string): string | null {
  let s = String(raw || '').trim()
  if (!s) return null
  // BBCode：[url=https://x.com]...[/url]
  const bb = /\[url=([^\]]+)\]/i.exec(s)
  if (bb) s = bb[1]
  // 去掉 HTML 实体残留与中文/常见英文尾标点
  s = s.replace(/&nbsp;/gi, ' ').replace(/[。；，、！？）)\]】>"'`，,;:!\s]+$/g, '')
  if (!s) return null
  if (/^(?:www\.)/i.test(s)) s = `https://${s}`
  else if (!/^https?:\/\//i.test(s)) {
    // 只接受「看起来是域名」的裸文本，避免把中文句子整段拼成 URL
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

/**
 * 从置顶帖 HTML 解析「目前可以使用」后的最新地址。
 * 现行页面把正文放在隐藏 <textarea class="bbtext"> 中（可见 .posttext 为空），
 * 故两处都取；只扫前 3 楼，避免楼中楼的旧地址干扰。
 */
export function parseJavlibTopicAddresses(html: string): string[] {
  if (!html || typeof html !== 'string') return []
  const $ = cheerio.load(html)
  const texts: string[] = []
  $('textarea.bbtext, .posttext').slice(0, 6).each((_, el) => {
    const t = String($(el).text() || '').trim()
    if (t) texts.push(t)
  })
  if (!texts.length) texts.push(String(html).replace(/<[^>]+>/g, ' '))

  const out: string[] = []
  for (const text of texts) {
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const at = line.indexOf('目前可以使用')
      if (at < 0) continue
      // 「目前可以使用」之后到行尾即最新地址区，最多再看一行（站点曾换行写 URL）
      const segment = `${line.slice(at + '目前可以使用'.length)} ${i + 1 < lines.length ? lines[i + 1].slice(0, 160) : ''}`
      const candidates = segment.match(/(?:https?:\/\/|www\.)[^\s<>"'\[\]，,。；;]+/gi) || []
      for (const c of candidates) {
        const base = normalizeJavlibAddress(c)
        if (base && !out.includes(base)) out.push(base)
      }
      // 裸域名兜底（如「目前可以使用 h103n.com」）
      if (!candidates.length) {
        const bare = segment.match(/\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+\.[a-z]{2,}\b/i)
        const base = bare ? normalizeJavlibAddress(bare[0]) : null
        if (base && !out.includes(base)) out.push(base)
      }
    }
  }
  return out
}

/** 页面必须是真正的 JavLibrary 同构站点（导航锚点 + 品牌标题），避免把抢注域名当镜像 */
export function isJavlibPage(html: string): boolean {
  if (!html || typeof html !== 'string') return false
  const nav = /vl_searchbyid\.php|vl_newrelease\.php|star_mostfav\.php|videothumblist|video_title/i.test(html)
  const brand = /jav\s*library|javlibrary/i.test(html.slice(0, 6000))
  return nav && brand
}

// ============ GIF / 位图解码（无第三方依赖）============

/** 读 GIF 子块（长度前缀 + 数据，0 结束） */
function readSubBlocks(buf: Buffer, pos: number): { data: Buffer; next: number } {
  const chunks: Buffer[] = []
  while (pos < buf.length) {
    const len = buf[pos++]
    if (len === 0) break
    chunks.push(buf.subarray(pos, Math.min(buf.length, pos + len)))
    pos += len
  }
  return { data: Buffer.concat(chunks), next: pos }
}

/** GIF LZW 解码 → 调色板索引序列 */
function lzwDecode(data: Buffer, minCodeSize: number, expected: number): Uint8Array {
  const clear = 1 << minCodeSize
  const end = clear + 1
  let dict: number[][] = []
  let codeSize = minCodeSize + 1
  let next = end + 1
  let prev: number[] | null = null
  let bitPos = 0
  const out: number[] = []
  const reset = (): void => {
    dict = []
    for (let i = 0; i < clear; i++) dict[i] = [i]
    dict[clear] = []
    dict[end] = []
    codeSize = minCodeSize + 1
    next = end + 1
    prev = null
  }
  const readCode = (): number => {
    let v = 0
    for (let i = 0; i < codeSize; i++) {
      const byte = data[bitPos >> 3]
      if (byte === undefined) return end
      v |= ((byte >> (bitPos & 7)) & 1) << i
      bitPos++
    }
    return v
  }
  reset()
  while (out.length < expected && bitPos + codeSize <= data.length * 8) {
    const code = readCode()
    if (code === clear) { reset(); continue }
    if (code === end) break
    let entry: number[] | undefined
    if (code < next) entry = dict[code]
    else if (code === next && prev) entry = [...prev, prev[0]]
    if (!entry) break
    for (const v of entry) out.push(v)
    if (prev) {
      dict[next] = [...prev, entry[0]]
      next++
      if (next === (1 << codeSize) && codeSize < 12) codeSize++
    }
    prev = entry
  }
  return Uint8Array.from(out.slice(0, expected))
}

/** GIF87a/89a → 灰度缓冲（只取首帧，白底填充；支持隔行） */
export function decodeGifGray(buf: Buffer): GrayImage | null {
  if (!buf || buf.length < 13) return null
  const sig = buf.subarray(0, 6).toString('ascii')
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null
  const width = buf.readUInt16LE(6)
  const height = buf.readUInt16LE(8)
  if (!width || !height || width > 4096 || height > 4096) return null
  let pos = 13
  let gct: Buffer | null = null
  if (buf[10] & 0x80) {
    const size = 3 * (1 << ((buf[10] & 0x07) + 1))
    gct = buf.subarray(pos, Math.min(buf.length, pos + size))
    pos += size
  }
  const canvas = new Uint8Array(width * height)
  canvas.fill(255)
  while (pos < buf.length) {
    const marker = buf[pos++]
    if (marker === 0x3b) break                 // trailer
    if (marker === 0x21) {                     // extension（含 NETSCAPE 循环块）
      pos++                                    // label
      const r = readSubBlocks(buf, pos)
      pos = r.next
      continue
    }
    if (marker !== 0x2c) break                 // 未知块：停止，避免死循环
    const left = buf.readUInt16LE(pos)
    const top = buf.readUInt16LE(pos + 2)
    const iw = buf.readUInt16LE(pos + 4)
    const ih = buf.readUInt16LE(pos + 6)
    const flags = buf[pos + 8]
    pos += 9
    let table = gct
    if (flags & 0x80) {
      const size = 3 * (1 << ((flags & 0x07) + 1))
      table = buf.subarray(pos, Math.min(buf.length, pos + size))
      pos += size
    }
    if (!table) return null
    const minCodeSize = buf[pos++]
    if (minCodeSize > 11 || minCodeSize < 2) return null
    const sub = readSubBlocks(buf, pos)
    pos = sub.next
    const indices = lzwDecode(sub.data, minCodeSize, iw * ih)
    const interlace = !!(flags & 0x40)
    const rows: number[] = interlace
      ? [...Array.from({ length: Math.ceil(ih / 8) }, (_, k) => k * 8),
         ...Array.from({ length: Math.ceil((ih - 4) / 8) }, (_, k) => k * 8 + 4),
         ...Array.from({ length: Math.ceil((ih - 2) / 4) }, (_, k) => k * 4 + 2),
         ...Array.from({ length: Math.ceil((ih - 1) / 2) }, (_, k) => k * 2 + 1)]
      : Array.from({ length: ih }, (_, k) => k)
    let k = 0
    for (const row of rows) {
      if (row >= ih) continue
      for (let x = 0; x < iw; x++) {
        const idx = indices[k++]
        const px = left + x
        const py = top + row
        if (px < 0 || px >= width || py < 0 || py >= height) continue
        const off = idx * 3
        if (off < 0 || off + 2 >= table.length) continue
        canvas[py * width + px] = Math.round(table[off] * 0.299 + table[off + 1] * 0.587 + table[off + 2] * 0.114)
      }
    }
  }
  return { width, height, gray: canvas }
}

/** 通用解码：GIF 走内置解码器；其它格式（PNG/JPEG）在应用内借 nativeImage 兜底 */
export function decodeAddressImage(buf: Buffer): GrayImage | null {
  const gif = decodeGifGray(buf)
  if (gif) return gif
  try {
    const ni = (nativeImage as any)?.createFromBuffer?.(buf)
    const bitmap = ni?.toBitmap?.()
    if (!bitmap || !bitmap.width || !bitmap.height || !bitmap.data) return null
    const width = bitmap.width as number
    const height = bitmap.height as number
    const rgba = bitmap.data as Buffer
    const gray = new Uint8Array(width * height)
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = Math.round(rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114)
    }
    return { width, height, gray }
  } catch {
    return null
  }
}

// ============ 轻量 OCR：投影分割 + 归一化位图 + 模板匹配 ============

/** Otsu 自适应阈值：白底黑字图稳定，遇到轻微灰度背景也能分离 */
function thresholdOf(gray: Uint8Array): number {
  const hist = new Uint32Array(256)
  for (const v of gray) hist[v]++
  const total = gray.length
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]
  let sumB = 0
  let wB = 0
  let best = 0
  let threshold = 160
  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    if (!wB) continue
    const wF = total - wB
    if (!wF) break
    sumB += t * hist[t]
    const mB = sumB / wB
    const mF = (sum - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > best) { best = between; threshold = t }
  }
  return threshold
}

/** 按竖向投影的空白列切出字符格；点号（i/j）与主干同列不会被拆开 */
function splitGlyphs(mask: Uint8Array, w: number, h: number): GlyphBox[] {
  const col = new Uint8Array(w)
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (mask[y * w + x]) { col[x] = 1; break }
    }
  }
  const boxes: GlyphBox[] = []
  let start = -1
  const close = (end: number): void => {
    if (start < 0) return
    let y0 = h
    let y1 = -1
    for (let y = 0; y < h; y++) {
      for (let x = start; x < end; x++) {
        if (mask[y * w + x]) { if (y < y0) y0 = y; if (y > y1) y1 = y }
      }
    }
    if (y1 >= y0 && end - start >= 2 && y1 - y0 >= 5) boxes.push({ x0: start, x1: end, y0, y1 })
    start = -1
  }
  for (let x = 0; x <= w; x++) {
    if (x < w && col[x]) { if (start < 0) start = x }
    else close(x)
  }
  return boxes
}

function normalizeGlyph(mask: Uint8Array, w: number, box: GlyphBox): Uint8Array {
  const out = new Uint8Array(GLYPH_W * GLYPH_H)
  const bw = box.x1 - box.x0
  const bh = box.y1 - box.y0 + 1
  for (let y = 0; y < GLYPH_H; y++) {
    for (let x = 0; x < GLYPH_W; x++) {
      const sx = box.x0 + Math.min(bw - 1, Math.floor(x * bw / GLYPH_W))
      const sy = box.y0 + Math.min(bh - 1, Math.floor(y * bh / GLYPH_H))
      out[y * GLYPH_W + x] = mask[sy * w + sx]
    }
  }
  return out
}

let unpackedTemplates: Array<{ ch: string; grid: Uint8Array; h: number; ratio: number }> | null = null
function templates(): Array<{ ch: string; grid: Uint8Array; h: number; ratio: number }> {
  if (unpackedTemplates) return unpackedTemplates
  unpackedTemplates = JAVLIB_GLYPH_TEMPLATES.map(t => {
    const packed = Buffer.from(t.bits, 'base64')
    const grid = new Uint8Array(GLYPH_W * GLYPH_H)
    for (let i = 0; i < grid.length; i++) grid[i] = (packed[i >> 3] >> (7 - (i & 7))) & 1
    return { ch: t.ch, grid, h: t.bh, ratio: t.bw / Math.max(1, t.bh) }
  })
  return unpackedTemplates
}

function similarity(a: Uint8Array, b: Uint8Array): number {
  let hit = 0
  let union = 0
  for (let i = 0; i < a.length; i++) {
    if (a[i] || b[i]) { union++; if (a[i] === b[i]) hit++ }
  }
  return union ? hit / union : 0
}

export interface ImageOcrResult { text: string; confidence: number }

/** 识别灰度图中的单行网址文字（仅 a-z0-9，小写输出） */
export function recognizeAddressText(img: GrayImage): ImageOcrResult | null {
  const { width: w, height: h, gray } = img
  if (!w || !h || !gray || gray.length < w * h) return null
  const thr = thresholdOf(gray)
  const mask = new Uint8Array(w * h)
  for (let i = 0; i < mask.length; i++) mask[i] = gray[i] < thr ? 1 : 0
  const boxes = splitGlyphs(mask, w, h)
  if (boxes.length < 3 || boxes.length > 24) return null
  const heights = boxes.map(b => b.y1 - b.y0 + 1)
  // 用「众数」作为字号基准：j/q/y 的降部会显著高于正文（如 javlib 中 j=42、正文=33），
  // 取最大值或「较高一批的中位数」都会把 refH 拉高，进而误罚 a/c/x 等正常字符。
  const freq = new Map<number, number>()
  for (const v of heights) freq.set(v, (freq.get(v) || 0) + 1)
  const refH = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] || Math.max(...heights)
  const tpls = templates()
  let text = ''
  let minConfidence = 1
  for (const box of boxes) {
    const grid = normalizeGlyph(mask, w, box)
    const bh = box.y1 - box.y0 + 1
    const ratio = (box.x1 - box.x0) / bh
    const relH = bh / refH
    // 每个字符有 4 种字体模板：必须先在「字符」维度取最优再排序。
    // 否则同一字符的不同字体互相抢第二两名，真实分差被抹平（abc123/xyz9 曾整图判失败）。
    const perChar = new Map<string, { ch: string; score: number; raw: number }>()
    for (const t of tpls) {
      const raw = similarity(grid, t.grid)
      const hp = Math.abs(Math.log((t.h / TEMPLATE_REF_H) / relH))
      const rp = Math.abs(Math.log(t.ratio / ratio))
      const score = raw - 0.13 * hp - 0.06 * rp
      const prev = perChar.get(t.ch)
      if (!prev || score > prev.score) perChar.set(t.ch, { ch: t.ch, score, raw })
    }
    const ranked = [...perChar.values()].sort((a, b) => b.score - a.score)
    const best = ranked[0]
    const second = ranked[1]
    if (!best || best.raw < 0.55 || best.score < 0.45) return null
    const conf = best.score - (second?.score ?? 0)
    if (conf < 0.015) return null
    minConfidence = Math.min(minConfidence, conf)
    text += best.ch
  }
  if (!/^[a-z0-9]{3,20}$/.test(text)) return null
  return { text, confidence: Math.round(minConfidence * 1000) / 1000 }
}

/** 从图片构建地址：f101w → https://www.f101w.com */
export function parseJavlibImageAddress(buf: Buffer): { address: string | null; text: string | null } {
  const img = decodeAddressImage(buf)
  if (!img) return { address: null, text: null }
  const ocr = recognizeAddressText(img)
  if (!ocr) return { address: null, text: null }
  const address = normalizeJavlibAddress(`www.${ocr.text}.com`)
  return { address, text: ocr.text }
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
      ? (obj.addresses as unknown[]).map(v => normalizeJavlibAddress(String(v))).filter((v): v is string => !!v)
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
    logService.debug('JavlibAddress', `发现结果缓存写入失败：${e?.message || e}`)
  }
}

function failureText(e: unknown): string {
  return e instanceof Error ? e.message : String(e || '')
}

/**
 * 发现 JavLibrary 现行地址：两路来源并发、互不拖累。
 * force=true 跳过缓存（用户手动刷新/站点改版时使用）。
 * 失败只返回空数组（有旧缓存则降级旧缓存），绝不抛错。
 */
export async function discoverJavlibAddresses(opts: { force?: boolean } = {}): Promise<JavlibAddressResult> {
  const cached = readCache()
  const now = Date.now()
  if (!opts.force && cached && now - cached.at < CACHE_TTL_MS && cached.addresses.length) {
    const hit: JavlibAddressResult = { topic: [], image: [], addresses: cached.addresses, at: cached.at, fromCache: true, errors: [] }
    return hit
  }

  const errors: string[] = []
  const [topicRes, imageRes] = await Promise.allSettled([
    HttpClient.get(JAVLIB_TOPIC_URL, {
      timeout: FETCH_TIMEOUT_SEC, retries: 1, quiet: true, ignoreCert: true, skipGateway: true,
      headers: { Accept: 'text/html,*/*;q=0.8' },
    }),
    // getBuffer 是单次请求（HttpClient 未实现该方法的 retries），不要传无效参数造成误判。
    HttpClient.getBuffer(JAVLIB_IMAGE_URL, {
      timeout: FETCH_TIMEOUT_SEC, quiet: true, ignoreCert: true, skipGateway: true,
      headers: { Accept: 'image/gif,image/*,*/*;q=0.8' },
    }),
  ])

  let topic: string[] = []
  let image: string[] = []
  if (topicRes.status === 'fulfilled' && topicRes.value.status >= 200 && topicRes.value.status < 400) {
    topic = parseJavlibTopicAddresses(String(topicRes.value.data || ''))
  } else {
    const msg = topicRes.status === 'rejected' ? failureText(topicRes.reason) : `HTTP ${topicRes.value.status}`
    errors.push(`主题页：${msg}`)
  }
  if (imageRes.status === 'fulfilled' && imageRes.value.status >= 200 && imageRes.value.status < 400) {
    const parsed = parseJavlibImageAddress(imageRes.value.data)
    image = parsed.address ? [parsed.address] : []
    logService.debug('JavlibAddress', `图片识别文字=${parsed.text || '-'} 地址=${parsed.address || '-'}`)
  } else {
    const msg = imageRes.status === 'rejected' ? failureText(imageRes.reason) : `HTTP ${imageRes.value.status}`
    errors.push(`图片：${msg}`)
  }

  const addresses: string[] = []
  for (const a of [...topic, ...image]) if (!addresses.includes(a)) addresses.push(a)
  if (!addresses.length) {
    // 空结果绝不写缓存：保留旧缓存供下次降级，避免一次解析失败抹掉已知地址
    if (cached) {
      const stale: JavlibAddressResult = { topic: [], image: [], addresses: cached.addresses, at: cached.at, fromCache: true, errors }
      return stale
    }
    const empty: JavlibAddressResult = { topic, image, addresses, at: now, fromCache: false, errors }
    return empty
  }
  writeCache(addresses)
  const result: JavlibAddressResult = { topic, image, addresses, at: now, fromCache: false, errors }
  logService.info('JavlibAddress',
    `地址发现完成：主题页 ${topic.length} 个${topic.length ? `（${topic.join(', ')}）` : ''}；图片 ${image.length} 个${image.length ? `（${image.join(', ')}）` : ''}`)
  if (errors.length) logService.debug('JavlibAddress', `部分来源失败：${errors.join(' | ')}`)
  return result
}
