// tray-state.ts —— 托盘的纯状态逻辑（零 electron 依赖，可单测）
// ----------------------------------------------------------------------------
// tooltip 文案 / 徽章判定 / 退出确认文案 / 播放标题提取都从这里出，
// tray.ts 只负责 electron 侧的接线（Tray/Menu/Notification/dialog）。

/** 托盘关心的任务统计切片（collectTaskStats 的子集） */
export interface TrayStatsLite {
  running: number
  completed: number
  failed: number
}

/** 正在播放的展示信息 */
export interface TrayPlaybackLite {
  /** 展示名（文件名或 URL 末段） */
  title: string
}

/** tooltip 文案：播放中优先于任务数（用户视角「正在看什么」最即时） */
export function buildTrayTooltip(stats: TrayStatsLite, playing: TrayPlaybackLite | null, base = 'Jvedio'): string {
  if (playing?.title) return `${base} — 正在播放：${playing.title}`;
  if (stats.running > 0) return `${base} — ${stats.running} 个任务运行中`;
  return base;
}

/** 任务运行中 → 托盘图标换 busy 变体（右下角圆点） */
export function isTrayBusy(running: number): boolean {
  return running > 0;
}

/** 「任务面板」菜单项文案：运行中 > 0 时带计数 */
export function buildTaskPanelLabel(running: number): string {
  return running > 0 ? `任务面板（运行中 ${running}）` : '任务面板';
}

/** 从片源路径提取展示名：本地文件取 basename；HLS 等 URL 取末段（去 query） */
export function playbackTitle(path: string): string {
  const p = String(path || '').trim();
  if (!p) return '';
  const clean = p.split('?')[0].replace(/\/+$/, '');
  const seg = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
  // Windows 路径的 / 也算分隔符（loadFile 传的是完整盘符路径）
  const winSeg = seg.includes('\\') ? seg.slice(seg.lastIndexOf('\\') + 1) : seg;
  return decodeURIComponent(winSeg);
}

/** 退出确认文案（仅运行中 > 0 时弹） */
export function buildExitConfirm(running: number): { title: string; message: string; detail: string } {
  return {
    title: '退出 Jvedio',
    message: `还有 ${running} 个任务正在运行`,
    detail: '退出会中断任务。任务进度已自动保存，下次启动会继续未完成的任务。',
  };
}

/** 任务全部完成的系统通知文案 */
export function buildAllFinishedNotice(success: number, failed: number): { title: string; body: string } {
  const parts: string[] = [];
  if (success > 0) parts.push(`成功 ${success}`);
  if (failed > 0) parts.push(`失败 ${failed}`);
  const tally = parts.length ? `（${parts.join(' / ')}）` : '';
  return { title: 'Jvedio 任务', body: `全部任务已完成${tally}` };
}

/** 外接盘插拔的系统通知文案 */
export function buildDriveNotice(online: boolean, root: string, count: number): { title: string; body: string } {
  return online
    ? { title: 'Jvedio 外接磁盘', body: `${root} 已接入，${count} 部影片恢复显示` }
    : { title: 'Jvedio 外接磁盘', body: `${root} 已移除，${count} 部影片已隐藏` };
}
