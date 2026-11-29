/**
 * 猜你喜欢 —— 会话状态（跨 Tab 切换存活）
 * 所有算法都在主进程；这里只保存快照、分页、开关和请求令牌。
 */
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { runAction } from '@/composables/use-async-action';
import { useApi } from '@/composables/use-api';
import type {
  RecommendDislikeParams,
  RecommendExposureParams,
  RecommendItemDTO,
  RecommendPrefParams,
  RecommendProfileDTO,
  RecommendSnapshotDTO,
} from '@/types/recommend';

export const useRecommendStore = defineStore('recommend', () => {
  const { api, hasApi } = useApi();
  const snapshot = ref<RecommendSnapshotDTO | null>(null);
  const loading = ref(false);
  const error = ref('');
  const includeWatched = ref(false);
  const showRecent = ref(false);
  const page = ref(1);
  /** 无限滚动：已加载的各页累积列表（主进程仍按 20 条/页返回，这里负责放开） */
  const loadedItems = ref<RecommendItemDTO[]>([]);
  const loadingMore = ref(false);
  /** 与 JavDbListPanel 一致：未放开完的候选数由 snapshot.total 决定 */
  const hasMore = computed(() => !!snapshot.value && loadedItems.value.length < snapshot.value.total);
  const hasData = computed(() => loadedItems.value.length > 0);
  /** 曝光写入失败待重试数（PRD 11：不阻塞结果，但需要明示） */
  const pendingExposureCount = ref(0);

  /** 新请求淘汰旧请求：慢的旧快照回来时不许覆盖新的筛选/刷新结果 */
  let requestToken = 0;
  let opSeq = 0;
  const pendingExposure = new Map<string, RecommendExposureParams>();
  /** opId 仅用于关联/幂等，不是授权凭证；时间、快照、评分等仍由主进程核实 */
  function newOpId(kind: string): string {
    opSeq += 1;
    return `op-${kind}-${Date.now().toString(36)}-${opSeq.toString(36)}`;
  }

  /** runAction 默认吞掉错误文案；这里补一个错误字段给 UI 显示具体原因（不含敏感值） */
  async function runRec<T>(
    invoke: () => Promise<any>,
    onError?: (msg: string, kind: 'envelope' | 'throw') => void,
  ): Promise<{ ok: boolean; data?: T; error?: string }> {
    let message = '';
    const r = await runAction(invoke, {
      silent: true,
      onError: (msg, kind) => { message = msg; onError?.(msg, kind); },
    });
    return { ...r, error: message };
  }

  /**
   * 打开 / 刷新 / 续页共用。append=true 是 store 内部语义（不进 IPC）：
   * 保留已放开卡片、只把新一页追加进去，false 则整表替换。
   * 续页不置 loading，避免 StateBlock 在已有列表上方闪首屏骨架。
   */
  async function load(dbId: number, opts: { refresh?: boolean; page?: number; append?: boolean } = {}): Promise<void> {
    if (!hasApi || !api?.recommend) {
      error.value = '当前环境不支持本地推荐';
      return;
    }
    const appending = !!opts.append;
    const token = ++requestToken;
    if (!appending) loading.value = true;
    error.value = '';
    // 非追加调用一律回第一页：刷新、筛选变化、反馈重算都要从头看；
    // 续页由 loadMore 显式传 page，避免累积列表被替换成中间某页。
    const targetPage = opts.page ?? (appending ? page.value : 1);
    const result = await runRec<RecommendSnapshotDTO>(
      () => api.recommend.load({
        dbId,
        page: targetPage,
        refresh: !!opts.refresh,
        snapshotId: opts.refresh ? undefined : snapshot.value?.snapshotId,
        includeWatched: includeWatched.value,
        showRecent: showRecent.value,
      }),
      (msg, kind) => { if (kind === 'throw') console.warn('[recommend] 加载异常：', msg); },
    );
    if (token !== requestToken) return;   // 已被更晚的请求取代
    if (!appending) loading.value = false;
    if (result.ok) {
      const next = result.data || null;
      const canAppend = appending && !!next && snapshot.value?.snapshotId === next.snapshotId;
      snapshot.value = next;
      page.value = next?.page || 1;
      if (canAppend && next) {
        // 按 dataId 去重：反馈重算或重复触底都不该让同一影片出现两次
        const seen = new Set(loadedItems.value.map(i => i.dataId));
        loadedItems.value = [...loadedItems.value, ...next.items.filter(i => !seen.has(i.dataId))];
      } else {
        loadedItems.value = next?.items || [];
      }
      if (pendingExposure.size) void flushPendingExposure();
    } else {
      // 失败保留上一次成功结果，并明确标记可能过期（不把旧结果伪装成新结果）
      error.value = result.error || '推荐加载失败';
      if (snapshot.value) snapshot.value = { ...snapshot.value, stale: true };
    }
  }

  /** 触底加载下一页；并发/无更多/首屏加载中时不重复发起 */
  async function loadMore(dbId: number): Promise<void> {
    if (loadingMore.value || loading.value || !hasMore.value || !snapshot.value) return;
    loadingMore.value = true;
    try {
      await load(dbId, { page: page.value + 1, append: true });
    } finally {
      loadingMore.value = false;
    }
  }

  function setQuery(next: { includeWatched?: boolean; showRecent?: boolean }): void {
    includeWatched.value = next.includeWatched ?? includeWatched.value;
    showRecent.value = next.showRecent ?? showRecent.value;
  }

  async function setPref(p: RecommendPrefParams): Promise<{ ok: boolean; error?: string; data?: { ok: true; revision: number; prevValue: 0 | 1 | -1 } }> {
    const r = await runRec<{ ok: true; revision: number; prevValue: 0 | 1 | -1 }>(
      () => api.recommend.setPref({ ...p, opId: p.opId || newOpId('pref') }));
    if (r.ok) await load(p.dbId);
    return r;
  }

  async function setDislike(p: RecommendDislikeParams): Promise<{ ok: boolean; error?: string }> {
    const r = await runRec(() => api.recommend.setDislike({ ...p, opId: p.opId || newOpId('dislike') }));
    if (r.ok) await load(p.dbId);
    return r;
  }

  /** 曝光失败：保留内存去重态、标记待重试；后续加载成功后按原 opId 幂等补写 */
  async function recordExposure(p: RecommendExposureParams): Promise<boolean> {
    const key = `${p.snapshotId}:${p.dataId}`;
    const withOp: RecommendExposureParams = { ...p, opId: p.opId || newOpId('exposure') };
    const r = await runRec(() => api.recommend.recordExposure(withOp));
    if (r.ok) pendingExposure.delete(key);
    else pendingExposure.set(key, withOp);
    pendingExposureCount.value = pendingExposure.size;
    return r.ok;
  }

  async function flushPendingExposure(): Promise<void> {
    for (const p of [...pendingExposure.values()]) {
      const key = `${p.snapshotId}:${p.dataId}`;
      // 旧快照已失效时不再重试，避免永久保留失败项（也未声称已持久化）
      if (snapshot.value && p.snapshotId !== snapshot.value.snapshotId) {
        pendingExposure.delete(key);
        pendingExposureCount.value = pendingExposure.size;
        continue;
      }
      await recordExposure(p);
    }
  }

  /**
   * 详情浏览上报（v1.8）：尽力而为，失败静默丢弃——弱信号不值得重试队列。
   * 主进程按天去重，同一影片当天反复打开只计一次。
   */
  async function recordBrowse(dataId: number): Promise<void> {
    if (!hasApi || !api?.recommend) return;
    await runRec(() => api.recommend.recordBrowse({ dataId }));
  }

  async function profile(dbId: number): Promise<RecommendProfileDTO | null> {
    const r = await runRec<RecommendProfileDTO>(() => api.recommend.profile({ dbId }));
    return r.ok ? (r.data || null) : null;
  }

  async function clear(dbId: number): Promise<boolean> {
    const r = await runRec(() => api.recommend.clear({ opId: newOpId('clear') }));
    if (r.ok) {
      snapshot.value = null;
      await load(dbId, { refresh: true });
    }
    return r.ok;
  }

  function reset(): void {
    requestToken += 1;
    snapshot.value = null;
    error.value = '';
    page.value = 1;
    loadedItems.value = [];
    loadingMore.value = false;
    pendingExposure.clear();
    pendingExposureCount.value = 0;
  }

  return {
    snapshot, loading, loadingMore, error, includeWatched, showRecent, page,
    loadedItems, hasMore, hasData, pendingExposureCount,
    load, loadMore, setQuery, setPref, setDislike, recordExposure, recordBrowse, profile, clear, reset,
  };
});
