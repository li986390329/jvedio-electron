import type { BrowserWindow, IpcMain } from 'electron';
import { registerDatabaseIpc } from './database.ipc';
import { registerVideoIpc } from './video.ipc';
import { registerScanIpc } from './scan.ipc';
import { registerCrawlerIpc } from './crawler.ipc';
import { registerSettingsIpc } from './settings.ipc';
import { registerFfmpegIpc } from './ffmpeg.ipc';
import { registerTaskIpc } from './task.ipc';

export function registerIpcHandlers(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null = () => null): void {
  registerDatabaseIpc(ipcMain);
  registerVideoIpc(ipcMain);
  registerScanIpc(ipcMain, getMainWindow);
  registerCrawlerIpc(ipcMain, getMainWindow);
  registerSettingsIpc(ipcMain);
  registerFfmpegIpc(ipcMain);
  registerTaskIpc(ipcMain, getMainWindow);
}
