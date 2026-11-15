/* ============================================================
   PlayerService - 内置播放器支撑服务（独立封装）
   ------------------------------------------------------------
   职责：
    1. 注册 jvedio:// 自定义协议，把本地视频文件以**支持 Range** 的方式
       喂给渲染进程的 <video>（Range 是拖动进度条 / 跳播能即时响应的前提，
       直接用 file:// 在大文件上 seek 会明显卡顿甚至不可用）
    2. 播放进度持久化（续播）
    3. 播放记录（最近播放）
   设计原则：
    - 本模块只做「能力供给」，不决定用哪种播放器；
      用内置还是外部播放器由设置项 WindowConfig.Settings.UseInternalPlayer 决定，
      任何时刻都可走 VideoService.playVideo 用外部播放器打开（降级通路始终保留）。
   ============================================================ */
import * as fs from 'fs'
import * as path from 'path'
import { Readable } from 'stream'
import { protocol } from 'electron'
import { pathToFileURL } from 'url'
import { DBConnection } from '../db/connection'
import { logService } from './log-service'

/** 自定义协议名：jvedio://media/<编码后的本地路径> */
export const MEDIA_SCHEME = 'jvedio'

/**
 * 视频流的分块大小（默认 64KB 太小）。
 * 高码率视频（1080p 约 8~20 Mbps）按 64KB 供流，每秒要跨进程搬运上百个小 chunk，
 * 协议层的调度开销会把主线程压住，表现为**播放卡顿 / 掉帧**。
 * 提到 1MB 后每秒只需几次搬运，Chromium 缓冲能持续填满，播放明显更顺。
 */
const STREAM_HIGH_WATER_MARK = 1 << 20 // 1MB

/** 常见视频封装 → MIME（Chromium 据此选择解封装器；未知类型一律回退 video/mp4 交给浏览器嗅探） */
const MIME_MAP: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.rmvb': 'application/vnd.rn-realmedia-vbr',
  '.rm': 'application/vnd.rn-realmedia',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.3gp': 'video/3gpp',
  '.ogv': 'video/ogg',
}

function mimeOf(filePath: string): string {
  return MIME_MAP[path.extname(filePath).toLowerCase()] || 'video/mp4'
}

/**
 * 本地文件 → 内置播放器的**首选**播放源：Chromium 原生 file:// URL。
 *
 * 【为什么默认通道从 jvedio:// 换成 file://】
 *   jvedio:// 是一条绕远的取数链路：渲染进程请求 → IPC 到主进程 → Node 建文件流
 *   → Readable.toWeb() 转换 → 再逐块跨进程搬回渲染进程。数 GB 的大文件走这条路，
 *   每个 chunk 都要付一次跨进程 + 序列化代价，播放期间持续吃主线程 —— 这是大文件
 *   卡顿的根因之一（本次问题样本：5.95GB / QuickTime-MOV / 8668 秒）。
 *   file:// 由 Chromium 自己实现：文件 I/O 在浏览器进程内完成、经共享内存交付渲染
 *   进程，且原生支持 Range 跳转（拖动进度条不受影响），开销低一个数量级。
 *
 * jvedio:// 并未删除，降级为 file:// 加载失败时的备用通道（见 jvedioUrlFor）。
 */
export function mediaUrlFor(filePath: string): string {
  return pathToFileURL(filePath).href
}

/** 备用源：自定义协议通道，file:// 加载失败时自动回退（本身支持 Range） */
export function jvedioUrlFor(filePath: string): string {
  return `${MEDIA_SCHEME}://media/${encodeURIComponent(filePath || '')}`
}

/**
 * 注册自定义协议。必须在 app 就绪**之前**调用 registerSchemesAsPrivileged，
 * 因此本函数拆成两步：registerMediaScheme() 放模块顶层，handleMediaProtocol() 在 ready 后调用。
 */
export function registerMediaScheme(): void {
  try {
    protocol.registerSchemesAsPrivileged([
      {
        scheme: MEDIA_SCHEME,
        privileges: {
          standard: true,
          secure: true,
          bypassCSP: true,
          supportFetchAPI: true,
          // 允许以流方式返回，大文件不会一次性读进内存
          stream: true,
        },
      },
    ])
  } catch (e: any) {
    logService.warn('PlayerService', `registerSchemesAsPrivileged failed: ${e?.message || e}`)
  }
}

/** 解析 Range 头：`bytes=0-1023` / `bytes=1024-` / `bytes=-500` */
function parseRange(header: string | null, size: number): { start: number; end: number } | null {
  if (!header) return null
  const m = /bytes=(\d*)-(\d*)/.exec(header)
  if (!m) return null
  let start = m[1] ? parseInt(m[1], 10) : 0
  let end = m[2] ? parseInt(m[2], 10) : size - 1
  if (!m[1] && m[2]) {
    // bytes=-500：取末尾 500 字节
    start = Math.max(0, size - parseInt(m[2], 10))
    end = size - 1
  }
  if (isNaN(start)) start = 0
  if (isNaN(end) || end >= size) end = size - 1
  if (start > end || start >= size) return null
  return { start, end }
}

/** 挂上协议处理函数（支持 206 Partial Content） */
export function handleMediaProtocol(): void {
  try {
    protocol.handle(MEDIA_SCHEME, async (req) => {
      try {
        const u = new URL(req.url)
        const filePath = decodeURIComponent(u.pathname.replace(/^\//, ''))
        if (!filePath || !fs.existsSync(filePath)) {
          return new Response('Not Found', { status: 404 })
        }
        const stat = fs.statSync(filePath)
        const size = stat.size
        const contentType = mimeOf(filePath)

        const range = parseRange(req.headers.get('range'), size)
        if (range) {
          const { start, end } = range
          const nodeStream = fs.createReadStream(filePath, {
            start,
            end,
            highWaterMark: STREAM_HIGH_WATER_MARK,
          })
          const body = Readable.toWeb(nodeStream) as unknown as ReadableStream
          return new Response(body, {
            status: 206,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(end - start + 1),
              'Content-Range': `bytes ${start}-${end}/${size}`,
              'Accept-Ranges': 'bytes',
            },
          })
        }

        const body = Readable.toWeb(
          fs.createReadStream(filePath, { highWaterMark: STREAM_HIGH_WATER_MARK })
        ) as unknown as ReadableStream
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(size),
            'Accept-Ranges': 'bytes',
          },
        })
      } catch (e: any) {
        logService.warn('PlayerService', `media protocol error: ${e?.message || e}`)
        return new Response('Internal Error', { status: 500 })
      }
    })
    logService.info('PlayerService', `Media protocol registered: ${MEDIA_SCHEME}://`)
  } catch (e: any) {
    logService.error('PlayerService', `handleMediaProtocol failed: ${e?.message || e}`)
  }
}

// ==================== 播放进度 / 播放记录 ====================

export interface PlaybackProgress {
  Path: string
  DataID: number
  DBId: number
  PositionSec: number
  DurationSec: number
  Finished: number
  UpdateDate: string
}

export interface PlaybackHistoryItem {
  Id: number
  Path: string
  DataID: number
  DBId: number
  Title: string
  VID: string
  DurationSec: number
  PlayDate: string
}

function configDB() {
  return DBConnection.getConfigDB()
}

/** 读取某文件的上次播放进度（没有返回 null） */
export function getProgress(filePath: string): PlaybackProgress | null {
  if (!filePath) return null
  try {
    const row = configDB()
      .prepare(`SELECT Path,DataID,DBId,PositionSec,DurationSec,Finished,UpdateDate
                  FROM common_playback_progress WHERE Path=?`)
      .get(filePath) as PlaybackProgress | undefined
    return row || null
  } catch (e: any) {
    logService.warn('PlayerService', `getProgress failed: ${e?.message || e}`)
    return null
  }
}

/**
 * 写入/更新播放进度。
 * @param finished 是否看到片尾（看完则下次从头开始，不再续播）
 */
export function saveProgress(
  filePath: string,
  positionSec: number,
  durationSec: number,
  dataId: number = 0,
  dbId: number = 0,
  finished: boolean = false
): void {
  if (!filePath) return
  try {
    configDB()
      .prepare(
        `INSERT INTO common_playback_progress (Path,DataID,DBId,PositionSec,DurationSec,Finished,UpdateDate)
         VALUES (?,?,?,?,?,?,STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime'))
         ON CONFLICT(Path) DO UPDATE SET
           DataID=excluded.DataID, DBId=excluded.DBId,
           PositionSec=excluded.PositionSec, DurationSec=excluded.DurationSec,
           Finished=excluded.Finished,
           UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')`
      )
      .run(filePath, dataId, dbId, positionSec, durationSec, finished ? 1 : 0)
  } catch (e: any) {
    logService.warn('PlayerService', `saveProgress failed: ${e?.message || e}`)
  }
}

/** 追加一条播放记录 */
export function addHistory(
  filePath: string,
  dataId: number = 0,
  dbId: number = 0,
  title: string = '',
  vid: string = '',
  durationSec: number = 0
): void {
  if (!filePath) return
  // 标题/番号缺失时按 DataID 从库里补 —— 播放记录列表靠它显示片名而不是光秃秃的文件名。
  // 库未打开 / 查不到都不影响记录本身，静默降级为文件名。
  if ((!title || !vid) && dataId > 0) {
    try {
      const row = DBConnection.getDatasDB()
        .prepare(
          `SELECT m.Title AS Title, v.VID AS VID FROM metadata m
             LEFT JOIN metadata_video v ON v.DataID = m.DataID
            WHERE m.DataID = ?`
        )
        .get(dataId) as { Title?: string; VID?: string } | undefined
      if (row) {
        if (!title) title = row.Title || ''
        if (!vid) vid = row.VID || ''
      }
    } catch { /* 未打开库等场景忽略 */ }
  }
  try {
    configDB()
      .prepare(
        `INSERT INTO common_playback_history (Path,DataID,DBId,Title,VID,DurationSec,PlayDate)
         VALUES (?,?,?,?,?,?,STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime'))`
      )
      .run(filePath, dataId, dbId, title, vid, durationSec)
  } catch (e: any) {
    logService.warn('PlayerService', `addHistory failed: ${e?.message || e}`)
  }
}

/** 最近播放记录（按时间倒序；同一文件去重只留最近一条） */
export function listHistory(limit: number = 100): PlaybackHistoryItem[] {
  try {
    return configDB()
      .prepare(
        `SELECT h.Id,h.Path,h.DataID,h.DBId,h.Title,h.VID,h.DurationSec,h.PlayDate
           FROM common_playback_history h
           JOIN (SELECT Path, MAX(Id) AS MaxId FROM common_playback_history GROUP BY Path) m
             ON h.Id = m.MaxId
          ORDER BY h.PlayDate DESC
          LIMIT ?`
      )
      .all(Math.max(1, Math.min(500, limit))) as PlaybackHistoryItem[]
  } catch (e: any) {
    logService.warn('PlayerService', `listHistory failed: ${e?.message || e}`)
    return []
  }
}

/** 清空全部播放记录 */
export function clearHistory(): void {
  try {
    configDB().prepare('DELETE FROM common_playback_history').run()
  } catch (e: any) {
    logService.warn('PlayerService', `clearHistory failed: ${e?.message || e}`)
  }
}

/** 删除单条播放记录 */
export function removeHistory(id: number): void {
  try {
    configDB().prepare('DELETE FROM common_playback_history WHERE Id=?').run(id)
  } catch (e: any) {
    logService.warn('PlayerService', `removeHistory failed: ${e?.message || e}`)
  }
}

/** 清除某文件的续播进度 */
export function clearProgress(filePath: string): void {
  if (!filePath) return
  try {
    configDB().prepare('DELETE FROM common_playback_progress WHERE Path=?').run(filePath)
  } catch (e: any) {
    logService.warn('PlayerService', `clearProgress failed: ${e?.message || e}`)
  }
}

export interface ProgressEntry {
  PositionSec: number
  DurationSec: number
  Finished: boolean
}

/**
 * 批量查询播放进度：供列表页一次性拿到本页所有影片的进度，
 * 避免每张卡片各查一次造成 IPC 风暴。
 *
 * 【不可在此过滤】这份 map 现在是渲染层「已看」角标的唯一真源：
 * 用户定义「没有播放进度或进度为 0 就显示未看」，因此凡是真实播放过的记录
 * （含「已看完」Finished=1、只看了 3 秒 PositionSec<5）都必须返回，
 * 否则看完的片会被显示成未看。续播进度条是否可见由渲染层 resumeRatio 自己判断。
 */
export function getProgressMap(paths: string[]): Record<string, ProgressEntry> {
  const out: Record<string, ProgressEntry> = {}
  const list = (paths || []).filter(Boolean)
  if (!list.length) return out
  try {
    const db = configDB()
    // SQLite 变量上限默认 999，按 400 一组分批，留足余量
    const CHUNK = 400
    const stmt = db.prepare(
      `SELECT Path,PositionSec,DurationSec,Finished FROM common_playback_progress
        WHERE Path IN (${list.slice(0, CHUNK).map(() => '?').join(',')})`
    )
    for (let i = 0; i < list.length; i += CHUNK) {
      const chunk = list.slice(i, i + CHUNK)
      const ph = chunk.map(() => '?').join(',')
      const rows = db
        .prepare(
          `SELECT Path,PositionSec,DurationSec,Finished FROM common_playback_progress
            WHERE Path IN (${ph})`
        )
        .all(...chunk) as { Path: string; PositionSec: number; DurationSec: number; Finished: number }[]
      for (const r of rows) {
        // 全量返回：Finished 保留真实值，PositionSec 保留真实值（可能是 0）。
        // 「这条进度能不能画续播条」由渲染层决定，这里只负责如实反映库里有什么。
        out[r.Path] = {
          PositionSec: Number(r.PositionSec) || 0,
          DurationSec: Number(r.DurationSec) || 0,
          Finished: !!r.Finished,
        }
      }
    }
    void stmt // 预编译占位，实际按 chunk 用
  } catch (e: any) {
    logService.warn('PlayerService', `getProgressMap failed: ${e?.message || e}`)
    // 关键：读库失败要向上抛，让 player:progressMap 回 ok:false。
    // 若在这里吞成空对象（ok:true + data:{}），渲染层会把「查询失败」误当成
    // 「这些片都没有进度」，整页角标瞬间全变未看，下次刷新又跳回来。
    throw e
  }
  return out
}
