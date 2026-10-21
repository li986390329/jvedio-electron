/* ============================================================
   nfo.ipc.ts - NFO 导入/导出 IPC handlers
   暴露到 preload: api.nfo.*
   ============================================================ */
import type { IpcMain } from 'electron';
import * as NfoService from '../services/nfo-service';
import type { NfoParsedData } from '../services/nfo-service';
import { saveNfoForDataId } from '../services/scrape-task';
import * as path from 'path';
import * as fs from 'fs';
import { DBConnection } from '../db/connection';
import { ipcHandle } from '../utils/ipc-utils'

export function registerNfoIpc(ipcMain: IpcMain): void {
  /** 从文件路径读取并解析 NFO */
  ipcHandle(ipcMain, 'nfo:parseFile', async (_e, filePath: string): Promise<NfoParsedData | null> => {
    try {
      if (!filePath || !fs.existsSync(filePath)) return null;
      return NfoService.parseNfoFile(filePath);
    } catch {
      return null;
    }
  });

  /** 解析 NFO XML 字符串 */
  ipcHandle(ipcMain, 'nfo:parseXml', async (_e, xml: string): Promise<NfoParsedData> => {
    return NfoService.parseNfoXml(xml || '');
  });

  /**
   * 导出 NFO 到指定路径（与视频文件同目录，同名 .nfo）
   * data: 部分/完整 NfoParsedData
   */
  ipcHandle(ipcMain, 'nfo:save', async (_e, filePath: string, data: Partial<NfoParsedData>): Promise<boolean> => {
    try {
      if (!filePath) return false;
      return NfoService.saveNfo(filePath, data);
    } catch {
      return false;
    }
  });

  /**
   * 根据视频 DataID 导出/更新 NFO（从 DB 读取元数据写回 .nfo）
   * 【修复】旧实现查询了 metadata.OriginalTitle / actor / actor_relation / genre_relation /
   *         tag_relation / label_relation 等本库 schema 中不存在的表与列，异常被 catch 吞成 false，
   *         NFO 导出实际从未生效。改为调用 saveNfoForDataId（按实际 schema 查询）。
   */
  ipcHandle(ipcMain, 'nfo:exportByDataId', async (_e, dataID: string | number): Promise<boolean> => {
    try {
      const id = typeof dataID === 'string' ? parseInt(dataID, 10) : dataID;
      if (isNaN(id)) return false;
      const db = DBConnection.getDatasDB();
      return saveNfoForDataId(db, id);
    } catch (e) {
      return false;
    }
  });

  /** Jvedio WebType 映射 */
  ipcHandle(ipcMain, 'nfo:mapWebType', async (_e, source: string): Promise<string> => {
    return NfoService.mapJvedioWebType(source || '');
  });
}
