import { app, BrowserWindow, shell, ipcMain } from 'electron';
import path from 'path';
import url from 'url';
import { registerIpcHandlers } from './ipc';
import { DBConnection } from './db/connection';
import { initializeAll } from './db/schema';
import { logService } from './services/log-service';
import log from 'electron-log';

/* ====== 全局日志初始化：确保 electron-log 主进程控制台 + 文件都输出 ======
 * - 终端（stdout/stderr）默认只打 warn/error 及以上，显式开 info
 * - 避免 electron-log 4.x 在某些版本中吞 info 级别的现象
 * - 手动向 process.stdout 兜底一份，确保在任何终端（vite 启动/打包后）都可见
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
  // 兜底管道：捕获 log 事件，同步写 stdout
  (log as any).hooks?.push?.((message: any) => {
    try {
      const line = `[${new Date().toISOString().replace('T',' ').slice(0,19)}] [${message?.level?.toUpperCase?.() || 'LOG'}] ${message?.data?.map((x: any)=>typeof x==='object'?JSON.stringify(x):String(x)).join(' ') || ''}`;
      const stream = message?.level === 'error' ? process.stderr : process.stdout;
      stream.write(line + '\n');
    } catch {}
    return message;
  });
  // 兼容老版本：尝试通过 afterLog hook
  try {
    const L: any = log;
    if (!L._stdoutHooked) {
      L._stdoutHooked = true;
      const origInfo = L.info; const origWarn = L.warn; const origError = L.error;
      const toLine = (lvl: string, args: any[]) => `[${new Date().toISOString().slice(0,19)}] [${lvl.toUpperCase()}] ${args.map(x=>typeof x==='object'?JSON.stringify(x):String(x)).join(' ')}`;
      L.info = function(...a: any[]){ process.stdout.write(toLine('info',a)+'\n'); return origInfo.apply(L, a); };
      L.warn = function(...a: any[]){ process.stdout.write(toLine('warn',a)+'\n'); return origWarn.apply(L, a); };
      L.error= function(...a: any[]){ process.stderr.write(toLine('err', a)+'\n'); return origError.apply(L,a); };
    }
  } catch {}
} catch {}
// 打第一行标记，确认日志管道通
log.info('[Main] Logger initialized; process.versions.electron=', process.versions.electron, 'pid=', process.pid);
logService.info('Main', 'Logger initialized');

process.env.DIST_ELECTRON = path.join(__dirname, '..');
process.env.DIST = path.join(process.env.DIST_ELECTRON, '../dist');
process.env.PUBLIC = process.env.VITE_DEV_SERVER_URL
  ? path.join(process.env.DIST_ELECTRON, '../public')
  : process.env.DIST;

let win: BrowserWindow | null = null;
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;
const indexHtml = path.join(process.env.DIST!, 'index.html');

function getMainWindow(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null;
}

function createWindow(): void {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  win = new BrowserWindow({
    width: 1200,
    height: 700,
    minWidth: 800,
    minHeight: 500,
    icon: path.join(process.env.PUBLIC!, 'favicon.ico'),
    backgroundColor: '#FFFFFF',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false
    },
    // 无边框自定义窗口：Windows 用 titleBarOverlay 保留原生控制钮区域；Mac 使用 hiddenInset
    frame: false,
    titleBarStyle: isMac ? 'hiddenInset' : (isWin ? 'hidden' : 'default'),
    titleBarOverlay: isWin ? {
      color: '#FFFFFF',
      symbolColor: '#333333',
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

  // 窗口控制 IPC（必须在创建窗口后注册前准备）
  // —— 全部作用于"消息来源窗口"（senderWin）：详情窗口点击最小化/最大化/开始拖拽只影响自己，不影响主窗口
  ipcMain.handle('window:minimize', (_e) => {
    const w = BrowserWindow.fromWebContents(_e.sender) || getMainWindow();
    if (w && !w.isMinimized()) w.minimize();
    return true;
  });
  ipcMain.handle('window:toggleMaximize', (_e) => {
    const w = BrowserWindow.fromWebContents(_e.sender) || getMainWindow();
    if (!w) return false;
    if (w.isMaximized()) { w.unmaximize(); return false; }
    w.maximize(); return true;
  });
  ipcMain.handle('window:isMaximized', (_e) => {
    const w = BrowserWindow.fromWebContents(_e.sender) || getMainWindow();
    return !!w && w.isMaximized();
  });
  ipcMain.handle('window:close', (_e) => {
    // 对"任意窗口"关闭：优先关掉 IPC 消息来源窗口（详情窗口等），否则关主窗口
    const senderWin = BrowserWindow.fromWebContents(_e.sender);
    const target = (senderWin && !senderWin.isDestroyed()) ? senderWin : getMainWindow();
    if (target && !target.isDestroyed()) target.close();
    return true;
  });

  /**
   * 打开视频详情独立 BrowserWindow
   * 约定 hash 路由：#/details/<videoId>
   * - 复用同一份渲染入口（index.html），App.vue 通过 router-view 识别 path: '/details/:id'
   * - 新窗口大小：960x720，父窗口为 main，用户关了主窗口后详情自动销毁
   */
  ipcMain.handle('window:openDetails', (_e, videoId: any) => {
    const vid = String(videoId || '');
    if (!vid) { return { ok: false, error: 'videoId 为空' }; }
    try {
      const isWin = process.platform === 'win32';
      const isMac = process.platform === 'darwin';
      const detailWin = new BrowserWindow({
        width: 1000,
        height: 720,
        minWidth: 760,
        minHeight: 520,
        // 独立窗口：不设 parent，主窗口缩小/最小化不影响详情窗口
        icon: path.join(process.env.PUBLIC!, 'favicon.ico'),
        backgroundColor: '#FFFFFF',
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
          color: '#FFFFFF',
          symbolColor: '#333333',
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
      detailWin.on('maximize', () => detailWin.webContents.send('window:stateChange', { maximized: true }));
      detailWin.on('unmaximize', () => detailWin.webContents.send('window:stateChange', { maximized: false }));
      detailWin.on('enter-full-screen', () => detailWin.webContents.send('window:stateChange', { fullscreen: true }));
      detailWin.on('leave-full-screen', () => detailWin.webContents.send('window:stateChange', { fullscreen: false }));
      detailWin.once('ready-to-show', () => detailWin.show());
      detailWin.webContents.setWindowOpenHandler(({ url: u }) => {
        if (u.startsWith('https:')) shell.openExternal(u);
        return { action: 'deny' };
      });

      const targetRoute = `/details/${encodeURIComponent(vid)}`;
      if (VITE_DEV_SERVER_URL) {
        // 开发模式：直接在 hash 路由后拼接
        const u = url.parse(VITE_DEV_SERVER_URL);
        const hash = `#${targetRoute}`;
        const finalUrl = url.format({ ...u, hash });
        detailWin.loadURL(finalUrl);
        detailWin.webContents.openDevTools({ mode: 'detach' });
      } else {
        // 生产模式：loadFile + hash
        detailWin.loadFile(indexHtml, { hash: targetRoute });
      }
      return { ok: true, id: detailWin.id };
    } catch (err: any) {
      log.error('[Main] window:openDetails failed', err);
      return { ok: false, error: String(err?.message || err) };
    }
  });
  ipcMain.handle('window:startDrag', (_e) => {
    const w = (BrowserWindow.fromWebContents(_e.sender) || getMainWindow()) as any;
    if (w && !w.isMaximized() && !w.isFullScreen() && typeof w.startDragging === 'function') {
      w.startDragging();
    }
  });
  ipcMain.handle('window:resizeStartUp', (_e) => {
    const w = BrowserWindow.fromWebContents(_e.sender) || getMainWindow();
    if (w) {
      w.setMinimumSize(1000, 720);
      if (w.isMaximized()) w.unmaximize();
      w.setContentSize(1000, 720);
      w.center();
    }
    return true;
  });
  ipcMain.handle('window:resizeMain', (_e) => {
    const w = BrowserWindow.fromWebContents(_e.sender) || getMainWindow();
    if (w) {
      w.setMinimumSize(800, 500);
      if (w.isMaximized()) w.unmaximize();
      w.setContentSize(1200, 670);
      w.center();
    }
    return true;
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

  if (VITE_DEV_SERVER_URL) {
    win.webContents.openDevTools({ mode: 'detach' });
  }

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
  });
}

app.whenReady().then(() => {
  try {
    // 1. 初始化数据库 schema（建表/索引/初始数据，确保首次启动有表）
    initializeAll(DBConnection.getDatasDB(), DBConnection.getConfigDB());
    logService.info('Main', `DB initialized at ${DBConnection.getAppDataDir()}`);
  } catch (e: any) {
    logService.error('Main', 'Schema init failed', e);
  }

  // 2. 创建主窗口
  createWindow();

  // 3. 注册 IPC handlers（需在创建窗口之后注册，因为需要 getMainWindow 发事件）
  try {
    registerIpcHandlers(ipcMain, getMainWindow);
    logService.info('Main', 'IPC handlers registered');
  } catch (e: any) {
    logService.error('Main', 'IPC init failed', e);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  try {
    DBConnection.closeAll();
    logService.info('Main', 'DB connections closed');
  } catch {}
});

app.on('window-all-closed', () => {
  win = null;
  if (process.platform !== 'darwin') app.quit();
});
