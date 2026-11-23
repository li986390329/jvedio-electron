/**
 * use-batch-ops —— 主页批量操作块（P1-5 从 MainView.vue 原样迁出）
 * ----------------------------------------------------------------------------
 * 职责：编辑模式选择条的全部 6 种批量操作
 *   sync（对话框确认入队）/ tag（追加打标）/ delete / fav / move（跨盘移动）/
 *   screenshot（转发给 VideoGrid 的 batchScreenshot）+ onSelectionCmd 范围指令。
 * 依赖的 selection / video / database 三个 store 与 useApi 由本 composable 自取；
 * 只有模板 ref（videoGridRef / batchSyncRef）需要宿主注入。
 * 全部函数为 MainView 原实现逐行搬运，行为不变。
 */
import type { Ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { useVideoStore } from '@/stores/video.store';
import { useDatabaseStore } from '@/stores/database.store';
import { useSelectionStore } from '@/stores/selection.store';
import type { BatchSyncScope } from '@/components/dialog/BatchSyncDialog.vue';

export interface BatchOpsDeps {
  /** VideoGrid 模板 ref：getUnsyncedIds / clearSelection / selectAll / batchScreenshot */
  videoGridRef: Ref<any>;
  /** 批量同步对话框 ref：open({scope,count}) */
  batchSyncRef: Ref<any>;
}

export function useBatchOps(deps: BatchOpsDeps) {
  const { videoGridRef, batchSyncRef } = deps;
  const videoStore = useVideoStore();
  const dbStore = useDatabaseStore();
  const selection = useSelectionStore();
  const { api, hasApi } = useApi();

  function getSelectedIds(): number[] {
    return selection.ids();
  }

  /**
   * 批量同步入口：打开批量同步对话框（可选范围：选中 / 本页未同步 / 全库未同步），
   * 由用户确认选项后通过 onBatchSyncConfirm 真正入队（问题 1）。
   */
  function onBatchSync(scope: BatchSyncScope = 'selected'): void {
    if (!hasApi || !api?.scrape?.batch) { ElMessage.info('当前环境不支持刮削（缺少 scrape IPC）'); return; }
    let count = 0;
    if (scope === 'selected') count = selection.count;
    else if (scope === 'pageUnsynced') count = (videoGridRef.value?.getUnsyncedIds?.() || []).length;
    batchSyncRef.value?.open({ scope, count });
  }

  /** 批量同步对话框确认：把所选影片交给刮削调度器（抓取 → 入库 → 下载图片），进度见任务面板 */
  async function onBatchSyncConfirm(payload: {
    scope: BatchSyncScope; site: string; overrideInfo: boolean; downloadPreview: boolean; limit: number;
  }): Promise<void> {
    const dbId = dbStore.currentDbId;
    const params: any = {
      dbId,
      site: payload.site,
      overrideInfo: payload.overrideInfo,
      downloadPreview: payload.downloadPreview,
      limit: payload.limit,
    };
    if (payload.scope === 'selected') {
      const ids = selection.ids();
      if (!ids.length) { ElMessage.warning('请先勾选要同步的影片'); return; }
      params.dataIds = ids;
    } else if (payload.scope === 'pageUnsynced') {
      const ids = videoGridRef.value?.getUnsyncedIds?.() || [];
      if (!ids.length) { ElMessage.warning('本页没有未同步的影片'); return; }
      params.dataIds = ids;
    } else {
      params.onlyMissing = true;
    }
    const d = await runActionData(() => api.scrape.batch(params), { label: '批量同步启动' });
    if (!d) return;
    const cnt = d.count ?? (params.dataIds?.length || 0);
    ElMessage.success(cnt > 0
      ? `已加入 ${cnt} 条同步任务，信息写库后列表会自动刷新`
      : '没有需要刮削的影片');
    selection.clear();
  }

  /** 批量收藏：逐条写 FavoriteCount/Grade（对齐单条收藏 onFavChange 的落库口径） */
  async function onBatchFav(): Promise<void> {
    const ids = getSelectedIds();
    if (!ids.length) { ElMessage.warning('请先勾选要收藏的影片'); return; }
    if (!hasApi || !api?.video?.update) { ElMessage.info('当前环境不支持该操作'); return; }
    let ok = 0;
    for (const id of ids) {
      try {
        // 仅当当前无评分时才补默认 Grade=4，避免覆盖影片已有评分（H3）
        const cur = videoStore.videoList.find((v: any) => Number(v.DataID ?? v.Id) === Number(id));
        const payload: any = { IsFavorite: 1, FavoriteCount: 1 };
        if (!cur?.Grade) payload.Grade = 4;
        const r: any = await api.video.update(String(id), payload);
        if (r?.ok) ok++;
      } catch { /* 单条失败继续 */ }
    }
    ElMessage[ok === ids.length ? 'success' : 'warning'](`已收藏 ${ok}/${ids.length}`);
    await videoStore.loadList();
  }

  /** 批量打标：输入标签后追加合并到每条影片的现有标签（不覆盖） */
  async function onBatchTag(): Promise<void> {
    const ids = getSelectedIds();
    if (!ids.length) { ElMessage.warning('请先勾选要打标的影片'); return; }
    let value = '';
    try {
      ({ value } = await ElMessageBox.prompt('输入标签，多个用逗号 / 、分隔（将追加到所选影片）', '批量打标', {
        confirmButtonText: '保存', cancelButtonText: '取消',
        inputPattern: /\S+/, inputErrorMessage: '标签不能为空',
      }));
    } catch { return; }
    const tags = (value || '').split(/[，,、]/).map(s => s.trim()).filter(Boolean);
    if (!tags.length) return;
    if (!hasApi || !api?.video?.setLabels) { ElMessage.info('当前环境不支持该操作'); return; }
    let ok = 0;
    for (const id of ids) {
      const item = videoStore.list.find((v: any) => Number(v.DataID ?? v.Id) === Number(id));
      const merged = Array.from(new Set([...((item as any)?.LabelList || []) as string[], ...tags]));
      try {
        const r: any = await api.video.setLabels(String(id), merged);
        if (r?.ok) ok++;
      } catch { /* 单条失败继续 */ }
    }
    ElMessage[ok === ids.length ? 'success' : 'warning'](`已为 ${ok}/${ids.length} 条影片打标`);
    await videoStore.loadList();
  }

  async function onBatchDelete(): Promise<void> {
    const ids = getSelectedIds();
    if (!ids.length) { ElMessage.warning('请先勾选要删除的影片'); return; }
    try {
      await ElMessageBox.confirm(
        `确认删除所选 ${ids.length} 条？（仅从库中移除，不删除源文件）`,
        '批量删除', { type: 'warning' });
    } catch { return; }
    if (hasApi && api?.video?.delete) {
      const r = await runAction(() => api.video.delete(ids.map(String)), { label: '批量删除' });
      if (!r.ok) return;
    }
    ElMessage.success(`已删除 ${ids.length} 条`);
    videoGridRef.value?.clearSelection?.();
    await dbStore.loadDatabases();
    await videoStore.loadList();
  }

  /**
   * 批量移动：把所选影片的**文件**移动到目标目录，并同步更新库内 Path。
   * 同盘走 rename（瞬间完成），跨盘由主进程复制后删除源文件；单条失败不影响其余。
   */
  async function onBatchMove(): Promise<void> {
    const ids = getSelectedIds();
    if (!ids.length) { ElMessage.warning('请先勾选要移动的影片'); return; }
    if (!hasApi || !api?.dialog?.openDirectory || !api?.videoOps?.moveFiles) {
      ElMessage.info('当前环境不支持该操作');
      return;
    }
    // 只处理有本地文件路径的条目
    const items: { dataId: number; from: string }[] = [];
    let noPath = 0;
    for (const id of ids) {
      const item: any = videoStore.list.find((v: any) => Number(v.DataID ?? v.Id) === Number(id));
      const p = String(item?.Path || '');
      if (!p) { noPath++; continue; }
      items.push({ dataId: id, from: p });
    }
    if (!items.length) { ElMessage.warning('所选影片都没有本地文件路径，无法移动'); return; }

    const d: any = await api.dialog.openDirectory({ title: `选择目标目录（将移动 ${items.length} 个文件）` });
    if (!d?.ok || !d.data) return;

    try {
      await ElMessageBox.confirm(
        `确认将 ${items.length} 个影片文件移动到：\n${String(d.data)}\n\n移动后库内路径会自动更新。`,
        '批量移动', { type: 'warning' });
    } catch { return; }

    const r: any = await api.videoOps.moveFiles(items, String(d.data));
    // 契约：moveFiles 返回 {ok, data}；整体失败时 r.data 为空，需先判 ok，
    // 否则会误报「已移动 0 个文件」成功（M4）
    if (!r?.ok) {
      ElMessage.error('批量移动失败：' + (r?.error || '未知错误'));
      return;
    }
    const data = r.data || {};
    const moved = (data.moved || []).length;
    const failed = data.failed || [];
    if (failed.length) {
      ElMessage.warning(`已移动 ${moved} 个，失败 ${failed.length} 个${failed[0]?.error ? `：${failed[0].error}` : ''}`);
    } else {
      ElMessage.success(`已移动 ${moved} 个文件${noPath ? `（${noPath} 条无本地路径已跳过）` : ''}`);
    }
    videoGridRef.value?.clearSelection?.();
    await videoStore.loadList();
  }

  /** 选中汇总条（工具栏选择操作条）的按钮分发 */
  function onEditAction(action: string): void {
    switch (action) {
      case 'sync':   void onBatchSync('selected'); break;
      case 'tag':    void onBatchTag(); break;
      case 'delete': void onBatchDelete(); break;
      case 'fav':    void onBatchFav(); break;
      case 'screenshot': videoGridRef.value?.batchScreenshot?.(); break;
      case 'move':   void onBatchMove(); break;
    }
  }

  /** 选择操作条的选择范围指令（全选/反选/选未同步/清空） */
  function onSelectionCmd(cmd: string): void {
    const g = videoGridRef.value;
    if (!g) return;
    if (cmd === 'select-all') g.selectAll();
    else if (cmd === 'invert') g.invert();
    else if (cmd === 'select-unsynced') g.selectUnsynced();
    else if (cmd === 'clear') g.clearSelection();
  }

  return {
    getSelectedIds,
    onBatchSync, onBatchSyncConfirm,
    onBatchFav, onBatchTag, onBatchDelete, onBatchMove,
    onEditAction, onSelectionCmd,
  };
}
