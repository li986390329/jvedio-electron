/**
 * use-discovery-list —— 发现页「榜单列表」加载机（P1-2 收口）
 * ----------------------------------------------------------------------------
 * 收口范围：BestRatedPanel / ActorWorksPanel 两块**逐行同构**的
 * loading + 无限滚动分页机（load 追加去重 / hasMore / ElScrollbar 滚到底追加）。
 * 此前两份实现各自演化，改一处漏一处的风险已在「站点偶发重复条目去重」这种
 * 细节上真实存在。
 *
 * **有意不并入**的面板（不同语义，别硬揉）：
 *   · ActorRankingPanel —— 单页榜单（无分页无滚动），另有头像批量补全机制；
 *   · WishlistPanel / JavDbPanel —— 本地/单发列表（无分页）；
 *   · NetflavPanel —— 图片代理并发队列 + 双 script 模块级缓存，另有拆分计划。
 *
 * 注入契约：
 *   fetcher(page, force)      —— 各面板自己的 IPC 调用（返回 {ok,data} 信封）
 *   supported()               —— hasApi/前置条件检查，false 时 errorText 置 unsupportedText
 *   dedupKey                  —— 追加去重键（默认 videoId；站点偶发重复条目）
 *   onFirstPage()             —— 第 1 页到手钩子（封面降级链 reset 等）
 *   reportForceFetch          —— force 时是否弹「已联网重新获取 · 耗时」提示
 *                                 （榜单类 true，演员作品页 false——与原实现一致）
 *   positionSlot              —— 浏览位置记忆 slot（如 `rank:bestRated:month`）；
 *                                 返回 null 表示禁用。翻页/滚动时把 {page, scrollTop}
 *                                 存 localStorage（browse-position），挂载时先走
 *                                 restoreSaved() 重驱到上次位置，false 才常规拉首屏
 */
import { computed, nextTick, ref, type Ref } from 'vue';
import { ElMessage } from 'element-plus';
import { formatFetchAt } from '@/utils/format';
import { clearBrowsePos, loadBrowsePos, saveBrowsePos, type BrowsePosition } from './browse-position';

/** DiscoveryPayload / ActorWorksPayload 的公共形状（两面板的 IPC 返回一致） */
interface DiscoveryPayloadLike<T> {
  list?: T[];
  page?: number;
  pageCount?: number;
  stale?: boolean;
  error?: string;
  fromCache?: boolean;
  fetchedAt?: number | string;
  fetchedAtText?: string;
  sourceUrl?: string;
}

export interface DiscoveryListOptions<T, P extends DiscoveryPayloadLike<T> = DiscoveryPayloadLike<T>> {
  fetcher: (page: number, force: boolean) =>
    Promise<{ ok?: boolean; data?: P; error?: string } | null | undefined>;
  /** hasApi 等前置检查；false 时置错误文案并跳过加载 */
  supported: () => boolean;
  /** 前置不满足但要**静默跳过**（如演员作品页无 actor 入参时是 no-op 而非错误） */
  skipSilently?: () => boolean;
  unsupportedText?: string;
  failText?: string;
  dedupKey?: (item: T) => string;
  onFirstPage?: () => void;
  reportForceFetch?: boolean;
  /** 浏览位置记忆 slot；返回 null/undefined = 该状态不记忆（如演员未定） */
  positionSlot?: () => string | null | undefined;
}

export function useDiscoveryList<T, P extends DiscoveryPayloadLike<T> = DiscoveryPayloadLike<T>>(opts: DiscoveryListOptions<T, P>) {
  const loading = ref(false);
  const loadingMore = ref(false);
  const errorText = ref('');
  const items = ref<T[]>([]) as Ref<T[]>;
  const payload = ref<P | null>(null) as Ref<P | null>;
  /** 当前 items/payload 所属的位置记忆 slot（restoreSaved 判断内存数据可否直接复用） */
  let loadedSlot: string | null = null;
  /** 还有下一页（解析器从站点分页栏提取的总页数） */
  const hasMore = computed(() => (payload.value?.page || 1) < (payload.value?.pageCount || 1));
  /** 头部展示：当前已加载到第几页 / 站点总页数（无限滚动时随翻页递增） */
  const loadedPages = computed(() => payload.value?.page || 1);
  const totalPages = computed(() => payload.value?.pageCount || 1);

  async function load(force = false, page = 1): Promise<void> {
    if (opts.skipSilently?.()) return;
    if (!opts.supported()) {
      errorText.value = opts.unsupportedText ?? '当前环境不支持在线数据（缺少 discovery IPC）';
      return;
    }
    if (page > 1) loadingMore.value = true; else loading.value = true;
    errorText.value = '';
    const t0 = Date.now();
    // 在途守卫：请求期间 slot 变了（切模式/换演员/换栏目）→ 响应作废直接丢弃。
    // 否则旧源数据会晚到覆盖新源列表 —— 这是切模式的预存在竞态，restoreSaved
    // 的多页顺序重驱把窗口放大成「两个演员的列表串在一页」的污染，必须卡死。
    const slotAtStart = opts.positionSlot?.() || null;
    try {
      const r = await opts.fetcher(page, force);
      if ((opts.positionSlot?.() || null) !== slotAtStart) return;
      if (r?.ok && r.data) {
        payload.value = r.data;
        const list = (r.data.list || []) as T[];
        if (page > 1) {
          // 无限滚动追加：按 dedupKey 去重（站点偶发重复条目）
          const keyOf = opts.dedupKey || ((x: T) => (x as any)?.videoId);
          const seen = new Set(items.value.map(x => keyOf(x)));
          for (const it of list) if (!seen.has(keyOf(it))) items.value.push(it);
        } else {
          items.value = list;
          opts.onFirstPage?.();
        }
        // 浏览位置记忆：force=明确从头读 → 清位；常规翻页 → 记下已到页码
        const slot = opts.positionSlot?.() || null;
        if (slot) {
          loadedSlot = slot;
          if (force) clearBrowsePos(slot);
          else saveBrowsePos(slot, { page: r.data.page || page });
        }
        if (r.data.stale) {
          errorText.value = `重新获取失败，当前展示上次缓存内容：${r.data.error || '网络错误'}`;
        } else if (force && opts.reportForceFetch) {
          // force=true 必定绕过磁盘缓存真实联网（见 discovery-service loadWithCache）；
          // 显示耗时供验证，命中缓存则不谎报成功。
          const secs = ((Date.now() - t0) / 1000).toFixed(1);
          ElMessage.success(r.data.fromCache
            ? `本次未重新抓取，展示缓存（${formatFetchAt(r.data.fetchedAt || r.data.fetchedAtText)}）`
            : `已联网重新获取 · 耗时 ${secs}s（${formatFetchAt(r.data.fetchedAt || r.data.fetchedAtText)}）`);
        }
      } else {
        errorText.value = r?.error || opts.failText || '获取数据失败';
      }
    } catch (e: any) {
      errorText.value = e?.message || String(e);
    } finally {
      loading.value = false;
      loadingMore.value = false;
    }
  }

  /** 切模式/换来源：清空已累积列表后重抓第 1 页 */
  function reloadFromFirstPage(): void {
    items.value = [];
    void load(false, 1);
  }

  /** 列表滚动到底（余量 400px）→ 追加下一页（无限滚动，不再需要点页码）。
   *  ElScrollbar 的 @scroll 只带 scrollTop/scrollLeft —— 真实尺寸要从 wrapRef 读。
   *
   *  【入参形态】模板里写 `@scroll="onListScroll(listScrollRef)"`：`<script setup>`
   *  的 ref 在模板中会经 proxyRefs **自动解包**，因此传进来的已经是 ElScrollbar
   *  组件实例（含 wrapRef），不是 Ref 对象。早期实现按 `Ref` 读 `.value`，拿到
   *  undefined → wrap 为空 → 每次滚动都静默 return，无限滚动整个失效（高评价 /
   *  新发行 / 演员作品三处同时中招）。这里统一兼容实例与 Ref 两种形态：
   *  有 `.value` 就取一层（单测/外部直接传 Ref 的旧调用），否则直接用入参。 */
  function onListScroll(scrollbar: Ref<any> | any): void {
    const inst = (scrollbar as any)?.value ?? scrollbar;
    const wrap = inst?.wrapRef as HTMLElement | undefined;
    if (!wrap) return;
    // 位置记忆：滚动时防抖记下 scrollTop（browse-position 内置每 slot 防抖）
    const slot = opts.positionSlot?.() || null;
    if (slot) saveBrowsePos(slot, { scrollTop: wrap.scrollTop });
    if (loading.value || loadingMore.value || !hasMore.value) return;
    if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 400) {
      void load(false, (payload.value?.page || 1) + 1);
    }
  }

  /** 恢复上次浏览位置（打开/挂载时调用）：把列表重驱到上次页数后恢复 scrollTop。
   *  返回 false = 无可恢复记忆，调用方照旧常规拉首屏。
   *  【wrap 必须最后再取】StateBlock 在 skeleton/empty 态时 el-scrollbar 根本没挂载
   *  （scrollRef 为 null），只有数据渲染切回 content 后 ref 才指向真实滚动容器。 */
  async function restoreSaved(scrollbar: Ref<any> | any): Promise<boolean> {
    const slot = opts.positionSlot?.() || null;
    if (!slot) return false;
    const saved: BrowsePosition | null = loadBrowsePos(slot);
    // 近顶部（<200px）不值得重驱多页，常规首屏即可覆盖
    if (!saved?.page || saved.page <= 1 || (saved.scrollTop ?? 0) < 200) return false;
    const targetPage = Math.min(saved.page, 100); // 防脏数据病态值
    if (!(loadedSlot === slot && (payload.value?.page || 0) >= targetPage && items.value.length)) {
      // 内存数据不属于这个 slot（换演员后回来 / 冷启动）→ 清掉再从第 1 页重驱。
      // 不清直接从第 2 页追加会把上一源的列表串进来（演员作品抽屉真实边界）。
      items.value = [];
      payload.value = null;
      loadedSlot = null;
      for (let p = 1; p <= targetPage; p++) {
        // hasMore 由 payload 派生，首帧（payload 空）必为 false —— 第 1 页须无条件驱动
        if (p > 1 && !hasMore.value) break;      // 站点页数比上次少（榜单滚动）
        await load(false, p);
        if (errorText.value) break;              // 失败/降级：停在已得页数
      }
      if (!items.value.length) return false;
    }
    await nextTick();
    const inst = (scrollbar as any)?.value ?? scrollbar;
    const wrap = inst?.wrapRef as HTMLElement | undefined;
    if (!wrap) return true;
    // clamp 到当前可滚范围：恢复的列表可能比上次短（缓存过期重抓后榜单移动）
    const maxTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
    wrap.scrollTop = Math.min(saved.scrollTop ?? 0, maxTop);
    return true;
  }

  return {
    loading, loadingMore, errorText, items, payload,
    hasMore, loadedPages, totalPages,
    load, reloadFromFirstPage, onListScroll, restoreSaved,
  };
}
