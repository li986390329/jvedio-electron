import type { TaskItem } from './task-dispatcher';
export interface DownloadTask extends TaskItem {
  url: string;
  savePath: string;
  retries: number;
}
export class DownloadManager {
  private static instance: DownloadManager | null = null;
  private constructor() { throw new Error('TODO'); }
  public static getInstance(): DownloadManager {
    if (!DownloadManager.instance) DownloadManager.instance = new DownloadManager();
    return DownloadManager.instance;
  }
  public addDownload(_u: string, _p: string, _n?: string): string { throw new Error('TODO'); }
  public cancelDownload(_id: string): boolean { throw new Error('TODO'); }
  public listDownloads(): TaskItem[] { throw new Error('TODO'); }
}
export const downloadManager = DownloadManager.getInstance();
