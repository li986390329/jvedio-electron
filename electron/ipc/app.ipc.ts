/**
 * app.ipc —— 应用级 IPC（P0-3 从 main.ts createWindow() 迁出）
 * ----------------------------------------------------------------------------
 * app:version / checkUpdate / downloadUpdate / installUpdate / clearTemp /
 * openLogDir / openExternal + drive:status / refresh / setAutoHide。
 * 更新三步链路的注册顺序与原实现一致（checkUpdate → downloadUpdate → installUpdate
 * 各自独立 handler，autoUpdater 实例由 main.ts 的 setupAutoUpdater 统一配置）。
 * 顺带下沉：clearTemp 里的裸 SQL（SELECT ScanPath FROM app_databases）改走
 * AppDatabasesRepo.list() —— list() 无 dataType 过滤时语义与原 SQL 逐字相同。
 */
import { app, ipcMain, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { ipcHandle } from '../utils/ipc-utils';
import { getDriveStatus, refreshDriveState } from '../services/drive-watcher';
import { configService } from '../services/config-service';
import { logService } from '../services/log-service';
import { DBConnection } from '../db/connection';
import { AppDatabasesRepo } from '../db/repositories';

export function registerAppIpc(ipcMain: Electron.IpcMain): void {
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

    // 1) 各库扫描目录（原内联 SQL 改走 repo，语义不变：全部库行的 ScanPath）
    try {
      const rows = new AppDatabasesRepo(DBConnection.getDatasDB()).list();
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

  /** 用系统浏览器打开外部链接（帮助文档等） */
  ipcHandle(ipcMain, 'app:openExternal', async (_e, url: string) => {
    const u = String(url || '');
    if (!/^https?:\/\//i.test(u)) return { ok: false, error: '非法链接' };
    try { await shell.openExternal(u); return { ok: true }; }
    catch (e: any) { return { ok: false, error: String(e?.message || e) }; }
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
}
