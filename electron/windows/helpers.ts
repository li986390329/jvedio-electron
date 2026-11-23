/**
 * helpers —— 窗口体系的纯工具（P0-3 从 main.ts 原样迁出，不改任何行为）
 * ----------------------------------------------------------------------------
 * resolveAsset / navigateDetailWindow / nativeWindowHandle / wireRendererDiagnostics
 * 均为无状态工具，被 main-window / detail-window / player-window 共用。
 */
import path from 'path';
import fs from 'fs';
import type { BrowserWindow } from 'electron';
import { app } from 'electron';
import { logService } from '../services/log-service';

export const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;

/** 渲染应用页面的窗口共用的 webPreferences 基座（P1-2 收敛 main/detail/player/overlay 四份手写）。
 *  特例：在线观看窗口不加载本应用页面（纯站点容器 + 独立 partition），不走这里。 */
export function baseWebPreferences(): Electron.WebPreferences {
  return {
    preload: path.join(__dirname, 'preload.js'),
    nodeIntegration: false,
    contextIsolation: true,
    webSecurity: false,
  };
}

/** 在 dev（PUBLIC/DIST 由 vite-plugin-electron 注入）与打包后（public/ 的
 *  静态资源会被 vite 复制进 dist/）都能定位到 public 下的静态资源文件。 */
export function resolveAsset(...names: string[]): string {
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

/** 让指定窗口跳转到指定 hash 路由（开发=dev server + hash；生产=loadFile + hash） */
export function navigateDetailWindow(w: BrowserWindow, route: string): void {
  if (VITE_DEV_SERVER_URL) {
    const u = new URL(VITE_DEV_SERVER_URL);
    u.hash = route;
    w.loadURL(u.toString());
  } else {
    const indexHtml = path.join(process.env.DIST!, 'index.html');
    w.loadFile(indexHtml, { hash: route });
  }
}

/** 取窗口原生句柄（Windows HWND），供 mpv --wid 嵌入 */
export function nativeWindowHandle(w: BrowserWindow): number {
  const buf = w.getNativeWindowHandle();
  try {
    return Number(buf.readBigUInt64LE(0));
  } catch {
    return buf.readUInt32LE(0);
  }
}

/** 【渲染层诊断桥】渲染进程的 console / 崩溃不会出现在 electron-log 里 ——
 *  此前「点分类后整页空白」这类问题只能靠用户口述，无法定位。
 *  现在把渲染层的 error 级 console、崩溃、无响应、加载失败全部落进日志文件。 */
export function wireRendererDiagnostics(wc: Electron.WebContents, tag: string): void {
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
}
