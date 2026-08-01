export interface ScreenshotOptions {
  videoPath: string; outputDir: string; timePoints?: number[];
  count?: number; width?: number; prefix?: string;
}
export interface GifOptions {
  videoPath: string; outputPath: string; startTime?: number;
  duration?: number; width?: number; height?: number;
}
export interface VideoInfo {
  duration: number; width: number; height: number; bitrate: number;
  fps: number; codec: string; format: string; size: number;
}
export class FFmpegService {
  private static instance: FFmpegService | null = null;
  private constructor() { throw new Error('TODO'); }
  public static getInstance(): FFmpegService {
    if (!FFmpegService.instance) FFmpegService.instance = new FFmpegService();
    return FFmpegService.instance;
  }
  public getFFmpegPath(): string { throw new Error('TODO'); }
  public getFFprobePath(): string { throw new Error('TODO'); }
  public getVideoInfo(_v: string): Promise<VideoInfo> { throw new Error('TODO'); }
  public takeScreenshots(_o: ScreenshotOptions): Promise<string[]> { throw new Error('TODO'); }
  public takeSingleScreenshot(_v: string, _o: string, _t: number): Promise<boolean> { throw new Error('TODO'); }
  public generateGif(_o: GifOptions): Promise<string> { throw new Error('TODO'); }
  public getEqualTimePoints(_d: number, _c = 5): number[] { throw new Error('TODO'); }
}
export const ffmpegService = FFmpegService.getInstance();
