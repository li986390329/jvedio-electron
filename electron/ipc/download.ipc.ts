// download.ipc.ts：下载 IPC（download:image / download:queue / download:status / download:cancel / download:file）
import type { BrowserWindow, IpcMain } from 'electron'
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { downloadService } from '../services/download-service'
import { downloadManager } from '../services/task/download-manager'
import { HttpClient } from '../utils/http-client'
import { ipcHandle } from '../utils/ipc-utils'

/** 给外链下载落盘：封面按 vid 进图片目录、其它进 userData/web-downloads */
function webDownloadDir(): string {
  return path.join(app.getPath('userData'), 'web-downloads')
}

export function registerDownloadIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null = () => null): void {
  // 下载单张图片（快速）
  ipcHandle(ipcMain, 'download:image', async (_e, params: {
    url: string; savePath?: string; vid?: string; hash?: string; imageType?: number; skipExist?: boolean;
  }) => {
    try {
      if (!params?.url) return { ok: false, error: 'url required' }
      const ok = await downloadService.downloadImage({
        url: params.url,
        savePath: params.savePath,
        vid: params.vid,
        hash: params.hash,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        imageType: params.imageType as any,
        skipExist: params.skipExist ?? true
      })
      return { ok, data: ok }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 加入下载队列
  ipcHandle(ipcMain, 'download:queue', async (_e, params: {
    url: string; savePath?: string; vid?: string; hash?: string; imageType?: number;
  }) => {
    try {
      if (!params?.url) return { ok: false, error: 'url required' }
      const id = downloadService.queueImageDownload({
        url: params.url, savePath: params.savePath, vid: params.vid, hash: params.hash,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        imageType: params.imageType as any
      })
      return { ok: true, data: { taskId: id } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 下载进度广播（轮询 → 事件）
  ipcHandle(ipcMain, 'download:list', async () => {
    try {
      return { ok: true, data: downloadService.listTasks() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 取消任务
  ipcHandle(ipcMain, 'download:cancel', async (_e, taskId: string) => {
    try {
      if (!taskId) return { ok: false, error: 'taskId required' }
      const ok = downloadService.cancelTask(taskId)
      return { ok: true, data: ok }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 等待单个任务完成
  ipcHandle(ipcMain, 'download:wait', async (_e, params: { taskId: string; timeoutMs?: number }) => {
    try {
      if (!params?.taskId) return { ok: false, error: 'taskId required' }
      const ok = await downloadService.waitForTask(params.taskId, params.timeoutMs)
      return { ok: true, data: ok }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 下载任意外链文件到本地（封面 / 预告片等）：用浏览器栈代理，自动带 Referer
  // 【T1b】预告片内嵌播放也复用此通道：渲染层 <video> 直连墙外 CDN 会被 GFW 重置 /
  // 被防盗链 403，改由主进程经代理落盘后用 file:// 播放，稳定且能拖动进度。
  // 因此这里要保证：① 落盘文件带正确扩展名（否则 Chromium 认不出容器）
  //                ② 同名文件已缓存则直接复用（播放/下载共用一份，秒开、不重复吃流量）
  ipcHandle(ipcMain, 'download:file', async (_e, params: {
    url: string; name?: string; vid?: string; subDir?: string; timeout?: number; skipExist?: boolean;
  }) => {
    try {
      if (!params?.url) return { ok: false, error: 'url required' }
      // URL pathname 的最后一段通常就是带扩展名的真实文件名
      let urlBase = ''
      try { urlBase = path.basename(new URL(params.url).pathname) } catch { /* magnet 等无 pathname */ }
      let safeName = String(params.name || urlBase || 'file')
        .replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120)
      // 调用方常传中文标题当 name（无扩展名）→ 从 URL 补一个，避免下载出「无后缀」文件
      if (!/\.[a-z0-9]{2,5}$/i.test(safeName)) {
        const m = /\.([a-z0-9]{2,5})(?:\?|#|$)/i.exec(urlBase || params.url)
        if (m) safeName = `${safeName}.${m[1].toLowerCase()}`
      }
      const dir = params.subDir
        ? path.join(webDownloadDir(), params.subDir)
        : webDownloadDir()
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const savePath = path.join(dir, safeName)
      // 已缓存且非空 → 直接复用（默认开；skipExist:false 可强制重下）
      if (params.skipExist !== false && fs.existsSync(savePath) && fs.statSync(savePath).size > 0) {
        return { ok: true, data: savePath }
      }
      // 【⑯】网页另存接入真进度：按 url 节流（≥300ms）推 download:fileProgress，
      // 渲染层下载按钮显示百分比（total 未知时给已下载字节数）
      const nameForProgress = safeName
      let lastSentAt = 0
      const ok = await HttpClient.download(params.url, savePath, {
        timeout: params.timeout ?? 60,
        onProgress: (loaded, total) => {
          const now = Date.now()
          if (now - lastSentAt < 300 && loaded < (total || Infinity)) return
          lastSentAt = now
          try {
            const w = getMainWindow()
            if (w && !w.isDestroyed()) w.webContents.send('download:fileProgress', { url: params.url, name: nameForProgress, loaded, total })
          } catch { /* 推送失败不影响下载 */ }
        },
      })
      if (!ok) return { ok: false, error: '下载失败或文件为空' }
      return { ok: true, data: savePath }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 后台定时推送下载进度
  const win = getMainWindow()
  if (win) {
    let timer: NodeJS.Timeout | null = null
    const startTimer = () => {
      if (timer) return
      timer = setInterval(() => {
        const w = getMainWindow()
        if (!w || w.isDestroyed()) { if (timer) { clearInterval(timer); timer = null }; return }
        try {
          const list = downloadManager.listSnapshots()
          if (list.length > 0) w.webContents.send('download:progress', list)
        } catch {}
      }, 800)
    }
    startTimer()
  }
}
