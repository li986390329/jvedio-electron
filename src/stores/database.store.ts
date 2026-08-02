/* ============================================================
   DatabaseStore - 多库管理（app_databases 表）
   ============================================================ */
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { AppDatabase } from '@/types/database';
import { useApi } from '@/composables/use-api';
import { ElMessage, ElMessageBox } from 'element-plus';

export const useDatabaseStore = defineStore('database', () => {
  const { api, hasApi } = useApi();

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
    loading.value = true;
    try {
      if (!hasApi || !api?.db) {
        // 无 Electron 环境时：返回 demo 数据
        const demo: AppDatabase[] = [
          { DBId: 1, Name: '示例视频库', Count: 128, DataType: 0, ImagePath: '', ViewCount: 0, Hide: 0, ScanPath: JSON.stringify(['D:/Videos']), ExtraInfo: '', CreateDate: '2024-01-01 00:00:00', UpdateDate: '2024-06-01 00:00:00' },
          { DBId: 2, Name: '图片库', Count: 2048, DataType: 1, ImagePath: '', ViewCount: 0, Hide: 0, ScanPath: JSON.stringify(['D:/Pictures']), ExtraInfo: '', CreateDate: '2024-02-01 00:00:00', UpdateDate: '2024-05-01 00:00:00' },
        ];
        databases.value = demo;
        return demo;
      }
      const resp: any = await api.db.list();
      if (resp?.ok && Array.isArray(resp.data)) {
        databases.value = resp.data as AppDatabase[];
      } else {
        databases.value = [];
      }
      return databases.value;
    } catch (e: any) {
      ElMessage.error(`加载库列表失败：${e?.message || String(e)}`);
      return [];
    } finally {
      loading.value = false;
    }
  }

  function selectDatabase(dbId: number): void {
    currentDbId.value = dbId;
  }

  async function createDatabase(cfg: { Name: string; ScanPath?: string | string[]; DataType?: number }): Promise<number | null> {
    if (!cfg?.Name?.trim()) { ElMessage.warning('库名称不能为空'); return null; }
    try {
      if (!hasApi || !api?.db) {
        const newId = (databases.value[databases.value.length - 1]?.DBId || 0) + 1;
        const item: AppDatabase = {
          DBId: newId, Name: cfg.Name, Count: 0, DataType: cfg.DataType ?? 0,
          ImagePath: '', ViewCount: 0, Hide: 0,
          ScanPath: Array.isArray(cfg.ScanPath) ? JSON.stringify(cfg.ScanPath) : (cfg.ScanPath || ''),
          ExtraInfo: '', CreateDate: new Date().toISOString().slice(0, 19).replace('T', ' '),
          UpdateDate: new Date().toISOString().slice(0, 19).replace('T', ' '),
        };
        databases.value.push(item);
        return newId;
      }
      const resp: any = await api.db.create(cfg);
      if (resp?.ok) {
        await loadDatabases();
        return resp.data?.DBId || null;
      }
      ElMessage.error(resp?.error || '创建失败');
      return null;
    } catch (e: any) {
      ElMessage.error(`创建库失败：${e?.message || String(e)}`);
      return null;
    }
  }

  async function deleteDatabase(dbId: number): Promise<boolean> {
    const db = databases.value.find(d => d.DBId === dbId);
    if (!db) return false;
    try {
      await ElMessageBox.confirm(
        `确定删除库「${db.Name}」吗？库下所有影片数据会一起删除，且不可恢复。`,
        '删除确认',
        { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
      );
    } catch {
      return false;
    }
    try {
      if (!hasApi || !api?.db) {
        databases.value = databases.value.filter(d => d.DBId !== dbId);
        if (currentDbId.value === dbId) currentDbId.value = 0;
        return true;
      }
      const resp: any = await api.db.delete(String(dbId));
      if (resp?.ok) {
        await loadDatabases();
        if (currentDbId.value === dbId) currentDbId.value = 0;
        return true;
      }
      ElMessage.error(resp?.error || '删除失败');
      return false;
    } catch (e: any) {
      ElMessage.error(`删除失败：${e?.message || String(e)}`);
      return false;
    }
  }

  return {
    databases, currentDbId, loading,
    currentDatabase, visibleDatabases,
    loadDatabases, selectDatabase, createDatabase, deleteDatabase,
  };
});
