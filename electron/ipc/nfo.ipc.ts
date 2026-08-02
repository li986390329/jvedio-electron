/* ============================================================
   nfo.ipc.ts - NFO 导入/导出 IPC handlers
   暴露到 preload: api.nfo.*
   ============================================================ */
import type { IpcMain } from 'electron';
import * as NfoService from '../services/nfo-service';
import type { NfoParsedData } from '../services/nfo-service';
import * as path from 'path';
import * as fs from 'fs';
import { DBConnection } from '../db/connection';

export function registerNfoIpc(ipcMain: IpcMain): void {
  /** 从文件路径读取并解析 NFO */
  ipcMain.handle('nfo:parseFile', async (_e, filePath: string): Promise<NfoParsedData | null> => {
    try {
      if (!filePath || !fs.existsSync(filePath)) return null;
      return NfoService.parseNfoFile(filePath);
    } catch {
      return null;
    }
  });

  /** 解析 NFO XML 字符串 */
  ipcMain.handle('nfo:parseXml', async (_e, xml: string): Promise<NfoParsedData> => {
    return NfoService.parseNfoXml(xml || '');
  });

  /**
   * 导出 NFO 到指定路径（与视频文件同目录，同名 .nfo）
   * data: 部分/完整 NfoParsedData
   */
  ipcMain.handle('nfo:save', async (_e, filePath: string, data: Partial<NfoParsedData>): Promise<boolean> => {
    try {
      if (!filePath) return false;
      return NfoService.saveNfo(filePath, data);
    } catch {
      return false;
    }
  });

  /** 根据视频 DataID 导出/更新 NFO（从 DB 读取元数据写回 .nfo） */
  ipcMain.handle('nfo:exportByDataId', async (_e, dataID: string | number): Promise<boolean> => {
    try {
      const id = typeof dataID === 'string' ? parseInt(dataID, 10) : dataID;
      if (isNaN(id)) return false;
      const db = DBConnection.getDatasDB();
      const row = db.prepare(`
        SELECT m.Path, m.Title, m.OriginalTitle, m.SortTitle, m.SetName as 'set',
               m.Studio, m.Year, m.ReleaseDate, m.Premiered, m.Tagline,
               m.Outline, m.Plot, m.Runtime, m.Director, m.VID as num,
               m.Rating, m.CustomRating, m.WebType, m.BigPicUrl as poster,
               m.SmallPicUrl as thumb
        FROM metadata m LEFT JOIN metadata_video mv ON mv.DataID=m.DataID
        WHERE m.DataID=?
      `).get(id) as any;
      if (!row || !row.Path) return false;
      // 同目录同名 .nfo
      const videoExt = path.extname(row.Path);
      const nfoPath = row.Path.replace(new RegExp(`\\${videoExt}$`), '.nfo');
      // 读取演员、标签、Genre（联表）
      const actors = db.prepare(`
        SELECT a.Name as name, ar.Role as role, a.ThumbsUrl as thumb
        FROM actor a JOIN actor_relation ar ON ar.ActorID=a.ActorID
        WHERE ar.DataID=? ORDER BY ar.SortNo
      `).all(id) as any[];
      const genres = (db.prepare('SELECT GenreName FROM genre_relation WHERE DataID=?').all(id) as any[])
        .map((g: any) => g.GenreName);
      const tags = (db.prepare('SELECT TagName FROM tag_relation WHERE DataID=?').all(id) as any[])
        .map((t: any) => t.TagName);
      const labels = (db.prepare('SELECT LabelName FROM label_relation WHERE DataID=?').all(id) as any[])
        .map((l: any) => l.LabelName);
      const data: Partial<NfoParsedData> = {
        ...row,
        actors: actors.length ? actors : undefined,
        genre: genres.length ? genres : undefined,
        tag: tags.length ? tags : undefined,
        label: labels.length ? labels : undefined,
      };
      return NfoService.saveNfo(nfoPath, data);
    } catch (e) {
      return false;
    }
  });

  /** Jvedio WebType 映射 */
  ipcMain.handle('nfo:mapWebType', async (_e, source: string): Promise<string> => {
    return NfoService.mapJvedioWebType(source || '');
  });
}
