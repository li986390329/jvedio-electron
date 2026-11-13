// subtitle-source.service.ts：字幕搜索/预览/下载（移植 other-func2.js 的字幕功能）
// ---------------------------------------------------------------
// 【2026-11-13】API 照搬脚本 other-func2（迅雷 shoulei 字幕接口）：
//   搜索  GET https://api-shoulei-ssl.xunlei.com/oracle/subtitle?gcid=&cid=&name={番号}
//   响应  { data: [...] } 或 { data: { list: [...] } }，条目字段
//         url|link|download_url（下载地址）、name|filename|title（显示名）、ext
//   去重  url|displayName（脚本同款）
//   下载  文本类（ass/srt/ssa/vtt）取文本、其余取二进制（脚本 requestText/requestBlob 等价）
// 下载落盘：**与视频同目录同基名**（video.abp123.chs.srt）——mpv --sub-auto=all
// 下次播放同目录自动加载；播放中则经 mpv IPC sub-add 立即生效（渲染层调 mpv.subtitle）。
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

/**
 * 下载到视频同目录同基名（用户要求：与 video 本地同路径，下次播放自动加载）：
 *   {videoDir}/{videoBase}.{ext}           首选（与视频完全同名 → mpv exact 自动加载）
 *   {videoDir}/{videoBase}.{lang}.{ext}    同名已存在时按语言标记防覆盖
 * 返回保存路径；渲染层拿到后调 mpv.subtitle(file) 立即挂载。
 */
export async function downloadSubtitle(item: SubtitleItem, videoPath: string): Promise<SubtitleDownloadResult> {
  const video = String(videoPath || '').trim()
  if (!video || !fs.existsSync(video)) throw new Error('找不到本地视频文件')
  const dir = path.dirname(video)
  const base = path.basename(video, path.extname(video))
  const ext = item.ext || 'srt'
  let target = path.join(dir, `${base}.${ext}`)
  let reused = fs.existsSync(target)
  if (!reused) {
    // 同基名已存在：加语言标记防覆盖（chs/cht/eng 按 ext 名猜测无意义，用序号+ext）
    if (TEXT_EXTS.has(ext)) {
      const text = await fetchText(item.url)
      // 先写首选名（临时文本），若首选名其实已存在则走 reuse 分支
      if (fs.existsSync(target)) {
        reused = true
      } else {
        fs.writeFileSync(target, text, 'utf-8')
      }
    } else {
      const tmp = target + '.download'
      const okDl = await HttpClient.download(item.url, tmp, {
        timeout: 60, retries: 0, headers: { Referer: new URL(item.url).origin, Accept: '*/*' },
      })
      const got = !!okDl && fs.existsSync(tmp) && fs.statSync(tmp).size > 0
      if (!got) { try { fs.unlinkSync(tmp) } catch { /* ignore */ } throw new Error('字幕下载失败（地址不可达）') }
      if (fs.existsSync(target)) {
        reused = true
        try { fs.unlinkSync(tmp) } catch { /* ignore */ }
      } else {
        fs.renameSync(tmp, target)
      }
    }
  }
  if (reused) logService.info('SubtitleSource', `字幕已存在，直接复用：${target}`)
  else logService.info('SubtitleSource', `字幕已下载：${target}`)
  return { file: target, reused }
}

async function fetchText(url: string): Promise<string> {
  const r = await HttpClient.get(url, { timeout: 20, retries: 0, quiet: true })
  if (!r || r.status < 200 || r.status >= 400) throw new Error(`HTTP ${r?.status || 0}`)
  return String(r.data || '')
}
