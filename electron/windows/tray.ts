// tray.ts —— 托盘模块（自 main.ts createTray 迁出并扩展）
// ----------------------------------------------------------------------------
// 职责：托盘菜单（显示/任务面板/播放控制/检查更新/收起开关/退出保护）、
//       图标徽章（任务运行中换 busy 变体）、动态 tooltip、系统气泡通知
//       （任务全部完成 / 外接盘插拔）。纯文案与状态判定在 tray-state.ts（可单测）。
// 事件驱动，零轮询：任务变更走 addTaskChangeListener（BaseManager 与
// Scan/Archive 的 triggerTaskPersist 同一路径），播放上下文走 Mpv.onContextChange。
import { app, Tray, Menu, dialog, Notification, nativeImage } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import { autoUpdater } from 'electron-updater';
import { getMainWindow, getPlayerWin, getTray, setIsQuiting, setTray, showMainWindow } from './registry';
import { resolveAsset } from './helpers';
import { configService } from '../services/config-service';
import { logService } from '../services/log-service';
import * as Mpv from '../services/mpv-service';
import { addTaskChangeListener } from '../services/task/base-manager';
import { collectTaskStats, listAllTaskSnapshots } from '../services/task/task-stats';
import {
  buildAllFinishedNotice, buildDriveNotice, buildExitConfirm, buildTaskPanelLabel,
  buildTrayTooltip, isTrayBusy, playbackTitle,
} from './tray-state';

/** 任务变更 → 重建菜单的防抖间隔（scan/archive 在 IO 循环里逐条 trigger） */
const REBUILD_DEBOUNCE_MS = 150;

let normalImage: Electron.NativeImage | null = null;
let busyImage: Electron.NativeImage | null = null;
/** 上次徽章态：null = 尚未设置过（避免多余的 setImage 重绘） */
let lastBusy: boolean | null = null;
let rebuildTimer: NodeJS.Timeout | null = null;
/** 上一轮「运行中」的任务 id 集：用于识别「全部跑完」并给出完成/失败计数 */
let prevRunningIds: Set<string> = new Set();

/* ============ 配置读取 ============ */

/** 关闭按钮是否收起到托盘（复用既有 CloseToTaskBar 配置；读取失败按现状 true） */
function closeToTrayPref(): boolean {
  try {
    return configService.read('WindowConfig.Settings')?.CloseToTaskBar !== false;
  } catch { return true; }
}
function setCloseToTrayPref(v: boolean): void {
  try { configService.set('WindowConfig.Settings.CloseToTaskBar', v); } catch { /* ignore */ }
}
/** 托盘气泡通知开关（默认开） */
function notificationsEnabled(): boolean {
  try {
    return configService.read('WindowConfig.Settings')?.TrayNotifications !== false;
  } catch { return true; }
}

/* ============ 渲染层动作推送 ============ */

/** 托盘点击 → 渲染层动作（如打开任务面板 Tab）。窗口隐藏时先恢复。 */
function sendTrayAction(action: 'open-task-panel'): void {
  try {
    const w = getMainWindow();
    if (w && !w.isDestroyed()) w.webContents.send('tray:action', { action });
  } catch { /* ignore */ }
}

/* ============ 系统通知 ============ */

function showNotification(n: { title: string; body: string }): void {
  try {
    if (!Notification.isSupported()) return;
    if (!notificationsEnabled()) return;
    const item = new Notification({
      title: n.title,
      body: n.body,
      icon: resolveAsset('favicon.ico') || undefined,
    });
    // 点通知 = 把主窗口带回来（用户多半想看刚完成的任务）
    item.on('click', () => showMainWindow());
    item.show();
  } catch (e: any) {
    logService.warn('Tray', `系统通知失败：${e?.message || e}`);
  }
}

/** 外接盘插拔通知入口（main.ts 的 drive-watcher 回调调用）。
 *  主窗口可见时渲染层已弹 ElMessage，这里补位只在窗口隐藏时提醒，避免双弹。 */
export function notifyDriveChanged(e: { root: string; online: boolean; count: number }): void {
  try {
    const w = getMainWindow();
    if (w && !w.isDestroyed() && w.isVisible()) return;
    showNotification(buildDriveNotice(e.online, e.root, e.count));
  } catch { /* ignore */ }
}

/* ============ 菜单 / 徽章 / tooltip ============ */

/** 托盘「停止播放」：关播放器窗口（closed → quitMpv 兜底走 Mpv.stop） */
function stopPlayback(): void {
  const w = getPlayerWin();
  if (w && !w.isDestroyed()) { w.close(); return; }
  void Mpv.stop().catch(() => { /* ignore */ });
}

/** 托盘「退出」：有运行中任务先确认（进度已落盘，下次启动自动续跑） */
async function quitWithGuard(): Promise<void> {
  try {
    const stats = collectTaskStats();
    if (stats.running > 0) {
      const c = buildExitConfirm(stats.running);
      const { response } = await dialog.showMessageBox({
        type: 'question',
        title: c.title,
        message: c.message,
        detail: c.detail,
        buttons: ['取消', '退出'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1) return;
    }
  } catch { /* 统计失败不拦退出 */ }
  setIsQuiting(true);
  app.quit();
}

/** 依据任务/播放状态重建菜单 + 徽章 + tooltip（状态变化时全量重设，开销小） */
function rebuildMenu(): void {
  const tray = getTray();
  if (!tray) return;
  try {
    const stats = collectTaskStats();
    const ctx = Mpv.currentContext();
    const playing = ctx && Mpv.isRunning() ? { title: playbackTitle(ctx.path) } : null;

    const playbackItems: MenuItemConstructorOptions[] = playing
      ? [
          { label: `正在播放：${playing.title}`, enabled: false },
          { label: '暂停 / 继续', click: () => { void Mpv.togglePause().catch(() => { /* ignore */ }); } },
          { label: '停止播放', click: stopPlayback },
          { type: 'separator' },
        ]
      : [];

    const template: MenuItemConstructorOptions[] = [
      { label: '显示 Jvedio', click: () => showMainWindow() },
      {
        label: buildTaskPanelLabel(stats.running),
        click: () => { showMainWindow(); sendTrayAction('open-task-panel'); },
      },
      { type: 'separator' },
      ...playbackItems,
      {
        label: '检查更新',
        click: () => {
          void autoUpdater.checkForUpdates().catch((e: any) => {
            logService.warn('Tray', `手动检查更新失败：${e?.message || e}`);
          });
        },
      },
      {
        label: '关闭窗口时收起到托盘',
        type: 'checkbox',
        checked: closeToTrayPref(),
        click: (item) => setCloseToTrayPref(item.checked),
      },
      { type: 'separator' },
      { label: '退出', click: () => { void quitWithGuard(); } },
    ];
    tray.setContextMenu(Menu.buildFromTemplate(template));

    // 徽章：运行中 > 0 换 busy 变体（素材缺失时降级为仅 tooltip 提示）
    if (normalImage) {
      const wantBusy = isTrayBusy(stats.running) && !!busyImage;
      if (wantBusy !== lastBusy) {
        tray.setImage(wantBusy ? busyImage! : normalImage);
        lastBusy = wantBusy;
      }
    }
    tray.setToolTip(buildTrayTooltip(stats, playing));
  } catch (e: any) {
    logService.warn('Tray', `重建托盘菜单失败：${e?.message || e}`);
  }
}

/** 任务变更回调：识别「全部跑完」→ 通知；然后防抖重建菜单 */
function handleTasksChanged(): void {
  try {
    const all = listAllTaskSnapshots();
    const curRunning = new Set<string>();
    let finishedOk = 0;
    let finishedFail = 0;
    for (const t of all) {
      const id = String(t?.id || '');
      if (!id) continue;
      const status = Number(t?.status);
      if (status === 1) {
        curRunning.add(id);
      } else if (prevRunningIds.has(id)) {
        // 上一轮还在跑、这轮已出结果的任务
        if (status === 2) finishedOk++;
        else if (status === 3) finishedFail++;
      }
    }
    const allJustFinished = prevRunningIds.size > 0 && curRunning.size === 0;
    prevRunningIds = curRunning;
    rebuildMenu();
    if (allJustFinished && finishedOk + finishedFail > 0) {
      showNotification(buildAllFinishedNotice(finishedOk, finishedFail));
    }
  } catch (e: any) {
    logService.warn('Tray', `任务状态刷新失败：${e?.message || e}`);
    rebuildMenu();
  }
}

function scheduleTasksChanged(): void {
  if (rebuildTimer) return;
  rebuildTimer = setTimeout(() => {
    rebuildTimer = null;
    handleTasksChanged();
  }, REBUILD_DEBOUNCE_MS);
}

/* ============ 生命周期 ============ */

/** 创建托盘并挂监听（需在窗口就绪后调用，图标路径才已解析） */
export function initTray(): void {
  try {
    const iconPath = resolveAsset('tray-icon.png');
    if (!iconPath) {
      logService.warn('Main', 'Tray icon not found, skip tray');
      return;
    }
    const icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) {
      logService.warn('Main', 'Tray icon empty, skip tray');
      return;
    }
    normalImage = icon;
    // busy 变体（右下角橙点）可选：素材缺失时只靠 tooltip 提示，不建托盘失败
    const busyPath = resolveAsset('tray-icon-busy.png');
    if (busyPath) {
      const bi = nativeImage.createFromPath(busyPath);
      if (!bi.isEmpty()) busyImage = bi;
    }

    const tray = new Tray(icon);
    setTray(tray);
    tray.setToolTip('Jvedio');
    // Windows：左键单击/双击均恢复主窗口
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());

    // 任务变更（含 Scan/Archive 的 triggerTaskPersist 路径）→ 防抖重建
    addTaskChangeListener(scheduleTasksChanged);
    // 换片 / 停止 / 退出播放 → 立即重建（菜单要显示正在播放的片名）
    Mpv.onContextChange(() => rebuildMenu());
    rebuildMenu();
    logService.info('Main', 'Tray created');
  } catch (e: any) {
    logService.warn('Main', `Tray create failed: ${e?.message || e}`);
  }
}

/** 退出前销毁（main.ts before-quit 调用；顺带清掉未触发的防抖定时器） */
export function destroyTray(): void {
  if (rebuildTimer) {
    clearTimeout(rebuildTimer);
    rebuildTimer = null;
  }
  try {
    getTray()?.destroy();
    setTray(null);
  } catch { /* ignore */ }
}
