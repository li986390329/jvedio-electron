/* ============================================================
   mpv-service.ts — 内置播放器的**播放内核**（mpv 子进程 + JSON IPC）
   ------------------------------------------------------------
   为什么换掉 Chromium 的 <video>：
     Chromium 媒体栈对大文件的 demux / 部分封装支持有限，本项目实测
     5.95GB 的 QuickTime-MOV 播放卡顿、重影，改 file:// 取数通路后仍未解决。
     mpv 走 FFmpeg 全格式 + 系统硬解（与 PotPlayer 同源技术栈），这类文件零压力。

   工作方式：
     - 主进程 spawn mpv.exe，`--wid=<播放器窗口 HWND>` 把画面嵌进 Electron 窗口
       （mpv 自建渲染子窗口，硬件加速、零拷贝）
     - 控制与状态通过 mpv 的 JSON IPC（Windows 命名管道）双向通信
     - 画面之上是 Electron 的透明控制层窗口（见 main.ts），因此播放列表、
       右键菜单、自定义功能区依旧是普通 HTML，不受内核更换影响

   职责边界：本模块只负责「让 mpv 播起来并汇报状态」，
     播放记录 / 续播进度仍然写 player-service，保持既有数据通路不变。
   ============================================================ */
import { spawn, type ChildProcess } from 'child_process';
import * as net from 'net';
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { logService } from './log-service';
import { saveProgress, addHistory } from './player-service';
import { qualifiesAsWatched, recordWatched, type WatchedState } from './watch-state.service';

/** 一次进度落盘后向主进程回报的内容（仅本模块与回调方共用，不对外导出） */
interface ProgressSavedEvent {
  path: string;
  positionSec: number;
  durationSec: number;
  finished: boolean;
  /** 本次播放会话首次「进度 >0」写下的已看状态；主进程据此广播 video:watched */
  watched?: WatchedState | null;
}

/** JSON IPC 管道名（Windows 命名管道）；带 pid 后缀避免多实例 / 残留进程抢占同名管道 */
let pipeName = '\\\\.\\pipe\\jvedio-mpv';

/** mpv 自身日志：--no-terminal 会吞掉 stderr，出问题时只能靠这份日志定位 */
function mpvLogPath(): string {
  try {
    return path.join(app.getPath('userData'), 'mpv.log');
  } catch {
    try { return path.join(app.getAppPath(), 'mpv.log'); } catch { return 'mpv.log'; }
  }
}

/** 需要持续观察的属性：UI 靠它们刷新（时间/时长/暂停态/播放结束） */
const OBSERVED_PROPS = ['time-pos', 'duration', 'pause', 'eof-reached', 'volume', 'mute', 'speed'];

let proc: ChildProcess | null = null;
let sock: net.Socket | null = null;
let buf = '';
let reqId = 0;
const waiters = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
let propListener: ((name: string, value: any) => void) | null = null;
let eventListener: ((ev: any) => void) | null = null;
/** 进度写入回调（主进程注册 → 转发给主窗口，让卡片进度实时刷新） */
let progressSavedListener: ((p: ProgressSavedEvent) => void) | null = null;
/** 播放上下文变化回调（托盘等旁路观察者：换片/停止/退出时触发，取正在播放的片名） */
let contextListener: ((ctx: { path: string; dataId: number; dbId: number } | null) => void) | null = null;

/** 当前片源上下文（写播放记录/续播进度用） */
let currentCtx: { path: string; dataId: number; dbId: number } | null = null;
/** 最近一次观察到的播放状态 */
let lastPos = 0;
let lastDur = 0;
let ended = false;
/** 本次播放会话是否已经记过「已看」；每 5s 的 flush 只允许写一次，loadFile 换片时重置 */
let watchedMarked = false;
let progressTimer: NodeJS.Timeout | null = null;

/* ============ mpv.exe 定位 ============ */

/**
 * 查找 mpv.exe，优先级：
 *   环境变量 JVEDIO_MPV → 打包资源目录 → 开发目录 tools/mpv → 系统 PATH（mpv / mpv.exe）
 */
export function resolveMpvExe(): string | null {
  const envPath = String(process.env.JVEDIO_MPV || '').trim();
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidates: string[] = [];
  try {
    if (app.isPackaged) {
      // 打包后：随包分发的 resources/mpv/
      candidates.push(path.join(process.resourcesPath, 'mpv', 'mpv.exe'));
    }
    candidates.push(path.join(app.getAppPath(), 'tools', 'mpv', 'mpv.exe'));
  } catch { /* app 未就绪时忽略 */ }
  candidates.push(path.join(process.cwd(), 'tools', 'mpv', 'mpv.exe'));

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function mpvAvailable(): boolean {
  return resolveMpvExe() !== null;
}

/* ============ 进程与 IPC ============ */

/**
 * 启动 mpv 并嵌入指定窗口句柄。
 * @param hwnd 播放器窗口的原生句柄（Windows HWND）
 */
export async function startMpv(hwnd: number): Promise<boolean> {
  const exe = resolveMpvExe();
  if (!exe) {
    logService.warn('MpvService', '未找到 mpv.exe（设 JVEDIO_MPV 或放 tools/mpv/mpv.exe）');
    return false;
  }
  if (isRunning()) return true;

  // 管道名带 pid：残留进程 / 多开播放器都不会抢同一个管道
  pipeName = `\\\\.\\pipe\\jvedio-mpv-${process.pid}`;

  const args: string[] = [
    `--wid=${hwnd}`,
    `--input-ipc-server=${pipeName}`,
    // 常驻：播完不退出、空闲也保留窗口（黑屏），便于复用进程切换片源
    '--idle=yes',
    '--keep-open=yes',
    '--force-window=yes',
    // 无边框、无自带控制条（OSC）；键盘鼠标全部由 Electron 控制层接管并转发
    '--border=no',
    '--osc=no',
    '--no-terminal',
    '--input-default-bindings=no',
    '--input-cursor=no',
    // 同目录含视频名的字幕自动加载（下载的字幕与视频同基名，下次播放即生效）
    '--sub-auto=fuzzy',
    // 硬件解码：auto-safe 在不支持时自动回落软解，不会像 auto 那样直接失败
    '--hwdec=auto-safe',
    '--ontop=no',
    // mpv 自身日志（--no-terminal 吞掉了 stderr，参数错误/解码失败全靠它排查）
    `--log-file=${mpvLogPath()}`,
    '--msg-level=all=v',
  ];
  logService.info('MpvService', `spawn: ${exe} ${args.join(' ')}`);

  // 不走 utils/process-runner：那边面向「跑完就收」的命令，
  // mpv 是长期驻留进程，句柄要一直握在模块级 proc 上（IPC/退出/重启都靠它）。
  try {
    proc = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (e: any) {
    logService.error('MpvService', `spawn mpv 失败：${e?.message || e}`);
    proc = null;
    return false;
  }

  proc.on('exit', (code) => {
    logService.info('MpvService', `mpv 退出 code=${code}`);
    proc = null;
    sock = null;
    stopProgressTimer();
  });
  proc.stderr?.on('data', (d) => {
    const s = String(d).trim();
    if (s) logService.warn('MpvService', `mpv stderr: ${s.slice(0, 200)}`);
  });

  // 等管道就绪再连（mpv 启动到建管道有几十毫秒）
  const ok = await connectIpc();
  if (!ok) {
    logService.error('MpvService', '连接 mpv JSON IPC 失败');
    return false;
  }
  await observeProps();
  startProgressTimer();
  logService.info('MpvService', `mpv 就绪：${exe}（wid=${hwnd}）`);
  return true;
}

/** 连上命名管道（带重试） */
function connectIpc(retry = 20): Promise<boolean> {
  return new Promise((resolve) => {
    const attempt = (left: number): void => {
      const s = net.connect(pipeName);
      let settled = false;
      const done = (v: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      s.on('connect', () => {
        sock = s;
        buf = '';
        s.on('data', onIpcData);
        s.on('error', () => { sock = null; });
        s.on('close', () => { sock = null; });
        done(true);
      });
      s.on('error', () => {
        try { s.destroy(); } catch { /* ignore */ }
        if (left <= 0) return done(false);
        setTimeout(() => attempt(left - 1), 100);
      });
    };
    attempt(retry);
  });
}

/** 逐行解析 mpv 的 JSON 输出：响应回调 / 事件分发 */
function onIpcData(chunk: Buffer): void {
  buf += chunk.toString('utf8');
  let idx = buf.indexOf('\n');
  while (idx >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    idx = buf.indexOf('\n');
    if (!line) continue;
    let msg: any;
    try { msg = JSON.parse(line); } catch { continue; }

    if (msg && typeof msg === 'object') {
      if ('request_id' in msg) {
        const w = waiters.get(Number(msg.request_id));
        if (w) {
          waiters.delete(Number(msg.request_id));
          if (msg.error && msg.error !== 'success') w.reject(new Error(String(msg.error)));
          else w.resolve(msg.data);
        }
      } else if (msg.event) {
        if (msg.event === 'property-change') {
          const name = String(msg.name || '');
          const value = msg.data;
          // 本地缓存常用值，供进度上报使用
          if (name === 'time-pos') lastPos = Number(value) || 0;
          else if (name === 'duration') lastDur = Number(value) || 0;
          else if (name === 'eof-reached') ended = !!value;
          try { propListener?.(name, value); } catch { /* ignore */ }
        } else if (msg.event === 'file-loaded') {
          // 文件打开完成：此刻时间轴才就绪，做续播 seek 才不会报错
          flushPendingSeek();
        }
        try { eventListener?.(msg); } catch { /* ignore */ }
      }
    }
  }
}

/** 发一条命令；awaitResult=false 时不等待返回。
 *  参数允许 number：mpv 部分命令（如 observe_property 的 ID、seek 的秒数）要求整数，
 *  传字符串会被当作类型错误拒绝（且 observe 失败是静默的，表现为"永远收不到属性推送"）。 */
export function command(cmd: (string | number)[], awaitResult = true): Promise<any> {
  if (!sock) return Promise.reject(new Error('mpv 未连接'));
  const id = ++reqId;
  const payload = JSON.stringify({ command: cmd, request_id: id, async: !awaitResult }) + '\n';
  return new Promise((resolve, reject) => {
    if (awaitResult) {
      waiters.set(id, { resolve, reject });
      // 超时保护：mpv 长时间不回（如 seek 大文件）不要让调用方永久挂起
      setTimeout(() => {
        if (waiters.has(id)) {
          waiters.delete(id);
          reject(new Error('mpv 命令超时：' + cmd.join(' ')));
        }
      }, 10000);
    }
    try {
      sock?.write(payload);
    } catch (e: any) {
      waiters.delete(id);
      reject(e);
      return;
    }
    if (!awaitResult) resolve(undefined);
  });
}

export function setProp(name: string, value: any): Promise<any> {
  return command(['set_property', name, value]);
}
export function getProp(name: string): Promise<any> {
  return command(['get_property', name]);
}

async function observeProps(): Promise<void> {
  for (let k = 0; k < OBSERVED_PROPS.length; k++) {
    const p = OBSERVED_PROPS[k];
    try {
      // 【关键】observe_property 的 ID 必须是整数：传字符串 mpv 会拒绝该命令，
      // 且失败是静默的 —— 之前一直收不到 time-pos/duration 推送就是这里造成的。
      await command(['observe_property', k + 1, p]);
      // observe 只在值【变化】时推送：mpv 默认 pause=false，加载视频时设回 false
      // 不产生变化 → UI 永远收不到初始状态（表现为中央播放键恒在、时间不同步）。
      // 因此注册观察后立即把当前值主动推一次。
      const cur = await command(['get_property', p]);
      try { propListener?.(p, cur); } catch { /* ignore */ }
    } catch { /* 单个属性失败不影响其它 */ }
  }
}

/* ============ 播放控制 ============ */

export interface LoadOptions {
  path: string;
  dataId?: number;
  dbId?: number;
  /** 续播起点秒（>0 时 seek 过去） */
  startSec?: number;
  /** 时长（已知时用于写记录，省一次探测） */
  durationSec?: number;
  /** 拉流 HTTP 头（在线正片 HLS 需 Referer/Origin；值内不得含逗号） */
  headers?: Record<string, string>
}

/**
 * 续播位置：不能紧跟 loadfile 就 seek —— 那时 mpv 还在打开文件，
 * 立刻 seek 会返回 "error running command"。改为等 mpv 抛出 file-loaded 后再跳。
 */
let pendingSeek = 0;

function flushPendingSeek(): void {
  if (pendingSeek <= 0) return;
  const t = pendingSeek;
  pendingSeek = 0;
  void command(['seek', String(t), 'absolute']).catch((e: any) => {
    logService.warn('MpvService', `续播 seek 失败：${e?.message || e}`);
  });
}

/** 加载并播放一个本地文件 */
export async function loadFile(o: LoadOptions): Promise<boolean> {
  if (!isRunning()) return false;
  const p = String(o?.path || '');
  if (!p) return false;
  currentCtx = { path: p, dataId: Number(o.dataId || 0), dbId: Number(o.dbId || 0) };
  ended = false;
  // 【关键】换片必须清掉上一部残留的 time-pos：否则新片刚 loadfile（还没起播）
  // 就带着旧的 lastPos>0，会被误判为「已看过」。续播 seek 会在 file-loaded 后
  // 由 mpv 重新推 time-pos，不依赖这里的旧值。
  lastPos = 0;
  lastDur = 0;
  watchedMarked = false;
  try {
    // 【字幕串载修复】mpv 常驻进程中 sub-add 过的外部字幕会进 external-files，
    // loadfile 换片时 mpv 会把它们重新挂到新视频上（上一个视频的字幕串到下一个）。
    // 用 file-local 选项清空本轮的外部字幕列表 —— 新视频只挂自己的字幕。
    // file-local options：external-files 清空 + 拉流头（正片 HLS 用）
    const fileOpts = ['external-files=']
    if (o.headers && Object.keys(o.headers).length) {
      const fields = Object.entries(o.headers).map(([k, v]) => `${k}:${v}`).join(',')
      fileOpts.push(`http-header-fields=${fields}`)
    }
    await command(['loadfile', p, 'replace', -1, fileOpts.join(',')]);
  } catch (e: any) {
    logService.warn('MpvService', `loadfile 失败：${e?.message || e}`);
    return false;
  }
  // 续播 seek 延后到 file-loaded（见 flushPendingSeek）
  pendingSeek = o.startSec && o.startSec > 0 ? Number(o.startSec) : 0;
  try { await setProp('pause', false); } catch { /* ignore */ }
  // 写播放记录（与 <video> 时代一致：加载成功即算看过一次）
  addHistory(p, currentCtx.dataId, currentCtx.dbId, '', '', Number(o.durationSec || 0));
  notifyContextChange();
  return true;
}

export function play(): Promise<any> { return setProp('pause', false); }
export function pause(): Promise<any> { return setProp('pause', true); }
export function togglePause(): Promise<any> { return command(['cycle', 'pause']); }
export function seek(sec: number, mode: 'absolute' | 'relative' = 'absolute'): Promise<any> {
  return command(['seek', String(sec), mode]);
}
export function setVolume(v: number): Promise<any> { return setProp('volume', Math.max(0, Math.min(100, v))); }
export function setMuted(m: boolean): Promise<any> { return setProp('mute', !!m); }
export function setSpeed(r: number): Promise<any> { return setProp('speed', Math.max(0.1, Math.min(4, r))); }

/** 停止播放并**释放文件句柄**（截断 / 移动文件前必须先停） */
export async function stop(): Promise<void> {
  if (!isRunning()) return;
  flushProgress(false);
  try { await command(['stop']); } catch { /* ignore */ }
  currentCtx = null;
  lastPos = 0;
  notifyContextChange();
}

/** 加载外挂字幕（srt/vtt/ass；mpv 原生渲染，支持 ASS 特效） */
export function addSubtitle(file: string): Promise<any> {
  return command(['sub-add', file, 'select']);
}

/* ============ 状态与进度上报 ============ */

export function isRunning(): boolean {
  return !!sock && !!proc;
}

/** 当前播放位置 / 时长（取自最后一次属性观察，避免频繁 IPC） */
export function snapshot(): { pos: number; duration: number; ended: boolean } {
  return { pos: lastPos, duration: lastDur, ended };
}

/** 正在播放的片源上下文（null = 未在播放）；托盘菜单/tooltip 用 */
export function currentContext(): { path: string; dataId: number; dbId: number } | null {
  return currentCtx ? { ...currentCtx } : null;
}

function notifyContextChange(): void {
  try { contextListener?.(currentCtx ? { ...currentCtx } : null); } catch { /* 观察者异常不影响播放 */ }
}

/** 注册播放上下文变化回调（换片成功 / 停止 / 退出播放时触发；单槽，托盘使用） */
export function onContextChange(fn: ((ctx: { path: string; dataId: number; dbId: number } | null) => void) | null): void {
  contextListener = fn;
}

/** 注册属性变化回调（主进程转发给控制层窗口） */
export function onProp(fn: ((name: string, value: any) => void) | null): void {
  propListener = fn;
}
/** 注册进度写入回调（主进程把进度 + 首次起播的已看状态转发给主窗口） */
export function onProgressSaved(fn: ((p: ProgressSavedEvent) => void) | null): void {
  progressSavedListener = fn;
}

export function onEvent(fn: ((ev: any) => void) | null): void {
  eventListener = fn;
}

function startProgressTimer(): void {
  stopProgressTimer();
  // 与 <video> 时代一致：每 5s 落一次续播进度，异常退出也能续播
  progressTimer = setInterval(() => {
    flushProgress(false);
  }, 5000);
}
function stopProgressTimer(): void {
  if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
}

/** 写入续播进度；看完（eof）时标记 finished。
 *  写完后回调 onProgressSaved：主进程据此把最新进度推给主窗口，
 *  主页卡片就能实时更新（否则要关掉播放器再刷新页面才看得到）。 */
export function flushProgress(finished = false): void {
  if (!currentCtx) return;
  const pos = finished ? lastDur || lastPos : lastPos;
  const isFinished = !!finished || ended;
  saveProgress(
    currentCtx.path,
    pos,
    lastDur,
    currentCtx.dataId,
    currentCtx.dbId,
    isFinished
  );

  // 【已看唯一写入时机】真实播放位置 > 0 才算看过。
  // 必须用 lastPos（mpv 观察到的 time-pos），不能用 pos —— finished 时
  // pos 会被写成 lastDur，一个「打开就关」的片也会被伪装成有进度。
  // 打开播放器窗口、打开详情页、退回外部播放器都走不到这里。
  let watched: WatchedState | null = null;
  if (qualifiesAsWatched(lastPos, currentCtx.dataId, watchedMarked)) {
    watchedMarked = true;   // 先置位：5s 定时 / stop / quit 的重复 flush 只记一次
    watched = recordWatched(currentCtx.dataId);
  }

  try {
    progressSavedListener?.({
      path: currentCtx.path,
      positionSec: pos,
      durationSec: lastDur,
      finished: isFinished,
      watched,
    });
  } catch { /* 回调异常不影响播放 */ }
}

/* ============ 退出 ============ */

/** 优雅退出：先让 mpv 自己 quit，超时再强杀，避免残留进程与文件占用 */
export async function quitMpv(): Promise<void> {
  stopProgressTimer();
  flushProgress(false);
  if (isRunning()) {
    try { await command(['quit'], false); } catch { /* ignore */ }
  }
  const p = proc;
  await new Promise<void>((resolve) => {
    if (!p) return resolve();
    const t = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch { /* ignore */ }
      resolve();
    }, 1500);
    p.once('exit', () => { clearTimeout(t); resolve(); });
  });
  try { sock?.destroy(); } catch { /* ignore */ }
  sock = null;
  proc = null;
  currentCtx = null;
  notifyContextChange();
}
