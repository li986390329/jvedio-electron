/* ============================================================
   VideoService - 视频操作（播放/打开路径/打开网页/复制/删除/关联）
   对应 03-核心业务功能.md §B11
   ============================================================ */
import * as path from 'path';
import * as fs from 'fs';
import { shell, clipboard } from 'electron';

/**
 * 打开外部播放器播放指定视频
 * 对应 C#: Video.PlayVideoWithPlayer()
 * 优先使用系统默认关联程序打开；如需指定播放器，走 config:Settings.VideoPlayerPath
 */
export async function playVideo(videoPath: string, playerPath?: string): Promise<boolean> {
  try {
    if (!videoPath) return false;
    if (!fs.existsSync(videoPath)) return false;
    if (playerPath && fs.existsSync(playerPath)) {
      // TODO: 通过 child_process 调外部播放器，临时回退到默认打开
      const err = await shell.openPath(videoPath);
      return !err;
    }
    // 用系统默认打开
    const err = await shell.openPath(videoPath);
    return !err;
  } catch (e) {
    return false;
  }
}

/**
 * 打开某类文件所在路径/文件
 * OpenPathType: Video=0, Poster=1, Thumbnail=2, Preview=3, ScreenShot=4, Gif=5
 */
export async function openPathByType(_type: number, filePath: string): Promise<boolean> {
  try {
    if (!filePath) return false;
    if (fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    const dir = path.dirname(filePath);
    if (fs.existsSync(dir)) {
      shell.openPath(dir);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function openExternalUrl(url: string): Promise<boolean> {
  try {
    if (!/^https?:\/\//i.test(url || '')) return false;
    await shell.openExternal(url, { activate: true });
    return true;
  } catch {
    return false;
  }
}

export async function deleteFile(filePath: string): Promise<boolean> {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

/** 复制文件路径到剪贴板（常用快捷操作） */
export function copyPathToClipboard(filePath: string): boolean {
  try {
    clipboard.writeText(filePath || '');
    return true;
  } catch {
    return false;
  }
}
