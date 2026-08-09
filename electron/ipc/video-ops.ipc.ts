/* ============================================================
   video-ops.ipc.ts - 视频操作 IPC（播放/路径/网页/删除）
   暴露到 preload: api.videoOps.*
   ============================================================ */
import type { IpcMain } from 'electron';
import * as VideoService from '../services/video-service';
import { DBConnection } from '../db/connection';
import { MetadataRepo as _MetadataRepoCls } from '../db/repositories/metadata.repo';

export function registerVideoOpsIpc(ipcMain: IpcMain): void {
  ipcMain.handle('videoOps:play', async (_e, videoPath: string) => {
    try {
      // TODO: 读取 config:Settings.VideoPlayerPath
      const ok = await VideoService.playVideo(videoPath);
      return ok;
    } catch (e: any) {
      return false;
    }
  });

  ipcMain.handle('videoOps:openPath', async (_e, type: number, dataID: string | number) => {
    try {
      const id = typeof dataID === 'string' ? parseInt(dataID, 10) : dataID;
      if (isNaN(id)) return false;
      const db = DBConnection.getDatasDB();
      const row = db.prepare('SELECT Path, BigPicUrl, SmallPicUrl FROM metadata m LEFT JOIN metadata_video mv ON mv.DataID=m.DataID WHERE m.DataID=?').get(id) as any;
      if (!row) return false;
      // 简单模式：默认打开视频 Path
      let filePath = row.Path;
      if (type === 1 || type === 2) filePath = row.BigPicUrl || row.SmallPicUrl;
      return VideoService.openPathByType(type, filePath || '');
    } catch {
      return false;
    }
  });

  ipcMain.handle('videoOps:openWeb', async (_e, url: string) => VideoService.openExternalUrl(url));
  ipcMain.handle('videoOps:deleteInfo', async (_e, dataID: string | number) => {
    try {
      const id = typeof dataID === 'string' ? parseInt(dataID, 10) : dataID;
      if (isNaN(id)) return false;
      const repo = new _MetadataRepoCls(DBConnection.getDatasDB());
      repo.deleteByIds([id]);
      return true;
    } catch { return false; }
  });
  ipcMain.handle('videoOps:deleteFile', async (_e, filePath: string) => VideoService.deleteFile(filePath));
}
