/**
 * use-drive-watch —— 外接磁盘上下线监控块（P1-5 从 MainView.vue 原样迁出）
 * ----------------------------------------------------------------------------
 * 职责：drive:changed 订阅 / 初始状态与 AutoHide 开关拉取 / 上下线提示与列表刷新 /
 * 状态栏指示器数据（driveStatuses / driveAutoHide / offlineDisks）/ 立即重测。
 * 订阅与注销由本 composable 的 onMounted / onBeforeUnmount 自持，
 * MainView 不再维护 driveUnsub 句柄。函数体为原实现逐行搬运，行为不变。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useApi } from '@/composables/use-api';
import { useVideoStore } from '@/stores/video.store';

export function useDriveWatch() {
  const videoStore = useVideoStore();
  const { api, hasApi } = useApi();

  const driveStatuses = ref<{ root: string; online: boolean; count: number }[]>([]);
  const driveAutoHide = ref(true);
  const offlineDisks = computed(() => driveStatuses.value.filter(d => !d.online));
  /** 外接磁盘上下线订阅的卸载函数 */
  let driveUnsub: (() => void) | null = null;

  /** 盘符上下线：刷新列表（后端已改 DriveOffline，VALID_VIDEO_SQL 会自动过滤）+ 提示 */
  async function onDriveChanged(e: { root: string; online: boolean; count: number; allRestored?: boolean }): Promise<void> {
    // 关闭自动隐藏时一次性下发：此前被隐藏的影片已全部恢复可见
    if (e.allRestored) {
      driveAutoHide.value = false;
      ElMessage.info(`已关闭「外接磁盘自动隐藏」，恢复 ${e.count} 部此前被隐藏的影片`);
      videoStore.filters.page = 1;
      await videoStore.loadList();
      await refreshDriveStatus();
      return;
    }
    const label = driveLabel(e.root);
    if (e.online) {
      ElMessage.success(`检测到磁盘 ${label} 已连接，恢复 ${e.count} 部影片`);
    } else {
      ElMessage.warning(`磁盘 ${label} 已断开，已暂时隐藏其 ${e.count} 部影片（插回后自动恢复）`);
    }
    videoStore.filters.page = 1;
    await videoStore.loadList();
    // 侧栏计数（全部/收藏/最近）也要跟着变
    try { await videoStore.loadPlaybackProgress(); } catch { /* ignore */ }
    await refreshDriveStatus();
  }

  /** 重新拉取磁盘在线状态，更新状态栏指示器（不弹提示） */
  async function refreshDriveStatus(): Promise<void> {
    if (!hasApi || !api?.drive?.status) return;
    try {
      const st = await api.drive.status();
      if (st?.ok && Array.isArray(st.data)) driveStatuses.value = st.data as any;
    } catch { /* ignore */ }
  }

  /** 状态栏点击离线磁盘提示：立即重测一次（刚插回盘时不想等轮询间隔） */
  async function onRefreshDrive(): Promise<void> {
    if (!hasApi || !api?.drive?.refresh) return;
    try {
      const st = await api.drive.refresh();
      if (st?.ok && Array.isArray(st.data)) driveStatuses.value = st.data as any;
    } catch { /* ignore */ }
  }

  /** 盘符显示名：E:\ → E:；\\NAS\share → \\share；/Volumes/USB → USB */
  function driveLabel(root: string): string {
    const r = String(root || '');
    if (/^[a-zA-Z]:\\$/.test(r)) return r.slice(0, 2);
    if (r.startsWith('\\\\')) {
      const parts = r.split('\\').filter(Boolean);
      return `\\\\${parts[parts.length - 1] || ''}`;
    }
    const seg = r.split('/').filter(Boolean);
    return seg[seg.length - 1] || r;
  }

  onMounted(async () => {
    if (!hasApi) return;
    // 【外接磁盘】U 盘/移动硬盘拔出 → 自动隐藏其影片；插回 → 自动恢复
    if (api.drive?.onDriveChanged && typeof api.drive.onDriveChanged === 'function') {
      driveUnsub = api.drive.onDriveChanged((e: { root: string; online: boolean; count: number; allRestored?: boolean }) => {
        void onDriveChanged(e);
      });
    }
    // 初始拉取一次磁盘在线状态 + 自动隐藏开关，喂给状态栏指示器
    try {
      const st = await api.drive.status();
      if (st?.ok && Array.isArray(st.data)) driveStatuses.value = st.data as any;
    } catch { /* ignore */ }
    try {
      // config:get 返回 { ok, data } 信封，需取 .data
      const ahResp: any = await api.config.get('DriveConfig.AutoHide');
      const ah = ahResp?.ok ? ahResp.data : ahResp;
      if (typeof ah === 'boolean') driveAutoHide.value = ah;
    } catch { /* ignore */ }
  });

  onBeforeUnmount(() => {
    if (typeof driveUnsub === 'function') {
      try { driveUnsub(); } catch {}
      driveUnsub = null;
    }
  });

  return {
    /** 各盘在线状态（状态栏指示器数据源） */
    driveStatuses,
    /** 自动隐藏开关的当前值（allRestored 事件会同步回 false） */
    driveAutoHide,
    /** 离线盘列表（状态栏提示） */
    offlineDisks,
    refreshDriveStatus,
    onRefreshDrive,
  };
}
