import type { BrowserWindow, IpcMain } from 'electron';
import { registerDatabaseIpc } from './database.ipc';
import { registerVideoIpc } from './video.ipc';
import { registerVideoOpsIpc } from './video-ops.ipc';
import { registerScanIpc } from './scan.ipc';
import { registerCrawlerIpc } from './crawler.ipc';
import { registerScrapeIpc } from './scrape.ipc';
import { registerSettingsIpc } from './settings.ipc';
import { registerFfmpegIpc } from './ffmpeg.ipc';
import { registerTaskIpc } from './task.ipc';
import { registerNfoIpc } from './nfo.ipc';
import { registerRenameIpc } from './rename.ipc';
import { registerMagnetIpc } from './magnet.ipc';
import { registerDownloadIpc } from './download.ipc';
import { registerDialogIpc } from './dialog.ipc';
import { registerStatsIpc } from './stats.ipc';
import { registerActorIpc } from './actor.ipc';
import { registerR18Ipc } from './r18.ipc';

export function registerIpcHandlers(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null = () => null): void {
  registerDatabaseIpc(ipcMain);
  registerVideoIpc(ipcMain);
  registerVideoOpsIpc(ipcMain);
  registerScanIpc(ipcMain, getMainWindow);
  registerCrawlerIpc(ipcMain, getMainWindow);
  registerScrapeIpc(ipcMain, getMainWindow);
  registerSettingsIpc(ipcMain);
  registerFfmpegIpc(ipcMain);
  registerTaskIpc(ipcMain, getMainWindow);
  registerNfoIpc(ipcMain);
  registerRenameIpc(ipcMain);
  registerMagnetIpc(ipcMain);
  registerDownloadIpc(ipcMain, getMainWindow);
  registerDialogIpc(ipcMain, getMainWindow);
  registerStatsIpc(ipcMain);
  registerActorIpc(ipcMain, getMainWindow);
  registerR18Ipc(ipcMain);
}
