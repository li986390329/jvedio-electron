/**
 * detail-window —— 详情独立窗口（P0-3 从 main.ts createWindow() 迁出）
 * ----------------------------------------------------------------------------
 * 职责：window:openDetails（构造/复用 detailWin）、window:setDetailScope（翻页上下文）、
 * detail:showActor / detail:filter（详情窗口 → 主窗口的跨窗口转发）。
 * 顺带下沉：detail:showActor 里的裸 SQL（SELECT ActorID FROM actor_info）改走
 * ActorRepo.getByName —— 语义逐字相同（COLLATE NOCASE + LIMIT 1），此前它绕过了
 * repository（check:rawsql 的收敛对象）。
 */
import { BrowserWindow, ipcMain, shell } from 'electron';
import path from 'path';
import { ipcHandle } from '../utils/ipc-utils';
import { baseWebPreferences, navigateDetailWindow, resolveAsset, VITE_DEV_SERVER_URL } from './helpers';
import { getDetailWin, getMainWindow, setDetailWin } from './registry';
import { setBrowseScope, clearBrowseScope } from '../services/detail-browse.service';
import { DBConnection } from '../db/connection';
import { ActorRepo } from '../db/repositories';
import log from 'electron-log';

/**
 * 打开视频详情独立 BrowserWindow
 * 约定 hash 路由：#/details/<videoId>
 * - 复用同一份渲染入口（index.html），App.vue 通过 router-view 识别 path: '/details/:id'
 * - 【需求】详情窗口全局只保留一个实例：已存在则复用并跳转到目标视频，不再每次新开窗口
 */
export function registerDetailWindowIpc(ipcMain: Electron.IpcMain): void {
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
      let detailWin = getDetailWin();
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
          ...baseWebPreferences(),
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
      setDetailWin(detailWin);

      // 详情窗口也支持最大化/还原状态同步
      detailWin.on('maximize', () => getDetailWin()?.webContents.send('window:stateChange', { maximized: true }));
      detailWin.on('unmaximize', () => getDetailWin()?.webContents.send('window:stateChange', { maximized: false }));
      detailWin.on('enter-full-screen', () => getDetailWin()?.webContents.send('window:stateChange', { fullscreen: true }));
      detailWin.on('leave-full-screen', () => getDetailWin()?.webContents.send('window:stateChange', { fullscreen: false }));
      detailWin.once('ready-to-show', () => getDetailWin()?.show());
      // 窗口关闭时清空引用，下次点击会重新创建（保证「全局只保留一个窗口」）；
      // 同时清掉翻页上下文 —— 下次打开详情时由主窗口重新同步，避免用陈旧的排序/筛选。
      detailWin.on('closed', () => { setDetailWin(null); clearBrowseScope(); });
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
      // 与原内联 SQL 逐字同语义：ActorName=? COLLATE NOCASE LIMIT 1
      const row = new ActorRepo(DBConnection.getDatasDB()).getByName(name);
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
}
