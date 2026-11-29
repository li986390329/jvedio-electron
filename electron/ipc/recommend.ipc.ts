/**
 * 猜你喜欢 IPC —— 白名单窄接口
 *
 * 每个入口都独立校验参数结构 / 枚举 / 数值范围 / 字符串长度，并拒绝未知字段；
 * 主进程自行生成时间与快照 ID，不信任渲染层提交的内部排序分、路径或可播放判定。
 * 错误只返回分类码（不夹带影片标题、特征名、路径或评分）。
 */
import type { IpcMain } from 'electron'
import { ipcHandle } from '../utils/ipc-utils'
import { RecommendError, getRecommendService } from '../services/recommend/recommend-service'

function obj(p: unknown): Record<string, any> {
  return p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, any> : {};
}
function rejectExtra(p: Record<string, any>, allowed: string[]): void {
  for (const k of Object.keys(p)) if (!allowed.includes(k)) throw new RecommendError('invalid-argument');
}
function intIn(v: unknown, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max || Math.floor(n) !== n) throw new RecommendError('invalid-argument');
  return n;
}
function str(v: unknown, max: number): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new RecommendError('invalid-argument');
  return v;
}
function bool(v: unknown): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw new RecommendError('invalid-argument');
  return v;
}
const MAX_INT = Number.MAX_SAFE_INTEGER;

export function registerRecommendIpc(ipcMain: IpcMain): void {
  const service = getRecommendService();

  ipcHandle(ipcMain, 'recommend:load', async (_e, raw) => {
    const p = obj(raw);
    rejectExtra(p, ['dbId', 'page', 'snapshotId', 'refresh', 'includeWatched', 'showRecent', 'requestId']);
    const data = await service.load({
      dbId: intIn(p.dbId, 1, MAX_INT),
      page: p.page === undefined ? 1 : intIn(p.page, 1, 1_000_000),
      snapshotId: p.snapshotId === undefined ? undefined : str(p.snapshotId, 80),
      refresh: bool(p.refresh),
      includeWatched: bool(p.includeWatched),
      showRecent: bool(p.showRecent),
    });
    return { ok: true, data };
  });

  ipcHandle(ipcMain, 'recommend:profile', (_e, raw) => {
    const p = obj(raw);
    rejectExtra(p, ['dbId']);
    return { ok: true, data: service.profile(intIn(p.dbId, 1, MAX_INT)) };
  });

  ipcHandle(ipcMain, 'recommend:setPref', (_e, raw) => {
    const p = obj(raw);
    rejectExtra(p, ['dbId', 'key', 'group', 'name', 'value', 'opId']);
    const value = intIn(p.value, -1, 1);
    if (![-1, 0, 1].includes(value)) throw new RecommendError('invalid-argument');
    const data = service.setPref({
      dbId: intIn(p.dbId, 1, MAX_INT),
      key: str(p.key, 240),
      group: str(p.group, 32) as any,
      name: p.name === undefined ? '' : str(p.name, 240),
      value: value as 1 | -1 | 0,
      opId: p.opId === undefined ? undefined : str(p.opId, 80),
    });
    return { ok: true, data };
  });

  ipcHandle(ipcMain, 'recommend:setDislike', (_e, raw) => {
    const p = obj(raw);
    rejectExtra(p, ['dbId', 'dataId', 'action', 'opId']);
    if (p.action !== 'set' && p.action !== 'undo') throw new RecommendError('invalid-argument');
    const data = service.setDislike({
      dbId: intIn(p.dbId, 1, MAX_INT),
      dataId: intIn(p.dataId, 1, MAX_INT),
      action: p.action,
      opId: p.opId === undefined ? undefined : str(p.opId, 80),
    });
    return { ok: true, data };
  });

  ipcHandle(ipcMain, 'recommend:exposure', (_e, raw) => {
    const p = obj(raw);
    rejectExtra(p, ['snapshotId', 'dataId', 'opId']);
    const data = service.recordExposure({
      snapshotId: str(p.snapshotId, 80),
      dataId: intIn(p.dataId, 1, MAX_INT),
      opId: p.opId === undefined ? undefined : str(p.opId, 80),
    });
    return { ok: true, data };
  });

  ipcHandle(ipcMain, 'recommend:recordBrowse', (_e, raw) => {
    const p = obj(raw);
    rejectExtra(p, ['dataId']);
    return { ok: true, data: service.recordBrowse({ dataId: intIn(p.dataId, 1, MAX_INT) }) };
  });

  ipcHandle(ipcMain, 'recommend:clear', (_e, raw) => {
    const p = obj(raw);
    rejectExtra(p, ['opId']);
    return { ok: true, data: service.clear({ opId: p.opId === undefined ? undefined : str(p.opId, 80) }) };
  });
}
