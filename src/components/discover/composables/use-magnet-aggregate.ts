/**
 * use-magnet-aggregate —— 「磁力聚合搜索」岛（从 VideoDetailPanel.vue 原样迁出）
 * ----------------------------------------------------------------------------
 * 拆分说明（2026-11-22，架构评审 P0-2 第一阶段：脚本岛 → composable）：
 * 本文件是 VideoDetailPanel.vue 1856-2000 磁力部分的**逐行搬运**，不改任何行为。
 * 注意区分两套磁力 UI（都在面板里）：
 *   · 本岛 = 「磁力搜索」六引擎聚合（api.discovery.magnetSearch，结果入库持久化）；
 *   · 面板里的「磁力链接」区 = 评论区磁力解析（magnetItems/magnetView），
 *     属于链接解析域，仍留在面板，不归本岛。
 *
 * 注入契约：
 *   getVid()      —— 当前影片番号
 *   detailChanged —— 换片触发源（面板传 () => payload.value?.detail）：
 *                    触发时清空上一部结果并「本地优先」重查
 *
 * 自持生命周期：磁力进度事件订阅与注销由本 composable 自行管理。
 */
import { computed, onBeforeUnmount, onMounted, reactive, watch, type WatchSource } from 'vue';
import { useApi } from '@/composables/use-api';
import { runActionData } from '@/composables/use-async-action';

export interface MagnetAggregateOptions {
  getVid: () => string;
  detailChanged: WatchSource<unknown>;
}

export function useMagnetAggregate(opts: MagnetAggregateOptions) {
  const { getVid, detailChanged } = opts;
  const { api, hasApi } = useApi();

  /* ---------- 磁力聚合搜索（other-func2 六引擎，在线片源下方） ----------
     结果**入库持久化**：打开详情本地优先（零网络，标识「本地 + 搜索时间」）；
     「重新搜索」联网增量合并入库。引擎 chips 可点击切换：全部（聚合去重）/
     单引擎（该源原始列表）。 */
  interface MagnetAggRow {
    title: string; maglink: string; size: string; date: string; src: string;
    files?: string; engine: string; hash: string; updatedAt: number;
  }
  const magnetAgg = reactive({
    loading: false,
    searched: false,
    rows: [] as MagnetAggRow[],
    engines: [] as Array<{ name: string; status: string; count: number; error?: string }>,
    activeTab: 'all' as string,
    sort: 'sources' as 'sources' | 'size' | 'newest',
    onlyMulti: false,
    fromLocal: false,
    searchedAt: 0,
    showAll: false,
  });
  let magnetAggSeq = 0;
  /** 全部 tab 的聚合视图：按 hash 去重，sources=拥有该哈希的引擎 */
  const magnetAggMerged = computed(() => {
    const byHash = new Map<string, MagnetAggRow & { sources: string[] }>();
    for (const r of magnetAgg.rows) {
      const found = byHash.get(r.hash);
      if (found) {
        if (!found.sources.includes(r.engine)) found.sources.push(r.engine);
        if ((!found.title || found.title.startsWith('magnet:?')) && r.title && !r.title.startsWith('magnet:?')) {
          found.title = r.title; found.size = r.size || found.size;
          found.date = r.date || found.date; found.src = r.src || found.src;
        }
      } else {
        byHash.set(r.hash, { ...r, sources: [r.engine] });
      }
    }
    return [...byHash.values()];
  });
  const magnetEngines = computed(() => magnetAgg.engines);
  const magnetAggView = computed(() => {
    // tab 切换：all=聚合视图；单引擎=该源原始行
    let list: Array<MagnetAggRow & { sources?: string[] }> =
      magnetAgg.activeTab === 'all'
        ? magnetAggMerged.value
        : magnetAgg.rows.filter(r => r.engine === magnetAgg.activeTab);
    if (magnetAgg.onlyMulti && magnetAgg.activeTab === 'all') {
      list = list.filter(i => (i.sources?.length || 1) > 1);
    }
    const out = [...list];
    if (magnetAgg.sort === 'size') out.sort((a, b) => magSizeBytes(b.size) - magSizeBytes(a.size));
    else if (magnetAgg.sort === 'newest') out.sort((a, b) => magDateTs(b.date) - magDateTs(a.date));
    return out;
  });
  const magnetLocalTip = computed(() => {
    if (!magnetAgg.searchedAt) return '';
    const t = new Date(magnetAgg.searchedAt);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${t.getMonth() + 1}-${t.getDate()} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
  });
  function magSizeBytes(s: string): number {
    const m = String(s || '').match(/([\d.,]+)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB|B)/i);
    if (!m) return 0;
    const u: Record<string, number> = { b: 1, kb: 1024, kib: 1024, mb: 1048576, mib: 1048576, gb: 1073741824, gib: 1073741824, tb: 1099511627776, tib: 1099511627776 };
    return Number(m[1].replace(/,/g, '')) * (u[m[2].toLowerCase()] || 1);
  }
  function magDateTs(s: string): number {
    const m = String(s || '').match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : 0;
  }
  function onMagnetProgress(ev: any): void {
    const vid = getVid();
    if (!ev || !vid || String(ev.vid || '').toLowerCase() !== String(vid).toLowerCase()) return;
    if (!Array.isArray(magnetAgg.engines)) return;
    const eng = magnetAgg.engines.find(e => e.name === ev.engine);
    if (eng && ev.status && ev.status !== 'start') {
      eng.status = ev.status;
      eng.count = ev.count ?? eng.count;
      eng.error = ev.error;
    }
  }
  async function loadMagnetAgg(force = false): Promise<void> {
    const vid = getVid();
    if (!vid || !hasApi || !api?.discovery?.magnetSearch) return;
    const seq = ++magnetAggSeq;
    magnetAgg.loading = true;
    try {
      const r = await runActionData(
        () => api.discovery.magnetSearch({ vid, force }),
        { label: '磁力聚合搜索', silent: true },
      );
      if (r && seq === magnetAggSeq) {
        magnetAgg.engines = r.engines || [];
        magnetAgg.rows = r.rows || [];
        magnetAgg.fromLocal = !!r.fromLocal;
        magnetAgg.searchedAt = r.searchedAt || 0;
        magnetAgg.searched = true;
        magnetAgg.activeTab = 'all';
        magnetAgg.showAll = false;
      }
    } catch (e: any) {
      console.warn('磁力聚合搜索失败：', e?.message || e);
    } finally {
      if (seq === magnetAggSeq) magnetAgg.loading = false;
    }
  }

  // 换片：清空上一部结果，本地优先重查（库有数据零网络返回）
  watch(detailChanged, () => {
    magnetAggSeq++;
    magnetAgg.rows = [];
    magnetAgg.engines = [];
    magnetAgg.searched = false;
    magnetAgg.loading = false;
    magnetAgg.fromLocal = false;
    magnetAgg.searchedAt = 0;
    magnetAgg.activeTab = 'all';
    magnetAgg.showAll = false;
    const vid = getVid();
    if (vid) void loadMagnetAgg(false);
  });

  /* ---------- 磁力进度事件：组件挂载即订阅，随组件销毁注销 ---------- */
  let unsubMagnetProgress: (() => void) | null = null;
  onMounted(() => {
    if (hasApi && api?.discovery?.onMagnetProgress) {
      unsubMagnetProgress = api.discovery.onMagnetProgress(onMagnetProgress);
    }
  });
  onBeforeUnmount(() => {
    if (unsubMagnetProgress) { unsubMagnetProgress(); unsubMagnetProgress = null; }
  });

  return {
    /** 聚合搜索主状态（loading/rows/engines/activeTab/sort/showAll…） */
    magnetAgg,
    /** 引擎 tab 列表（含逐引擎点亮状态） */
    magnetEngines,
    /** 「全部」tab 的按 hash 聚合视图 */
    magnetAggMerged,
    /** 当前 tab 的展示行 */
    magnetAggView,
    /** 「本地 · MM-dd HH:mm」徽标文案 */
    magnetLocalTip,
    /** force=true 联网增量合并入库；false=本地优先零网络 */
    loadMagnetAgg,
  };
}
