import { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage } from 'electron';
import { autoUpdater } from 'electron-updater';
import path from 'path';

// GPU 兼容开关：JVEDIO_NO_GPU=1 时禁用硬件加速（排查 WebContentsView 黑屏等合成问题）
if (process.env.JVEDIO_NO_GPU === '1') {
  app.disableHardwareAcceleration();
  // 软件渲染下视频只能走 CPU 软解 + CPU 合成，必然卡顿 / 重影。
  // 打这条日志是为了出现播放问题时能一眼确认 GPU 到底有没有被关掉。
  log.warn('[Main] JVEDIO_NO_GPU=1 → 已禁用硬件加速，视频将走 CPU 软解（会卡顿/重影）');
}
import { createWindow } from './windows/main-window';
import {
  getMainWindow, getPlayerOverlayWin, getTray,
  setIsQuiting, setMainWindow, setTray, showMainWindow,
} from './windows/registry';
import { resolveAsset } from './windows/helpers';
import { registerIpcHandlers } from './ipc';
// 「发现 → JavDB」内嵌网页：主进程持有的 WebContentsView
import { DBConnection } from './db/connection';
import { initializeAll } from './db/schema';
import { configureNetProxy } from './utils/http-client';
import { configService } from './services/config-service';
import { logService } from './services/log-service';
import { siteGateway } from './services/site-gateway.service';
import { siteAccelConfig } from './services/site-accel-config.service';
import { initTaskPersistence, restoreTaskState, saveNow } from './services/task/task-persistence';
import { autoScanScheduler } from './services/auto-scan-scheduler';
// 内置播放器：自定义协议（需在 app ready 之前注册 scheme）
import { registerMediaScheme, handleMediaProtocol } from './services/player-service';
// 【播放内核】mpv 子进程：画面 --wid 嵌入播放器窗口，控制走 JSON IPC
import { onProgressSaved } from './services/mpv-service';
import { startDriveWatcher, stopDriveWatcher } from './services/drive-watcher';
import { registerMpvIpc } from './ipc/mpv.ipc';
import log from 'electron-log';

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

/* ====== 单例锁：同一时刻只允许运行一个实例 ======
 * 为什么必须：双实例会同时打开同一批 SQLite（datas + config 双库），WAL/busy_timeout
 * 只能缓解写冲突；此外还有两份托盘、两套自动扫描调度器、两个 mpv 子进程、两次更新
 * 检查这类进程级资源竞争。拿不到锁的实例直接退出（Electron 官方推荐模式），
 * 其余启动流程用 gotSingleInstanceLock 门控（见下方 whenReady）。
 */
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  log.info('[Main] 检测到已有实例在运行，退出当前进程');
  app.quit();
} else {
  // 用户再次启动第二个实例 → 聚焦已有主窗口（最小化则先还原），而不是毫无反应
  app.on('second-instance', () => {
    try {
      const w = getMainWindow();
      if (w && !w.isDestroyed()) {
        if (w.isMinimized()) w.restore();
        w.show();
        w.focus();
      }
    } catch { /* ignore */ }
  });
}

// 【站点加速 · HTTP 缓存】用 Chromium 官方开关设置磁盘缓存上限（必须在 app ready 之前）。
// 注意：Electron 没有 session.setCacheSize() API（43.x 的 d.ts 只有 getCacheSize/clearCache），
// 之前那行是无效调用。disk-cache-size 是 Chromium 原生开关，对本应用所有 net/fetch 请求生效，
// 让重复访问的静态资源走本地磁盘 + 条件请求（304），减少跨境重复下载。
try {
  app.commandLine.appendSwitch('disk-cache-size', String(128 * 1024 * 1024)); // 128MB
} catch (e: any) {
  logService.warn('Main', `disk-cache-size switch failed: ${e?.message || e}`);
}

// 【站点加速 · 方案C IP 兜底】把用户配置的「域名→IP」映射转成 Chromium host-resolver-rules。
// 必须在 app ready 前设置（命令行开关只在进程启动时读取）。规则形如 "MAP host 1.2.3.4"，
// 作用在 DNS 解析层：URL 仍是原域名，因此 Host 头 / TLS SNI / 证书校验全部保持域名语义 ——
// 这正是比「把 URL 改成 IP」正确的地方（后者会丢 SNI、证书不匹配）。
// 默认 ipMapEnabled=false 或映射为空 → 不设置任何规则（零影响）。
try {
  const rules = siteAccelConfig.buildResolverRules();
  if (rules) {
    app.commandLine.appendSwitch('host-resolver-rules', rules);
    logService.info('Main', `站点 IP 映射已启用（重启生效）：${rules}`);
  }
} catch (e: any) {
  logService.warn('Main', `host-resolver-rules switch failed: ${e?.message || e}`);
}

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
    const tray = new Tray(icon);
    setTray(tray);
    tray.setToolTip('Jvedio');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示 Jvedio', click: () => showMainWindow() },
      { type: 'separator' },
        {
        label: '退出',
        click: () => {
          setIsQuiting(true);
          app.quit();
        },
      },
    ]));
    // Windows：左键单击/双击均恢复主窗口
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
    logService.info('Main', 'Tray created');
  } catch (e: any) {
    logService.warn(`Main`, `Tray create failed: ${e?.message || e}`);
  }
}

// 【单例锁】只有拿到锁的实例才走完整启动流程；未拿锁的实例上面已调用 app.quit()，
// 这里若不门控，whenReady 会在退出完成前抢先触发并创建第二套窗口/托盘。
if (gotSingleInstanceLock) {
app.whenReady().then(async () => {
  try {
    // 1. 初始化数据库 schema（建表/索引/初始数据，确保首次启动有表）
    initializeAll(DBConnection.getDatasDB(), DBConnection.getConfigDB());
    logService.info('Main', `DB initialized at ${DBConnection.getAppDataDir()}`);
  } catch (e: any) {
    logService.error('Main', 'Schema init failed', e);
  }

  // 1.1 Host Resolver：Happy Eyeballs + 可选 DoH，必须合并为「一次」调用。
  // 【背景】netflav5.com 等站被 GFW 间歇性 SNI 重置（分钟级闪断，实测明文 SNI / 真实
  // ECH 握手 / QUIC 三条路都会被 RST）。Happy Eyeballs 让任何一条可达路径立即胜出。
  // 曾试过 secure DoH（强制走阿里/腾讯 DoH），实测反而更差：HTTPS RR 的 alpn=h3 让
  // Chromium 优先 QUIC，而本网络 QUIC 被干扰（ERR_QUIC_PROTOCOL_ERROR/超时 1/3 成功率）。
  // 因此 DoH 默认 off；用户若自行配置端点，用 automatic（DoH 优先、失败回退系统 DNS），
  // 绝不用 secure 强推。⚠ configureHostResolver 每次调用会整体覆盖，故把两者合并。
  // 放在 DB 初始化之后：方案B 的配置从 SQLite 读，需 schema 就绪。
  try {
    const accel = siteAccelConfig.read();
    const resolverOpts: Electron.ConfigureHostResolverOptions = { enableHappyEyeballs: true };
    if (accel.dohMode !== 'off' && accel.dohServers.length) {
      resolverOpts.secureDnsMode = accel.dohMode;
      resolverOpts.secureDnsServers = accel.dohServers;
      logService.info('Main', `DoH 已启用：mode=${accel.dohMode} servers=${accel.dohServers.length}`);
    }
    app.configureHostResolver(resolverOpts);
    logService.info('Main', 'HostResolver 已配置（Happy Eyeballs 开启' + (accel.dohMode !== 'off' ? ` + DoH ${accel.dohMode}` : '') + '）');
  } catch (e: any) {
    logService.warn('Main', `HostResolver 配置失败：${e?.message || e}`);
  }

  // 1.5 将应用代理配置应用到主进程 net 会话（浏览器栈）
  // 渲染进程 fetch 能通是因为 Chromium 默认读取系统代理，而主进程 net 默认直连会被 GFW 重置；
  // 这里显式对齐，使演员同步等主进程请求走与渲染进程相同的代理。
  try {
    await configureNetProxy(configService.read('ProxyConfig'));
  } catch (e: any) {
    logService.warn('Main', `Net proxy configure failed: ${e?.message || e}`);
  }

  // 1.6 【站点加速】启动后台预热常用域名（HTTP 缓存已由 app ready 前的 disk-cache-size 开关设置）。
  // 必须在代理配置之后（预热请求要复用同一会话的代理规则），fire-and-forget：
  // 预热把握手成本从点击时挪到启动时，不改变任何业务请求语义，失败只记日志、绝不阻塞窗口创建。
  try { siteGateway.warmup(); } catch (e: any) { logService.warn('Main', `Site warmup failed: ${e?.message || e}`); }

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
      () => { const o = getPlayerOverlayWin(); return o && !o.isDestroyed() ? o : null; }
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
} // end if (gotSingleInstanceLock)

app.on('before-quit', () => {
  // 停止外接磁盘监视轮询
  try { stopDriveWatcher(); } catch { /* ignore */ }
  // 标记正在退出：使主窗口 close 事件不再拦截（否则会从托盘再次弹回）
  setIsQuiting(true);
  try {
    getTray()?.destroy();
    setTray(null);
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
  setMainWindow(null);
});
