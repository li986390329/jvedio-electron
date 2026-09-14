// 「发现 → JavDB」内嵌网页（webview 版）IPC
// 页面渲染由渲染进程的 <webview> 直接完成；主进程只负责会话准备与配置读取。
import { shell } from 'electron';
import type { BrowserWindow, IpcMain } from 'electron';
import { javDbSessionService, readJavDbConfig } from '../services/javdb-view.service';

export function registerJavDbIpc(
  ipcMain: IpcMain,
  _getMainWindow: () => BrowserWindow | null = () => null,
): void {
  /** 读取系统配置里的 JavDB 域名（Servers.pluginID='db'） */
  ipcMain.handle('javdb:config', async (): Promise<{ ok: boolean; data?: { url: string; cookies: string }; error?: string }> => {
    try {
      return { ok: true, data: readJavDbConfig() };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /** 幂等准备 persist:javdb 会话（代理 / UA / Cookie），webview 挂载前调用 */
  ipcMain.handle('javdb:ensureSession', async () => {
    try {
      await javDbSessionService.ensure();
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /** 用系统默认浏览器打开（地址栏「外部打开」按钮） */
  ipcMain.handle('javdb:openExternal', async (_e, url?: string) => {
    const target = String(url || readJavDbConfig().url || '').trim();
    if (!target) return { ok: false, error: 'url 为空' };
    try {
      await shell.openExternal(target);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
}
