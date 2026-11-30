/* ============================================================
   rename.ipc.ts - 影片重命名 IPC handlers
   暴露到 preload: api.rename.*
   对应 C#: Video.ToFileName() + 重命名对话框批量预览/执行
   ============================================================ */
import type { IpcMain } from 'electron';
import * as RenameService from '../services/rename-service';
import type { RenameConfig, RenameVars } from '../services/rename-service';
import * as path from 'path';
import * as fs from 'fs';
import { DBConnection } from '../db/connection';
import { splitMultiValue } from '../db/video-scope';
import { ipcHandle } from '../utils/ipc-utils'

export function registerRenameIpc(ipcMain: IpcMain): void {
  /** 单条应用模板：返回目标文件名（不含扩展名）*/
  ipcHandle(ipcMain, 'rename:applyTemplate',
    async (_e, cfg: Partial<RenameConfig>, vars: RenameVars): Promise<string> => {
      return RenameService.applyRenameTemplate(cfg || {}, vars || {});
    }
  );

  /** 识别分段：-cd1 / HD2 / whole1 等，返回 Subsection 字符串 */
  ipcHandle(ipcMain, 'rename:detectSubsection',
    async (_e, fileNameNoExt: string): Promise<string> => {
      return RenameService.detectSubsection(fileNameNoExt || '');
    }
  );

  /** 获取默认重命名配置 */
  ipcHandle(ipcMain, 'rename:getDefaultConfig', async (): Promise<RenameConfig> => {
    return { ...RenameService.DEFAULT_RENAME_CONFIG };
  });

  /** 可用模板变量列表（渲染端构建 14 个 ToggleButton 用） */
  ipcHandle(ipcMain, 'rename:listVariables', async (): Promise<readonly string[]> => {
    return RenameService.RENAME_VARIABLES;
  });

  /**
   * 批量预览：根据传入的 DataID 列表 + 配置
   * 返回 [{ dataID, oldPath, newFileName, newPath, error? }]
   */
  ipcHandle(ipcMain, 'rename:previewBatch',
    async (_e, dataIDs: (string | number)[], cfg: Partial<RenameConfig>): Promise<any[]> => {
      try {
        const ids = (dataIDs || []).map((v) => typeof v === 'string' ? parseInt(v, 10) : v)
          .filter((v: any) => !isNaN(v));
        if (!ids.length) return [];
        const db = DBConnection.getDatasDB();
        const placeholders = ids.map(() => '?').join(',');
        // 【修复】此前这里写的是 m.VID / m.Runtime / m.Director / m.Studio / m.WebType，
        // 但这些列在 metadata 表并不存在（VID/Duration/Director/Studio/WebType 都在
        // metadata_video），SQL 会抛 "no such column" 并被外层 catch 吞成空数组 ——
        // 于是重命名预览永远返回 []，功能等于不可用。现按真实列归属取值并起别名。
        const rows = db.prepare(`
          SELECT m.DataID, m.Path, m.Title, m.Country, m.Rating, m.ReleaseDate,
                 m.ReleaseYear AS Year,
                 mv.VID AS VID, mv.Duration AS Runtime,
                 mv.Director AS Director, mv.Studio AS Studio, mv.Series AS Series,
                 mv.WebType AS VideoType
          FROM metadata m LEFT JOIN metadata_video mv ON mv.DataID=m.DataID
          WHERE m.DataID IN (${placeholders})
        `).all(...ids) as any[];
        const out: any[] = [];
        for (const row of rows) {
          try {
            const id = row.DataID;
            const oldPath = row.Path || '';
            let error: string | undefined;
            let newFileName = '';
            let newPath = '';
            if (!oldPath || !fs.existsSync(oldPath)) {
              error = '文件不存在';
            } else {
              // 【修历史坑】actor/actor_relation/genre_relation 是本库不存在的表（与 nfo.ipc 同款问题），
              // 此前 {Actor}/{Genre} 模板变量从未真正生效 —— 改用真实 schema：
              // metadata_to_actor + actor_info（入库序第一位=主女优）、metadata.Genre 打包串
              const actors = (db.prepare(`
                SELECT ai.ActorName AS Name FROM metadata_to_actor ma
                JOIN actor_info ai ON ai.ActorID = ma.ActorID
                WHERE ma.DataID=? AND ai.ActorName IS NOT NULL AND ai.ActorName <> ''
                ORDER BY ma.ID ASC
              `).all(id) as any[]).map((a: any) => a.Name);
              const genres = splitMultiValue((db.prepare('SELECT Genre FROM metadata WHERE DataID=?').get(id) as any)?.Genre);
              const tags = (db.prepare(`
                SELECT t.TagName AS TagName FROM metadata_to_tagstamp mt
                JOIN common_tagstamp t ON t.TagID = mt.TagID
                WHERE mt.DataID=? ORDER BY mt.id ASC
              `).all(id) as any[]).map((t: any) => t.TagName);
              const labels = (db.prepare('SELECT LabelName FROM metadata_to_label WHERE DataID=? ORDER BY id ASC').all(id) as any[])
                .map((l: any) => l.LabelName);
              const ext = path.extname(oldPath);
              const fileNameNoExt = path.basename(oldPath, ext);
              const vars: RenameVars = {
                Title: row.Title,
                VID: row.VID,
                Actor: actors,
                VideoType: row.VideoType,
                Year: row.Year,
                Duration: row.Runtime,
                Country: row.Country,
                Director: row.Director,
                Tag: tags,
                Genre: genres,
                Label: labels,
                Studio: row.Studio,
                Series: row.Series || undefined,
                Rating: row.Rating,
                ReleaseDate: row.ReleaseDate,
                Subsection: RenameService.detectSubsection(fileNameNoExt) || undefined,
              };
              newFileName = RenameService.applyRenameTemplate(cfg, vars);
              if (!newFileName) { error = '模板结果为空'; }
              else {
                newPath = path.join(path.dirname(oldPath), newFileName + ext);
              }
            }
            out.push({ dataID: id, oldPath, newFileName, newPath, error });
          } catch (e: any) {
            out.push({ dataID: row.DataID, oldPath: row.Path, newFileName: '', newPath: '', error: String(e?.message || e) });
          }
        }
        return out;
      } catch (e) {
        return [];
      }
    }
  );

  /**
   * 执行批量重命名：[{ dataID, oldPath, newPath }]
   * 返回 [{ dataID, ok, error? }]
   * 同步更新 DB 中 metadata.Path
   *
   * 【修复】此前写的是 `UPDATE metadata_video SET Path=?`，但 metadata_video 表
   * 根本没有 Path 列（本地路径列在 metadata.Path），这条 SQL 会抛
   * "no such column: Path"，被外层 catch 吞掉 —— 结果是文件改了名、库内地址没更新，
   * 影片随即变成「文件不存在」。现改为更新 metadata.Path。
   */
  ipcHandle(ipcMain, 'rename:executeBatch',
    async (_e, items: { dataID: number; oldPath: string; newPath: string }[]): Promise<any[]> => {
      try {
        const list = items || [];
        const out: any[] = [];
        for (const it of list) {
          let ok = false;
          let error: string | undefined;
          try {
            if (!it.oldPath || !it.newPath) { error = '路径为空'; }
            else if (it.oldPath === it.newPath) { ok = true; }
            else if (!fs.existsSync(it.oldPath)) { error = '源文件不存在'; }
            else if (fs.existsSync(it.newPath)) { error = '目标已存在'; }
            else {
              const dir = path.dirname(it.newPath);
              if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
              fs.renameSync(it.oldPath, it.newPath);
              // 同步更新 DB
              const id = Number(it.dataID);
              if (!isNaN(id)) {
                const db = DBConnection.getDatasDB();
                const tx = db.transaction(() => {
                  db.prepare(
                    `UPDATE metadata SET Path=?, PathExist=1,
                       UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')
                     WHERE DataID=?`,
                  ).run(it.newPath, id);
                  // 若关联 .nfo 也改名
                  const oldExt = path.extname(it.oldPath);
                  const newExt = path.extname(it.newPath);
                  const oldNfo = it.oldPath.replace(new RegExp(`\\${oldExt}$`), '.nfo');
                  const newNfo = it.newPath.replace(new RegExp(`\\${newExt}$`), '.nfo');
                  if (fs.existsSync(oldNfo) && !fs.existsSync(newNfo)) {
                    try { fs.renameSync(oldNfo, newNfo); } catch { /* ignore */ }
                  }
                });
                tx();
              }
              ok = true;
            }
          } catch (e: any) {
            error = String(e?.message || e);
          }
          out.push({ dataID: it.dataID, ok, error });
        }
        return out;
      } catch (e) {
        return [];
      }
    }
  );
}
