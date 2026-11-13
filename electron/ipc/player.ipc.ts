/* ============================================================
   player.ipc.ts - 内置播放器 IPC
   暴露到 preload: api.player.*
   ------------------------------------------------------------
   注意：本文件只提供「内置播放器需要的能力」，
   外部播放器通路仍在 videoOps:play，二者互不依赖 ——
   内置播放器任何时候不可用，前端都能直接退回 videoOps:play。
   ============================================================ */
import type { IpcMain } from 'electron';
import * as fs from 'fs';
import {
  mediaUrlFor, getProgress, saveProgress, addHistory,
  listHistory, clearHistory, removeHistory, clearProgress, getProgressMap,
} from '../services/player-service';
import * as VideoService from '../services/video-service';
import {
  searchSubtitles, downloadSubtitle, previewSubtitle, codeFromVideoPath,
} from '../services/subtitle-source.service'
import { ConfigService } from '../services/config-service';
import { ipcHandle } from '../utils/ipc-utils'

export function registerPlayerIpc(ipcMain: IpcMain): void {
  /** 本地视频路径 → 内置播放器可播放的 URL（jvedio://media/...，支持 Range） */
  ipcHandle(ipcMain, 'player:mediaUrl', async (_e, filePath: string) => {
    try {
      if (!filePath) return { ok: false, error: '路径为空' };
      if (!fs.existsSync(filePath)) return { ok: false, error: '文件不存在：' + filePath };
      return { ok: true, data: mediaUrlFor(filePath) };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /** 读取上次播放进度（没有则 data 为 null） */
  ipcHandle(ipcMain, 'player:getProgress', async (_e, filePath: string) => {
    try {
      return { ok: true, data: getProgress(filePath) };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /** 上报播放进度（播放器每隔几秒 + 暂停/关闭时调用） */
  ipcHandle(ipcMain, 'player:saveProgress', async (_e, p: {
    path: string; dataId?: number; dbId?: number;
    positionSec: number; durationSec: number; finished?: boolean;
  }) => {
    try {
      if (!p?.path) return { ok: false, error: '路径为空' };
      saveProgress(
        p.path,
        Number(p.positionSec) || 0,
        Number(p.durationSec) || 0,
        Number(p.dataId) || 0,
        Number(p.dbId) || 0,
        !!p.finished
      );
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /** 追加播放记录（每次开始播放调用一次） */
  ipcHandle(ipcMain, 'player:addHistory', async (_e, p: {
    path: string; dataId?: number; dbId?: number;
    title?: string; vid?: string; durationSec?: number;
  }) => {
    try {
      addHistory(
        p?.path || '', Number(p?.dataId) || 0, Number(p?.dbId) || 0,
        p?.title || '', p?.vid || '', Number(p?.durationSec) || 0
      );
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /** 最近播放列表 */
  ipcHandle(ipcMain, 'player:history', async (_e, limit?: number) => {
    try {
      return { ok: true, data: listHistory(limit ?? 100) };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e), data: [] };
    }
  });

  ipcHandle(ipcMain, 'player:clearHistory', async () => {
    try { clearHistory(); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message || String(e) }; }
  });

  ipcHandle(ipcMain, 'player:removeHistory', async (_e, id: number) => {
    try { removeHistory(Number(id) || 0); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message || String(e) }; }
  });

  /** 清除续播进度（下次从头开始） */
  ipcHandle(ipcMain, 'player:clearProgress', async (_e, filePath: string) => {
    try { clearProgress(filePath); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message || String(e) }; }
  });

  /** 批量查询播放进度（列表页一次拿本页所有影片的续播位置，避免 IPC 风暴） */
  ipcHandle(ipcMain, 'player:progressMap', async (_e, paths: string[]) => {
    try {
      return { ok: true, data: getProgressMap(Array.isArray(paths) ? paths : []) };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e), data: {} };
    }
  });

  /**
   * 读取文本文件（内置播放器加载**本地字幕**用：srt / vtt / ass）。
   * 只允许读文本、限制 2MB，避免被当成任意文件读取通道。
   */
  ipcHandle(ipcMain, 'player:readTextFile', async (_e, filePath: string) => {
    try {
      if (!filePath) return { ok: false, error: '路径为空' };
      if (!/\.(srt|vtt|ass|ssa|txt)$/i.test(filePath)) {
        return { ok: false, error: '仅支持 srt / vtt / ass / ssa 字幕文件' };
      }
      if (!fs.existsSync(filePath)) return { ok: false, error: '文件不存在：' + filePath };
      const stat = fs.statSync(filePath);
      if (stat.size > 2 * 1024 * 1024) return { ok: false, error: '字幕文件超过 2MB' };
      const buf = fs.readFileSync(filePath);
      // 去掉 UTF-8 BOM；GBK 等非 UTF8 编码尽力按 utf8 解（乱码时建议转 SRT-UTF8）
      let text = buf.toString('utf8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      return { ok: true, data: text };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /**
   * 强制用**外部播放器**打开（右键「用外部播放器打开」/ 内置播放器故障时的退路）。
   * 与 videoOps:play 的区别：本接口无视 UseInternalPlayer 设置，一定走外部。
   */
  ipcHandle(ipcMain, 'player:playExternal', async (_e, filePath: string) => {
    try {
      const playerPath = String(ConfigService.get('WindowConfig.Settings.VideoPlayerPath', '') || '').trim();
      const ok = await VideoService.playVideo(filePath, playerPath || undefined);
      return { ok };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  // ---- 字幕搜索/预览/下载（other-func2 迅雷字幕接口移植）----
  /** 按番号搜索远程字幕（番号从视频路径文件名提取） */
  ipcHandle(ipcMain, 'player:subtitleSearch', async (_e, videoPath: string) => {
    try {
      const code = codeFromVideoPath(videoPath);
      if (!code) return { ok: false, error: '无法从文件名识别番号' };
      const items = await searchSubtitles(code);
      return { ok: true, data: { code, items } };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /** 下载到视频同目录同基名（下次播放 mpv 自动加载），返回本地路径 */
  ipcHandle(ipcMain, 'player:subtitleDownload', async (_e, p?: {
    videoPath?: string; name?: string; ext?: string; url?: string;
  }) => {
    try {
      if (!p?.url || !p?.videoPath) return { ok: false, error: '参数缺失' };
      const r = await downloadSubtitle(
        { name: p.name || '', ext: p.ext || '', url: p.url },
        String(p.videoPath),
      );
      return { ok: true, data: r };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /** 预览字幕内容（文本类前 60 行） */
  ipcHandle(ipcMain, 'player:subtitlePreview', async (_e, p?: { name?: string; ext?: string; url?: string }) => {
    try {
      if (!p?.url) return { ok: false, error: '参数缺失' };
      const lines = await previewSubtitle({ name: p.name || '', ext: p.ext || '', url: p.url });
      return { ok: true, data: { lines } };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
}