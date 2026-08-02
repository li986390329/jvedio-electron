// ffmpeg.ipc.ts：视频处理 IPC（截图/GIF/信息）
import type { IpcMain } from 'electron'
import { ffmpegService, type ScreenshotOptions as SsOpts, type GifOptions as GfOpts } from '../services/ffmpeg-service'

type ScreenshotOptions = Partial<SsOpts> & { videoPath?: string; outputDir?: string }
type GifOptions = Partial<GfOpts> & { videoPath?: string; outputPath?: string }

export function registerFfmpegIpc(ipcMain: IpcMain): void {
  ipcMain.handle('ffmpeg:screenshot', async (_e, params: ScreenshotOptions) => {
    try {
      const videoPath = params?.videoPath
      const outputDir = params?.outputDir
      if (!videoPath || !outputDir) return { ok: false, error: 'videoPath & outputDir required' }
      const files = await ffmpegService.takeScreenshots({
        videoPath, outputDir,
        count: params.count, timePoints: params.timePoints,
        ignoreStart: params.ignoreStart, ignoreEnd: params.ignoreEnd,
        width: params.width, prefix: params.prefix, threadNum: params.threadNum
      })
      return { ok: true, data: files }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('ffmpeg:gif', async (_e, params: GifOptions) => {
    try {
      const videoPath = params?.videoPath
      const outputPath = params?.outputPath
      if (!videoPath || !outputPath) return { ok: false, error: 'videoPath & outputPath required' }
      const file = await ffmpegService.generateGif({
        videoPath, outputPath,
        startTime: params.startTime, duration: params.duration,
        width: params.width, height: params.height, autoHeight: params.autoHeight
      })
      return { ok: true, data: file }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('ffmpeg:info', async (_e, filePath: string) => {
    try {
      if (!filePath) return { ok: false, error: 'filePath required' }
      const info = await ffmpegService.getVideoInfo(filePath)
      return { ok: true, data: info }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
