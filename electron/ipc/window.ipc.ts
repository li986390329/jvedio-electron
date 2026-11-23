/**
 * window.ipc —— 通用窗口控制 IPC（P0-3 从 main.ts createWindow() 迁出）
 * ----------------------------------------------------------------------------
 * window:minimize / toggleMaximize / isMaximized / close / toggleFullScreen /
 * isFullScreen / setTitleBarOverlay / dragBy / startDrag / resizeStartUp / resizeMain。
 * 全部作用于「消息来源窗口」（详情窗口点最小化只影响自己）；
 * overlay → 播放器主窗口的转发放大器见 registry.getWindowForSender。
 * 播放器窗口的手动全屏状态机在 windows/player-window.ts（透明窗口原生
 * setFullScreen 不可靠，见 registry.playerFsSaved 注释）。
 * ⚠ window:resizeMain 的目标尺寸必须与 main-window.ts 的初始尺寸同改
 *   （1280×760 / min 800×500），历史上两处不一致导致过跳版。
 */
import { BrowserWindow, ipcMain } from 'electron';
import { ipcHandle } from '../utils/ipc-utils';
import {
  getMainWindow, getPlayerFsSaved, getPlayerWin, getWindowForSender,
} from '../windows/registry';
import { setPlayerFullscreen } from '../windows/player-window';

export function registerWindowControlIpc(ipcMain: Electron.IpcMain): void {
  ipcHandle(ipcMain, 'window:minimize', (_e) => {
    const w = getWindowForSender(_e.sender) || getMainWindow();
    if (w && !w.isMinimized()) w.minimize();
    return true;
  });
  ipcHandle(ipcMain, 'window:toggleMaximize', (_e) => {
    const w = getWindowForSender(_e.sender) || getMainWindow();
    if (!w) return false;
    const playerWin = getPlayerWin();
    // 播放器处于手动全屏时先退出全屏，避免"全屏里再最大化"的错位
    if (playerWin && !playerWin.isDestroyed() && w.id === playerWin.id && getPlayerFsSaved()) {
      setPlayerFullscreen(false);
      return false;
    }
    if (w.isMaximized()) { w.unmaximize(); return false; }
    w.maximize(); return true;
  });
  ipcHandle(ipcMain, 'window:isMaximized', (_e) => {
    const w = getWindowForSender(_e.sender) || getMainWindow();
    return !!w && w.isMaximized();
  });
  ipcHandle(ipcMain, 'window:close', (_e) => {
    // 对"任意窗口"关闭：优先关掉 IPC 消息来源窗口（详情窗口等），否则关主窗口
    const senderWin = getWindowForSender(_e.sender);
    const target = (senderWin && !senderWin.isDestroyed()) ? senderWin : getMainWindow();
    if (target && !target.isDestroyed()) target.close();
    return true;
  });
  ipcHandle(ipcMain, 'window:toggleFullScreen', (_e) => {
    const w = getWindowForSender(_e.sender);
    if (!w || w.isDestroyed()) return false;
    const playerWin = getPlayerWin();
    // 播放器窗口走手动全屏（透明窗口原生 setFullScreen 不可靠，见 playerFsSaved 注释）；
    // 主窗口 / 详情窗口等非透明窗口仍用原生能力。
    if (playerWin && !playerWin.isDestroyed() && w.id === playerWin.id) {
      return setPlayerFullscreen(!getPlayerFsSaved());
    }
    try { w.setFullScreen(!w.isFullScreen()); return true; } catch { return false; }
  });

  ipcHandle(ipcMain, 'window:isFullScreen', (_e) => {
    const w = getWindowForSender(_e.sender);
    const playerWin = getPlayerWin();
    if (playerWin && !playerWin.isDestroyed() && w && w.id === playerWin.id) return !!getPlayerFsSaved();
    return !!w && w.isFullScreen();
  });

  /**
   * 动态切换标题栏叠加层颜色（暗色/亮色），解决右上角 缩小/放大/关闭 钮底色不跟随主题的问题。
   * 仅 Windows 生效（Mac/Linux 无原生控制钮）；渲染层在主题切换时调用本接口。
   */
  ipcHandle(ipcMain, 'window:setTitleBarOverlay', (_e, dark: boolean) => {
    const w = BrowserWindow.fromWebContents(_e.sender) || getMainWindow();
    if (!w || w.isDestroyed()) return false;
    try {
      if (process.platform === 'win32') {
        w.setTitleBarOverlay({
          color: dark ? '#1f1f23' : '#ffffff',
          symbolColor: dark ? '#e5e5e5' : '#333333',
          height: 30,
        });
      }
      return true;
    } catch {
      return false;
    }
  });

  /**
   * 【mpv 播放器拖动】按屏幕坐标增量移动窗口。
   * 为什么不用 startDragging()：控制层是 transparent + movable:false 的子窗口，
   * 原生区域拖拽/startDragging 在这种窗口上行为不确定（实测拖不动）。
   * 这里改为主进程按增量 setPosition —— 行为完全确定，父窗口移动后
   * createPlayerOverlay 里的 move 监听会把控制层同步过去。
   */
  ipcHandle(ipcMain, 'window:dragBy', (_e, p: { dx: number; dy: number }) => {
    const w = getWindowForSender(_e.sender) || getMainWindow();
    if (!w || w.isDestroyed()) return false;
    const playerWin = getPlayerWin();
    const inPlayerFs = !!playerWin && !playerWin.isDestroyed() && w.id === playerWin.id && !!getPlayerFsSaved();
    if (inPlayerFs || w.isMaximized() || w.isFullScreen()) return false;
    try {
      const [x, y] = w.getPosition();
      w.setPosition(x + Math.round(Number(p?.dx) || 0), y + Math.round(Number(p?.dy) || 0));
      return true;
    } catch {
      return false;
    }
  });

  ipcHandle(ipcMain, 'window:startDrag', (_e) => {
    // 【mpv 架构】控制层（overlay）拖标题栏时，实际拖的是播放器主窗口
    // —— overlay 自身 movable:false，不转发的话窗口永远拖不动
    const w = (getWindowForSender(_e.sender) || getMainWindow()) as any;
    if (!w) return;
    const playerWin = getPlayerWin();
    // 全屏（含手动全屏）状态下不拖
    const inPlayerFs = !!playerWin && !playerWin.isDestroyed() && w.id === playerWin.id && !!getPlayerFsSaved();
    if (inPlayerFs || w.isMaximized() || w.isFullScreen()) return;
    if (typeof w.startDragging === 'function') w.startDragging();
  });

  /**
   * 切到启动页：窗口收缩到启动页尺寸
   * 【修复】此前设为 1000×720（比主界面还高），而启动页内容卡片是 880×560 居中，
   *        四周就空出一圈；注释与实际数值也不一致。改为贴合内容卡片的 900×580。
   */
  ipcHandle(ipcMain, 'window:resizeStartUp', (_e) => {
    const w = BrowserWindow.fromWebContents(_e.sender) || getMainWindow();
    if (w) {
      w.setMinimumSize(760, 480);
      if (w.isMaximized()) w.unmaximize();
      w.setContentSize(900, 580);
      w.center();
    }
    return true;
  });

  /**
   * 切到主界面：窗口恢复到主界面规格（1280×760）。
   * 与 createWindow 的初始尺寸保持一致，避免「首次进入是 1280、切回来变 1200」的跳版。
   */
  ipcHandle(ipcMain, 'window:resizeMain', (_e) => {
    const w = BrowserWindow.fromWebContents(_e.sender) || getMainWindow();
    if (w) {
      w.setMinimumSize(800, 500);
      if (w.isMaximized()) w.unmaximize();
      w.setContentSize(1280, 760);
      w.center();
    }
    return true;
  });
}
