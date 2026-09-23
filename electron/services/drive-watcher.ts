/* ============================================================
   drive-watcher.ts —— 外接磁盘在线状态监视
   ------------------------------------------------------------
   痛点：扫描时移动硬盘/ U 盘插着，之后拔掉，库里仍显示几百上千条
         「有路径但打不开」的影片，混在正常影片里严重影响体验。

   做法：
     1. 从 metadata.Path 提取去重的「盘符/挂载点」（Windows: E:\ ；UNC: \\NAS\share；
        macOS: /Volumes/xxx ；Linux: /mnt/xxx、/media/xxx，其余按根 '/'）
     2. 定时（默认 5s）用 fs.existsSync 探测这些根路径是否可达
     3. 状态变化时批量更新 metadata.DriveOffline（盘不在=1，回来=0），并回调通知渲染层
     4. 列表/计数统一走 VALID_VIDEO_SQL（已含 NOT_OFFLINE_SQL）→ 自动隐藏/恢复

   只判「盘在不在」，不逐个 stat 文件（数千个文件每次全盘 stat 太慢，
   而且用户的核心诉求是「整块盘拔了」这一种情况）。
   ============================================================ */
import * as fs from 'fs';
import * as path from 'path';
import { DBConnection } from '../db/connection';
import { logService } from './log-service';
import { configService } from './config-service';

export interface DriveStatus {
  /** 盘符或挂载点，如 E:\ 或 /Volumes/USB */
  root: string;
  online: boolean;
  /** 该盘上的影片条数 */
  count: number;
}

export interface DriveChangeEvent {
  root: string;
  online: boolean;
  count: number;
  /** 关闭自动隐藏时由主进程一次性下发：曾隐藏的影片已全部恢复可见 */
  allRestored?: boolean;
}

/** 从影片路径提取所属盘符/挂载点；取不到返回 '' */
export function rootOf(p: string): string {
  const s = String(p || '').trim();
  if (!s) return '';
  // UNC：\\NAS\share\...
  if (s.startsWith('\\\\') || s.startsWith('//')) {
    const norm = s.replace(/\//g, '\\');
    const parts = norm.split('\\').filter(Boolean);
    return parts.length >= 2 ? `\\\\${parts[0]}\\${parts[1]}` : '';
  }
  // Windows 盘符：E:\...
  if (/^[a-zA-Z]:[\\/]/.test(s)) return `${s[0].toUpperCase()}:\\`;
  // POSIX：优先取 /Volumes/xxx、/mnt/xxx、/media/xxx 这两级作为挂载点
  const posix = s.replace(/\\/g, '/');
  if (posix.startsWith('/')) {
    const seg = posix.split('/').filter(Boolean);
    if (seg.length >= 2 && /^(Volumes|mnt|media)$/.test(seg[0])) return `/${seg[0]}/${seg[1]}`;
    return '/';
  }
  return '';
}

/** 盘符当前是否可达（existsSync 对无介质的读卡器/光驱会返回 false，符合预期） */
export function isRootOnline(root: string): boolean {
  if (!root) return false;
  try {
    return fs.existsSync(root);
  } catch {
    return false;
  }
}

let timer: NodeJS.Timeout | null = null;
/** root → 上一次探测到的在线状态（首次探测只记录、不通知） */
const lastState = new Map<string, boolean>();
let onChange: ((e: DriveChangeEvent) => void) | null = null;
let cached: DriveStatus[] = [];
/** 自动隐藏关闭后，是否已经把离线标记清干净（避免每次轮询都跑全表 UPDATE） */
let disabledCleared = false;

/** 按 DataID 批量更新（SQLite 变量上限 999，按 400 一组） */
function setOfflineFlag(ids: number[], offline: boolean): void {
  if (!ids.length) return;
  const db = DBConnection.getDatasDB();
  const v = offline ? 1 : 0;
  const CHUNK = 400;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const ph = chunk.map(() => '?').join(',');
    try {
      db.prepare(`UPDATE metadata SET DriveOffline=? WHERE DataID IN (${ph})`).run(v, ...chunk);
    } catch (e: any) {
      logService.warn('DriveWatcher', `更新 DriveOffline 失败：${e?.message || e}`);
    }
  }
}

/** 一次性清空所有离线标记（关闭自动隐藏时，让此前被隐藏的影片立即恢复可见） */
function clearAllOfflineFlags(): number {
  const db = DBConnection.getDatasDB();
  let n = 0;
  try {
    n = (db.prepare(`SELECT COUNT(*) AS n FROM metadata WHERE DriveOffline=1`).get() as any)?.n || 0;
    if (n > 0) db.prepare(`UPDATE metadata SET DriveOffline=0 WHERE DriveOffline=1`).run();
  } catch (e: any) {
    logService.warn('DriveWatcher', `清空 DriveOffline 失败：${e?.message || e}`);
  }
  return n;
}

/**
 * 全量重算一次磁盘在线状态。
 * @param notify 状态**变化**时是否回调（启动时传 false，避免开机弹一堆提示）
 */
export function refreshDriveState(notify = true): DriveStatus[] {
  const db = DBConnection.getDatasDB();
  let rows: { DataID: number; Path: string }[] = [];
  try {
    rows = db.prepare(
      `SELECT DataID, Path FROM metadata WHERE Path IS NOT NULL AND Path <> ''`
    ).all() as { DataID: number; Path: string }[];
  } catch (e: any) {
    logService.warn('DriveWatcher', `读取影片路径失败：${e?.message || e}`);
    return cached;
  }

  // 按盘符聚合
  const byRoot = new Map<string, number[]>();
  for (const r of rows) {
    const root = rootOf(r.Path);
    if (!root) continue;
    const arr = byRoot.get(root) || [];
    arr.push(Number(r.DataID) || 0);
    byRoot.set(root, arr);
  }

  const out: DriveStatus[] = [];
  for (const [root, ids] of byRoot) {
    const online = isRootOnline(root);
    const prev = lastState.get(root);
    lastState.set(root, online);
    const status: DriveStatus = { root, online, count: ids.length };
    out.push(status);
    // prev === undefined：首次探测，只同步数据库不打扰用户
    if (prev === undefined) {
      setOfflineFlag(ids, !online);
      continue;
    }
    if (prev !== online) {
      setOfflineFlag(ids, !online);
      logService.info('DriveWatcher', `磁盘 ${online ? '已连接' : '已断开'}：${root}（${ids.length} 条）`);
      if (notify) {
        try { onChange?.(status); } catch { /* 回调异常不影响监视 */ }
      }
    }
  }

  // ========== 开关：自动隐藏未开启 → 不做任何隐藏 ==========
  // 读取配置（失败兜底为开启，保留旧行为）。关闭时若库里还残留离线标记，
  // 一次性清空并通知渲染层「已全部恢复」（无论 notify 与否都要恢复数据，
  // 但弹提示只在 notify=true 时）。
  let autoHide = true;
  try { autoHide = configService.get<boolean>('DriveConfig.AutoHide', true) !== false; } catch { /* 兜底开启 */ }
  if (!autoHide) {
    if (!disabledCleared) {
      const restored = clearAllOfflineFlags();
      disabledCleared = true;
      if (restored > 0 && notify) {
        try { onChange?.({ root: '', online: true, count: restored, allRestored: true }); } catch {}
      }
    }
    // 仍然返回各盘在线状态（供状态栏展示「磁盘离线」提示），但不隐藏影片
    out.sort((a, b) => a.root.localeCompare(b.root));
    cached = out;
    return out;
  }
  // 刚从「关闭」切回「开启」：关闭期间离线的盘此刻要重新隐藏（其 lastState 已是离线，
  // 上面的变化检测不会触发，这里手动按当前在线态补一次隐藏）。
  if (disabledCleared) {
    disabledCleared = false;
    for (const s of out) {
      const ids = byRoot.get(s.root);
      if (!ids) continue;
      setOfflineFlag(ids, !s.online);
      if (!s.online && notify) {
        try { onChange?.({ root: s.root, online: false, count: s.count }); } catch { /* ignore */ }
      }
    }
  }

  // 清理已不再被任何影片引用的盘符记录
  for (const root of [...lastState.keys()]) {
    if (!byRoot.has(root)) lastState.delete(root);
  }

  out.sort((a, b) => a.root.localeCompare(b.root));
  cached = out;
  return out;
}

/** 最近一次探测结果（不触发新的 IO 以外的查询） */
export function getDriveStatus(): DriveStatus[] {
  return cached;
}

/**
 * 启动监视。
 * @param cb 状态变化回调（用于通知渲染层刷新列表/提示）
 * @param intervalMs 探测间隔，默认 5s
 */
export function startDriveWatcher(
  cb?: (e: DriveChangeEvent) => void,
  intervalMs = 5000,
): void {
  onChange = cb || null;
  // 启动时先同步一次（不弹提示），把「上次运行时拔掉的盘」先标记好
  try { refreshDriveState(false); } catch { /* ignore */ }
  if (timer) { clearInterval(timer); timer = null; }
  timer = setInterval(() => {
    try { refreshDriveState(true); } catch { /* ignore */ }
  }, Math.max(2000, intervalMs || 5000));
  // 不阻止进程退出
  try { (timer as any).unref?.(); } catch { /* ignore */ }
  logService.info('DriveWatcher', `已启动，间隔 ${intervalMs}ms`);
}

export function stopDriveWatcher(): void {
  if (timer) { clearInterval(timer); timer = null; }
  onChange = null;
}

/** 供 UI 展示：把路径转成短盘符名 */
export function rootLabel(root: string): string {
  const r = String(root || '');
  if (/^[a-zA-Z]:\\$/.test(r)) return r.slice(0, 2);
  if (r.startsWith('\\\\')) {
    const parts = r.split('\\').filter(Boolean);
    return `\\\\${parts[parts.length - 1] || ''}`;
  }
  return path.basename(r) || r;
}
