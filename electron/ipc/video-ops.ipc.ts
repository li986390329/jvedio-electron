/* ============================================================
   video-ops.ipc.ts - 视频操作 IPC（播放/路径/网页/删除/复制）
   暴露到 preload: api.videoOps.*
   ============================================================ */
import type { IpcMain } from 'electron';
import * as fs from 'fs';
import { clipboard } from 'electron';
import * as VideoService from '../services/video-service';
import { DBConnection } from '../db/connection';
import { MetadataRepo as _MetadataRepoCls } from '../db/repositories/metadata.repo';
import { resolveImagePath, findImageWithExt } from '../utils/path-resolver';
import { ImageType, PathType } from '../types/enums';
import { ConfigService } from '../services/config-service';
import { AppDatabasesRepo } from '../db/repositories/app-databases.repo';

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

  /**
   * 复制文件到剪贴板（右键「复制文件(C)」）
   * 文件存在 → 可粘贴进资源管理器/文件夹；同时写入路径文本以备粘贴到文本控件。
   * 文件不存在 → 退化为仅复制路径文本。
   */
  ipcMain.handle('videoOps:copyFile', async (_e, videoPath: string) => {
    try {
      if (!videoPath) return false;
      if (fs.existsSync(videoPath)) {
        // files 字段在类型定义中未声明，但运行时 Electron 支持把真实文件写入剪贴板
        clipboard.write({ text: videoPath, files: [videoPath] } as any);
      } else {
        clipboard.writeText(videoPath);
      }
      return true;
    } catch {
      return false;
    }
  });

  /**
   * 解析某条影片的「大图」真实文件路径（按 VID/Hash，复用与 video:images 相同的图片解析逻辑）
   * 找不到则返回 ''
   */
  function resolveBigImagePath(dataId: number): string {
    const db = DBConnection.getDatasDB();
    const row = db.prepare(`
      SELECT m.Path, m.Hash, v.VID FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID=m.DataID WHERE m.DataID=?
    `).get(dataId) as { Path: string; Hash: string; VID: string } | undefined;
    if (!row) return '';
    const vid = (row.VID || '').trim();
    const hash = (row.Hash || '').trim();
    const videoPath = row.Path || '';
    const nameKey = vid || hash;
    if (!nameKey) return '';
    let pathType: number = PathType.RelativeToApp;
    try {
      const n = Number(ConfigService.get('WindowConfig.Settings.PicPathMode', PathType.RelativeToApp));
      if (!isNaN(n)) pathType = n;
    } catch { /* 用默认 */ }
    const base = resolveImagePath({ pathType, imageType: ImageType.Big, vid, hash, videoPath, ext: '' });
    if (!base) return '';
    return findImageWithExt(base);
  }

  /**
   * 打开某类文件所在路径/文件
   * OpenPathType: Video=0, Poster=1, Thumbnail=2, Preview=3, ScreenShot=4, Gif=5
   * 图片类（1/2）→ 解析真实图片文件后打开其所在文件夹；视频类（0）→ 定位视频文件
   */
  ipcMain.handle('videoOps:openPath', async (_e, type: number, dataID: string | number) => {
    try {
      const id = typeof dataID === 'string' ? parseInt(dataID, 10) : dataID;
      if (isNaN(id)) return false;
      if (type === 1 || type === 2) {
        // 图片：先解析真实图片文件，再打开所在文件夹
        const img = resolveBigImagePath(id);
        if (!img) return false;
        return VideoService.openPathByType(0, img);
      }
      const db = DBConnection.getDatasDB();
      const row = db.prepare('SELECT Path FROM metadata WHERE DataID=?').get(id) as { Path: string } | undefined;
      if (!row || !row.Path) return false;
      return VideoService.openPathByType(type, row.Path);
    } catch {
      return false;
    }
  });

  /** 在资源管理器中打开影片大图所在文件夹（右键「打开位置 → 图片目录」） */
  ipcMain.handle('videoOps:openImageFolder', async (_e, dataID: string | number) => {
    try {
      const id = typeof dataID === 'string' ? parseInt(dataID, 10) : dataID;
      if (isNaN(id)) return false;
      const img = resolveBigImagePath(id);
      if (!img) return false;
      return VideoService.openPathByType(0, img);
    } catch {
      return false;
    }
  });

  /** 复制文件路径文本到剪贴板（右键「扩展功能 → 复制路径到剪贴板」） */
  ipcMain.handle('videoOps:copyPath', async (_e, filePath: string) => {
    try {
      if (!filePath) return false;
      clipboard.writeText(filePath);
      return true;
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
  /**
   * 右键「删除文件(T)」：删除视频源文件。
   * 返回结构化结果 { ok, error, code, trashed, alreadyGone }，失败时带上真实原因。
   * 删除成功后【清空该条的本地路径】(Path='' + PathExist=0)：
   * 列表默认 hideNoPath=true，其过滤条件是 HAS_PATH_SQL（Path<>''），
   * 只置 PathExist=0 并不会让影片消失，必须清空 Path 才会被作用域排除。
   * 刮削信息/Hash 保留，重新扫描时可再次关联（与 resolveDuplicate 的处理一致）。
   */
  ipcMain.handle('videoOps:deleteFile', async (_e, filePath: string, dataId?: string | number) => {
    const res = await VideoService.deleteFile(filePath);
    if (res.ok) {
      try {
        const db = DBConnection.getDatasDB();
        const id = typeof dataId === 'string' ? parseInt(dataId, 10) : dataId;
        const upd = db.prepare(
          `UPDATE metadata SET Path='', PathExist=0,
             UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=?`
        );
        let dbId: number | undefined;
        if (id && !isNaN(id)) {
          const row = db.prepare('SELECT DBId FROM metadata WHERE DataID=?').get(id) as { DBId: number } | undefined;
          dbId = row?.DBId;
          upd.run(id);
        } else if (filePath) {
          // 没传 dataId 时按路径定位
          const row = db.prepare('SELECT DataID, DBId FROM metadata WHERE Path=?').get(filePath) as
            { DataID: number; DBId: number } | undefined;
          if (row) { dbId = row.DBId; upd.run(row.DataID); }
        }
        if (dbId) new AppDatabasesRepo(db).updateCount(dbId);
      } catch { /* PathExist 列缺失等兼容问题：不影响删除结果 */ }
    }
    return res;
  });
}
