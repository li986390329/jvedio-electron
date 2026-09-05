// 演员名 / 日期 / 数值归一化工具
// 移植自 amane/src/amane/utils/dates.py 与 amane/src/amane/parsing/actor_name.py。
import { ActorGender } from './types'

/** NFKC 归一化 + 去首尾空白（全角/半角统一，比较与入库前必过） */
export function norm(value: string | null | undefined): string {
  if (!value) return ''
  return value.normalize('NFKC').trim()
}

/** 大小写不敏感的比较键（NFKC + casefold 近似） */
export function normKey(value: string | null | undefined): string {
  return norm(value).toLowerCase()
}

const DATE_PATTERNS: { re: RegExp; anchored: boolean }[] = [
  // 2020-01-01 / 2020-01-01T12:00:00Z / 2020-01-01 12:00:00+09:00
  { re: /^(\d{4})-(\d{2})-(\d{2})(?:[Tt\s].*)?$/, anchored: true },
  { re: /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/, anchored: true },
  // 2020 年 1 月 1 日
  { re: /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/, anchored: false },
]

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function validYmd(year: number, month: number, day: number): boolean {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) return false
  return day <= daysInMonth(year, month)
}

/**
 * 将多种日历写法规范为 YYYY-MM-DD；无法解析返回 undefined。
 * ISO 日期时间只保留日历日；Wikidata 时间串前导 + 会先剥掉。
 */
export function normalizeCalendarDate(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  let text = norm(value)
  if (!text) return undefined
  if (text.startsWith('+')) text = text.slice(1).trim()
  for (const { re, anchored } of DATE_PATTERNS) {
    const m = anchored ? re.exec(text) : re.exec(text)
    if (!m) continue
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
    if (!validYmd(y, mo, d)) return undefined
    return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  }
  return undefined
}

/** 数组去重并保持原顺序 */
export function dedupePreserve(values: (string | undefined | null)[]): string[] {
  const out: string[] = []
  for (const v of values) {
    const s = norm(v)
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

/** 按 , ， 切分名字串（javdb 的 canonical + title 别名） */
export function splitNames(raw: string | null | undefined): string[] {
  if (!raw) return []
  return raw.split(/[,，]/).map(p => norm(p)).filter(Boolean)
}

const TRAILING_ALIAS_GROUP = /^(.+?)\s*[（(]\s*([^（）()]*?)\s*[）)]$/
const ALIAS_SEPARATOR = /[,，、・]/

/**
 * 拆分 ``name(alias1, alias2)`` 形式的演员名 → [规范名, 别名列表]。
 * 多组括号从外向内逐个拆分（``A（B）（C）`` → ``A`` + ``[B, C]``）；括号不在尾部不拆分。
 */
export function splitActorAliases(name: string): [string, string[]] {
  let canonical = (name || '').trim()
  const groups: string[][] = []
  for (let guard = 0; guard < 8; guard++) {
    const m = TRAILING_ALIAS_GROUP.exec(canonical)
    if (!m) break
    const head = (m[1] || '').trim()
    const inner = (m[2] || '').trim()
    if (!head || !inner) break
    const group: string[] = []
    for (const alias of inner.split(ALIAS_SEPARATOR)) {
      const a = alias.trim()
      if (a && !group.includes(a)) group.push(a)
    }
    groups.push(group)
    canonical = head
  }
  // 组从外向内提取，反转恢复源顺序
  const aliases: string[] = []
  for (const group of groups.reverse()) {
    for (const alias of group) {
      if (!aliases.includes(alias)) aliases.push(alias)
    }
  }
  return [canonical, aliases.filter(a => a !== canonical)]
}

/** 循环剥离名字尾部的注记括号，如 ``相川美羽(tenshigao)`` → ``相川美羽``（注记不进别名） */
export function stripAnnotations(name: string): string {
  let current = name
  for (let guard = 0; guard < 8; guard++) {
    const [stripped] = splitActorAliases(current)
    if (stripped === current) return current
    current = stripped
  }
  return current
}

/** 正整数（0 / 负数 / 非数字 → undefined） */
export function positiveInt(value: unknown): number | undefined {
  if (typeof value === 'boolean') return undefined
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return undefined
  const i = Math.trunc(n)
  return i > 0 ? i : undefined
}

/** 解析性别文本（中日英混排）→ ActorGender */
const GENDER_TOKENS: Record<string, ActorGender> = {
  女: ActorGender.Female,
  女性: ActorGender.Female,
  女優: ActorGender.Female,
  女优: ActorGender.Female,
  female: ActorGender.Female,
  男: ActorGender.Male,
  男性: ActorGender.Male,
  男優: ActorGender.Male,
  男优: ActorGender.Male,
  male: ActorGender.Male,
}

export function parseGenderToken(token: string | null | undefined): ActorGender | undefined {
  if (!token) return undefined
  const key = norm(token).toLowerCase()
  return GENDER_TOKENS[key]
}

/** 相对 URL → 绝对 URL；已是绝对或空则原样返回 */
export function absUrl(href: string | null | undefined, base: string): string {
  if (!href) return ''
  const h = href.trim()
  if (!h) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(h)) return h
  try {
    return new URL(h, base).toString()
  } catch {
    return ''
  }
}

/** 去掉 query / hash，保留 scheme+host+path（minnano 图片 URL 带时间戳参数） */
export function stableUrl(url: string): string {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}${u.pathname}`
  } catch {
    return url
  }
}

/** 从 CSS background-image / style 属性里抠出 URL */
export function backgroundImageUrl(style: string | null | undefined): string {
  if (!style) return ''
  const m = /url\(\s*['"]?(https?:\/\/[^)'"]+)['"]?\s*\)/i.exec(style)
  return m ? m[1] : ''
}

/** 由生日推算年龄；无生日返回 undefined */
export function ageFromBirthday(birthday: string | null | undefined): number | undefined {
  const iso = normalizeCalendarDate(birthday)
  if (!iso) return undefined
  const [y, m, d] = iso.split('-').map(Number)
  const now = new Date()
  let age = now.getFullYear() - y
  const beforeBirthday = now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)
  if (beforeBirthday) age -= 1
  return age >= 0 && age < 150 ? age : undefined
}
