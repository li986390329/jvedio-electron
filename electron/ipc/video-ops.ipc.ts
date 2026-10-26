/* ============================================================
   video-ops.ipc.ts - 视频操作 IPC（播放/路径/网页/删除/复制）
   暴露到 preload: api.videoOps.*
   ============================================================ */
import type { IpcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { clipboard } from 'electron';
import * as VideoService from '../services/video-service';
import { DBConnection } from '../db/connection';
import { MetadataRepo as _MetadataRepoCls } from '../db/repositories/metadata.repo';
import { resolveImagePath, findImageWithExt, getImageTypeDir } from '../utils/path-resolver';
import { hasPictureExt } from '../utils/media-extensions';
import { ImageType, PathType } from '../types/enums';
import { ConfigService } from '../services/config-service';
import { AppDatabasesRepo } from '../db/repositories/app-databases.repo';
import { ipcHandle } from '../utils/ipc-utils'

export function registerVideoOpsIpc(ipcMain: IpcMain): void {
  ipcHandle(ipcMain, 'videoOps:play', async (_e, videoPath: string) => {
    try {
      // 读取设置里指定的播放器（留空则用系统默认关联程序）
      const playerPath = String(ConfigService.get('WindowConfig.Settings.VideoPlayerPath', '') || '').trim();
      const ok = await VideoService.playVideo(videoPath, playerPath || undefined);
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
  ipcHandle(ipcMain, 'videoOps:copyFile', async (_e, videoPath: string) => {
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
   * 解析某条影片在磁盘上真实存在的图片文件。
   *
   * 【修复】此前只按「VID + PicPathMode」推导 BigPic 下的一张图，
   *        一旦图片不是按该约定落盘（扩展名不同 / 落在 ExtraPic 预览图目录 /
   *        由 imagePathService 记录到了 ImageUrls 的 bigimage_local 里），
   *        解析结果就是空 → 右键「图片目录」永远提示「未找到对应文件」，
   *        明明封面和预览图都好好的（用户反馈）。
   *
   * 现在按可信度依次尝试：
   *   ① ImageUrls 里入库的本地路径（最可信，落盘时写的就是真实绝对路径）
   *   ② 按约定推导 封面 / 缩略图 / 预览图 / 截图 / GIF
   *   ③ 都没有 → 返回图片根目录（由调用方打开目录，仍然「找得到地方」）
   */
  function resolveAnyImagePath(dataId: number): string {
    const db = DBConnection.getDatasDB();
    const row = db.prepare(`
      SELECT m.Path, m.Hash, v.VID, v.ImageUrls FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID=m.DataID WHERE m.DataID=?
    `).get(dataId) as { Path: string; Hash: string; VID: string; ImageUrls: string } | undefined;
    if (!row) return '';

    // ① 入库的本地路径
    for (const p of localPathsFromImageUrls(row.ImageUrls)) {
      if (p && fs.existsSync(p)) return p;
    }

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

    // ② 按约定推导（封面 → 缩略图 → 预览图 → 截图 → GIF）
    for (const imageType of [
      ImageType.Big, ImageType.Small, ImageType.Preview, ImageType.ScreenShot, ImageType.Gif,
    ]) {
      const base = resolveImagePath({ pathType, imageType, vid, hash, videoPath, ext: '' });
      if (!base) continue;
      const found = findImageWithExt(base);
      if (found) return found;
      // 预览图/截图是「目录 + 番号」形态，单张推导落空时再试目录
      if (imageType === ImageType.Preview || imageType === ImageType.ScreenShot) {
        for (const dir of [base, path.join(base, nameKey)]) {
          const hit = firstImageIn(dir);
          if (hit) return hit;
        }
      }
    }

    // ③ 兜底：图片根目录（只要目录在，就让用户进得去）
    const dataDir = videoPath ? path.dirname(videoPath) : '';
    for (const imageType of [ImageType.Big, ImageType.Preview]) {
      const dir = getImageTypeDir(pathType, imageType, dataDir);
      if (dir && fs.existsSync(dir)) return dir;
    }
    return '';
  }

  /** 从 ImageUrls JSON 里取出入库的本地图片路径（bigimage_local / smallimage_local） */
  function localPathsFromImageUrls(raw: unknown): string[] {
    let o: Record<string, any> = {};
    if (raw && typeof raw === 'object') o = { ...(raw as Record<string, any>) };
    else if (raw) { try { const j = JSON.parse(String(raw)); if (j && typeof j === 'object') o = j; } catch { /* ignore */ } }
    const out: string[] = [];
    for (const k of ['bigimage_local', 'smallimage_local']) {
      const v = o[k];
      // 本地路径不含协议头；带 http/https 的是远程 URL，不能拿来开目录
      if (typeof v === 'string' && v && !/^[a-z]+:\/\//i.test(v)) out.push(v);
    }
    return out;
  }

  /** 目录里第一张图片（按文件名排序），用于「至少把目录打开」 */
  function firstImageIn(dir: string): string {
    try {
      if (!dir || !fs.existsSync(dir)) return '';
      const st = fs.statSync(dir);
      if (st.isFile()) return dir;
      const f = fs.readdirSync(dir)
        .filter(n => hasPictureExt(n))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0];
      return f ? path.join(dir, f) : '';
    } catch {
      return '';
    }
  }

  /**
   * 打开某类文件所在路径/文件
   * OpenPathType: Video=0, Poster=1, Thumbnail=2, Preview=3, ScreenShot=4, Gif=5
   * 图片类（1/2）→ 解析真实图片文件后打开其所在文件夹；视频类（0）→ 定位视频文件
   */
  ipcHandle(ipcMain, 'videoOps:openPath', async (_e, type: number, dataID: string | number) => {
    try {
      const id = typeof dataID === 'string' ? parseInt(dataID, 10) : dataID;
      if (isNaN(id)) return false;
      if (type === 1 || type === 2) {
        // 图片：先解析真实图片文件，再打开所在文件夹
        const img = resolveAnyImagePath(id);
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
  ipcHandle(ipcMain, 'videoOps:openImageFolder', async (_e, dataID: string | number) => {
    try {
      const id = typeof dataID === 'string' ? parseInt(dataID, 10) : dataID;
      if (isNaN(id)) return false;
      const img = resolveAnyImagePath(id);
      if (!img) return false;
      return VideoService.openPathByType(0, img);
    } catch {
      return false;
    }
  });

  /** 复制文件路径文本到剪贴板（右键「扩展功能 → 复制路径到剪贴板」） */
  ipcHandle(ipcMain, 'videoOps:copyPath', async (_e, filePath: string) => {
    try {
      if (!filePath) return false;
      clipboard.writeText(filePath);
      return true;
    } catch {
      return false;
    }
  });

  ipcHandle(ipcMain, 'videoOps:openWeb', async (_e, url: string) => VideoService.openExternalUrl(url));
  ipcHandle(ipcMain, 'videoOps:deleteInfo', async (_e, dataID: string | number) => {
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
  ipcHandle(ipcMain, 'videoOps:deleteFile', async (_e, filePath: string, dataId?: string | number) => {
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

  /**
   * 另存图片到指定路径（图片查看器「下载」按钮）。
   * src 支持三种形态：file:// URL / 本地绝对路径 / http(s) 远程地址。
   */
  ipcHandle(ipcMain, 'videoOps:saveImage', async (_e, src: string, targetPath: string) => {
    try {
      if (!src || !targetPath) return { ok: false, error: '参数不完整' };
      const dir = path.dirname(targetPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

      // ---- 远程图片：Node 内置 fetch 下载（15s 超时）----
      if (/^https?:\/\//i.test(src)) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 15000);
        try {
          const resp = await fetch(src, { signal: ctrl.signal } as any);
          if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
          const buf = Buffer.from(await resp.arrayBuffer());
          fs.writeFileSync(targetPath, buf);
        } finally { clearTimeout(timer); }
        return { ok: true, data: targetPath };
      }

      // ---- 本地图片：file:// URL → 真实路径 ----
      let from = src;
      if (/^file:\/\//i.test(from)) {
        from = decodeURIComponent(from.replace(/^file:\/\/\/?/i, ''));
        from = from.replace(/^\/([A-Za-z]:)/, '$1'); // /C:/xxx → C:/xxx
      }
      if (!fs.existsSync(from)) return { ok: false, error: '源图片不存在：' + from };
      fs.copyFileSync(from, targetPath);
      return { ok: true, data: targetPath };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /**
   * 批量移动视频文件到目标目录，并同步更新数据库 Path。
   * 同盘用 rename（瞬间），跨盘退化为「复制 + 删除源文件」；单条失败不影响其余。
   */
  ipcHandle(ipcMain, 'videoOps:moveFiles', async (
    _e, items: { dataId: number | string; from: string }[], targetDir: string
  ) => {
    const list = Array.isArray(items) ? items : [];
    if (!targetDir) return { ok: false, error: '未选择目标目录' };
    try {
      if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
      const db = DBConnection.getDatasDB();
      const upd = db.prepare(
        `UPDATE metadata SET Path=?, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=?`
      );
      const moved: string[] = [];
      const failed: { dataId: number | string; from: string; error: string }[] = [];

      for (const it of list) {
        const from = String(it?.from || '');
        try {
          if (!from || !fs.existsSync(from)) throw new Error('源文件不存在');
          const base = path.basename(from);
          let to = path.join(targetDir, base);
          // 目标已存在则自动改名，避免覆盖同名影片
          if (fs.existsSync(to)) {
            const ext = path.extname(base);
            const stem = base.slice(0, base.length - ext.length);
            let i = 1;
            while (fs.existsSync(to) && i < 1000) {
              to = path.join(targetDir, `${stem}_${i}${ext}`);
              i++;
            }
          }
          try {
            fs.renameSync(from, to);
          } catch (re: any) {
            if (re?.code !== 'EXDEV') throw re;
            // 跨盘：复制后删除源文件
            fs.copyFileSync(from, to);
            fs.unlinkSync(from);
          }
          const id = typeof it.dataId === 'string' ? parseInt(it.dataId, 10) : it.dataId;
          if (id && !isNaN(id)) upd.run(to, id);
          moved.push(to);
        } catch (e: any) {
          failed.push({ dataId: it?.dataId ?? 0, from, error: e?.message || String(e) });
        }
      }
      return { ok: failed.length === 0, data: { moved, failed } };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
}
