/* ============================================================
   watch-state.service.ts — 「已看」状态的唯一写入口
   ------------------------------------------------------------
   判定规则（产品定义）：一部影片算「已看」，必须同时满足
     ① 打开过内置播放窗口（有播放记录 / 进度上下文）
     ② 播放进度不为 0（mpv 观察到的 time-pos > 0）
   因此只有 mpv-service.flushProgress() 会调到这里。
   打开详情页、打开播放器窗口（还没起播）、退回外部播放器都**不写**。

   ⚠ 与 config 库的 common_playback_progress 是两回事：
     那张表存「续播位置」（每 5s 覆盖写，看完会被标记 Finished）；
     这里写的是 datas 库 metadata 的 ViewCount / ViewDate，
     是「已看」角标、已看筛选、侧栏最近观看的共同真源。
   ============================================================ */
import { DBConnection } from '../db/connection';
import { logService } from './log-service';

export interface WatchedState {
  DataID: number;
  ViewCount: number;
  ViewDate: string;
}

/**
 * 该次进度快照是否足以判定「已看」。
 *
 * @param realPos        mpv 观察到的真实播放位置 time-pos（**不是**落盘的 pos）
 * @param dataId         库内 DataID（0 表示不属于任何影片，如历史记录里的外部文件）
 * @param alreadyMarked  本次播放会话是否已经记过（每 5s flush 会重复调用）
 *
 * 刻意用 realPos 而不是 flushProgress 的 `pos`：看完时 pos 会被写成
 * `lastDur`，一个「打开就关、从没起播」的片也会带着正的 pos，若不区分就会误标。
 */
export function qualifiesAsWatched(
  realPos: number,
  dataId: number,
  alreadyMarked: boolean,
): boolean {
  return !alreadyMarked
    && Number.isFinite(realPos) && realPos > 0
    && Number.isFinite(dataId) && dataId > 0;
}

/**
 * 记一次真实观看，返回写库后读回的真实值（供主进程广播 video:watched）。
 *
 * ViewCount 是**观看次数**，每次真实播放会话 +1 —— 不是布尔标记，
 * 所以这里不做「已看过就不再加」的幂等。防重复由调用方的「每个播放会话只调一次」
 * 标志负责（见 mpv-service 的 watchedMarked），5s 定时落盘不会重复计数。
 * 返回 null 表示 DataID 无效或写库失败，调用方不广播即可。
 */
export function recordWatched(dataId: number): WatchedState | null {
  if (!Number.isFinite(dataId) || dataId <= 0) return null;
  try {
    const db = DBConnection.getDatasDB();
    const today = new Date().toISOString().slice(0, 10);
    const r = db.prepare(
      `UPDATE metadata SET ViewCount=COALESCE(ViewCount,0)+1, ViewDate=?,
         UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')
       WHERE DataID=?`,
    ).run(today, dataId);
    if (!r.changes) return null;
    const row = db.prepare('SELECT ViewCount, ViewDate FROM metadata WHERE DataID=?')
      .get(dataId) as { ViewCount: number | null; ViewDate: string | null } | undefined;
    return {
      DataID: dataId,
      ViewCount: Number(row?.ViewCount) || 0,
      ViewDate: row?.ViewDate || '',
    };
  } catch (e: any) {
    logService.warn('WatchState', `标记已看失败：${e?.message || e}`);
    return null;
  }
}
