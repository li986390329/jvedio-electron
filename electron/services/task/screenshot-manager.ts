import type { TaskItem } from './task-dispatcher';
export interface ScreenshotTask extends TaskItem {
  videoPath: string;
  outputDir: string;
  timePoints: number[];
}
export class ScreenshotManager {
  private static instance: ScreenshotManager | null = null;
  private constructor() { throw new Error('TODO'); }
  public static getInstance(): ScreenshotManager {
    if (!ScreenshotManager.instance) ScreenshotManager.instance = new ScreenshotManager();
    return ScreenshotManager.instance;
  }
  public addScreenshotTask(_vp: string, _od: string, _tp?: number[]): string { throw new Error('TODO'); }
  public addGifTask(_vp: string, _od: string, _st?: number, _d?: number): string { throw new Error('TODO'); }
  public cancelTask(_id: string): boolean { throw new Error('TODO'); }
  public listTasks(): TaskItem[] { throw new Error('TODO'); }
}
export const screenshotManager = ScreenshotManager.getInstance();
