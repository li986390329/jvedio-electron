/**
 * registry —— 窗口体系的全局状态中枢（P0-3 从 main.ts 原样迁出，不改任何行为）
 * ----------------------------------------------------------------------------
 * main.ts 原先把 4 个窗口引用、退出标记、播放器全屏态都攥在模块级 let 里，
 * createWindow 内联的 25 个 handler 全靠闭包访问它们 —— 这是 createWindow
 * 无法拆分的根因。现在状态集中在这里，窗口构造 / IPC 注册 / 托盘各自引用，
 * 语义与迁移前完全一致（仍是模块级单例可变状态，只是换了住所）。
 */
import { BrowserWindow, Tray } from 'electron';

/* ====== 窗口引用 ====== */
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
/** 详情窗口全局唯一实例：保证每次点击视频只会复用这一个窗口，不重复开新窗口 */
let detailWin: BrowserWindow | null = null;
/** 内置播放器窗口全局唯一实例：复用窗口切换片源，避免开一堆播放窗口 */
let playerWin: BrowserWindow | null = null;
/** 预告片独立播放窗口全局唯一实例（脚本 3.1.2 的 laosiji-trailer-player 等价物） */
let trailerWin: BrowserWindow | null = null;
/**
 * mpv 控制层（透明 overlay 子窗口）：
 * 播放器窗口的客户区被 mpv 的渲染子窗口整体接管（--wid 嵌入，HTML 会被盖住），
 * 因此全部播放器 UI（标题栏/控制栏/播放记录/右键菜单）画在这个透明窗口里，
 * 它 parent 到播放器窗口、始终浮于其上，move/resize/全屏时同步 bounds。
 */
let playerOverlayWin: BrowserWindow | null = null;

/* ====== 进程级标记 ====== */
// 是否正在退出：为 true 时窗口 close 事件不再拦截（否则点击关闭只会收起到托盘）
let isQuiting = false;
/**
 * 播放器「手动全屏」记住的窗口还原位置（非 null 即表示当前处于全屏）。
 * ------------------------------------------------------------------
 * 为什么不用 Electron 原生 setFullScreen：
 * playerWin 为了让 --wid 嵌入的 mpv 子窗口能透出来必须是 transparent 窗口，
 * 而**透明窗口的 setFullScreen 在 Windows 上不可靠**——表现是窗口被"放大"
 * 而非真全屏（任务栏还露着），且 isFullScreen() 依旧返回 false，
 * 于是再点一次又变成 setFullScreen(true) → 永远退不出去。
 * 因此自己维护全屏态：记住原 bounds → 铺满所在显示器 → 置顶盖住任务栏。
 */
let playerFsSaved: Electron.Rectangle | null = null;

export function getMainWindow(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null;
}
export function setMainWindow(w: BrowserWindow | null): void { win = w; }

export function getTray(): Tray | null { return tray; }
export function setTray(t: Tray | null): void { tray = t; }

export function getDetailWin(): BrowserWindow | null { return detailWin; }
export function setDetailWin(w: BrowserWindow | null): void { detailWin = w; }

export function getPlayerWin(): BrowserWindow | null { return playerWin; }
export function setPlayerWin(w: BrowserWindow | null): void { playerWin = w; }

export function getTrailerWin(): BrowserWindow | null { return trailerWin; }
export function setTrailerWin(w: BrowserWindow | null): void { trailerWin = w; }

export function getPlayerOverlayWin(): BrowserWindow | null { return playerOverlayWin; }
export function setPlayerOverlayWin(w: BrowserWindow | null): void { playerOverlayWin = w; }

export function getIsQuiting(): boolean { return isQuiting; }
export function setIsQuiting(v: boolean): void { isQuiting = v; }

export function getPlayerFsSaved(): Electron.Rectangle | null { return playerFsSaved; }
export function setPlayerFsSaved(r: Electron.Rectangle | null): void { playerFsSaved = r; }

/** 从托盘恢复主窗口（最小化则还原，隐藏则显示并聚焦） */
export function showMainWindow(): void {
  const w = getMainWindow();
  if (!w) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

/**
 * 让窗口操作落到「消息来源窗口」：详情窗口点击最小化/最大化/开始拖拽只影响自己。
 * 【mpv 架构】控制层（透明 overlay 子窗口）发来的窗口操作要落到播放器主窗口：
 * overlay 只是浮在播放器画面上的 UI 层，被拖动/最小化/关闭的应该是 playerWin 本体。
 */
export function getWindowForSender(sender: Electron.WebContents): BrowserWindow | null {
  const w = BrowserWindow.fromWebContents(sender);
  if (w && playerOverlayWin && !playerOverlayWin.isDestroyed() && w.id === playerOverlayWin.id) {
    return playerWin && !playerWin.isDestroyed() ? playerWin : null;
  }
  return w;
}
