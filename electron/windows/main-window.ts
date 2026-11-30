/**
 * main-window —— 主窗口构造（P0-3 从 main.ts createWindow() 迁出）
 * ----------------------------------------------------------------------------
 * 只负责「主窗口怎么造」：BrowserWindow 选项、渲染层诊断桥、
 * ready-to-show / 最大化 / 关闭（收起到托盘）事件绑定。
 * 原 createWindow 内联的约 25 个 IPC handler 已迁往：
 *   · ipc/window.ipc.ts   —— 通用窗口控制（最小化/最大化/拖拽/resize…）
 *   · ipc/app.ipc.ts      —— 应用级（版本/更新/clearTemp/日志目录/外接磁盘）
 *   · windows/detail-window.ts —— 详情窗口（openDetails/setDetailScope/detail:*）
 *   · windows/player-window.ts —— 播放器窗口（openPlayer/overlay/手动全屏）
 */
import { app, BrowserWindow, shell } from 'electron';
import path from 'path';
import { VITE_DEV_SERVER_URL, resolveAsset, wireRendererDiagnostics, baseWebPreferences } from './helpers';
import { getIsQuiting, setIsQuiting, setMainWindow } from './registry';
import { configService } from '../services/config-service';
import { javDbViewService } from '../services/javdb-view.service';
import { onlineWatchService } from './online-watch-window';

export function createWindow(): void {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  const win = new BrowserWindow({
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
      ...baseWebPreferences(),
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
  setMainWindow(win);

  wireRendererDiagnostics(win.webContents, 'Renderer');

  // 就绪后显示，避免白屏闪烁
  win.once('ready-to-show', () => {
    win.show();
  });
  // 最大化/还原状态同步到渲染层
  win.on('maximize', () => win?.webContents.send('window:stateChange', { maximized: true }));
  win.on('unmaximize', () => win?.webContents.send('window:stateChange', { maximized: false }));
  win.on('enter-full-screen', () => win?.webContents.send('window:stateChange', { fullscreen: true }));
  win.on('leave-full-screen', () => win?.webContents.send('window:stateChange', { fullscreen: false }));

  // 主窗口内 https 链接一律交给系统浏览器，不允许渲染层开出第二个窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('closed', () => {
    setMainWindow(null);
    // 主窗口没了 → JavDB 的 WebContentsView 一起销毁，避免残留隐藏的网页进程
    try { javDbViewService.destroy(); } catch { /* ignore */ }
    // 独立观看窗口也一并关闭（应用退出不留孤窗）
    try { onlineWatchService.destroy(); } catch { /* ignore */ }
  });

  // 【需求④】点击窗口关闭：默认收起到托盘，而非直接退出。
  // 仅当 isQuiting=true（从托盘菜单「退出」触发 app.quit）时才真正关闭。
  // 「关闭窗口时收起到托盘」可关（CloseToTaskBar 配置，托盘菜单 checkbox / 设置页开关）：
  // 关掉后点 X = 真正退出应用 —— 走 app.quit() 而不是放行 close，因为
  // window-all-closed 只清引用不退出，放行会留下「无窗空壳」常驻进程。
  win.on('close', (e) => {
    if (!getIsQuiting()) {
      let closeToTray = true;
      try {
        closeToTray = configService.read('WindowConfig.Settings')?.CloseToTaskBar !== false;
      } catch { /* 读取失败按现状收起 */ }
      if (closeToTray) {
        e.preventDefault();
        win?.hide();
        return;
      }
      setIsQuiting(true);
      app.quit();
    }
  });

  // 加载渲染器（dev = vite dev server；prod = dist/index.html）
  if (VITE_DEV_SERVER_URL) {
    // win.webContents.openDevTools({ mode: 'detach' });
    win.loadURL(VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(process.env.DIST!, 'index.html'));
  }
}
