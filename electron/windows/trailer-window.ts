/**
 * trailer-window —— 预告片独立播放窗口
 * ----------------------------------------------------------------------------
 * 对应 Tampermonkey 脚本 3.1.2 新增的 `TrailerStandalone` 模块：
 *   · 脚本在 javxy.cc.cd/trailer-player?code=…&url=…&source=… 新开命名弹窗；
 *   · 本工程改为 Electron BrowserWindow + 本地 #/trailer 路由，不依赖站点页面；
 *   · 单实例复用：再点一次预告片只切换番号/地址，不堆窗口。
 *
 * 渲染层 `TrailerView` 用同一份 use-trailer-player 逻辑：带 url 直接挂载，
 * 只带 code 则在独立窗口里重新解析（脚本 boot() 的两条分支）。
 */
import { BrowserWindow, shell } from 'electron';
import type { IpcMain } from 'electron';
import { ipcHandle } from '../utils/ipc-utils';
import { baseWebPreferences, navigateDetailWindow, resolveAsset, wireRendererDiagnostics } from './helpers';
import { getTrailerWin, setTrailerWin } from './registry';
import { logService } from '../services/log-service';
import type { TrailerOpenPayload } from '../shared/api-contract';

/** 仅允许 HTTPS 的 m3u8 / 普通视频地址进入独立播放器（脚本 hlsURL() 的约束） */
function safeUrl(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

function buildRoute(p: TrailerOpenPayload): string {
  const q = new URLSearchParams();
  if (p.code) q.set('code', p.code);
  if (p.url) q.set('url', p.url);
  if (p.source) q.set('source', p.source);
  if (p.type) q.set('type', p.type);
  return `/trailer?${q.toString()}`;
}

export function registerTrailerWindowIpc(ipcMain: IpcMain): void {
  ipcHandle(ipcMain, 'window:openTrailer', (_e, payload: TrailerOpenPayload) => {
    const code = String(payload?.code || '').trim();
    const url = safeUrl(payload?.url);
    if (!code && !url) return { ok: false, error: '缺少番号或预告片地址' };
    const data: TrailerOpenPayload = {
      code,
      url,
      source: String(payload?.source || '').trim(),
      type: payload?.type === 'hls' || payload?.type === 'video' ? payload.type : undefined,
      links: Array.isArray(payload?.links) ? payload.links.slice(0, 200) : [],
    };

    try {
      const win = getTrailerWin();
      if (win && !win.isDestroyed()) {
        // 复用：整页导航到新路由，避免上一部影片的 hls.js / 守护定时器残留
        navigateDetailWindow(win, buildRoute(data));
        win.setTitle(`${data.code || '预告片'} · 预告片`);
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        // did-finish-load 会把完整载荷（含 links）推给渲染层
        return { ok: true, id: win.id, reused: true };
      }

      const trailerWin = new BrowserWindow({
        width: 1280,
        height: 860,
        minWidth: 720,
        minHeight: 480,
        title: `${data.code || '预告片'} · 预告片`,
        autoHideMenuBar: true,
        icon: resolveAsset('favicon.ico') || undefined,
        backgroundColor: '#05070c',
        show: false,
        webPreferences: {
          ...baseWebPreferences(),
          // HLS 分片走渲染层 fetch，失败回退主进程；与详情视图保持一致
          backgroundThrottling: false,
          spellcheck: false,
        },
      });
      setTrailerWin(trailerWin);
      wireRendererDiagnostics(trailerWin.webContents, 'TrailerWindow');

      trailerWin.once('ready-to-show', () => {
        const w = getTrailerWin();
        if (w && !w.isDestroyed()) w.show();
      });
      trailerWin.webContents.on('did-finish-load', () => {
        try {
          trailerWin.webContents.send('trailer:open', data);
        } catch { /* ignore */ }
      });
      trailerWin.webContents.setWindowOpenHandler(({ url: u }) => {
        if (/^https?:\/\//i.test(u)) void shell.openExternal(u);
        return { action: 'deny' };
      });
      trailerWin.webContents.on('will-navigate', (e, u) => {
        // 本地页面之外的跳转一律交给系统浏览器，防止预告片窗口被广告页顶掉
        if (!u.startsWith('file:') && !(process.env.VITE_DEV_SERVER_URL && u.startsWith(process.env.VITE_DEV_SERVER_URL))) {
          e.preventDefault();
          void shell.openExternal(u);
        }
      });
      trailerWin.on('closed', () => { setTrailerWin(null); });

      navigateDetailWindow(trailerWin, buildRoute(data));
      return { ok: true, id: trailerWin.id };
    } catch (err: any) {
      logService.error('TrailerWindow', `打开预告片窗口失败：${err?.message || err}`);
      return { ok: false, error: String(err?.message || err) };
    }
  });

  /** 独立窗口的「关闭」按钮：走本窗口而不是播放器/详情窗口 */
  ipcMain.on('trailer:close', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && !w.isDestroyed()) w.close();
  });
}
