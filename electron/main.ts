import { app, BrowserWindow, shell, ipcMain, Tray, Menu, nativeImage, screen } from 'electron';
import { autoUpdater } from 'electron-updater';
import path from 'path';
import os from 'os';
import fs from 'fs';

// GPU 兼容开关：JVEDIO_NO_GPU=1 时禁用硬件加速（排查 WebContentsView 黑屏等合成问题）
if (process.env.JVEDIO_NO_GPU === '1') {
  app.disableHardwareAcceleration();
  // 软件渲染下视频只能走 CPU 软解 + CPU 合成，必然卡顿 / 重影。
  // 打这条日志是为了出现播放问题时能一眼确认 GPU 到底有没有被关掉。
  log.warn('[Main] JVEDIO_NO_GPU=1 → 已禁用硬件加速，视频将走 CPU 软解（会卡顿/重影）');
}
import { registerIpcHandlers } from './ipc';
// 「发现 → JavDB」内嵌网页：主进程持有的 WebContentsView
import { javDbViewService } from './services/javdb-view.service';
import { onlineWatchService } from './services/online-view.service';
import { DBConnection } from './db/connection';
import { initializeAll } from './db/schema';
import { configureNetProxy } from './utils/http-client';
import { configService } from './services/config-service';
import { logService } from './services/log-service';
import { initTaskPersistence, restoreTaskState, saveNow } from './services/task/task-persistence';
import { autoScanScheduler } from './services/auto-scan-scheduler';
// 内置播放器：自定义协议（需在 app ready 之前注册 scheme）
import { registerMediaScheme, handleMediaProtocol } from './services/player-service';
// 【播放内核】mpv 子进程：画面 --wid 嵌入播放器窗口，控制走 JSON IPC
import { startMpv, quitMpv, onProgressSaved } from './services/mpv-service';
import { startDriveWatcher, stopDriveWatcher, refreshDriveState, getDriveStatus } from './services/drive-watcher';
import { registerMpvIpc } from './ipc/mpv.ipc';
import { setBrowseScope, clearBrowseScope } from './services/detail-browse.service';
import log from 'electron-log';
import { ipcHandle } from './utils/ipc-utils'

/* ====== 全局日志初始化：确保 electron-log 主进程控制台 + 文件都输出 ======
 * - 终端（stdout/stderr）默认只打 warn/error 及以上，显式开 info
 * - 【修复】此前额外挂了 log.hooks + 包装 log.info/warn/error 做「stdout 兜底」，
 *   而 electron-log v5 的 hooks 是「每个 transport 各执行一次」（core/Logger.js:166-187），
 *   再叠加 console transport 自身输出，导致同一条日志在终端被打印 4~8 次。
 *   现在只配置 transport，输出唯一来源 = console transport。
 */
try {
  const level = (process.env.LOG_LEVEL || 'info').toLowerCase() as any;
  // transports 配置
  const transports = (log as any).transports || {};
  if (transports.file) {
    transports.file.level = level;
  }
  if (transports.console) {
    transports.console.level = level;
    transports.console.eol = '\n';
    transports.console.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}';
  }
} catch {}
// 打第一行标记，确认日志管道通
log.info('[Main] Logger initialized; process.versions.electron=', process.versions.electron, 'pid=', process.pid);
logService.info('Main', 'Logger initialized');

// 【内置播放器】注册 jvedio:// 自定义协议（必须早于 app ready，否则协议不生效）
registerMediaScheme();

const isDev = !!process.env.VITE_DEV_SERVER_URL;

if (isDev) {
  process.env.DIST_ELECTRON = path.join(__dirname, '..');
  process.env.DIST = path.join(process.env.DIST_ELECTRON, '../dist');
  process.env.PUBLIC = path.join(process.env.DIST_ELECTRON, '../public');
} else {
  // 生产环境：所有静态资源都在 app.asar 内，不能依赖构建机器上的源码目录 dist/
  const appPath = app.getAppPath();
  process.env.DIST_ELECTRON = path.join(appPath, 'dist-electron');
  process.env.DIST = path.join(appPath, 'dist');
  process.env.PUBLIC = path.join(appPath, 'dist');
}

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
/** 详情窗口全局唯一实例：保证每次点击视频只会复用这一个窗口，不重复开新窗口 */
let detailWin: BrowserWindow | null = null;
/** 内置播放器窗口全局唯一实例：复用窗口切换片源，避免开一堆播放窗口 */
let playerWin: BrowserWindow | null = null;
// 是否正在退出：为 true 时窗口 close 事件不再拦截（否则点击关闭只会收起到托盘）
let isQuiting = false;
/**
 * mpv 控制层（透明 overlay 子窗口）：
 * 播放器窗口的客户区被 mpv 的渲染子窗口整体接管（--wid 嵌入，HTML 会被盖住），
 * 因此全部播放器 UI（标题栏/控制栏/播放记录/右键菜单）画在这个透明窗口里，
 * 它 parent 到播放器窗口、始终浮于其上，move/resize/全屏时同步 bounds。
 */
let playerOverlayWin: BrowserWindow | null = null;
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

/** 进入/退出播放器全屏，并把状态变化通知给控制层（控制栏据此切换悬浮/贴底） */
function setPlayerFullscreen(on: boolean): boolean {
  const w = playerWin && !playerWin.isDestroyed() ? playerWin : null;
  if (!w) return false;
  const notify = (fullscreen: boolean): void => {
    try {
      if (playerOverlayWin && !playerOverlayWin.isDestroyed()) {
        playerOverlayWin.webContents.send('window:stateChange', { fullscreen });
      }
    } catch { /* ignore */ }
  };

  if (on) {
    if (!playerFsSaved) playerFsSaved = w.getBounds();
    try {
      const disp = screen.getDisplayMatching(playerFsSaved);
      w.setBounds(disp.bounds);
      // 置顶才能盖住任务栏，视觉上才是真全屏
      w.setAlwaysOnTop(true, 'screen-saver');
    } catch { /* ignore */ }
    notify(true);
    return true;
  }

  try { w.setAlwaysOnTop(false); } catch { /* ignore */ }
  try { if (w.isFullScreen()) w.setFullScreen(false); } catch { /* ignore */ }
  if (playerFsSaved) { try { w.setBounds(playerFsSaved); } catch { /* ignore */ } }
  playerFsSaved = null;
  notify(false);
  return false;
}
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;

function getMainWindow(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null;
}

/** 让指定窗口跳转到指定 hash 路由（开发=dev server + hash；生产=loadFile + hash） */
function navigateDetailWindow(w: BrowserWindow, route: string): void {
  if (VITE_DEV_SERVER_URL) {
    const u = new URL(VITE_DEV_SERVER_URL);
    u.hash = route;
    w.loadURL(u.toString());
  } else {
    const indexHtml = path.join(process.env.DIST!, 'index.html');
    w.loadFile(indexHtml, { hash: route });
  }
}

/** 从托盘恢复主窗口（最小化则还原，隐藏则显示并聚焦） */
function showMainWindow(): void {
  const w = getMainWindow();
  if (!w) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

/* ============================================================
   自动更新（electron-updater）
   ------------------------------------------------------------
   更新源优先级：配置 UpdateFeedUrl > 环境变量 JVEDIO_UPDATE_URL >
   打包时 electron-builder.yml 的 publish（写入 app-update.yml）。
   开发模式（未打包）不检查更新 —— electron-updater 在无 app-update.yml 时必然报错。
   ============================================================ */

/** 把更新相关事件推给主窗口（进度/可用/完成/失败） */
function pushUpdate(channel: string, payload: any): void {
  try {
    const w = getMainWindow();
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  } catch { /* 忽略 */ }
}

function setupAutoUpdater(): void {
  try {
    autoUpdater.logger = {
      info: (m: any) => logService.info('Updater', String(m)),
      warn: (m: any) => logService.warn('Updater', String(m)),
      error: (m: any) => logService.error('Updater', String(m)),
      debug: () => { /* 太吵，丢弃 */ },
    } as any;
    // 发现更新后不自动下载：由用户在「检查更新」对话框里确认
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('checking-for-update', () => pushUpdate('app:updateEvent', { type: 'checking' }));
    autoUpdater.on('update-available', (info) => {
      logService.info('Updater', `发现新版本 ${info?.version}`);
      pushUpdate('app:updateEvent', { type: 'available', version: info?.version, releaseNotes: info?.releaseNotes ?? '' });
    });
    autoUpdater.on('update-not-available', () => pushUpdate('app:updateEvent', { type: 'not-available' }));
    autoUpdater.on('download-progress', (p: any) => pushUpdate('app:updateEvent', { type: 'progress', percent: p?.percent || 0 }));
    autoUpdater.on('update-downloaded', (info) => pushUpdate('app:updateEvent', { type: 'downloaded', version: info?.version }));
    autoUpdater.on('error', (err: any) => {
      logService.warn('Updater', `更新出错：${err?.message || err}`);
      pushUpdate('app:updateEvent', { type: 'error', message: String(err?.message || err) });
    });

    // 自定义更新源（自建静态目录 / 内网发布）：{ provider: 'generic', url }
    let feed = '';
    try { feed = String(configService.read('UpdateFeedUrl') || '').trim(); } catch { /* ignore */ }
    if (!feed) feed = String(process.env.JVEDIO_UPDATE_URL || '').trim();
    if (feed) {
      autoUpdater.setFeedURL({ provider: 'generic', url: feed });
      logService.info('Updater', `使用自定义更新源：${feed}`);
    }
    logService.info('Main', `AutoUpdater ready (packaged=${app.isPackaged}, version=${app.getVersion()})`);
  } catch (e: any) {
    logService.warn('Main', `AutoUpdater 初始化失败：${e?.message || e}`);
  }
}

/** 在 dev（PUBLIC/DIST 由 vite-plugin-electron 注入）与打包后（public/ 的
 *  静态资源会被 vite 复制进 dist/）都能定位到 public 下的静态资源文件。 */
function resolveAsset(...names: string[]): string {
  const dirs = [
    process.env.PUBLIC,
    process.env.DIST,
    path.join(app.getAppPath(), 'dist'),
    path.join(app.getAppPath(), 'public'),
  ].filter(Boolean) as string[];
  for (const d of dirs) {
    for (const n of names) {
      try {
        const p = path.join(d, n);
        if (fs.existsSync(p)) return p;
      } catch { /* ignore */ }
    }
  }
  return '';
}

/** 在多个候选路径里寻找托盘图标；vite 构建后 process.env.PUBLIC 不一定可用，
 *  故同时回退到 process.env.DIST、应用根目录 public/dist，避免图标找不到导致托盘静默失败。 */
function resolveTrayIcon(): string {
  return resolveAsset('tray-icon.png');
}

/** 创建右下角系统托盘（仅在有图标时创建；图标缺失则忽略，不影响主流程） */
function createTray(): void {
  try {
    const iconPath = resolveTrayIcon();
    if (!iconPath) {
      logService.warn('Main', 'Tray icon not found, skip tray');
      return;
    }
    const icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) {
      logService.warn('Main', 'Tray icon empty, skip tray');
      return;
    }
    tray = new Tray(icon);
    tray.setToolTip('Jvedio');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示 Jvedio', click: () => showMainWindow() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          isQuiting = true;
          app.quit();
        },
      },
    ]));
    // Windows：左键单击/双击均恢复主窗口
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
    logService.info('Main', 'Tray created');
  } catch (e: any) {
    logService.warn('Main', `Tray create failed: ${e?.message || e}`);
  }
}

/** 取窗口原生句柄（Windows HWND），供 mpv --wid 嵌入 */
function nativeWindowHandle(w: BrowserWindow): number {
  const buf = w.getNativeWindowHandle();
  try {
    return Number(buf.readBigUInt64LE(0));
  } catch {
    return buf.readUInt32LE(0);
  }
}

/**
 * 创建 mpv 控制层（透明 overlay 子窗口）：
 * - parent 到播放器窗口 → 永远浮在 mpv 画面之上，随其最小化/关闭
 * - 加载与播放器相同的 /player 路由，播放器全部 UI 都在这里绘制
 * - 主窗口 move/resize/全屏变化时同步 bounds，视觉上就是同一个窗口
 */
async function createPlayerOverlay(route: string): Promise<void> {
  if (!playerWin || playerWin.isDestroyed()) return;
  if (playerOverlayWin && !playerOverlayWin.isDestroyed()) return;
  const b = playerWin.getContentBounds();
  playerOverlayWin = new BrowserWindow({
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
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
      backgroundThrottling: false,
    },
  });
  try { playerOverlayWin.setMenu(null); } catch { /* ignore */ }
  playerOverlayWin.once('ready-to-show', () => playerOverlayWin?.show());

  const sync = (): void => {
    try {
      if (!playerWin || playerWin.isDestroyed()) return;
      if (!playerOverlayWin || playerOverlayWin.isDestroyed()) return;
      playerOverlayWin.setBounds(playerWin.getContentBounds());
    } catch { /* ignore */ }
  };
  playerWin.on('move', sync);
  playerWin.on('resize', sync);
  playerWin.on('enter-full-screen', sync);
  playerWin.on('leave-full-screen', sync);

  navigateDetailWindow(playerOverlayWin, route);
}

function createWindow(): void {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  win = new BrowserWindow({
    // 1280×760：卡片封面改为按比例取高后，1200×670 的画布只能容下约 1.2 行，
    // 抬高到 760 后常态可见 2 行，滚动频率显著下降（无边框窗口 size == 内容尺寸）
    width: 1280,
    height: 760,
    minWidth: 800,
    minHeight: 500,
    // 【修复】打包后 process.env.PUBLIC 不存在，直接 path.join(undefined) 会抛错；
    // 改用 resolveAsset 在 dev / 打包两种形态下都能找到 public/favicon.ico
    icon: resolveAsset('favicon.ico') || undefined,
    backgroundColor: '#1f1f23',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
      // 注：「发现 → JavDB」的内嵌网页不再用 <webview>（其方法调用都走内建
      // GUEST_VIEW_MANAGER_CALL，导航中断时会在主进程打印 ERR_ABORTED），
      // 改由主进程持有 WebContentsView 叠到本窗口右侧内容区，故不需要 webviewTag。
    },
    // 无边框自定义窗口：Windows 用 titleBarOverlay 保留原生控制钮区域；Mac 使用 hiddenInset
    frame: false,
    titleBarStyle: isMac ? 'hiddenInset' : (isWin ? 'hidden' : 'default'),
    // 标题栏叠加层：默认暗色（与 app.store.themeDark=true 一致），亮色时由 renderer 通过
    // window:setTitleBarOverlay 动态切换，保证右上角 缩小/放大/关闭 钮底色跟随主题。
    titleBarOverlay: isWin ? {
      color: '#1f1f23',
      symbolColor: '#e5e5e5',
      height: 30
    } : undefined,
    // 去掉多余空白
    useContentSize: false,
    hasShadow: true,
    resizable: true,
    maximizable: true,
    minimizable: true,
    fullscreenable: true,
    transparent: false
  });

  // 【渲染层诊断桥】渲染进程的 console / 崩溃不会出现在 electron-log 里 ——
  // 此前「点分类后整页空白」这类问题只能靠用户口述，无法定位。
  // 现在把渲染层的 error 级 console、崩溃、无响应、加载失败全部落进日志文件。
  const wireRendererDiagnostics = (wc: Electron.WebContents, tag: string): void => {
    try {
      wc.on('console-message', (...args: any[]) => {
        try {
          // Electron 旧签名 (e, level, message, line, sourceId) / 新签名 (e, {level,message,...})
          const d = args[1] && typeof args[1] === 'object' ? args[1] : { level: args[1], message: args[2], lineNumber: args[3], sourceId: args[4] };
          const lv = Number(d.level ?? 0);
          const text = String(d.message ?? '');
          if (lv >= 3 || /error|exception|failed/i.test(text)) {
            logService.error(tag, `[console] ${text}  @${d.sourceId || ''}:${d.lineNumber ?? ''}`);
          }
        } catch { /* 忽略解析失败 */ }
      });
      wc.on('render-process-gone', (_e, details) => {
        logService.error(tag, `渲染进程崩溃: ${JSON.stringify(details)}`);
      });
      wc.on('unresponsive', () => logService.error(tag, '渲染进程无响应（疑似死循环/长阻塞）'));
      wc.on('responsive', () => logService.warn(tag, '渲染进程恢复响应'));
      wc.on('did-fail-load', (_e, code, desc, url) => {
        logService.error(tag, `页面加载失败 ${code} ${desc} ${url}`);
      });
      wc.on('preload-error', (_e, p, err) => {
        logService.error(tag, `preload 执行失败: ${p} ${err?.message || err}`);
      });
    } catch { /* 诊断失败不影响主流程 */ }
  };
  wireRendererDiagnostics(win.webContents, 'Renderer');

  // 窗口控制 IPC（必须在创建窗口后注册前准备）
  // —— 全部作用于"消息来源窗口"（senderWin）：详情窗口点击最小化/最大化/开始拖拽只影响自己，不影响主窗口
  // 【mpv 架构】控制层（透明 overlay 子窗口）发来的窗口操作要落到播放器主窗口：
  // overlay 只是浮在播放器画面上的 UI 层，被拖动/最小化/关闭的应该是 playerWin 本体。
  const windowForSender = (sender: Electron.WebContents): BrowserWindow | null => {
    const w = BrowserWindow.fromWebContents(sender);
    if (w && playerOverlayWin && !playerOverlayWin.isDestroyed() && w.id === playerOverlayWin.id) {
      return playerWin && !playerWin.isDestroyed() ? playerWin : null;
    }
    return w;
  };
  ipcHandle(ipcMain, 'window:minimize', (_e) => {
    const w = windowForSender(_e.sender) || getMainWindow();
    if (w && !w.isMinimized()) w.minimize();
    return true;
  });
  ipcHandle(ipcMain, 'window:toggleMaximize', (_e) => {
    const w = windowForSender(_e.sender) || getMainWindow();
    if (!w) return false;
    // 播放器处于手动全屏时先退出全屏，避免"全屏里再最大化"的错位
    if (playerWin && !playerWin.isDestroyed() && w.id === playerWin.id && playerFsSaved) {
      setPlayerFullscreen(false);
      return false;
    }
    if (w.isMaximized()) { w.unmaximize(); return false; }
    w.maximize(); return true;
  });
  ipcHandle(ipcMain, 'window:isMaximized', (_e) => {
    const w = windowForSender(_e.sender) || getMainWindow();
    return !!w && w.isMaximized();
  });
  ipcHandle(ipcMain, 'window:close', (_e) => {
    // 对"任意窗口"关闭：优先关掉 IPC 消息来源窗口（详情窗口等），否则关主窗口
    const senderWin = windowForSender(_e.sender);
    const target = (senderWin && !senderWin.isDestroyed()) ? senderWin : getMainWindow();
    if (target && !target.isDestroyed()) target.close();
    return true;
  });
  ipcHandle(ipcMain, 'window:toggleFullScreen', (_e) => {
    const w = windowForSender(_e.sender);
    if (!w || w.isDestroyed()) return false;
    // 播放器窗口走手动全屏（透明窗口原生 setFullScreen 不可靠，见 playerFsSaved 注释）；
    // 主窗口 / 详情窗口等非透明窗口仍用原生能力。
    if (playerWin && !playerWin.isDestroyed() && w.id === playerWin.id) {
      return setPlayerFullscreen(!playerFsSaved);
    }
    try { w.setFullScreen(!w.isFullScreen()); return true; } catch { return false; }
  });
  /* ====== 应用级：版本信息 / 自动更新 / 打开日志目录 ====== */
  ipcHandle(ipcMain, 'app:version', () => ({
    ok: true,
    data: {
      version: app.getVersion(),
      packaged: app.isPackaged,
      platform: process.platform,
      electron: process.versions.electron || '',
      chrome: process.versions.chrome || '',
      node: process.versions.node || '',
    },
  }));

  /** 检查更新：未打包（开发模式）时直接说明不支持，避免 electron-updater 报无意义的错 */
  ipcHandle(ipcMain, 'app:checkUpdate', async () => {
    if (!app.isPackaged) return { ok: false, error: '开发模式不支持更新检查（请使用打包后的安装包）' };
    try {
      const r = await autoUpdater.checkForUpdates();
      return { ok: true, data: { version: r?.updateInfo?.version || '' } };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  });

  ipcHandle(ipcMain, 'app:downloadUpdate', async () => {
    try {
      await autoUpdater.downloadUpdate();
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  });

  /** 安装并重启（isSilent=false 时用户会看到安装进度） */
  ipcHandle(ipcMain, 'app:installUpdate', () => {
    try {
      autoUpdater.quitAndInstall(false, true);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  });

  /**
   * 清理临时文件：压缩/截断失败或取消时残留的半成品。
   * 扫描范围 = 各库配置的扫描目录 + 系统临时目录下的 jvedio-compress。
   * 只删明确属于本程序的后缀，绝不碰影片与 .jvbackup 备份。
   */
  ipcHandle(ipcMain, 'app:clearTemp', async () => {
    // 只认本程序独有的标记。注意压缩/截断产物的命名是「带原扩展名」的，
    // 例如 xxx.jvtmp.mp4 / xxx.mp4.jvpart / xxx.jvtmp.mp4.ready.json，
    // 所以不能用 endsWith 判断，必须看整名是否含标记。
    const isJunk = (name: string): boolean => {
      const n = name.toLowerCase();
      if (n.endsWith('.jvbackup')) return false;   // 用户主动保留的备份，绝不删
      return n.includes('.jvtmp') || n.includes('.jvpart')
        || n.endsWith('.jvold') || n.endsWith('.ready.json');
    };
    let removed = 0;
    let failed = 0;
    const roots: string[] = [];

    // 1) 各库扫描目录
    try {
      // app_databases 在 datas 库（不是 config 库）
      const db = DBConnection.getDatasDB();
      const rows = db.prepare('SELECT ScanPath FROM app_databases').all() as { ScanPath: string }[];
      for (const r of rows || []) {
        let list: string[] = [];
        try {
          const v = JSON.parse(String(r?.ScanPath || '[]'));
          list = Array.isArray(v) ? v : [String(r?.ScanPath || '')];
        } catch { list = [String(r?.ScanPath || '')]; }
        for (const p of list) if (p && typeof p === 'string') roots.push(p);
      }
    } catch { /* 读不到库配置就只清系统临时目录 */ }

    // 2) 系统临时目录（跨盘回退出片的地方）
    roots.push(path.join(os.tmpdir(), 'jvedio-compress'));

    const walk = (dir: string, depth: number): void => {
      if (depth > 3) return;
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        try {
          if (e.isDirectory()) { walk(full, depth + 1); continue; }
          // 临时目录里的整目录都是本程序产物，直接删
          if (dir.includes('jvedio-compress')) {
            fs.unlinkSync(full); removed++; continue;
          }
          if (!isJunk(e.name)) continue;
          fs.unlinkSync(full);
          removed++;
        } catch { failed++; }
      }
    };

    for (const r of roots) {
      try { if (r && fs.existsSync(r)) walk(r, 0); } catch { /* ignore */ }
    }
    return { ok: true, data: { removed, failed } };
  });

  /** 打开日志目录（与 logService.getLogDir 一致） */
  ipcHandle(ipcMain, 'app:openLogDir', async () => {
    try {
      const dir = (logService as any).getLogDir?.() || '';
      if (!dir) return { ok: false, error: '未知日志目录' };
      const r = await shell.openPath(dir);
      return { ok: !r, error: r || undefined };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  });

  /* ====== 外接磁盘状态 ====== */
  /** 各盘在线状态 + 影片条数（供设置/状态展示） */
  ipcHandle(ipcMain, 'drive:status', async () => {
    try { return { ok: true, data: getDriveStatus() }; }
    catch (e: any) { return { ok: false, error: String(e?.message || e) }; }
  });
  /** 立即重算一次（用户插拔盘后想马上生效时用） */
  ipcHandle(ipcMain, 'drive:refresh', async () => {
    try { return { ok: true, data: refreshDriveState(false) }; }
    catch (e: any) { return { ok: false, error: String(e?.message || e) }; }
  });
  /** 运行时开关：开启/关闭「外接磁盘自动隐藏」（设置页保存后由渲染层调用） */
  ipcHandle(ipcMain, 'drive:setAutoHide', async (_e, val: boolean) => {
    try {
      configService.set('DriveConfig.AutoHide', !!val);
      // 立即重算：关闭则清空离线标记并下发「全部恢复」；开启则重新开始隐藏离线盘
      refreshDriveState(true);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: String(e?.message || e) }; }
  });

  /** 用系统浏览器打开外部链接（帮助文档等） */
  ipcHandle(ipcMain, 'app:openExternal', async (_e, url: string) => {
    const u = String(url || '');
    if (!/^https?:\/\//i.test(u)) return { ok: false, error: '非法链接' };
    try { await shell.openExternal(u); return { ok: true }; }
    catch (e: any) { return { ok: false, error: String(e?.message || e) }; }
  });

  ipcHandle(ipcMain, 'window:isFullScreen', (_e) => {
    const w = windowForSender(_e.sender);
    if (playerWin && !playerWin.isDestroyed() && w && w.id === playerWin.id) return !!playerFsSaved;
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
   * 打开视频详情独立 BrowserWindow
   * 约定 hash 路由：#/details/<videoId>
   * - 复用同一份渲染入口（index.html），App.vue 通过 router-view 识别 path: '/details/:id'
   * - 【需求】详情窗口全局只保留一个实例：已存在则复用并跳转到目标视频，不再每次新开窗口
   */
  ipcHandle(ipcMain, 'window:openDetails', (
    _e, videoId: any, opts?: { listQuery?: any; edit?: boolean },
  ) => {
    const vid = String(videoId || '');
    if (!vid) { return { ok: false, error: 'videoId 为空' }; }
    try {
      // 带上主窗口网格当前的排序 / 筛选条件：详情窗口的「上一部 / 下一部」据此复现同一序列，
      // 否则翻页会按入库顺序走，与网格里看到的顺序不一致。
      if (opts && opts.listQuery) setBrowseScope(opts.listQuery);
      const isWin = process.platform === 'win32';
      const isMac = process.platform === 'darwin';
      /**
       * edit=true 来自右键「修改信息」：希望打开就是可编辑状态，
       * 而不是先打开信息页、用户再点一次「编辑」（详见渲染层 DetailsView 的 autoEdit）。
       * 新开窗口走 URL 参数（首帧就带上），复用窗口走 IPC 载荷。
       */
      const targetRoute = `/details/${encodeURIComponent(vid)}${opts?.edit ? '?edit=1' : ''}`;

      // 复用单一详情窗口：已存在则通过 IPC 切换影片（不整页重载），避免“每次新开窗口/闪一下”的观感
      if (detailWin && !detailWin.isDestroyed()) {
        detailWin.webContents.send('details:navigate', opts?.edit ? { id: vid, edit: true } : vid);
        if (!detailWin.isVisible()) detailWin.show();
        detailWin.focus();
        return { ok: true, id: detailWin.id, reused: true };
      }

      // 默认尺寸：需 ≥ 详情视口 800px（低于该值会退化为上下布局），
      // 1120px 下左舞台约 720px、右信息栏 400px，两栏都不憋屈
      detailWin = new BrowserWindow({
        width: 1120,
        height: 760,
        minWidth: 760,
        minHeight: 520,
        // 独立窗口：不设 parent，主窗口缩小/最小化不影响详情窗口
        icon: resolveAsset('favicon.ico') || undefined,
        backgroundColor: '#1f1f23',
        show: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          nodeIntegration: false,
          contextIsolation: true,
          webSecurity: false,
        },
        frame: false,
        titleBarStyle: isMac ? 'hiddenInset' : (isWin ? 'hidden' : 'default'),
        titleBarOverlay: isWin ? {
          color: '#1f1f23',
          symbolColor: '#e5e5e5',
          height: 30,
        } : undefined,
        useContentSize: false,
        hasShadow: true,
        resizable: true,
        maximizable: true,
        minimizable: true,
        fullscreenable: true,
        transparent: false,
      });

      // 详情窗口也支持最大化/还原状态同步
      detailWin.on('maximize', () => detailWin?.webContents.send('window:stateChange', { maximized: true }));
      detailWin.on('unmaximize', () => detailWin?.webContents.send('window:stateChange', { maximized: false }));
      detailWin.on('enter-full-screen', () => detailWin?.webContents.send('window:stateChange', { fullscreen: true }));
      detailWin.on('leave-full-screen', () => detailWin?.webContents.send('window:stateChange', { fullscreen: false }));
      detailWin.once('ready-to-show', () => detailWin?.show());
      // 窗口关闭时清空引用，下次点击会重新创建（保证「全局只保留一个窗口」）；
      // 同时清掉翻页上下文 —— 下次打开详情时由主窗口重新同步，避免用陈旧的排序/筛选。
      detailWin.on('closed', () => { detailWin = null; clearBrowseScope(); });
      detailWin.webContents.setWindowOpenHandler(({ url: u }) => {
        if (u.startsWith('https:')) shell.openExternal(u);
        return { action: 'deny' };
      });

      navigateDetailWindow(detailWin, targetRoute);
      if (VITE_DEV_SERVER_URL) {
        // detailWin.webContents.openDevTools({ mode: 'detach' });
      }
      return { ok: true, id: detailWin.id };
    } catch (err: any) {
      log.error('[Main] window:openDetails failed', err);
      return { ok: false, error: String(err?.message || err) };
    }
  });
  /**
   * 主窗口每次加载列表后调用：同步当前网格的排序 / 筛选条件。
   * 详情窗口的「上一部 / 下一部 / 第 N 部」据此复现同一序列，
   * 于是主窗口改了排序（番号倒序 / 评分）或加了筛选（某演员、某类型），
   * 详情窗口的翻页会立刻跟着走，而不是各走一套。
   * 用 send 通道（无需返回值），条件没变时服务端直接跳过不重建序列。
   */
  ipcMain.on('window:setDetailScope', (_e, listQuery: any) => {
    setBrowseScope(listQuery);
  });

  /**
   * 打开内置播放器独立窗口（自研播放器）
   * 约定 hash 路由：#/player?path=<编码后的视频路径>&dataId=<库内ID>
   * 与详情窗口同样「全局单实例」：已在播放则复用窗口并切换片源，不重复开窗口。
   */
  ipcHandle(ipcMain, 'window:openPlayer', (_e, payload: { path: string; dataId?: number | string }) => {
    const filePath = String(payload?.path || '');
    if (!filePath) return { ok: false, error: 'path 为空' };
    try {
      const isWin = process.platform === 'win32';
      const isMac = process.platform === 'darwin';
      const route = `/player?path=${encodeURIComponent(filePath)}`
        + (payload?.dataId ? `&dataId=${encodeURIComponent(String(payload.dataId))}` : '');

      if (playerWin && !playerWin.isDestroyed()) {
        // 复用窗口：画面由常驻 mpv 继续渲染，切源交给控制层（画布窗口是
        // about:blank，没有页面监听此事件）
        try { playerOverlayWin?.webContents.send('player:open', payload); } catch { /* ignore */ }
        if (!playerWin.isVisible()) playerWin.show();
        playerWin.focus();
        return { ok: true, id: playerWin.id, reused: true };
      }

      playerWin = new BrowserWindow({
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
          preload: path.join(__dirname, 'preload.js'),
          nodeIntegration: false,
          contextIsolation: true,
          webSecurity: false,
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

      playerWin.once('ready-to-show', () => playerWin?.show());
      playerWin.on('closed', () => {
        // 先退 mpv（释放文件句柄），再关控制层，最后清引用
        void quitMpv();
        try { playerOverlayWin?.destroy(); } catch { /* ignore */ }
        playerOverlayWin = null;
        playerFsSaved = null;
        playerWin = null;
      });

      // 【mpv 架构】playerWin 只是"画布"：不加载应用页面。
      // 否则播放器页面会被实例化两份（画布窗口 + 控制层各一份），loadfile 被调用
      // 两遍，第二次会直接打断第一次正在打开的播放。
      playerWin.loadURL('about:blank');

      // 画布就绪后：把 mpv 画面嵌进窗口，再浮出透明控制层
      playerWin.webContents.once('did-finish-load', () => {
        void (async () => {
          try {
            if (!playerWin || playerWin.isDestroyed()) return;
            const hwnd = nativeWindowHandle(playerWin);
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

  /**
   * 【mpv 播放器拖动】按屏幕坐标增量移动窗口。
   * 为什么不用 startDragging()：控制层是 transparent + movable:false 的子窗口，
   * 原生区域拖拽/startDragging 在这种窗口上行为不确定（实测拖不动）。
   * 这里改为主进程按增量 setPosition —— 行为完全确定，父窗口移动后
   * createPlayerOverlay 里的 move 监听会把控制层同步过去。
   */
  ipcHandle(ipcMain, 'window:dragBy', (_e, p: { dx: number; dy: number }) => {
    const w = windowForSender(_e.sender) || getMainWindow();
    if (!w || w.isDestroyed()) return false;
    const inPlayerFs = !!playerWin && !playerWin.isDestroyed() && w.id === playerWin.id && !!playerFsSaved;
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
    const w = (windowForSender(_e.sender) || getMainWindow()) as any;
    if (!w) return;
    // 全屏（含手动全屏）状态下不拖
    const inPlayerFs = !!playerWin && !playerWin.isDestroyed() && w.id === playerWin.id && !!playerFsSaved;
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

  /**
   * 详情窗口点击演员 → 通知主窗口聚焦并按该演员筛选其作品
   * 详情窗口是独立渲染进程，无法直接操控主窗口的 pinia，
   * 因此由主进程解析 actorId 后通过 webContents.send 推给主窗口。
   */
  ipcMain.on('detail:showActor', (_e, name: string) => {
    const main = getMainWindow();
    if (!main || main.isDestroyed()) return;
    main.focus();
    let actorId: number | null = null;
    try {
      const row = DBConnection.getDatasDB()
        .prepare('SELECT ActorID FROM actor_info WHERE ActorName=? COLLATE NOCASE LIMIT 1')
        .get(name) as { ActorID: number } | undefined;
      actorId = row ? Number(row.ActorID) : null;
    } catch { /* ignore */ }
    main.webContents.send('nav:actor', { actorId, name });
  });

  /**
   * 详情窗口点击「导演 / 系列 / 工作室 / 发行商 / 类型 / 标签」→ 通知主窗口按该值筛选。
   * 与 detail:showActor 同源：详情窗口是独立渲染进程，只能由主进程转发给主窗口。
   */
  ipcMain.on('detail:filter', (_e, payload: { kind?: string; value?: string }) => {
    const kind = String(payload?.kind || '').trim();
    const value = String(payload?.value || '').trim();
    if (!kind || !value) return;
    const main = getMainWindow();
    if (!main || main.isDestroyed()) return;
    main.focus();
    main.webContents.send('nav:filter', { kind, value });
  });

  // 就绪后显示，避免白屏闪烁
  win.once('ready-to-show', () => {
    win?.show();
  });
  // 最大化/还原状态同步到渲染层
  win.on('maximize', () => win?.webContents.send('window:stateChange', { maximized: true }));
  win.on('unmaximize', () => win?.webContents.send('window:stateChange', { maximized: false }));
  win.on('enter-full-screen', () => win?.webContents.send('window:stateChange', { fullscreen: true }));
  win.on('leave-full-screen', () => win?.webContents.send('window:stateChange', { fullscreen: false }));

  // 【需求④】点击窗口关闭：默认收起到托盘，而非直接退出。
  // 仅当 isQuiting=true（从托盘菜单「退出」触发 app.quit）时才真正关闭。
  win.on('close', (e) => {
    if (!isQuiting) {
      e.preventDefault();
      win?.hide();
      return;
    }
  });

  if (VITE_DEV_SERVER_URL) {
    // win.webContents.openDevTools({ mode: 'detach' });
  }

  const indexHtml = path.join(process.env.DIST!, 'index.html');
  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(indexHtml);
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('closed', () => {
    win = null;
    // 主窗口没了 → JavDB 的 WebContentsView 一起销毁，避免残留隐藏的网页进程
    try { javDbViewService.destroy(); } catch { /* ignore */ }
    // 独立观看窗口也一并关闭（应用退出不留孤窗）
    try { onlineWatchService.destroy(); } catch { /* ignore */ }
  });
}

app.whenReady().then(async () => {
  // 1.1 Happy Eyeballs：多地址（IPv4/IPv6/QUIC）并行竞速建连
  // 【背景】netflav5.com 等站被 GFW 间歇性 SNI 重置（分钟级闪断，实测明文 SNI / 真实
  // ECH 握手 / QUIC 三条路都会被 RST）。默认串行逐地址建连，单栈被封就整请求失败；
  // 并行竞速让任何一条可达路径立即胜出。曾试过 secure DoH（强制走阿里/腾讯 DoH），
  // 实测反而更差：HTTPS RR 的 alpn=h3 让 Chromium 优先 QUIC，而本网络 QUIC 被干扰
  // （ERR_QUIC_PROTOCOL_ERROR/超时 1/3 成功率），故弃用，保持默认 DNS 解析。
  try {
    app.configureHostResolver({ enableHappyEyeballs: true });
    logService.info('Main', 'HappyEyeballs 已启用（多路径并行竞速建连）');
  } catch (e: any) {
    logService.warn('Main', `HappyEyeballs 配置失败：${e?.message || e}`);
  }

  try {
    // 1. 初始化数据库 schema（建表/索引/初始数据，确保首次启动有表）
    initializeAll(DBConnection.getDatasDB(), DBConnection.getConfigDB());
    logService.info('Main', `DB initialized at ${DBConnection.getAppDataDir()}`);
  } catch (e: any) {
    logService.error('Main', 'Schema init failed', e);
  }

  // 1.5 将应用代理配置应用到主进程 net 会话（浏览器栈）
  // 渲染进程 fetch 能通是因为 Chromium 默认读取系统代理，而主进程 net 默认直连会被 GFW 重置；
  // 这里显式对齐，使演员同步等主进程请求走与渲染进程相同的代理。
  try {
    await configureNetProxy(configService.read('ProxyConfig'));
  } catch (e: any) {
    logService.warn('Main', `Net proxy configure failed: ${e?.message || e}`);
  }

  // 2. 创建主窗口
  createWindow();

  // 2.1.6 【外接磁盘监视】盘符消失→自动隐藏其影片，插回→自动恢复
  try {
    startDriveWatcher((e) => {
      try {
        const w = getMainWindow();
        if (w && !w.isDestroyed()) {
          w.webContents.send('drive:changed', {
            root: e.root, online: e.online, count: e.count,
          });
        }
      } catch { /* ignore */ }
    }, 5000);
  } catch (e: any) {
    logService.warn('Main', `磁盘监视启动失败：${e?.message || e}`);
  }

  // 2.1.5 【自动更新】打包版启动 8s 后静默检查一次（只提示，不自动下载）
  setupAutoUpdater();
  if (app.isPackaged) {
    setTimeout(() => {
      void autoUpdater.checkForUpdates().catch((e: any) => {
        logService.warn('Updater', `启动检查更新失败：${e?.message || e}`);
      });
    }, 8000);
  }

  // 2.2 【内置播放器】挂上 jvedio:// 协议处理函数（支持 Range，供 <video> 拖动进度）
  try {
    handleMediaProtocol();
  } catch (e: any) {
    logService.error('Main', `Media protocol init failed: ${e?.message || e}`);
  }

  // 2.5 创建系统托盘（关闭收起、托盘内退出）；需在窗口就绪后再建，避免图标路径未解析
  try {
    createTray();
  } catch (e: any) {
    logService.warn('Main', `Tray init failed: ${e?.message || e}`);
  }

  // 3. 注册 IPC handlers（需在创建窗口之后注册，因为需要 getMainWindow 发事件）
  try {
    registerIpcHandlers(ipcMain, getMainWindow);
    logService.info('Main', 'IPC handlers registered');
  } catch (e: any) {
    logService.error('Main', 'IPC init failed', e);
  }

  // 3.2 【mpv 内核】播放器控制桥：属性/事件推送给控制层（overlay）窗口
  try {
    registerMpvIpc(
      ipcMain,
      () => (playerOverlayWin && !playerOverlayWin.isDestroyed() ? playerOverlayWin : null)
    );
    logService.info('Main', 'MPV IPC handlers registered');
  } catch (e: any) {
    logService.error('Main', 'MPV IPC init failed', e);
  }

  // 3.3 【进度实时回传】播放器每写一次续播进度（每 5s / 关闭窗口时）就推给主窗口，
  //     主页卡片即时更新进度条 —— 不用等关掉播放器再刷新页面。
  //     同时：首次「播放进度 >0」时 mpv-service 已写好 metadata 的 ViewCount/ViewDate，
  //     这里把同一份状态广播出去，主窗口就地改角标 + 失效侧栏统计。
  //     （写库在 mpv-service 里完成，不依赖主窗口是否在线；窗口不在只是丢一次广播，
  //       下次刷新列表仍能从 DB 读到正确状态。）
  onProgressSaved((p) => {
    try {
      const w = getMainWindow();
      if (w && !w.isDestroyed()) {
        w.webContents.send('player:progress', {
          Path: p.path,
          PositionSec: p.positionSec,
          DurationSec: p.durationSec,
          Finished: p.finished ? 1 : 0,
        });
        if (p.watched) w.webContents.send('video:watched', p.watched);
      }
    } catch { /* ignore */ }
  });

  // 3.5 任务持久化：注册变更钩子（任一任务变动自动防抖落盘），并恢复上次未完成的任务
  try {
    initTaskPersistence();
    restoreTaskState();
    logService.info('Main', 'Task persistence initialized');
  } catch (e: any) {
    logService.error('Main', 'Task persistence init failed', e);
  }

  // 3.6 启动自动扫描调度器（按配置定时扫描勾选了「自动扫描」的目录，全程后台不阻塞）
  try {
    autoScanScheduler.start(getMainWindow);
  } catch (e: any) {
    logService.error('Main', `Auto scan scheduler init failed: ${e?.message || e}`);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  // 停止外接磁盘监视轮询
  try { stopDriveWatcher(); } catch { /* ignore */ }
  // 标记正在退出：使主窗口 close 事件不再拦截（否则会从托盘再次弹回）
  isQuiting = true;
  try {
    tray?.destroy();
    tray = null;
  } catch {}
  try {
    // 退出前同步落盘任务状态，保证下次启动可继续未完成任务
    saveNow();
  } catch {}
  try {
    DBConnection.closeAll();
    logService.info('Main', 'DB connections closed');
  } catch {}
});

// 【需求④】应用常驻托盘：所有窗口关闭（主窗口只是隐藏而非销毁）时不自动退出，
// 真正退出只能由托盘菜单「退出」经 app.quit() 触发。
app.on('window-all-closed', () => {
  win = null;
});
