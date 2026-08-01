import type { IpcMain } from 'electron';
import { registerDatabaseIpc } from './database.ipc';
import { registerVideoIpc } from './video.ipc';
import { registerScanIpc } from './scan.ipc';
import { registerCrawlerIpc } from './crawler.ipc';
import { registerSettingsIpc } from './settings.ipc';
import { registerFfmpegIpc } from './ffmpeg.ipc';

export function registerIpcHandlers(ipcMain: IpcMain): void {
  registerDatabaseIpc(ipcMain);
  registerVideoIpc(ipcMain);
  registerScanIpc(ipcMain);
  registerCrawlerIpc(ipcMain);
  registerSettingsIpc(ipcMain);
  registerFfmpegIpc(ipcMain);
}
