import { app, BrowserWindow, shell, ipcMain } from 'electron';
import path from 'path';
import { registerIpcHandlers } from './ipc';
import { DBConnection } from './db/connection';
import { initializeAll } from './db/schema';
import { logService } from './services/log-service';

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
  ipcMain.handle('window:minimize', () => {
    const w = getMainWindow();
    if (w && !w.isMinimized()) w.minimize();
    return true;
  });
  ipcMain.handle('window:toggleMaximize', () => {
    const w = getMainWindow();
    if (!w) return false;
    if (w.isMaximized()) { w.unmaximize(); return false; }
    w.maximize(); return true;
  });
  ipcMain.handle('window:isMaximized', () => {
    const w = getMainWindow();
    return !!w && w.isMaximized();
  });
  ipcMain.handle('window:close', () => {
    const w = getMainWindow();
    if (w) w.close();
    return true;
  });
  ipcMain.handle('window:startDrag', (_e) => {
    const w = getMainWindow() as any;
    if (w && !w.isMaximized() && !w.isFullScreen() && typeof w.startDragging === 'function') {
      w.startDragging();
    }
  });
  ipcMain.handle('window:resizeStartUp', () => {
    const w = getMainWindow();
    if (w) {
      // 使用 setContentSize 而非 setSize，确保内容区尺寸与 UI 设计稿一致（避免窗口边框/标题栏占用差异）
      // 启动页：内容区 800x450（标题栏 30px + 内容 420px = 450）
      w.setMinimumSize(500, 360);
      if (w.isMaximized()) w.unmaximize();
      w.setContentSize(800, 450);
      w.center();
    }
    return true;
  });
  ipcMain.handle('window:resizeMain', () => {
    const w = getMainWindow();
    if (w) {
      // 主界面：内容区 1200x670（标题栏 30px + 内容 640px = 670）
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
