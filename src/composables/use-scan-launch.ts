/**
 * use-scan-launch —— 扫描任务发起的共享核心（F4 收口）
 * ----------------------------------------------------------------------------
 * 此前「扫描新增」的守卫 + IPC 调用在 SideBar 与 MainView 各写一份
 * （守卫文案逐字相同、scan:new 参数契约双份维护）。本 composable 收口共享面；
 * 两处的 **UX 壳有意保留各自实现**（MainView=进度对话框+事件订阅，SideBar=轻提示），
 * 不做强行合并 —— 详见各调用点注释。
 */
import { ElMessage } from 'element-plus';
import { useApi } from './use-api';
import { runAction, runActionData } from './use-async-action';
import { useDatabaseStore } from '@/stores/database.store';

export interface ScanNewConfig {
  site: string; overrideInfo: boolean; downloadPreview: boolean; retryAbandoned: boolean; limit: number;
}

export function useScanLaunch() {
  const dbStore = useDatabaseStore();
  const { api, hasApi } = useApi();

  /**
   * 扫描前置守卫：库已选 + scan IPC 可用。失败弹提示，返回 false。
   * 原先 SideBar/MainView 各写一份，文案（「请先选择一个数据库」/「当前环境不支持扫描」）冻结不变。
   */
  function guardScan(channel: 'new' | 'start' = 'new'): boolean {
    if (!dbStore.currentDbId) { ElMessage.warning('请先选择一个数据库'); return false; }
    const apiOk = channel === 'new' ? !!api?.scan?.new : !!api?.scan;
    if (!hasApi || !apiOk) { ElMessage.warning('当前环境不支持扫描'); return false; }
    return true;
  }

  /**
   * 「扫描新增」IPC 共享入口（参数契约单源）：
   * 只查库内未同步影片并立即投进刮削队列（自动同步）。
   * 返回 runActionData 结果：成功 = { syncedQueued } 数据对象，失败 = undefined。
   */
  async function invokeScanNew(cfg: ScanNewConfig): Promise<{ syncedQueued?: number } | undefined> {
    const dbId = dbStore.currentDbId;
    return await runActionData(() => api.scan.new({
      dbId,
      site: cfg.site,
      overrideInfo: cfg.overrideInfo,
      downloadPreview: cfg.downloadPreview,
      retryAbandoned: cfg.retryAbandoned,
      limit: cfg.limit,
    }), { label: '扫描新增启动' });
  }

  /**
   * 目录扫描任务（multiPath/byId）统一发起（SideBar）。
   * 原实现两种失败来源都报「…启动失败」，措辞冻结不变，不让用户区分「被拒」与「异常」。
   */
  async function startScanTask(
    scanType: 'byId' | 'multiPath',
    paths: string[],
    autoSync = false,
    autoSyncOptions?: any,
  ): Promise<void> {
    const dbId = dbStore.currentDbId;
    const title = scanType === 'byId' ? '扫描新增（ID）' : '多目录扫描';
    await runAction(() => api.scan.start({
      dbId, scanType, paths, reScan: false,
      autoSync,
      autoSyncOptions: autoSync ? (autoSyncOptions || {}) : undefined,
    }), {
      error: (m) => `${title} 启动失败：${m}`,
      success: `${title} 任务已启动，请在任务面板查看进度`,
    });
  }

  return { guardScan, invokeScanNew, startScanTask };
}
