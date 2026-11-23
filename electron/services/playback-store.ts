/**
 * playback-store —— 播放进度/播放记录域的成组 SQL 单源（P2-4 自 player-service.ts 迁出）
 * ----------------------------------------------------------------------------
 * 表：config 库的 common_playback_progress（续播进度）与 common_playback_history（播放记录）。
 * 迁移约定：SQL 与语义为原实现逐字搬运——尤其 getProgressMap 的「不可在此过滤/不可吞错」
 * 两条铁律（渲染层「已看」角标的唯一真源），注释随代码保真。
 */
import { DBConnection } from '../db/connection'
import { logService } from './log-service'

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

export class PlaybackStore {
  /** 读取某文件的上次播放进度（没有返回 null） */
  getProgress(filePath: string): PlaybackProgress | null {
    if (!filePath) return null
    try {
      const row = DBConnection.getConfigDB()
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
  saveProgress(
    filePath: string,
    positionSec: number,
    durationSec: number,
    dataId: number = 0,
    dbId: number = 0,
    finished: boolean = false
  ): void {
    if (!filePath) return
    try {
      DBConnection.getConfigDB()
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
  addHistory(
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
      DBConnection.getConfigDB()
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
  listHistory(limit: number = 100): PlaybackHistoryItem[] {
    try {
      return DBConnection.getConfigDB()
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
  clearHistory(): void {
    try {
      DBConnection.getConfigDB().prepare('DELETE FROM common_playback_history').run()
    } catch (e: any) {
      logService.warn('PlayerService', `clearHistory failed: ${e?.message || e}`)
    }
  }

  /** 删除单条播放记录 */
  removeHistory(id: number): void {
    try {
      DBConnection.getConfigDB().prepare('DELETE FROM common_playback_history WHERE Id=?').run(id)
    } catch (e: any) {
      logService.warn('PlayerService', `removeHistory failed: ${e?.message || e}`)
    }
  }

  /** 清除某文件的续播进度 */
  clearProgress(filePath: string): void {
    if (!filePath) return
    try {
      DBConnection.getConfigDB().prepare('DELETE FROM common_playback_progress WHERE Path=?').run(filePath)
    } catch (e: any) {
      logService.warn('PlayerService', `clearProgress failed: ${e?.message || e}`)
    }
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
  getProgressMap(paths: string[]): Record<string, ProgressEntry> {
    const out: Record<string, ProgressEntry> = {}
    const list = (paths || []).filter(Boolean)
    if (!list.length) return out
    try {
      const db = DBConnection.getConfigDB()
      // SQLite 变量上限默认 999，按 400 一组分批，留足余量
      const CHUNK = 400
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
    } catch (e: any) {
      logService.warn('PlayerService', `getProgressMap failed: ${e?.message || e}`)
      // 关键：读库失败要向上抛，让 player:progressMap 回 ok:false。
      // 若在这里吞成空对象（ok:true + data:{}），渲染层会把「查询失败」误当成
      // 「这些片都没有进度」，整页角标瞬间全变未看，下次刷新又跳回来。
      throw e
    }
    return out
  }
}

export interface ProgressEntry {
  PositionSec: number
  DurationSec: number
  Finished: boolean
}
