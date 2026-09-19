/* ============================================================
   VideoService - 视频操作（播放/打开路径/打开网页/复制/删除/关联）
   对应 03-核心业务功能.md §B11
   ============================================================ */
import * as path from 'path';
import * as fs from 'fs';
import { spawn } from 'child_process';
import { shell, clipboard } from 'electron';
import { logService } from './log-service';

/** 删除失败时落日志，便于事后定位（{userData}/data/log/{日期}.log） */
function logDelete(level: 'warn' | 'error', msg: string): void {
  try {
    if (level === 'warn') logService.warn('video-service', msg);
    else logService.error('video-service', msg);
  } catch { /* 日志不可用时不影响主流程 */ }
  try {
    if (level === 'warn') console.warn(msg); else console.error(msg);
  } catch { /* ignore */ }
}

/**
 * 用外部播放器进程打开视频（detached + unref：不阻塞主进程，也不随本应用退出被杀）。
 * 仅支持可执行文件；.lnk 快捷方式需由 shell 解析，交给调用方回退。
 */
function launchPlayer(playerPath: string, videoPath: string): boolean {
  try {
    const child = spawn(playerPath, [videoPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', (e: any) => {
      logDelete('warn', `[playVideo] 启动播放器失败（${playerPath}）：${e?.message || e}`);
    });
    child.unref();
    return true;
  } catch (e: any) {
    logDelete('warn', `[playVideo] spawn 异常：${e?.message || e}`);
    return false;
  }
}

/**
 * 打开外部播放器播放指定视频
 * 对应 C#: Video.PlayVideoWithPlayer()
 * 指定播放器（config:Settings.VideoPlayerPath）时用 child_process 启动它并带上视频路径；
 * 未配置 / 配置无效 / 启动失败 → 回退系统默认关联程序（shell.openPath）。
 */
export async function playVideo(videoPath: string, playerPath?: string): Promise<boolean> {
  try {
    if (!videoPath) return false;
    if (!fs.existsSync(videoPath)) return false;
    const player = (playerPath || '').trim();
    // .lnk 快捷方式 shell 才能解析，spawn 不支持，直接走默认打开
    if (player && fs.existsSync(player) && !/\.lnk$/i.test(player)) {
      if (launchPlayer(player, videoPath)) return true;
      logDelete('warn', `[playVideo] 指定播放器启动失败，回退系统默认：${player}`);
    }
    // 用系统默认打开
    const err = await shell.openPath(videoPath);
    return !err;
  } catch (e) {
    return false;
  }
}

/**
 * 打开某类文件所在路径/文件
 * OpenPathType: Video=0, Poster=1, Thumbnail=2, Preview=3, ScreenShot=4, Gif=5
 */
export async function openPathByType(_type: number, filePath: string): Promise<boolean> {
  try {
    if (!filePath) return false;
    if (fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    const dir = path.dirname(filePath);
    if (fs.existsSync(dir)) {
      shell.openPath(dir);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function openExternalUrl(url: string): Promise<boolean> {
  try {
    if (!/^https?:\/\//i.test(url || '')) return false;
    await shell.openExternal(url, { activate: true });
    return true;
  } catch {
    return false;
  }
}

/** 删除结果：带失败原因，便于 UI 展示真实错误而不是一句「删除失败」 */
export interface DeleteFileResult {
  ok: boolean;
  /** 可直接展示给用户的原因 */
  error?: string;
  /** 原始错误码：EPERM / EBUSY / ENOENT ... */
  code?: string;
  /** 直删失败后已改走回收站 */
  trashed?: boolean;
  /** 文件此前已不存在（视为目的已达） */
  alreadyGone?: boolean;
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** 规范化路径：去引号、去 file:// 前缀、统一分隔符 */
function normalizePath(raw: string): string {
  let p = String(raw || '').trim();
  if (!p) return '';
  const first = p[0];
  if ((first === '"' || first === "'") && p.length > 1 && p[p.length - 1] === first) {
    p = p.slice(1, -1).trim();
  }
  if (/^file:\/\/\/?/i.test(p)) {
    p = decodeURIComponent(p.replace(/^file:\/\/\/?/i, ''));
  }
  if (path.sep === '\\') p = p.replace(/\//g, '\\');
  return p;
}

/** 解析出真实存在的路径；必要时补齐 \\?\ 前缀（Windows 长路径 >260 字符） */
function resolveExisting(raw: string): string {
  const p = normalizePath(raw);
  if (!p) return '';
  if (fs.existsSync(p)) return p;
  const abs = path.resolve(p);
  if (fs.existsSync(abs)) return abs;
  if (process.platform === 'win32' && /^[a-zA-Z]:\\/.test(abs)) {
    const extended = '\\\\?\\' + abs;
    if (fs.existsSync(extended)) return extended;
  }
  return p;
}

function friendlyError(e: any): string {
  const code = e?.code || '';
  if (code === 'EPERM' || code === 'EACCES') return '没有删除权限（文件可能是只读，或正被其它程序占用）';
  if (code === 'EBUSY') return '文件被占用，请先关闭正在使用该文件的播放器/预览程序';
  if (code === 'ENOENT') return '文件不存在或路径不可访问';
  if (code === 'EISDIR') return '目标是一个文件夹，已取消删除';
  if (code === 'ENOTEMPTY') return '目标目录非空';
  if (code === 'EROFS') return '所在磁盘为只读';
  return e?.message || '未知错误';
}

/** 可重试的错误码（占用/权限竞争/IO 抖动） */
const RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EIO', 'UNKNOWN']);

async function unlinkWithRetry(target: string): Promise<{ ok: boolean; err?: any }> {
  // 只读属性在部分系统上会直接导致 unlink 报 EPERM，先放开写权限
  try { fs.chmodSync(target, 0o666); } catch { /* 忽略 */ }
  let lastErr: any = null;
  for (let i = 0; i < 5; i++) {
    try {
      fs.unlinkSync(target);
      if (!fs.existsSync(target)) return { ok: true };
    } catch (e: any) {
      lastErr = e;
      if (!RETRY_CODES.has(e?.code)) return { ok: false, err: e };
      await sleep(200 * (i + 1));
      try { fs.chmodSync(target, 0o666); } catch { /* 忽略 */ }
    }
  }
  return { ok: false, err: lastErr || new Error('未知错误') };
}

export async function deleteFile(filePath: string): Promise<DeleteFileResult> {
  const target = resolveExisting(filePath);
  if (!target) return { ok: false, error: '文件路径为空', code: 'EINVAL' };

  if (!fs.existsSync(target)) {
    return { ok: true, alreadyGone: true };
  }
  try {
    if (fs.statSync(target).isDirectory()) {
      return { ok: false, error: '目标是一个文件夹，已取消删除', code: 'EISDIR' };
    }
  } catch (e: any) {
    return { ok: false, error: `无法访问文件（${e?.code || '未知'}）`, code: e?.code };
  }

  const r = await unlinkWithRetry(target);
  if (r.ok) return { ok: true };

  // 直删失败 → 回退到回收站（与 C# 版 RecycleOption.SendToRecycleBin 一致，且成功率更高）
  try {
    await shell.trashItem(target);
    if (!fs.existsSync(target)) {
      logDelete('warn', `直删失败(${r.err?.code})，已改走回收站: ${target}`);
      return { ok: true, trashed: true };
    }
  } catch (e: any) {
    logDelete('error', `删除文件失败(回收站亦失败) ${target}: ${e?.code || ''} ${e?.message || ''}`);
    return { ok: false, error: friendlyError(r.err || e), code: r.err?.code || e?.code };
  }

  logDelete('error', `删除文件失败 ${target}: ${r.err?.code || ''} ${r.err?.message || ''}`);
  return { ok: false, error: friendlyError(r.err), code: r.err?.code };
}

/** 复制文件路径到剪贴板（常用快捷操作） */
export function copyPathToClipboard(filePath: string): boolean {
  try {
    clipboard.writeText(filePath || '');
    return true;
  } catch {
    return false;
  }
}
