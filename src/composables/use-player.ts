/* ============================================================
   usePlayer - 统一播放入口
   ------------------------------------------------------------
   集中决定「用内置播放器还是外部播放器」，调用方不用关心细节：
     - 设置项 WindowConfig.Settings.UseInternalPlayer = true  → 内置播放器窗口
     - 为 false / 内置打开失败 / 环境不支持                    → 自动回退外部播放器
     - playExternal() 无视设置，强制用外部播放器打开
   这样即便内置播放器尚未完善或某个格式不支持，也随时能走外部通路播放。
   ============================================================ */
import { useApi } from './use-api';
import { runAction } from './use-async-action';

export function usePlayer() {
  const { api, hasApi } = useApi();

  /** 读取设置：是否使用内置播放器（读不到时默认 true） */
  async function preferInternal(): Promise<boolean> {
    if (!hasApi || !api?.config?.get) return true;
    try {
      const r: any = await api.config.get('WindowConfig.Settings.UseInternalPlayer');
      const v = r?.data;
      // 未落盘过配置的旧环境按「内置」处理，与新默认值保持一致
      if (v === undefined || v === null || v === '') return true;
      return v === true || v === 'true' || v === 1 || v === '1';
    } catch {
      return true;
    }
  }

  /** 用内置播放器打开（失败返回 false，由调用方回退） */
  async function openInternal(path: string, dataId?: number | string): Promise<boolean> {
    if (!hasApi || !(api as any)?.window?.openPlayer) return false;
    // 失败只是「回退到外部播放器」的信号，不需要提示用户
    const r = await runAction(() => (api as any).window.openPlayer({ path, dataId }), { silent: true });
    return r.ok;
  }

  /** 用外部播放器打开（系统默认或设置里指定的播放器） */
  async function openExternal(path: string): Promise<boolean> {
    if (!hasApi || !path) return false;
    try {
      // 走 player:playExternal：与设置解耦，一定是外部通路
      if (api?.player?.playExternal) {
        const r: any = await api.player.playExternal(path);
        if (r?.ok) return true;
      }
      const ok = await api.videoOps?.play?.(path);
      return !!ok;
    } catch {
      return false;
    }
  }

  /**
   * 播放视频：自动选择内置/外部播放器。
   *
   * 【已看不在这里写】用户定义：只有「打开过播放窗口且播放进度不为 0」才算已看。
   * 打开窗口（或退回外部播放器）时还没起播，此刻标记会把「点开就关」也算成看过。
   * 真正的写入在主进程 mpv-service.flushProgress()：观察到 lastPos>0 才调一次，
   * 再由主窗口广播 video:watched 就地更新角标。
   *
   * @param path   本地视频绝对路径
   * @param dataId 库内 DataID（传给播放器窗口写播放记录 / 续播进度）
   */
  async function play(path: string, dataId?: number | string): Promise<boolean> {
    if (!path) return false;

    let ok = false;
    if (await preferInternal()) {
      ok = await openInternal(path, dataId);
      // 内置不可用（老版本 / 窗口创建失败）→ 静默回退外部，保证一定能播
      if (!ok) ok = await openExternal(path);
    } else {
      ok = await openExternal(path);
    }

    return ok;
  }

  /** 强制用外部播放器打开（右键菜单 / 播放器内降级按钮） */
  async function playExternal(path: string, dataId?: number | string): Promise<boolean> {
    const ok = await openExternal(path);
    return ok;
  }

  return { play, playExternal, openInternal, openExternal, preferInternal };
}
