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
import { registerFilenameFixIpc } from './filename-fix.ipc';
import { registerSubtitleIpc } from './subtitle.ipc';
import { registerMagnetIpc } from './magnet.ipc';
import { registerDownloadIpc } from './download.ipc';
import { registerDialogIpc } from './dialog.ipc';
import { registerStatsIpc } from './stats.ipc';
import { registerActorIpc } from './actor.ipc';
import { registerR18Ipc } from './r18.ipc';
import { registerDiscoveryIpc } from './discovery.ipc';
import { registerJavDbIpc } from './javdb.ipc';
import { registerOnlineViewIpc } from './online-view.ipc';
import { registerPlayerIpc } from './player.ipc';
import { registerResourceIpc } from './resource.ipc';
import { registerRecommendIpc } from './recommend.ipc';
import { registerDiskIpc } from './disk.ipc';
import { registerDiskArchiveIpc } from './disk-archive.ipc';
// P0-3 自 main.ts createWindow 迁出的窗口体系：通用控制 / 应用级 / 详情窗 / 播放窗
import { registerWindowControlIpc } from './window.ipc';
import { registerAppIpc } from './app.ipc';
import { registerDetailWindowIpc } from '../windows/detail-window';
import { registerPlayerWindowIpc } from '../windows/player-window';
import { registerTrailerWindowIpc } from '../windows/trailer-window';

export function registerIpcHandlers(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null = () => null): void {
  registerDatabaseIpc(ipcMain);
  registerVideoIpc(ipcMain, getMainWindow);
  registerVideoOpsIpc(ipcMain);
  registerScanIpc(ipcMain, getMainWindow);
  registerCrawlerIpc(ipcMain, getMainWindow);
  registerScrapeIpc(ipcMain, getMainWindow);
  registerSettingsIpc(ipcMain);
  registerFfmpegIpc(ipcMain);
  registerTaskIpc(ipcMain, getMainWindow);
  registerNfoIpc(ipcMain);
  registerRenameIpc(ipcMain);
  registerFilenameFixIpc(ipcMain);
  registerSubtitleIpc(ipcMain, getMainWindow);
  registerMagnetIpc(ipcMain);
  registerDownloadIpc(ipcMain, getMainWindow);
  registerDialogIpc(ipcMain, getMainWindow);
  registerStatsIpc(ipcMain);
  registerActorIpc(ipcMain, getMainWindow);
  registerR18Ipc(ipcMain);
  registerDiscoveryIpc(ipcMain, getMainWindow);
  registerJavDbIpc(ipcMain, getMainWindow);
  // 在线片源程序内观看（独立 BrowserWindow 闭环）
  registerOnlineViewIpc(ipcMain);
  // 内置播放器（媒体协议 / 播放进度 / 播放记录）
  registerPlayerIpc(ipcMain);
  // 关键资源目录（数据库 / 图片 / 缓存 / 日志）的查看与迁移
  registerResourceIpc(ipcMain, getMainWindow);
  // 猜你喜欢：本地推荐（零网络、窄接口）
  registerRecommendIpc(ipcMain);
  // 磁盘分析：影片占用/低分大文件统计；删除只删源文件并保留库内刮削信息
  registerDiskIpc(ipcMain);
  // 磁盘归档：影片集中搬运（视频/字幕/nfo/图片目录）+ 路径回写 + 进度迁移
  registerDiskArchiveIpc(ipcMain, getMainWindow);
  // 窗口体系（P0-3 自 main.ts createWindow 迁出，注册一次/进程）
  registerWindowControlIpc(ipcMain);
  registerAppIpc(ipcMain);
  registerDetailWindowIpc(ipcMain);
  registerPlayerWindowIpc(ipcMain);
  registerTrailerWindowIpc(ipcMain);
}
