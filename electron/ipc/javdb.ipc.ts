// 「发现 → JavDB」内嵌网页（WebContentsView 版）IPC
// ---------------------------------------------------------------
// 视图由**主进程**持有（javDbViewService），渲染层只发指令：
//   attach / bounds / visible / detach / load / command / openExternal / state
// 页面事件由主进程通过 'javdb:viewEvent' 反向推给渲染层。
//
// 【为什么没有 GUEST_VIEW_MANAGER_CALL 了】
// 之前用 <webview> 时，渲染层的 wv.loadURL() 走 Electron 内建通道，
// 其 Promise 在被 stop()/新导航顶替时以 ERR_ABORTED(-3) reject，Electron 会在
// 主进程打印「Error occurred in handler for 'GUEST_VIEW_MANAGER_CALL'」。
// 现在 WebContentsView 归主进程所有，所有导航都由这里发起并接住中断。
import { shell } from 'electron';
import type { BrowserWindow, IpcMain, Rectangle } from 'electron';
import {
  javDbViewService,
  readJavDbConfig,
  normalizeUrl,
  toExternalUrl,
  DEFAULT_JAVDB_URL,
} from '../services/javdb-view.service';
import { logService } from '../services/log-service';
import { ipcHandle } from '../utils/ipc-utils'

/** 渲染层传来的矩形；非法值一律按空矩形处理 */
function toRect(raw: any): Rectangle {
  const n = (v: any): number => {
    const x = Number(v);
    return Number.isFinite(x) ? x : 0;
  };
  return {
    x: n(raw?.x),
    y: n(raw?.y),
    width: n(raw?.width),
    height: n(raw?.height),
  };
}

export function registerJavDbIpc(
  ipcMain: IpcMain,
  getMainWindow: () => BrowserWindow | null = () => null,
): void {
  /** 读取系统配置里的 JavDB 域名（Servers.pluginID='db'） */
  ipcHandle(ipcMain, 'javdb:config', async (): Promise<{ ok: boolean; data?: { url: string; cookies: string }; error?: string }> => {
    try {
      const cfg = readJavDbConfig();
      return { ok: true, data: { ...cfg, url: cfg.url || DEFAULT_JAVDB_URL } };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /**
   * 挂载视图到主窗口并同步位置；首次挂载会加载配置的站点首页。
   * 视图属于主窗口 —— 详情窗口/播放器窗口里没有 JavDB 标签页，用不到。
   */
  ipcHandle(ipcMain, 'javdb:attach', async (_e, params?: { bounds?: Rectangle; url?: string }) => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return { ok: false, error: '主窗口不可用' };
    try {
      await javDbViewService.attach(win, toRect(params?.bounds), normalizeUrl(params?.url));
      return { ok: true, ...javDbViewService.state() };
    } catch (e: any) {
      logService.warn('JavDbView', `挂载视图失败：${e?.message || e}`);
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /**
   * 跟随宿主元素位置（滚动/布局变化/窗口缩放时刷新）。
   * 高频调用 —— 用 send 而不是 invoke，不占 IPC 请求/响应的往返。
   */
  ipcMain.on('javdb:bounds', (_e, bounds?: Rectangle) => {
    try { javDbViewService.setBounds(toRect(bounds)); } catch { /* ignore */ }
  });

  /**
   * 显隐切换：渲染层检测到弹层（对话框/消息/抽屉）盖在网页区上时置 false，
   * 否则原生视图会盖住 DOM 浮层，用户看得见点不到。
   */
  ipcMain.on('javdb:visible', (_e, p?: { visible?: boolean }) => {
    try { javDbViewService.setVisible(!!p?.visible); } catch { /* ignore */ }
  });

  /** 切走标签页：摘下视图（实例保留，切回来不重载） */
  ipcMain.on('javdb:detach', () => {
    try { javDbViewService.detach(); } catch { /* ignore */ }
  });

  /**
   * 地址栏导航 / 回到首页。
   * 补协议 + 动作名校验都在 javDbViewService 里做（唯一实现，IPC 只转发）。
   */
  ipcHandle(ipcMain, 'javdb:load', async (_e, url?: string) => await javDbViewService.load(url));

  /** 工具栏：back / forward / reload / stop */
  ipcHandle(ipcMain, 'javdb:command', (_e, p?: { action?: string }) =>
    javDbViewService.command(String(p?.action || '')));

  /** 当前导航状态（切回来时同步地址栏与前进后退按钮） */
  ipcHandle(ipcMain, 'javdb:state', () => ({ ok: true, ...javDbViewService.state() }));

  /** 用系统默认浏览器打开（地址栏「外部打开」按钮） */
  ipcHandle(ipcMain, 'javdb:openExternal', async (_e, url?: string) => {
    // 外部打开比导航宽松：magnet:/mailto: 这类协议要原样交给系统
    const target = toExternalUrl(url) || readJavDbConfig().url || DEFAULT_JAVDB_URL;
    if (!target) return { ok: false, error: 'url 为空' };
    try {
      await shell.openExternal(target);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
}
