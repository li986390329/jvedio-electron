/**
 * 磁盘分析会话状态：快照、统计进度、批量删除。
 * 统计与删除都走标准 {ok,data} 契约；新扫描淘汰旧扫描，避免慢请求覆盖新结果。
 */
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { runAction } from '@/composables/use-async-action';
import { useApi } from '@/composables/use-api';
import { shouldScan } from './disk-cache-policy';
import type { DiskAnalyzeDTO, DiskDeleteResult } from '@/types';

const DELETE_CHUNK = 100;

export const useDiskAnalyzeStore = defineStore('diskAnalyze', () => {
  const { api, hasApi } = useApi();
  const snapshot = ref<DiskAnalyzeDTO | null>(null);
  const loading = ref(false);
  const deleting = ref(false);
  const error = ref('');
  const items = computed(() => snapshot.value?.items || []);
  const summary = computed(() => snapshot.value?.summary || null);
  const hasData = computed(() => items.value.length > 0);

  let requestToken = 0;
  let requestSeq = 0;
  function nextRequestId(): string {
    requestSeq += 1;
    return `disk-${Date.now().toString(36)}-${requestSeq.toString(36)}`;
  }

  /**
   * 快照缓存 + 请求去重。
   *
   * 面板用 v-else-if 挂载，切走再切回会销毁重建。若 onMounted 无条件重扫，
   * 每次点 Tab 都要对全库逐个 fs.statSync —— 大库主进程阻塞几百毫秒到数秒，
   * 表现就是"点一下卡一下"。磁盘占用本就是时点快照（头部显示扫描时间），
   * 因此同一库的快照直接复用；只有用户点「重新扫描」或删完文件才 force 重扫。
   */
  let inflight: Promise<void> | null = null;
  let inflightDbId = 0;

  function load(dbId: number, force = false): Promise<void> {
    if (!hasApi || !api?.disk) {
      error.value = '当前环境不支持磁盘分析';
      return Promise.resolve();
    }
    if (!shouldScan(snapshot.value?.dbId ?? null, dbId, force)) return Promise.resolve();
    if (inflight && inflightDbId === dbId) return inflight;

    inflightDbId = dbId;
    inflight = (async () => {
      const token = ++requestToken;
      loading.value = true;
      error.value = '';
      let message = '';
      try {
        const result = await runAction<DiskAnalyzeDTO>(
          () => api.disk.analyze({ dbId, requestId: nextRequestId() }),
          {
            silent: true,
            // onError 在 token 校验之前触发：旧扫描被顶替后迟到的 STALE_REQUEST
            // 若在这里直接写 error，会覆盖新扫描已写入的成功/失败状态，必须同 token 守卫。
            onError: (msg) => { if (token === requestToken) message = msg; },
          },
        );
        if (token !== requestToken) return;   // 旧扫描回来时不许覆盖新结果（含 loading/error）
        loading.value = false;
        if (result.ok) {
          snapshot.value = result.data || null;
          error.value = '';
        } else if (message !== 'STALE_REQUEST') {
          // 失败保留上一次成功快照，由 StateBlock 以提示条展示，不清空用户看到的结果
          error.value = message || '磁盘分析失败';
        }
      } finally {
        // 只有「仍是当前这一轮」才清 inflight：换库/强制重扫会生成新 token 并覆盖
        // inflight promise，旧轮迟到的 finally 不能把新一轮的标记误清掉（否则并发去重失效）。
        if (token === requestToken && inflightDbId === dbId) {
          inflight = null;
          inflightDbId = 0;
        }
      }
    })();
    return inflight;
  }

  async function remove(dbId: number, dataIds: number[]): Promise<DiskDeleteResult> {
    const empty: DiskDeleteResult = { deleted: 0, failed: 0, freedBytes: 0, details: [] };
    if (!hasApi || !api?.disk || !dataIds.length) return empty;
    deleting.value = true;
    const merged: DiskDeleteResult = { ...empty, details: [] };
    try {
      for (let i = 0; i < dataIds.length; i += DELETE_CHUNK) {
        const chunk = dataIds.slice(i, i + DELETE_CHUNK);
        const r = await runAction<DiskDeleteResult>(
          () => api.disk.delete({ dbId, dataIds: chunk }),
          { silent: true, onError: (msg) => { error.value = msg; } },
        );
        if (!r.ok) {
          merged.failed += chunk.length;
          continue;
        }
        merged.deleted += r.data?.deleted || 0;
        merged.failed += r.data?.failed || 0;
        merged.freedBytes += r.data?.freedBytes || 0;
        merged.details.push(...(r.data?.details || []));
      }
      // 文件已删、库内路径已清：旧快照不再反映真实占用，必须强制重扫。
      if (merged.deleted > 0) await load(dbId, true);
      return merged;
    } finally {
      deleting.value = false;
    }
  }

  return { snapshot, loading, deleting, error, items, summary, hasData, load, remove };
});
