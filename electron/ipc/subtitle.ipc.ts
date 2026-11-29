// subtitle.ipc.ts —— 离线中文字幕生成
// 暴露到 preload: api.subtitle.*
import type { IpcMain } from 'electron'
import { BrowserWindow, dialog, shell } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { DBConnection } from '../db/connection'
import { HAS_PATH_SQL } from '../db/video-scope'
import { generateSubtitle, checkEnv, defaultOutputPath } from '../services/subtitle-service'
import { modelDir, resolveAsrExe, resolveAsrModel } from '../services/subtitle/subtitle-config'
import { asrRoot } from '../services/subtitle/engine-locate'
import { engineDiagnosticsAsync } from '../services/subtitle/engine-diagnostics'
import { installEngineFromZip } from '../services/subtitle/engine-zip'
import {
  setupOfflineTranslate, setupNllbTranslate, resolveNllbModelDir,
} from '../services/subtitle/engine-translate'
import { MODEL_CATALOG, MODEL_PAGE_URL } from '../services/subtitle/engine-catalog'
import { subtitleManager, markSubtitleGenerated, setFileEventForwarder } from '../services/task/subtitle-manager'
import { ConfigService } from '../services/config-service'
import { logService } from '../services/log-service'
import { ipcHandle } from '../utils/ipc-utils'

function push(win: BrowserWindow | null, channel: string, payload: unknown): void {
  try {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  } catch { /* 窗口已销毁 */ }
}

/** 按 DataID 取本地路径（批量生成时前端只持有 DataID） */
function pathsOf(dataIds: number[]): { dataId: number; videoPath: string }[] {
  const ids = (dataIds || []).map(Number).filter(n => !isNaN(n) && n > 0)
  if (!ids.length) return []
  try {
    const db = DBConnection.getDatasDB()
    const ph = ids.map(() => '?').join(',')
    const rows = db.prepare(
      `SELECT DataID, Path FROM metadata WHERE DataID IN (${ph})
         AND ${HAS_PATH_SQL('')}`,
    ).all(...ids) as { DataID: number; Path: string }[]
    return rows.map(r => ({ dataId: Number(r.DataID), videoPath: String(r.Path) }))
  } catch {
    return []
  }
}

export function registerSubtitleIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null): void {
  // ---- 事件转发到渲染进程（只绑一次，用静态标记防重复注册）----
  const g = globalThis as any
  if (!g.__subtitleHooksBound) {
    g.__subtitleHooksBound = true
    subtitleManager.onTaskProgress = (s) => {
      push(getMainWindow(), 'subtitle:progress', s)
    }
    subtitleManager.onTaskDone = (s) => {
      logService.info('SubtitleIPC', `[done] ${s.title} ok=${s.success} source=${s.source} segments=${s.segments}`)
      push(getMainWindow(), 'subtitle:done', s)
    }
    // 文件翻译任务的实时事件（日志/进度）转给设置页面板内显示
    setFileEventForwarder((channel, payload) => push(getMainWindow(), channel, payload))
  }

  /** 环境自检：ffmpeg / whisper-cli / 模型是否就绪 */
  ipcHandle(ipcMain, 'subtitle:checkEnv', async () => {
    const env = await checkEnv()
    return { ok: true, data: { ...env, modelDir: modelDir() } }
  })

  /** 一次性体检：缺什么、该怎么办，全部给结论 */
  ipcHandle(ipcMain, 'subtitle:diagnose', async () => {
    try {
      // 异步体检：同步版会 spawnSync 阻塞主进程几十秒，窗口期间点不动
      return { ok: true, data: await engineDiagnosticsAsync() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 模型直链清单（设置页用） */
  ipcHandle(ipcMain, 'subtitle:models', async () => {
    try {
      return {
        ok: true,
        data: { catalog: MODEL_CATALOG, page: MODEL_PAGE_URL, dir: modelDir() },
      }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 从本地已下好的 whisper 包里提取引擎（一键就绪） */
  ipcHandle(ipcMain, 'subtitle:installEngine', async (_e, params?: { zipPath?: string }) => {
    try {
      const zipPath = String(params?.zipPath || '').trim()
      if (!zipPath) return { ok: false, error: 'zipPath 必填' }
      if (!/^whisper.*\.zip$/i.test(path.basename(zipPath))) {
        return { ok: false, error: '看起来不是 whisper.cpp 的预编译包，请选择形如 whisper-bin-x64.zip 的文件' }
      }
      const r = installEngineFromZip(zipPath)
      logService.info('SubtitleIPC', `[installEngine] ok=${r.ok} ${r.message}`)
      return { ok: r.ok, data: r, error: r.ok ? '' : r.message }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 设置 ASR 根目录 / 模型目录。即时落盘并回读解析结果，
   * 这样用户改完就能「重新体检」看到效果，不必等点保存。
   */
  ipcHandle(ipcMain, 'subtitle:setPaths', async (_e, params?: { asrRoot?: string; asrModelDir?: string }) => {
    try {
      const root = String(params?.asrRoot ?? '').trim()
      const modelDirInput = String(params?.asrModelDir ?? '').trim()
      if (root) {
        if (!fs.existsSync(root)) {
          return { ok: false, error: `目录不存在：${root}` }
        }
        ConfigService.set('SubtitleConfig.AsrRoot', root)
      } else {
        ConfigService.set('SubtitleConfig.AsrRoot', '')
      }
      if (params?.asrModelDir !== undefined) {
        if (modelDirInput && !fs.existsSync(modelDirInput)) {
          return { ok: false, error: `目录不存在：${modelDirInput}` }
        }
        ConfigService.set('SubtitleConfig.AsrModelDir', modelDirInput)
      }
      return {
        ok: true,
        data: {
          asrRoot: asrRoot(),
          modelDir: modelDir(),
          exe: resolveAsrExe(),
          model: resolveAsrModel(),
        },
      }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 在资源管理器中选中某个文件（引擎 / 脚本定位） */
  ipcHandle(ipcMain, 'subtitle:reveal', async (_e, filePath: string) => {
    try {
      if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath)
      else shell.showItemInFolder(app.getPath('userData'))
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 生成离线翻译脚本并写进配置 */
  ipcHandle(ipcMain, 'subtitle:setupTranslate', async () => {
    try {
      const r = setupOfflineTranslate()
      return { ok: r.ok, data: r, error: r.ok ? '' : r.message }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 任务列表（进行中 + 历史） */
  ipcHandle(ipcMain, 'subtitle:list', async () => {
    return { ok: true, data: subtitleManager.listSubtitleSnapshots() }
  })

  /** 单部生成（直接await结果，用于「给这部影片生成字幕」） */
  ipcHandle(ipcMain, 'subtitle:generate', async (_e, params: { videoPath: string; dataId?: number }) => {
    try {
      if (!params?.videoPath) return { ok: false, error: 'videoPath 必填' }
      const r = await generateSubtitle({ videoPath: params.videoPath, dataId: params.dataId })
      if (r.ok && params.dataId) markSubtitleGenerated(params.dataId, r.output)
      return { ok: r.ok, data: r, error: r.error }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 批量生成（入队走任务面板；dataIds 或 videoPaths 二选一） */
  ipcHandle(ipcMain, 'subtitle:batch', async (_e, params: {
    dataIds?: number[]; videoPaths?: string[];
  }) => {
    try {
      const fromIds = Array.isArray(params?.dataIds) && params.dataIds.length
        ? pathsOf(params.dataIds)
        : []
      const fromPaths = (params?.videoPaths || [])
        .filter(Boolean)
        .map(videoPath => ({ dataId: undefined, videoPath }))
      const targets = fromIds.length ? fromIds : fromPaths
      if (!targets.length) return { ok: false, error: '没有可处理的影片' }
      const ids = subtitleManager.startBatch(targets.map(t => ({
        videoPath: t.videoPath, dataId: t.dataId,
      })))
      logService.info('SubtitleIPC', `[batch] 提交 ${targets.length} 条，入队 ${ids.length} 条`)
      return { ok: true, data: { taskIds: ids, count: ids.length } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'subtitle:cancel', async (_e, params?: { taskId?: string; all?: boolean }) => {
    if (params?.all) { subtitleManager.cancelAll(); return { ok: true } }
    if (!params?.taskId) return { ok: false, error: 'taskId required' }
    return { ok: subtitleManager.cancelTask(params.taskId) }
  })

  /** 运行中调整并发（1~4，默认 1） */
  ipcHandle(ipcMain, 'subtitle:setConcurrency', async (_e, n?: number) => {
    const v = Math.max(1, Math.min(4, Math.floor(Number(n) || 1)))
    subtitleManager.setConcurrency(v)
    try { ConfigService.set('SubtitleConfig.Concurrency', v) } catch { /* 持久化失败不影响本次生效 */ }
    return { ok: true, data: { concurrency: v } }
  })

  /** 生成 NLLB 直连日译中脚本并写进配置（jpn_Jpan → zho_Hans，一步到位） */
  ipcHandle(ipcMain, 'subtitle:setupNllb', async () => {
    try {
      const r = setupNllbTranslate()
      return { ok: r.ok, data: r, error: r.ok ? '' : r.message, modelDir: resolveNllbModelDir() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 预演输出路径（UI 提示用） */
  ipcHandle(ipcMain, 'subtitle:outputPath', async (_e, videoPath: string) => {
    try {
      return { ok: true, data: defaultOutputPath(videoPath || '') }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 选已有的字幕文件（可多选）。
   * 对应「已有字幕转中文」：手上已经有一两份日文字幕，不为它再跑一次 ASR。
   */
  ipcHandle(ipcMain, 'subtitle:pickFiles', async () => {
    try {
      // 挂在窗口上弹窗才有正确归属（也避免有的平台不弹）
      const win = getMainWindow()
        || BrowserWindow.getAllWindows().find(w => !w.isDestroyed())
      if (!win) return { ok: false, error: '没有可用的窗口' }
      const r = await dialog.showOpenDialog(win, {
        title: '选择要转成中文的字幕文件',
        filters: [{ name: '字幕文件', extensions: ['srt', 'ass', 'ssa'] }],
        properties: ['openFile', 'multiSelections'],
      })
      if (r.canceled) return { ok: true, data: { files: [] as string[] } }
      return { ok: true, data: { files: r.filePaths } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 批量把字幕文件翻成中文。
   * 不再内联执行 —— 内联跑出错看不到、任务列表也不显示。改成入队 SubtitleFileTask，
   * 进度 / 日志 / 失败原因都走全局任务面板（subtitle:progress / subtitle:done）。
   */
  ipcHandle(ipcMain, 'subtitle:translateFiles', async (_e, params?: { files?: string[] }) => {
    const files = (params?.files || []).filter(Boolean)
    if (!files.length) return { ok: false, error: '没有选择文件' }
    try {
      const id = subtitleManager.startFiles(files)
      if (!id) return { ok: false, error: '任务已在队列中或无法创建' }
      logService.info('SubtitleIPC', `[translateFiles] 已入队 ${files.length} 个文件，任务 ${id}`)
      return { ok: true, data: { taskId: id } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
