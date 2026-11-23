/**
 * player-window —— 播放器窗口 + mpv 控制层（P0-3 从 main.ts createWindow() 迁出）
 * ----------------------------------------------------------------------------
 * 职责：window:openPlayer（构造/复用 playerWin，画布窗口 about:blank + mpv --wid 嵌入）、
 * createPlayerOverlay（透明控制层）、setPlayerFullscreen（手动全屏状态机）。
 * 状态（playerWin / playerOverlayWin / playerFsSaved）存于 registry。
 */
import { BrowserWindow, ipcMain, screen } from 'electron';
import path from 'path';
import { ipcHandle } from '../utils/ipc-utils';
import { baseWebPreferences, navigateDetailWindow, nativeWindowHandle, resolveAsset } from './helpers';
import {
  getPlayerFsSaved, getPlayerOverlayWin, getPlayerWin,
  setPlayerFsSaved, setPlayerOverlayWin, setPlayerWin,
} from './registry';
import { startMpv, quitMpv } from '../services/mpv-service';
import log from 'electron-log';

/** 进入/退出播放器全屏，并把状态变化通知给控制层（控制栏据此切换悬浮/贴底） */
export function setPlayerFullscreen(on: boolean): boolean {
  const playerWin = getPlayerWin();
  const w = playerWin && !playerWin.isDestroyed() ? playerWin : null;
  if (!w) return false;
  const notify = (fullscreen: boolean): void => {
    try {
      const overlay = getPlayerOverlayWin();
      if (overlay && !overlay.isDestroyed()) {
        overlay.webContents.send('window:stateChange', { fullscreen });
      }
    } catch { /* ignore */ }
  };

  if (on) {
    if (!getPlayerFsSaved()) setPlayerFsSaved(w.getBounds());
    try {
      const disp = screen.getDisplayMatching(getPlayerFsSaved()!);
      w.setBounds(disp.bounds);
      // 置顶才能盖住任务栏，视觉上才是真全屏
      w.setAlwaysOnTop(true, 'screen-saver');
    } catch { /* ignore */ }
    notify(true);
    return true;
  }

  try { w.setAlwaysOnTop(false); } catch { /* ignore */ }
  try { if (w.isFullScreen()) w.setFullScreen(false); } catch { /* ignore */ }
  const saved = getPlayerFsSaved();
  if (saved) { try { w.setBounds(saved); } catch { /* ignore */ } }
  setPlayerFsSaved(null);
  notify(false);
  return false;
}

/**
 * 创建 mpv 控制层（透明 overlay 子窗口）：
 * - parent 到播放器窗口 → 永远浮在 mpv 画面之上，随其最小化/关闭
 * - 加载与播放器相同的 /player 路由，播放器全部 UI 都在这里绘制
 * - 主窗口 move/resize/全屏变化时同步 bounds，视觉上就是同一个窗口
 */
export async function createPlayerOverlay(route: string): Promise<void> {
  const playerWin = getPlayerWin();
  if (!playerWin || playerWin.isDestroyed()) return;
  const existing = getPlayerOverlayWin();
  if (existing && !existing.isDestroyed()) return;
  const b = playerWin.getContentBounds();
  const playerOverlayWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: true,
    hasShadow: false,
    parent: playerWin,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      ...baseWebPreferences(),
      backgroundThrottling: false,
    },
  });
  setPlayerOverlayWin(playerOverlayWin);
  try { playerOverlayWin.setMenu(null); } catch { /* ignore */ }
  playerOverlayWin.once('ready-to-show', () => getPlayerOverlayWin()?.show());

  const sync = (): void => {
    try {
      const pw = getPlayerWin();
      const po = getPlayerOverlayWin();
      if (!pw || pw.isDestroyed()) return;
      if (!po || po.isDestroyed()) return;
      po.setBounds(pw.getContentBounds());
    } catch { /* ignore */ }
  };
  playerWin.on('move', sync);
  playerWin.on('resize', sync);
  playerWin.on('enter-full-screen', sync);
  playerWin.on('leave-full-screen', sync);

  navigateDetailWindow(playerOverlayWin, route);
}

/**
 * 打开内置播放器独立窗口（自研播放器）
 * 约定 hash 路由：#/player?path=<编码后的视频路径>&dataId=<库内ID>
 * 与详情窗口同样「全局单实例」：已在播放则复用窗口并切换片源，不重复开窗口。
 */
export function registerPlayerWindowIpc(ipcMain: Electron.IpcMain): void {
  ipcHandle(ipcMain, 'window:openPlayer', (_e, payload: { path: string; dataId?: number | string }) => {
    const filePath = String(payload?.path || '');
    if (!filePath) return { ok: false, error: 'path 为空' };
    try {
      const isWin = process.platform === 'win32';
      const isMac = process.platform === 'darwin';
      const route = `/player?path=${encodeURIComponent(filePath)}`
        + (payload?.dataId ? `&dataId=${encodeURIComponent(String(payload.dataId))}` : '');

      const existing = getPlayerWin();
      if (existing && !existing.isDestroyed()) {
        // 复用窗口：画面由常驻 mpv 继续渲染，切源交给控制层（画布窗口是
        // about:blank，没有页面监听此事件）
        try { getPlayerOverlayWin()?.webContents.send('player:open', payload); } catch { /* ignore */ }
        if (!existing.isVisible()) existing.show();
        existing.focus();
        return { ok: true, id: existing.id, reused: true };
      }

      const playerWin = new BrowserWindow({
        width: 1120,
        height: 700,
        minWidth: 640,
        minHeight: 420,
        icon: resolveAsset('favicon.ico') || undefined,
        // 【关键】透明底 + transparent：Electron 的**非透明**窗口由 Chromium 直接
        // 绘制整个客户区，会把 --wid 嵌入的 mpv 渲染子窗口整体盖住（表现为
        // 有声音有进度但画面全黑）。transparent 让 Chromium 走 layered 合成，
        // mpv 子窗口才能透出来 —— 与 Node-MPV issue #106 的结论一致。
        backgroundColor: '#00000000',
        show: false,
        webPreferences: {
          ...baseWebPreferences(),
          // 【流畅度】播放器窗口失焦/被其它窗口遮挡时，Chromium 默认会把渲染帧率
          // 压到 1fps 省电，视频会出现明显卡顿与画面拖影。播放窗口必须关掉节流。
          backgroundThrottling: false,
        },
        frame: false,
        // 画面由 mpv 接管，标题栏三钮由控制层 overlay 自绘（避免与系统钮重复）
        titleBarStyle: isMac ? 'hiddenInset' : (isWin ? 'hidden' : 'default'),
        resizable: true,
        maximizable: true,
        minimizable: true,
        fullscreenable: true,
        // 【关键】非透明窗口的 Chromium 输出会盖住 mpv 子窗口，必须透明
        transparent: true,
      });
      setPlayerWin(playerWin);

      playerWin.once('ready-to-show', () => getPlayerWin()?.show());
      playerWin.on('closed', () => {
        // 先退 mpv（释放文件句柄），再关控制层，最后清引用
        void quitMpv();
        try { getPlayerOverlayWin()?.destroy(); } catch { /* ignore */ }
        setPlayerOverlayWin(null);
        setPlayerFsSaved(null);
        setPlayerWin(null);
      });

      // 【mpv 架构】playerWin 只是"画布"：不加载应用页面。
      // 否则播放器页面会被实例化两份（画布窗口 + 控制层各一份），loadfile 被调用
      // 两遍，第二次会直接打断第一次正在打开的播放。
      playerWin.loadURL('about:blank');

      // 画布就绪后：把 mpv 画面嵌进窗口，再浮出透明控制层
      playerWin.webContents.once('did-finish-load', () => {
        void (async () => {
          try {
            const pw = getPlayerWin();
            if (!pw || pw.isDestroyed()) return;
            const hwnd = nativeWindowHandle(pw);
            const ok = await startMpv(hwnd);
            if (!ok) log.error('[Main] mpv 启动失败，画面黑屏（控制层 UI 仍可用）');
            // 无论 mpv 是否起来都建控制层：至少用户能看到 UI 和错误提示
            await createPlayerOverlay(route);
          } catch (err: any) {
            log.error('[Main] mpv embed failed', err);
          }
        })();
      });

      return { ok: true, id: playerWin.id };
    } catch (err: any) {
      log.error('[Main] window:openPlayer failed', err);
      return { ok: false, error: String(err?.message || err) };
    }
  });
}
