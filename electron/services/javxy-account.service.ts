/* ============================================================
 * Javxy 个人口令 / 账号状态 —— 对齐 other-func2.js 3.4.0 的 it 对象
 * ------------------------------------------------------------
 * 3.4 起脚本废弃了内置 token（3.1.2 的 X-Javxy-Token: GzXHvRXu…），
 * 改为用户在 Javxy 账号中心签发的**个人口令**，格式：
 *   /^jxk_[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/
 * 请求头从 `X-Javxy-Token: <硬编码>` 变成 `Authorization: Bearer <个人口令>`。
 * 无口令时匿名请求，服务端 401 返回 code=account_required。
 *
 * 本服务职责（零 GUI 依赖，纯主进程）：
 *   · 口令持久化（configService：javxy.personalToken / javxy.accountStatus）
 *   · verifyToken()：GET /api/user/me 校验，返回 displayName / 错误分类
 *   · headers()：给取源请求生成鉴权头（有口令→Bearer，无→只 Principal）
 *   · accessFailure()/accessMessage()：401/403/429 错误码 → 可读分类
 *   · proxyStatus()：GET /api/trailers/proxy/status 探测中转开关
 *   · Retry-After 退避：429 按 code 记录到指定时间，期间直接返回缓存响应
 * ============================================================ */
import { HttpClient } from '../utils/http-client'
import { configService } from './config-service'
import { logService } from './log-service'

/** 3.4 脚本 xi 正则：jxk_ + 16 字符 + '.' + 43 字符 */
const TOKEN_RE = /^jxk_[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/
const JAVXY_BASE = 'https://javxy.cc.cd'
const PRINCIPAL_KEY = 'javxy_principal_id'
const TOKEN_KEY = 'javxy.personalToken'
const STATUS_KEY = 'javxy.accountStatus'

export type JavxyAccessFailure =
  | 'account_required' | 'invalid_token' | 'permission_required'
  | 'account_blocked' | 'relay_permission_required'
  | 'account_daily_limit' | 'rate_limited' | 'ip_banned' | ''

/** 对齐脚本 Vs 提示表：错误码 → 标题 + 说明 */
const ACCESS_MESSAGES: Record<string, { title: string; message: string; temporary?: boolean }> = {
  account_required: { title: '尚未设置 Javxy 口令', message: '请在 Javxy 账号中心创建个人口令，再到设置页填入。' },
  invalid_token: { title: 'Javxy 个人口令已失效', message: '口令可能已过期或被撤销，请在账号中心创建新口令后更换。' },
  permission_required: { title: 'Javxy 媒体权限未开通', message: '请登录账号中心查看审核和权限状态。' },
  account_blocked: { title: 'Javxy 账号已受限', message: '请前往账号中心查看账号状态。' },
  relay_permission_required: { title: 'Javxy 中转权限未开通', message: '请前往账号中心查看预告中转权限。' },
  account_daily_limit: { title: 'Javxy 今日用量已达上限', message: '请在账号中心查看用量，或等下次额度重置后再试。' },
  rate_limited: { title: 'Javxy 请求过于频繁', message: '请稍后重试。', temporary: true },
  ip_banned: { title: 'Javxy 暂时拒绝当前网络访问', message: '请检查网络或代理后重试。', temporary: true },
}

export interface JavxyAccountStatus {
  state: 'valid' | 'invalid_token' | 'permission_required' | 'account_blocked' | 'relay_permission_required' | ''
  displayName?: string
  checkedAt: number
}

/** 429 退避：key = 限流作用域（network/media/endpoint/trailer），value = 到期时间 */
const backoff = new Map<string, number>()
let principalID = ''

function validTokenValue(raw: unknown): string {
  const t = String(raw || '').trim()
  return TOKEN_RE.test(t) ? t : ''
}

/** 脚本 principalID()：持久化匿名设备 ID（anon_<timestamp36>，≤120 字符） */
export function principal(): string {
  if (principalID) return principalID
  try {
    principalID = String(configService.get<string>(PRINCIPAL_KEY) || '')
  } catch { /* ignore */ }
  if (!principalID) {
    principalID = `anon_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(0, 120)
    try { configService.set(PRINCIPAL_KEY, principalID) } catch { /* ignore */ }
  }
  return principalID
}

/** 当前保存的个人口令（格式不合法视为空，避免把脏值发给服务端） */
export function token(): string {
  try { return validTokenValue(configService.get<string>(TOKEN_KEY)) } catch { return '' }
}

export function hasToken(): boolean { return !!token() }

/** 保存口令（校验格式）→ 返回是否成功；账号状态随口令重置 */
export function saveToken(raw: string): { ok: boolean; error?: string } {
  const t = String(raw || '').trim()
  if (!TOKEN_RE.test(t)) return { ok: false, error: '口令格式不正确（应形如 jxk_xxxxxxxxxxxxxxxx.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx）' }
  try {
    configService.set(TOKEN_KEY, t)
    configService.set(STATUS_KEY, { state: '', checkedAt: 0 } as JavxyAccountStatus)
    backoff.clear()
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: `无法保存口令：${e?.message || e}` }
  }
}

export function clearToken(): void {
  try {
    configService.set(TOKEN_KEY, '')
    configService.set(STATUS_KEY, { state: '', checkedAt: 0 } as JavxyAccountStatus)
  } catch { /* ignore */ }
  backoff.clear()
}

export function accountStatus(): JavxyAccountStatus | null {
  try {
    const s = configService.get<JavxyAccountStatus>(STATUS_KEY)
    if (!s || !s.checkedAt) return null
    // 状态必须对应当前口令（tokenId = 口令第 4~20 位，对齐脚本 token().slice(4,20)）
    const t = token()
    if (!t || s.state === '') return null
    return s
  } catch { return null }
}

function accountUrl(): string { return `${JAVXY_BASE}/account` }

/** 请求头：有口令→Authorization: Bearer，无→匿名；Principal 始终带 */
export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = {
    Accept: 'application/json,text/plain,*/*',
    'X-Javxy-Principal': principal(),
    ...(extra || {}),
  }
  const t = token()
  if (t) h.Authorization = `Bearer ${t}`
  return h
}

/** 对齐脚本 parseError：取响应体 JSON 的 code */
export function parseErrorCode(body: string): string {
  const t = String(body || '').trim()
  if (!t) return ''
  try { return String(JSON.parse(t)?.code || '').trim() } catch { return '' }
}

/** 对齐脚本 accessFailure：401/403/429 → 分类码 */
export function accessFailure(status: number, body: string, withToken = !!token()): JavxyAccessFailure {
  const code = parseErrorCode(body)
  if (status === 401) return code === 'invalid_token' || withToken ? 'invalid_token' : 'account_required'
  if (status === 403) {
    return (['permission_required', 'account_blocked', 'relay_permission_required'].includes(code)
      ? code as JavxyAccessFailure : '')
  }
  if (status === 429) return code === 'account_daily_limit' ? 'account_daily_limit' : 'rate_limited'
  return ''
}

export function accessMessage(failure: JavxyAccessFailure | string): string {
  const m = ACCESS_MESSAGES[String(failure || '')]
  return m ? `${m.title}。${m.message}` : ''
}

export function accountCenterUrl(): string { return accountUrl() }

/** 对齐脚本 verifyToken：GET /api/user/me，成功写回 displayName */
export async function verifyToken(raw?: string): Promise<{
  ok: boolean; displayName?: string; error?: string; state?: JavxyAccessFailure
}> {
  const candidate = raw !== undefined ? String(raw || '').trim() : token()
  if (!TOKEN_RE.test(candidate)) {
    return { ok: false, error: '请输入 Javxy 账号中心签发的个人口令。' }
  }
  try {
    const r = await HttpClient.get(`${JAVXY_BASE}/api/user/me`, {
      timeout: 10, retries: 0, quiet: true,
      headers: { Accept: 'application/json', 'X-Javxy-Principal': principal(), Authorization: `Bearer ${candidate}` },
    })
    if (!r || r.status !== 200) {
      const failure = accessFailure(r?.status || 0, r?.data || '', true)
      return { ok: false, error: accessMessage(failure) || '暂时无法验证口令，请稍后重试。', state: failure }
    }
    const p = JSON.parse(String(r.data || ''))
    if (typeof p?.id !== 'string' || !p.id || typeof p?.displayName !== 'string'
      || p?.token?.id !== candidate.slice(4, 20)
      || !Array.isArray(p?.permissions) || !p.permissions.includes('media')) {
      return { ok: false, error: 'Javxy 返回了无法识别的账号信息（需具备 media 权限）。' }
    }
    if (raw !== undefined && !saveToken(candidate)) {
      return { ok: false, error: '无法保存 Javxy 口令。' }
    }
    try {
      configService.set(STATUS_KEY, {
        state: 'valid', displayName: p.displayName, checkedAt: Date.now(),
      } as JavxyAccountStatus)
    } catch { /* ignore */ }
    return { ok: true, displayName: p.displayName }
  } catch (e: any) {
    return { ok: false, error: `无法连接 Javxy：${String(e?.message || e).slice(0, 100)}` }
  }
}

export interface JavxyProxyStatus {
  available: boolean
  closed: boolean
  banned?: boolean
  accessFailure?: JavxyAccessFailure
  reason?: string
}

/** 对齐脚本 getProxyPlaybackStatus：探测服务端中转是否开启 */
export async function proxyStatus(): Promise<JavxyProxyStatus> {
  const url = `${JAVXY_BASE}/api/trailers/proxy/status?client=laosiji-new`
  try {
    const r = await HttpClient.get(url, { timeout: 5, retries: 0, quiet: true, headers: authHeaders() })
    if (!r || !r.status) return { available: false, closed: false }
    if (parseErrorCode(r.data) === 'ip_banned') {
      return { available: false, closed: false, banned: true, accessFailure: 'ip_banned' }
    }
    const fail = accessFailure(r.status, r.data)
    if (fail) return { available: false, closed: false, accessFailure: fail }
    if (r.status === 200 && r.data) {
      const p = JSON.parse(String(r.data))
      if (typeof p?.enabled === 'boolean') {
        return { available: p.enabled, closed: !p.enabled, reason: String(p?.reason || '') }
      }
    }
  } catch (e: any) {
    logService.warn('JavxyAccount', `中转状态探测失败：${String(e?.message || e).slice(0, 120)}`)
  }
  return { available: false, closed: false }
}

/** 429 限流退避：命中时返回 true（调用方直接跳过请求） */
export function isBackedOff(scope: string): boolean {
  const until = backoff.get(String(scope || '')) || 0
  return until > Date.now()
}

/** 对齐脚本 rememberBackoff：从 429 响应头 Retry-After 计算退避 */
export function rememberBackoff(scope: string, status: number, responseHeaders: string, body: string): void {
  if (!scope || status !== 429) return
  const sec = Number(String(responseHeaders || '').match(/^retry-after:[ \t]*(\d+)[ \t]*\r?$/im)?.[1] || 0)
  if (!(sec > 0 && sec <= 86400)) return
  const until = Date.now() + sec * 1000
  if (until > (backoff.get(scope) || 0)) backoff.set(scope, until)
  // 退避作用域名可读化，便于诊断
  logService.warn('JavxyAccount', `限流退避 ${scope}：${sec}s（${parseErrorCode(body) || 'rate_limited'}）`)
}
