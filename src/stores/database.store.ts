/* ============================================================
   DatabaseStore - 多库管理（app_databases 表）
   ============================================================ */
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { AppDatabase } from '@/types/database';
import { useApi, toPlain } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';
import { ElMessage, ElMessageBox } from 'element-plus';

// 渲染进程调试专用：确保 100% 可见，避免 DevTools 过滤器吞掉
const __console = (typeof window !== 'undefined' ? (window as any).console : null) || console;
const PFX = '[DB-Store]';
function logLvl(level: 'log' | 'warn' | 'error' | 'info', ...args: any[]): void {
  try {
    const ts = new Date().toISOString().slice(11, 23);
    const fn = (__console as any)?.[level] || __console?.log || console?.log;
    if (typeof fn === 'function') fn.call(__console || console, `${ts} ${PFX}`, ...args);
  } catch {}
}
const LOG = (...a: any[]) => logLvl('log', ...a);
const WRN = (...a: any[]) => logLvl('warn', ...a);
const ERR = (...a: any[]) => logLvl('error', ...a);
const INF = (...a: any[]) => logLvl('info', ...a);

export const useDatabaseStore = defineStore('database', () => {
  const { api, hasApi } = useApi();
  LOG('store instantiated; hasApi=', hasApi);

  /* ---------- state ---------- */
  const databases = ref<AppDatabase[]>([]);
  const currentDbId = ref<number>(0);
  const loading = ref(false);

  /* ---------- computed ---------- */
  const currentDatabase = computed<AppDatabase | null>(
    () => databases.value.find(d => d.DBId === currentDbId.value) || null
  );

  const visibleDatabases = computed(() =>
    databases.value.filter(d => d.Hide !== 1)
  );

  /* ---------- actions ---------- */
  async function loadDatabases(): Promise<AppDatabase[]> {
    INF('loadDatabases() start');
    loading.value = true;
    try {
      if (!hasApi || !api?.db) {
        WRN('loadDatabases: no api.db -> fallback demo data');
        const demo: AppDatabase[] = [
          { DBId: 1, Name: '示例视频库', Count: 128, DataType: 0, ImagePath: '', ViewCount: 0, Hide: 0, ScanPath: JSON.stringify(['D:/Videos']), ExtraInfo: '', CreateDate: '2024-01-01 00:00:00', UpdateDate: '2024-06-01 00:00:00' },
          { DBId: 2, Name: '图片库', Count: 2048, DataType: 1, ImagePath: '', ViewCount: 0, Hide: 0, ScanPath: JSON.stringify(['D:/Pictures']), ExtraInfo: '', CreateDate: '2024-02-01 00:00:00', UpdateDate: '2024-05-01 00:00:00' },
        ];
        databases.value = demo;
        INF('loadDatabases: demo data loaded count=', demo.length);
        return demo;
      }
      // 信封判定统一交给 runAction；刻意保留原来的语义差异：
      // 「主进程回 ok:false」只记 WRN 不弹窗，「IPC 直接抛了」才弹窗。
      const r = await runAction(() => api.db.list(), {
        silent: true,
        onError: (msg, kind) => {
          ERR('loadDatabases: failed', msg, 'kind=', kind);
          if (kind === 'throw') ElMessage.error(`加载库列表失败：${msg}`);
          else WRN('loadDatabases: api returned not ok; msg=', msg);
        },
      });
      databases.value = Array.isArray(r.data) ? (r.data as AppDatabase[]) : [];
      INF('loadDatabases: loaded, count=', databases.value.length);
      return databases.value;
    } finally {
      loading.value = false;
      LOG('loadDatabases: finish');
    }
  }

  function selectDatabase(dbId: number): void {
    LOG('selectDatabase dbId=', dbId);
    currentDbId.value = dbId;
  }

  async function createDatabase(cfg: { Name: string; ScanPath?: string | string[]; DataType?: number }): Promise<number | null> {
    // ===== 双保险：先显式把 cfg 转成纯对象（避免 contextBridge / IPC 克隆失败） =====
    LOG('createDatabase called with cfg(raw)=', cfg, '; isProxy-like=', typeof cfg === 'object' && cfg !== null ? Object.getPrototypeOf(cfg)?.constructor?.name || 'Object' : 'n/a');
    if (!cfg?.Name?.trim()) { WRN('createDatabase: empty Name'); ElMessage.warning('库名称不能为空'); return null; }

    // 显式深拷贝纯对象化，确保 ScanPath 数组（Vue 响应式 Proxy）被剥离为普通数组
    const safeCfg = toPlain({
      Name: cfg.Name,
      DataType: cfg.DataType ?? 0,
      ScanPath: Array.isArray(cfg.ScanPath) ? [...cfg.ScanPath] : (cfg.ScanPath || undefined),
    }) as { Name: string; ScanPath?: string | string[]; DataType?: number };
    LOG('createDatabase: safeCfg =', JSON.stringify(safeCfg), '; ScanPath type=', Array.isArray(safeCfg.ScanPath) ? 'Array(len=' + safeCfg.ScanPath.length + ')' : typeof safeCfg.ScanPath);

    if (!hasApi || !api?.db) {
      WRN('createDatabase: no api.db -> local demo');
      const newId = (databases.value[databases.value.length - 1]?.DBId || 0) + 1;
      const item: AppDatabase = {
        DBId: newId, Name: cfg.Name, Count: 0, DataType: cfg.DataType ?? 0,
        ImagePath: '', ViewCount: 0, Hide: 0,
        ScanPath: Array.isArray(cfg.ScanPath) ? JSON.stringify(cfg.ScanPath) : (cfg.ScanPath || ''),
        ExtraInfo: '', CreateDate: new Date().toISOString().slice(0, 19).replace('T', ' '),
        UpdateDate: new Date().toISOString().slice(0, 19).replace('T', ' '),
      };
      databases.value.push(item);
      LOG('createDatabase: demo mode id=', newId);
      return newId;
    }
    INF('createDatabase: invoking api.db.create(safeCfg)...');
    // 关键：传递 safeCfg（纯 JSON 对象）而非原始 cfg（可能包含 Vue Proxy）
    const r = await runAction(() => api.db.create(safeCfg), {
      label: '创建库',
      onError: (msg, kind) => ERR('createDatabase: failed', msg, 'kind=', kind),
    });
    if (!r.ok) return null;
    INF('createDatabase: ok -> reload list');
    await loadDatabases();
    const id = r.data?.DBId || null;
    LOG('createDatabase: resolved DBId=', id);
    return id;
  }
  /**
   * 更新库元信息（Name / ScanPath / Hide）。
   * 仅打补丁式更新传入字段；成功后重载列表以同步真值。
   * 失败返回 false（调用方负责回滚本地乐观值并提示）。
   */
  async function updateDatabase(
    dbId: number,
    fields: { Name?: string; ScanPath?: string | string[]; Hide?: number }
  ): Promise<boolean> {
    LOG('updateDatabase dbId=', dbId, 'fields=', Object.keys(fields));
    if (!hasApi || !api?.db) {
      WRN('updateDatabase: no api.db -> local no-op (demo 模式不持久化)');
      return true;
    }
    const r = await runAction(() => api.db.update(dbId, toPlain(fields)), {
      label: '更新库',
      onError: (msg, kind) => ERR('updateDatabase: failed', msg, 'kind=', kind),
    });
    if (!r.ok) return false;
    // 重载以拿到后端真实值（含 UpdateDate 等），避免乐观值残留
    await loadDatabases();
    return true;
  }

  async function deleteDatabase(dbId: number): Promise<boolean> {
    LOG('deleteDatabase dbId=', dbId);
    const db = databases.value.find(d => d.DBId === dbId);
    if (!db) { WRN('deleteDatabase: db not found id=', dbId); return false; }
    try {
      await ElMessageBox.confirm(
        `确定删除库「${db.Name}」吗？库下所有影片数据会一起删除，且不可恢复。`,
        '删除确认',
        { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
      );
    } catch {
      LOG('deleteDatabase: user cancelled');
      return false;
    }
    if (!hasApi || !api?.db) {
      WRN('deleteDatabase: no api.db -> local');
      databases.value = databases.value.filter(d => d.DBId !== dbId);
      if (currentDbId.value === dbId) currentDbId.value = 0;
      return true;
    }
    const r = await runAction(() => api.db.delete(String(dbId)), {
      label: '删除库',
      onError: (msg, kind) => ERR('deleteDatabase: failed', msg, 'kind=', kind),
    });
    if (!r.ok) return false;
    await loadDatabases();
    if (currentDbId.value === dbId) currentDbId.value = 0;
    return true;
  }

  return {
    databases, currentDbId, loading,
    currentDatabase, visibleDatabases,
    loadDatabases, selectDatabase, createDatabase, updateDatabase, deleteDatabase,
  };
});
