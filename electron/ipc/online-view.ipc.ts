// 「在线片源 → 程序内观看」独立窗口 IPC（2026-11-10 简化版）
// 观看窗口是普通 BrowserWindow：系统标题栏自带关闭/最小化，「返回」天然成立，
// 因此不再需要 attach/bounds/visible/detach/load/command 那套视图同步通道。
// 渲染层只有两个动作：open（开/聚焦窗口并导航）与 openExternal（兜底浏览器）。
import { shell } from 'electron'
import type { IpcMain } from 'electron'
import { onlineWatchService } from '../services/online-view.service'
import { logService } from '../services/log-service'
import { ipcHandle } from '../utils/ipc-utils'

export function registerOnlineViewIpc(ipcMain: IpcMain): void {
  // 打开（或聚焦）观看窗口并加载目标站点地址
  // 【信封】service 的返回值必须包进 data —— 之前直接裸返回 {ok:true}，
  // 渲染层 runActionData 取 data 得到 undefined → 误判失败 → 程序内窗口
  // 刚打开、系统浏览器又被打开一次（双开）。
  ipcHandle(ipcMain, 'onlinewatch:open', async (_e, params?: {
    url?: string; name?: string;
  }) => {
    const url = String(params?.url || '').trim()
    if (!url) return { ok: false, error: 'url required' }
    try {
      const r = await onlineWatchService.open(url, String(params?.name || ''))
      return r.ok ? { ok: true, data: r } : { ok: false, error: r.error || '打开失败' }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 兜底出口：站点窗口内打不开时交给系统浏览器
  ipcHandle(ipcMain, 'onlinewatch:openExternal', async (_e, url?: string) => {
    const target = String(url || '').trim()
    if (!/^https?:\/\//i.test(target)) return { ok: false, error: '非法地址' }
    try {
      await shell.openExternal(target)
      return { ok: true }
    } catch (e: any) {
      logService.warn('OnlineWatch', `外部打开失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
