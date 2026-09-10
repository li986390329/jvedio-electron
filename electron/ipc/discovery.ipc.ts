// 「发现」栏目 IPC
// 渲染进程通过 api.discovery.* 调用（preload 已暴露）
import type { BrowserWindow, IpcMain } from 'electron'
import { discoveryService } from '../services/discovery-service'
import { logService } from '../services/log-service'

/** 头像批量补全的取消控制器 */
let avatarController: AbortController | null = null

export function registerDiscoveryIpc(
  ipcMain: IpcMain,
  getMainWindow: () => BrowserWindow | null = () => null,
): void {
  const emit = (channel: string, data: any): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, data)
  }

  /**
   * 演员排行榜（JavLibrary /cn/star_mostfav.php）
   * @param params.force   true 强制重新抓取（忽略缓存）
   * @param params.baseUrl 覆盖站点根地址
   */
  ipcMain.handle('discovery:actorRanking', async (_e, params?: { force?: boolean; baseUrl?: string }) => {
    try {
      const data = await discoveryService.getActorRanking(params || {})
      return { ok: true, data }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 影片榜单（高评价 /cn/vl_bestrated.php、新发行 /cn/vl_newrelease.php）
   * @param params.kind 'bestRated' | 'newRelease'
   * @param params.mode 'month'=上个月 / 'all'=全部
   * @param params.page 页码，从 1 起
   */
  ipcMain.handle('discovery:videoRanking', async (_e, params?: {
    kind?: 'bestRated' | 'newRelease'; mode?: 'month' | 'all';
    page?: number; force?: boolean; baseUrl?: string;
  }) => {
    try {
      const data = await discoveryService.getVideoRanking(params || {})
      return { ok: true, data }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 单个演员头像：本地优先，本地缺失则从演员数据源抓取并落盘
   * @param params.name      演员名
   * @param params.remoteUrl 榜单页远程头像地址（兜底候选）
   */
  ipcMain.handle('discovery:actorAvatar', async (
    _e, params?: { name?: string; remoteUrl?: string },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    const name = String(params?.name || '').trim()
    if (!name) return { ok: false, error: '演员名为空' }
    try {
      const data = await discoveryService.fetchActorAvatar({ name, remoteUrl: params?.remoteUrl })
      return { ok: true, data }
    } catch (e: any) {
      logService.warn('DiscoveryIPC', `[actorAvatar] ${name} 失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 批量补全头像（榜单加载后由 UI 主动调用，逐个从演员数据源补齐）
   * 通过 discovery:avatarProgress 实时推送：{ name, ok, localAvatarPath, current, total }
   */
  ipcMain.handle('discovery:actorAvatars', async (
    _e, params?: { names?: { name: string; remoteUrl?: string }[] },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    const items = (params?.names || []).filter(x => x && String(x.name || '').trim())
    if (!items.length) return { ok: true, data: { total: 0, success: 0, failed: 0, results: [] } }
    try {
      const ctrl = new AbortController()
      avatarController = ctrl
      const results: any[] = []
      let success = 0, failed = 0
      for (let i = 0; i < items.length; i++) {
        if (ctrl.signal.aborted) break
        const it = items[i]
        emit('discovery:avatarProgress', { name: it.name, current: i + 1, total: items.length, phase: 'fetch' })
        try {
          const r = await discoveryService.fetchActorAvatar({
            name: it.name, remoteUrl: it.remoteUrl, signal: ctrl.signal,
          })
          success++
          results.push({ ...r, ok: true })
          emit('discovery:avatarProgress', {
            name: it.name, current: i + 1, total: items.length, phase: 'item', ok: true,
            localAvatarPath: r.localAvatarPath, actorId: r.actorId, inLibrary: r.inLibrary,
          })
        } catch (e: any) {
          failed++
          results.push({ name: it.name, ok: false, error: e?.message || String(e) })
          emit('discovery:avatarProgress', {
            name: it.name, current: i + 1, total: items.length, phase: 'item', ok: false,
            error: e?.message || String(e),
          })
        }
      }
      const canceled = ctrl.signal.aborted
      emit('discovery:avatarProgress', {
        phase: canceled ? 'canceled' : 'done', total: items.length,
        current: results.length, success, failed,
      })
      return { ok: true, data: { total: items.length, success, failed, canceled, results } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    } finally {
      avatarController = null
    }
  })

  /** 取消正在进行的头像批量补全 */
  ipcMain.handle('discovery:cancelAvatars', async (): Promise<{ ok: boolean }> => {
    avatarController?.abort()
    return { ok: true }
  })

  /** 当前生效的 JavLibrary 站点地址（供 UI 展示来源） */
  ipcMain.handle('discovery:libraryBaseUrl', async () => {
    try {
      return { ok: true, data: discoveryService.getLibraryBaseUrl() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
