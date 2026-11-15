// subtitle-source.service.ts：字幕搜索/预览/下载（移植 other-func2.js 的字幕功能）
// ---------------------------------------------------------------
// 【2026-11-13】API 照搬脚本 other-func2（迅雷 shoulei 字幕接口）：
//   搜索  GET https://api-shoulei-ssl.xunlei.com/oracle/subtitle?gcid=&cid=&name={番号}
//   响应  { data: [...] } 或 { data: { list: [...] } }，条目字段
//         url|link|download_url（下载地址）、name|filename|title（显示名）、ext
//   去重  url|displayName（脚本同款）
// 下载落盘：**与视频同目录同基名**（ABP-123.mp4 + ABP-123.srt）——
// mpv --sub-auto=fuzzy 下次播放自动加载；播放中经 mpv IPC sub-add 立即生效。
//
// 【2026-11-14 下载链路修正】
//   · 统一走 get 通道（与预览一致——预览成功说明该通道对该 URL 可达）
//   · **不发送 Referer**：迅雷字幕 CDN（geilijiasu）以 invalid referrer 取消
//     带迅雷 API 地址的请求（net 层 Cancelling request 日志），Referer 一带就死
//   · 分步日志：失败必须留下 阶段 + 原因 + URL（此前失败全程静默无法排查）
import * as fs from 'fs'
import * as path from 'path'
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'

export interface SubtitleItem {
  /** 显示名（name|filename|title，缺省用 番号.ext） */
  name: string
  /** 扩展名（ass/srt/ssa/vtt…，小写无点） */
  ext: string
  /** 下载地址 */
  url: string
  /** 文件大小文本（接口有则带） */
  size?: string
}

export interface SubtitleDownloadResult {
  /** 保存的本地绝对路径 */
  file: string
  /** true=新建下载；false=同基名字幕已存在直接复用 */
  reused: boolean
}

const API = 'https://api-shoulei-ssl.xunlei.com/oracle/subtitle'
const TEXT_EXTS = new Set(['ass', 'srt', 'ssa', 'vtt'])
const TIMEOUT_SEC = 18

/** 番号规范化（脚本 normalizeCode 的应用侧等价：大写主码） */
export function normalizeSubCode(raw: string): string {
  const t = String(raw || '').trim()
  if (!t) return ''
  const m = t.toUpperCase().match(/([A-Z][A-Z0-9]{1,14})[-_ ]?0*(\d{2,6})/)
  return m ? `${m[1]}-${m[2]}` : t.toUpperCase()
}

/** 从本地视频路径提取搜索词（文件名去扩展名 → 规范番号） */
export function codeFromVideoPath(videoPath: string): string {
  const base = path.basename(String(videoPath || ''), path.extname(String(videoPath || '')))
  return normalizeSubCode(base)
}

/** 搜索字幕（脚本 search() 等价：搜索 + url|displayName 去重） */
export async function searchSubtitles(code: string): Promise<SubtitleItem[]> {
  const q = normalizeSubCode(code)
  if (!q) throw new Error('没有可用于搜索字幕的番号')
  const qs = new URLSearchParams({ gcid: '', cid: '', name: q })
  const r = await HttpClient.get(`${API}?${qs.toString()}`, {
    timeout: TIMEOUT_SEC, retries: 0, quiet: true,
    headers: { Accept: 'application/json, text/plain, */*' },
  })
  if (!r || r.status < 200 || r.status >= 400) {
    throw new Error(`字幕源请求失败 HTTP ${r?.status || 0}`)
  }
  let parsed: any
  try { parsed = JSON.parse(String(r.data || '{}')) } catch { throw new Error('字幕源返回不是 JSON') }
  const list: any[] = Array.isArray(parsed?.data)
    ? parsed.data
    : Array.isArray(parsed?.data?.list) ? parsed.data.list : []
  const seen = new Set<string>()
  const out: SubtitleItem[] = []
  for (const it of list) {
    const url = String(it?.url || it?.link || it?.download_url || '').trim()
    const ext = itemExt(it)
    const name = String(it?.name || it?.filename || it?.title || '').trim() || `${q}${ext ? `.${ext}` : ''}`
    const dedupKey = `${url}|${name}`
    if (!url || seen.has(dedupKey)) continue
    seen.add(dedupKey)
    out.push({ name, ext, url, size: String(it?.size || it?.filesize || '') || undefined })
  }
  return out
}

function itemExt(it: any): string {
  const direct = String(it?.ext || '').replace(/^\./, '').trim().toLowerCase()
  if (direct) return direct
  const fromName = String(it?.name || it?.filename || '').match(/\.([a-z0-9]{2,5})$/i)?.[1] || ''
  return fromName.toLowerCase()
}

/** 预览：文本类字幕取前 N 行纯文本（脚本 preview 等价，非文本类拒绝） */
export async function previewSubtitle(item: SubtitleItem, maxLines = 60): Promise<string[]> {
  if (!TEXT_EXTS.has(item.ext)) throw new Error(`${item.ext || '该'} 类型不支持预览，可直接下载`)
  const r = await HttpClient.get(item.url, { timeout: 20, retries: 0, quiet: true })
  if (!r || r.status < 200 || r.status >= 400) throw new Error(`HTTP ${r?.status || 0}`)
  const text = String(r.data || '').replace(/\r/g, '')
  return text.split('\n').slice(0, maxLines)
}

/** 加载响应体为 Buffer（HttpClient.get 的 data 声明为 string，二进制经 as 断言） */
function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data
  return Buffer.from(String(data || ''), 'utf-8')
}

/**
 * 下载到视频同目录同基名（用户要求：与 video 本地同路径，下次播放自动加载）。
 * 失败时抛出 **带阶段与原因** 的错误（渲染层透传显示；主进程日志同步留痕）。
 */
export async function downloadSubtitle(item: SubtitleItem, videoPath: string): Promise<SubtitleDownloadResult> {
  const video = String(videoPath || '').trim()
  if (!video || !fs.existsSync(video)) {
    logService.warn('SubtitleSource', `字幕下载失败：找不到本地视频文件 ${video}`)
    throw new Error('找不到本地视频文件')
  }
  const dir = path.dirname(video)
  const base = path.basename(video, path.extname(video))
  const ext = (item.ext || 'srt').toLowerCase()
  const target = path.join(dir, `${base}.${ext}`)
  const reused = fs.existsSync(target)
  if (reused) {
    logService.info('SubtitleSource', `字幕已存在，直接复用：${target}`)
    return { file: target, reused: true }
  }
  logService.info('SubtitleSource', `字幕下载开始：${item.name || item.url} → ${target}`)

  const fail = (stage: string, reason: string): never => {
    logService.warn('SubtitleSource', `字幕下载失败（${stage}）：${reason}｜URL：${item.url.slice(0, 120)}`)
    throw new Error(`${stage}失败：${reason}`)
  }

  // ① 拉取（get 通道，与预览一致；不发送 Referer —— CDN 会以 invalid referrer 取消）
  let buf: Buffer | null = null
  try {
    const r = await HttpClient.get(item.url, {
      timeout: 25, retries: 0, quiet: true,
      headers: { Accept: '*/*' },
    })
    if (!r || r.status < 200 || r.status >= 400) fail('拉取', `HTTP ${r?.status || 0}`)
    buf = toBuffer(r.data)
    if (buf.length < 16) fail('校验', `响应内容过短（${buf.length} 字节，疑似空响应或防爬页）`)
  } catch (e: any) {
    fail('拉取', String(e?.message || e || '未知原因').slice(0, 160))
  }

  // ② 落盘（视频同目录；写失败多为目录只读/被占用）
  try {
    fs.writeFileSync(target, buf as Buffer)
  } catch (e: any) {
    logService.warn('SubtitleSource', `字幕写盘失败：${String(e?.message || e).slice(0, 120)}`)
    throw new Error(`字幕写盘失败（目录不可写？）：${String(e?.message || e).slice(0, 120)}`)
  }

  logService.info('SubtitleSource', `字幕已下载：${target}（${ext}，${(buf as Buffer).length} 字节）`)
  return { file: target, reused: false }
}

async function fetchText(url: string): Promise<string> {
  const r = await HttpClient.get(url, { timeout: 20, retries: 0, quiet: true })
  if (!r || r.status < 200 || r.status >= 400) throw new Error(`HTTP ${r?.status || 0}`)
  return String(r.data || '')
}
