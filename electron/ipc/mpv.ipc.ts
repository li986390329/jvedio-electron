/* ============================================================
   mpv.ipc.ts — 控制层（透明 overlay 窗口）↔ mpv 内核的桥
   ------------------------------------------------------------
   渲染层只通过本文件的通道操作 mpv，不直接接触进程与管道：
     - invoke 类：加载 / 播放 / 暂停 / seek / 音量 / 倍速 / 停止 / 字幕
     - push 类：mpv 的属性变化与事件由主进程转发到控制层窗口
   ============================================================ */
import type { IpcMain, BrowserWindow } from 'electron';
import * as Mpv from '../services/mpv-service';
import { logService } from '../services/log-service';
import { ipcHandle } from '../utils/ipc-utils'

export function registerMpvIpc(
  ipcMain: IpcMain,
  getOverlay: () => BrowserWindow | null
): void {
  const push = (channel: string, payload: any): void => {
    try {
      const w = getOverlay();
      if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
    } catch { /* 窗口已销毁等场景静默忽略 */ }
  };

  // mpv → 控制层：属性变化（time-pos / duration / pause / eof-reached …）
  Mpv.onProp((name, value) => push('mpv:prop', { name, value }));
  // mpv → 控制层：原始事件（播放开始、文件加载、结束等）
  Mpv.onEvent((ev) => push('mpv:event', ev));

  ipcHandle(ipcMain, 'mpv:ready', async () => ({
    ok: Mpv.mpvAvailable(),
    running: Mpv.isRunning(),
  }));

  ipcHandle(ipcMain, 'mpv:load', async (_e, p: {
    path: string; dataId?: number; dbId?: number;
    startSec?: number; durationSec?: number;
  }) => {
    try {
      const file = String(p?.path || '');
      // 诊断：确认控制层的加载请求是否到达主进程、此刻 mpv 是否在跑
      logService.info('MpvIPC', `mpv:load 收到 file=${file} running=${Mpv.isRunning()}`);
      const ok = await Mpv.loadFile({
        path: file,
        dataId: Number(p?.dataId || 0),
        dbId: Number(p?.dbId || 0),
        startSec: Number(p?.startSec || 0),
        durationSec: Number(p?.durationSec || 0),
      });
      logService.info('MpvIPC', `mpv:load 结果 ok=${ok}`);
      return { ok };
    } catch (e: any) {
      logService.warn('MpvIPC', `mpv:load 异常：${e?.message || e}`);
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcHandle(ipcMain, 'mpv:play', async () => { await Mpv.play(); return { ok: true }; });
  ipcHandle(ipcMain, 'mpv:pause', async () => { await Mpv.pause(); return { ok: true }; });
  ipcHandle(ipcMain, 'mpv:toggle', async () => { await Mpv.togglePause(); return { ok: true }; });

  ipcHandle(ipcMain, 'mpv:seek', async (_e, p: { sec: number; mode?: 'absolute' | 'relative' }) => {
    await Mpv.seek(Number(p?.sec || 0), p?.mode === 'relative' ? 'relative' : 'absolute');
    return { ok: true };
  });

  ipcHandle(ipcMain, 'mpv:volume', async (_e, v: number) => {
    await Mpv.setVolume(Number(v)); return { ok: true };
  });
  ipcHandle(ipcMain, 'mpv:mute', async (_e, m: boolean) => {
    await Mpv.setMuted(!!m); return { ok: true };
  });
  ipcHandle(ipcMain, 'mpv:speed', async (_e, r: number) => {
    await Mpv.setSpeed(Number(r)); return { ok: true };
  });

  /** 停止播放并释放文件句柄（截断 / 移动文件前必须调用） */
  ipcHandle(ipcMain, 'mpv:stop', async () => { await Mpv.stop(); return { ok: true }; });

  /** 加载外挂字幕（mpv 原生渲染，支持 ASS 特效） */
  ipcHandle(ipcMain, 'mpv:subtitle', async (_e, file: string) => {
    await Mpv.addSubtitle(String(file)); return { ok: true };
  });

  /**
   * 主动拉取当前状态（pause / volume / mute / speed / time-pos / duration）。
   * 【为什么必须有它】observe_property 只在值**变化**时推送，而 mpv 默认就是
   * pause=false；再者控制层 overlay 窗口是在 mpv 启动**之后**才创建的，
   * 启动阶段那批"初始值推送"没有任何接收方，会被直接丢弃。
   * 于是 UI 挂载后永远看不到初始播放态 → 中间那个大播放键一直挂着。
   */
  ipcHandle(ipcMain, 'mpv:state', async () => {
    if (!Mpv.isRunning()) return { ok: false, error: 'mpv 未运行' };
    const get = async (n: string): Promise<any> => {
      try { return await Mpv.getProp(n); } catch { return undefined; }
    };
    const [paused, volume, mute, speed, timePos, duration] = await Promise.all([
      get('pause'), get('volume'), get('mute'),
      get('speed'), get('time-pos'), get('duration'),
    ]);
    return {
      ok: true,
      data: {
        paused: !!paused,
        volume: typeof volume === 'number' ? volume : undefined,
        mute: !!mute,
        speed: typeof speed === 'number' ? speed : undefined,
        // 空闲（还没加载文件）时 mpv 会返回 property unavailable → undefined
        timePos: typeof timePos === 'number' ? timePos : undefined,
        duration: typeof duration === 'number' ? duration : undefined,
      },
    };
  });

  /** 设置 UI 相关属性（白名单：字幕 sub-* 与视频避让边距 video-margin-ratio-*） */
  ipcHandle(ipcMain, 'mpv:setProp', async (_e, p: { name: string; value: any }) => {
    const n = String(p?.name || '');
    // 【注意】避让边距的正确属性名是 video-margin-ratio-bottom（0~1，占窗口高度的比例）。
    // 早期版本误用了并不存在的 video-margins-b，mpv 直接拒绝（property not found），
    // 画面因此从未避让过底部控制栏。
    if (!/^(sub-(visibility|delay|pos|scale|font|color)|video-margin-ratio-(top|bottom|left|right))$/.test(n)) {
      return { ok: false, error: '不允许设置该属性' };
    }
    try {
      await Mpv.setProp(n, p?.value);
      return { ok: true };
    } catch (e: any) {
      const msg = e?.message || String(e);
      logService.warn('MpvIPC', `setProp ${n} 失败：${msg}`);
      return { ok: false, error: msg };
    }
  });

  /** 取当前位置/时长快照（不打扰 mpv，读的是最后一次观察值） */
  ipcHandle(ipcMain, 'mpv:snapshot', async () => ({ ok: true, data: Mpv.snapshot() }));
}
