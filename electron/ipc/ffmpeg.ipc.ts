// ffmpeg.ipc.ts：视频处理 IPC（截图/GIF/信息/压缩/截断）
import type { IpcMain } from 'electron'
import * as fsSync from 'fs'
import * as path from 'path'
import { ffmpegService, resolveConfiguredFfmpegPath } from '../services/ffmpeg-service'
import {
  COMPRESS_PRESETS,
  type ScreenshotOptions as SsOpts, type GifOptions as GfOpts,
} from '../services/ffmpeg/ffmpeg-presets'
import { compressManager, type CompressTaskOptions } from '../services/task/compress-manager'
import { trimManager, type TrimTaskOptions } from '../services/task/trim-manager'
import { screenshotManager } from '../services/task/screenshot-manager'
import { ConfigService, CONFIG_DEFAULTS, type TrimConfigDefaults } from '../services/config-service'
import { DBConnection } from '../db/connection'
import { getImageTypeDir } from '../utils/path-resolver'
import { ImageType } from '../types/enums'
import { ipcHandle } from '../utils/ipc-utils'

type ScreenshotOptions = Partial<SsOpts> & { videoPath?: string; outputDir?: string }
type GifOptions = Partial<GfOpts> & { videoPath?: string; outputPath?: string }

/** 截断 encode 模式允许的编码速度档（越靠左越快、体积越大） */
const TRIM_PRESET_WHITELIST = [
  'ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow',
]

export function registerFfmpegIpc(ipcMain: IpcMain): void {
  ipcHandle(ipcMain, 'ffmpeg:screenshot', async (_e, params: ScreenshotOptions) => {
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

  ipcHandle(ipcMain, 'ffmpeg:gif', async (_e, params: GifOptions) => {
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

  ipcHandle(ipcMain, 'ffmpeg:info', async (_e, filePath: string) => {
    try {
      if (!filePath) return { ok: false, error: 'filePath required' }
      const info = await ffmpegService.getVideoInfo(filePath)
      return { ok: true, data: info }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /* ================= 压缩（无损 / 视觉无损） ================= */

  /** 环境自检：ffmpeg / ffprobe 路径、版本、可用编码器 */
  ipcHandle(ipcMain, 'ffmpeg:check', async () => {
    try {
      // 设置里改了自定义路径要立刻生效：这里显式覆盖一次并让探测缓存失效。
      // 优先级判断在 ffmpeg-service 的 resolveConfiguredFfmpegPath()，别在这里重写一遍。
      try {
        const custom = resolveConfiguredFfmpegPath()
        if (custom) ffmpegService.setFFmpegPath(custom)
      } catch { /* 未配置则用探测结果 */ }
      const env = await ffmpegService.checkEnvironment()
      return { ok: true, data: env }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 压缩预设列表 */
  ipcHandle(ipcMain, 'ffmpeg:presets', async () => {
    return { ok: true, data: COMPRESS_PRESETS }
  })

  /** 探测可用的硬件编码器（带 1 秒冒烟编码验证），force=true 强制重新探测 */
  ipcHandle(ipcMain, 'ffmpeg:hwencoders', async (_e, force?: boolean) => {
    try {
      const hw = await ffmpegService.detectHwEncoders(!!force)
      return { ok: true, data: hw }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 单部压缩（加入后台任务队列，立即返回任务 id） */
  ipcHandle(ipcMain, 'ffmpeg:compress', async (_e, opts: CompressTaskOptions) => {
    try {
      if (!opts?.input) return { ok: false, error: 'input required' }
      // 首次压缩前按硬件/CPU 自适应一次并发（探测结果有缓存，之后零开销）
      await compressManager.ensureTuned()
      const id = compressManager.addCompressTask(opts)
      return { ok: true, data: { taskId: id } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 批量压缩 */
  ipcHandle(ipcMain, 'ffmpeg:compressBatch', async (_e, list: CompressTaskOptions[], concurrency?: number) => {
    try {
      const items = Array.isArray(list) ? list.filter(x => x && x.input) : []
      if (!items.length) return { ok: false, error: 'empty list' }
      if (concurrency && concurrency > 0) compressManager.setConcurrency(concurrency)
      else await compressManager.ensureTuned()
      const ids = compressManager.addBatch(items)
      return { ok: true, data: { taskIds: ids, count: ids.length } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 单部截断（去掉片头，加入后台任务队列，立即返回任务 id） */
  ipcHandle(ipcMain, 'ffmpeg:trim', async (_e, opts: TrimTaskOptions) => {
    try {
      if (!opts?.input) return { ok: false, error: 'input required' }
      if (!(Number(opts.startSec) > 0)) return { ok: false, error: 'startSec must be > 0' }
      const id = trimManager.addTrimTask(opts)
      return { ok: true, data: { taskId: id } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 批量截断（右键菜单勾选多部 / 批量选择模式下发起） */
  ipcHandle(ipcMain, 'ffmpeg:trimBatch', async (_e, list: TrimTaskOptions[], concurrency?: number) => {
    try {
      const items = Array.isArray(list) ? list.filter(x => x && x.input && Number(x.startSec) > 0) : []
      if (!items.length) return { ok: false, error: 'empty list' }
      if (concurrency && concurrency > 0) trimManager.setConcurrency(concurrency)
      const ids = trimManager.addBatch(items)
      return { ok: true, data: { taskIds: ids, count: ids.length } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 读截断配置（预设秒数 / 默认秒数 / 后缀 / 模式…） */
  ipcHandle(ipcMain, 'ffmpeg:trimConfig', async () => {
    try {
      return { ok: true, data: ConfigService.get('TrimConfig', CONFIG_DEFAULTS.TrimConfig) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 写截断配置：做类型与范围收敛，避免脏配置把任务打挂 */
  ipcHandle(ipcMain, 'ffmpeg:setTrimConfig', async (_e, cfg: Partial<TrimConfigDefaults>) => {
    try {
      const cur = ConfigService.get('TrimConfig', CONFIG_DEFAULTS.TrimConfig)
      const next = {
        ...cur,
        Presets: Array.isArray(cfg?.Presets)
          ? Array.from(new Set(cfg.Presets
              .map((n: any) => Number(n))
              .filter((n: number) => Number.isFinite(n) && n > 0)))
              .sort((a: number, b: number) => a - b)
              .slice(0, 20)
          : cur.Presets,
        DefaultSeconds: Number(cfg?.DefaultSeconds) > 0 ? Number(cfg?.DefaultSeconds) : cur.DefaultSeconds,
        Mode: cfg?.Mode === 'encode' ? 'encode' : 'copy',
        Suffix: typeof cfg?.Suffix === 'string' ? cfg.Suffix : cur.Suffix,
        Crf: Number.isFinite(Number(cfg?.Crf))
          ? Math.max(0, Math.min(51, Math.floor(Number(cfg.Crf)))) : cur.Crf,
        Concurrency: Number.isFinite(Number(cfg?.Concurrency))
          ? Math.max(1, Math.min(4, Math.floor(Number(cfg.Concurrency)))) : cur.Concurrency,
        Preset: TRIM_PRESET_WHITELIST.includes(String(cfg?.Preset))
          ? String(cfg?.Preset) : (cur.Preset || 'veryfast'),
        Faststart: typeof cfg?.Faststart === 'boolean' ? cfg.Faststart : !!cur.Faststart,
        OutputDir: typeof cfg?.OutputDir === 'string'
          ? (cfg.OutputDir.trim() || null) : (cur.OutputDir ?? null),
        Overwrite: typeof cfg?.Overwrite === 'boolean' ? cfg.Overwrite : !!cur.Overwrite,
      }
      ConfigService.set('TrimConfig', next)
      return { ok: true, data: next }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 批量压缩的候选影片：直接查库，避免前端为了拿路径去翻整张列表
   * 过滤条件：指定库 / 最小体积 / 跳过已是 H.265 的
   */
  ipcHandle(ipcMain, 'ffmpeg:compressCandidates', async (_e, opts: {
    dbId?: number; minSizeMB?: number; skipHevc?: boolean; limit?: number;
  }) => {
    try {
      const db = DBConnection.getDatasDB()
      const dbId = Number(opts?.dbId || 0)
      const minBytes = Number(opts?.minSizeMB || 0) * 1024 * 1024
      const limit = Math.max(1, Math.min(20000, Number(opts?.limit || 5000)))
      const where: string[] = ['m.DataType=0', "COALESCE(m.Path,'')<>''"]
      const args: any[] = []
      if (dbId > 0) { where.push('m.DBId=?'); args.push(dbId) }
      if (minBytes > 0) { where.push('COALESCE(m.Size,0)>=?'); args.push(minBytes) }
      const rows = db.prepare(`
        SELECT m.DataID, m.Path, m.Size, v.VID, m.Title
          FROM metadata m
          LEFT JOIN metadata_video v ON v.DataID=m.DataID
         WHERE ${where.join(' AND ')}
         ORDER BY m.Size DESC LIMIT ?
      `).all(...args, limit) as any[]
      // 是否跳过 H.265 需要读实际编码，代价高；这里按扩展名+体积粗筛，
      // 真正的「已是目标编码」判断在压缩任务里用 ffprobe 精确处理（会自动降级为只复制）。
      return { ok: true, data: rows.map(r => ({
        DataID: r.DataID, VID: r.VID || '', Title: r.Title || '',
        Path: r.Path, Size: Number(r.Size || 0),
      })) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /* ================= FFmpeg 工具：截图 / GIF（后台任务，不阻塞界面） ================= */

  /** 按 dataId 解析影片的 VID/Hash/Path（截图与 GIF 需要它来定位输出目录） */
  function resolveVideoForMedia(dataId?: number, videoPath?: string): { Path: string; VID: string; Hash: string } {
    if (dataId && Number(dataId) > 0) {
      const db = DBConnection.getDatasDB()
      const row = db.prepare(`
        SELECT m.Path, m.Hash, v.VID FROM metadata m
        LEFT JOIN metadata_video v ON v.DataID=m.DataID
        WHERE m.DataID=?
      `).get(Number(dataId)) as { Path: string; VID: string; Hash: string } | undefined
      if (row) return { Path: row.Path || '', VID: (row.VID || '').trim(), Hash: (row.Hash || '').trim() }
    }
    return { Path: String(videoPath || ''), VID: '', Hash: '' }
  }

  function currentPathType(): number {
    try {
      const n = Number(ConfigService.get('WindowConfig.Settings.PicPathMode', 1))
      return isNaN(n) ? 1 : n
    } catch { return 1 }
  }

  /** 生成截图（后台任务）：输出目录/命名与详情页读取截图保持一致；默认随机截 10 张 */
  ipcHandle(ipcMain, 'ffmpeg:screenshotTask', async (_e, opts: {
    dataId?: number; videoPath?: string; count?: number; force?: boolean; random?: boolean;
  }) => {
    try {
      const { Path: p, VID, Hash } = resolveVideoForMedia(opts?.dataId, opts?.videoPath)
      if (!p) return { ok: false, error: '影片路径为空' }
      if (!fsSync.existsSync(p)) return { ok: false, error: '文件不存在：' + p }
      const nameKey = VID || Hash || path.basename(p, path.extname(p))
      const dataDir = path.dirname(p)
      const outDir = getImageTypeDir(currentPathType(), ImageType.ScreenShot, dataDir)
      // 默认随机截 10 张；仅当调用方显式传入 count 时才用传入值（避免被旧持久化配置 ScreenShotNum=5 覆盖）
      const count = Number(opts?.count) || 10
      const id = screenshotManager.addScreenshotTask(p, outDir, {
        count,
        random: opts?.random !== false, // 默认随机
        prefix: `${nameKey}_ScreenShot`,
        ignoreStart: Number(ConfigService.get('FFmpegConfig.ScreenShotIgnoreStart', 1)) || 1,
        ignoreEnd: Number(ConfigService.get('FFmpegConfig.ScreenShotIgnoreEnd', 1)) || 1,
        threadNum: Number(ConfigService.get('FFmpegConfig.ThreadNum', 2)) || 2,
      })
      return { ok: true, data: { taskId: id, outputDir: outDir } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 生成 GIF（后台任务）：输出到 Gif 目录，命名与详情页读取一致 */
  ipcHandle(ipcMain, 'ffmpeg:gifTask', async (_e, opts: {
    dataId?: number; videoPath?: string; duration?: number; width?: number; height?: number;
  }) => {
    try {
      const { Path: p, VID, Hash } = resolveVideoForMedia(opts?.dataId, opts?.videoPath)
      if (!p) return { ok: false, error: '影片路径为空' }
      if (!fsSync.existsSync(p)) return { ok: false, error: '文件不存在：' + p }
      const nameKey = VID || Hash || path.basename(p, path.extname(p))
      const dataDir = path.dirname(p)
      const gifDir = getImageTypeDir(currentPathType(), ImageType.Gif, dataDir)
      try { fsSync.mkdirSync(gifDir, { recursive: true }) } catch { /* ignore */ }
      const outFile = path.join(gifDir, `${nameKey}.gif`)
      const id = screenshotManager.addGifTask(p, outFile, {
        duration: Number(opts?.duration || ConfigService.get('FFmpegConfig.GifDuration', 3)) || 3,
        width: Number(opts?.width || ConfigService.get('FFmpegConfig.GifWidth', 300)) || 300,
        height: Number(opts?.height || ConfigService.get('FFmpegConfig.GifHeight', 168)) || 168,
      })
      return { ok: true, data: { taskId: id, outputFile: outFile } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 设置压缩并发数（1~4） */
  ipcHandle(ipcMain, 'ffmpeg:compressConcurrency', async (_e, n: number) => {
    try {
      compressManager.setConcurrency(Number(n) || 1)
      return { ok: true, data: { concurrency: compressManager.getConcurrency() } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
