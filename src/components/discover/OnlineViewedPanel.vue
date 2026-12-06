<!--
  发现栏目 · 在线查看
  ------------------------------------------------------------
  汇总所有在应用内打开过在线详情的影片（高评价 / 新发行 / JavBus /
  新片速递 / Netflav 等共用同一份历史）。老版本已经落进
  discovery_detail_cache 的详情在首次查询时由主进程回填，所以历史缓存也算。

  UI 对齐新片速递：单行工具栏 + 三组胶囊筛选 + 16:10 横版网格卡片
  + 真分页无限滚动。筛选 / 搜索在 SQL 层生效，头部页数与结果严格同口径。
-->
<template>
  <div class="viewed-panel ds-view-root">
    <!-- 工具栏：左侧状态/统计，右侧搜索 + 刷新（与新片速递同一行结构） -->
    <div class="panel-head">
      <div class="head-left">
        <span class="head-state" :class="{ failed: !!error }">
          {{ loading ? '正在读取历史…' : error ? '读取失败' : '本地历史' }}
        </span>
        <template v-if="!loading && total">
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="head-stat ds-num">共 {{ total }} 部</span>
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="head-stat ds-num">第 {{ page }} / {{ pages }} 页</span>
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="head-stat ds-num">已加载 {{ page }} 页 · {{ items.length }} 部</span>
        </template>
        <span v-else-if="!loading && !error" class="head-stat">当前条件下暂无记录</span>
      </div>

      <div class="head-right">
        <el-input
          v-model="searchInput"
          class="head-search"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索番号 / 标题 / ID"
          @input="onSearchInput"
          @clear="onSearchNow"
          @keyup.enter="onSearchNow" />
        <el-button size="small" :icon="Refresh" :loading="loading" @click="reload">
          刷新
        </el-button>
      </div>
    </div>

    <!-- 筛选工具条：来源 / 缓存 / 排序，三组语义独立；切换即重查，页数同步 -->
    <div class="filter-bar">
      <div class="fb-group">
        <span class="fb-label">来源</span>
        <div class="fb-pills">
          <button
            v-for="s in SITE_FILTERS" :key="s.key"
            type="button" class="fb-pill"
            :class="{ active: siteFilter === s.key }"
            @click="onSiteChange(s.key)">
            {{ s.label }}
          </button>
        </div>
      </div>

      <div class="fb-group">
        <span class="fb-label">缓存</span>
        <div class="fb-pills">
          <button
            v-for="c in CACHE_FILTERS" :key="c.key"
            type="button" class="fb-pill"
            :class="{ active: cacheFilter === c.key }"
            @click="onCacheChange(c.key)">
            {{ c.label }}
          </button>
        </div>
      </div>

      <div class="fb-group fb-client">
        <span class="fb-label">排序</span>
        <div class="fb-pills">
          <button
            v-for="s in SORT_FILTERS" :key="s.key"
            type="button" class="fb-pill client"
            :class="{ active: sortKey === s.key }"
            @click="onSortChange(s.key)">
            {{ s.label }}
          </button>
        </div>
      </div>
      <span class="fb-hint">筛选与搜索对全量历史生效</span>
    </div>

    <StateBlock
      :loading="loading"
      :error="error"
      :has-data="items.length > 0"
      :blocking="false"
      fill
      loading-text="正在读取在线查看历史…"
      empty-text="该条件下暂无记录。试试清除搜索词，或切换来源 / 缓存条件。">
      <template #empty-icon>
        <el-icon :size="36"><Film /></el-icon>
      </template>

      <template #skeleton>
        <div class="grid">
          <div v-for="n in 10" :key="n" class="card ds-skeleton-card">
            <div class="ph-img ds-frame"></div>
            <div class="ph-line ds-skeleton"></div>
            <div class="ph-line short ds-skeleton"></div>
          </div>
        </div>
      </template>

      <el-scrollbar ref="listScrollRef" class="panel-body" @scroll="onScroll">
        <div class="grid">
          <div
            v-for="(it, i) in items"
            :key="it.dedupeKey || it.cacheKey || i"
            class="card ds-enter"
            :title="`点击查看详情：${it.title || it.vid}`"
            @click="openDetail(it)">
            <div class="cover-box ds-frame">
              <img
                v-if="it.coverUrl && !brokenCover[it.dedupeKey]"
                :src="it.coverUrl"
                class="ds-img-cover"
                :alt="it.vid || it.title"
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="brokenCover[it.dedupeKey] = true" />
              <div v-else class="cover-fallback ds-num">{{ it.vid || it.videoId || '—' }}</div>
              <span class="site-flag" :class="`site-${it.site}`">{{ siteLabel(it.site) }}</span>
              <div class="flags">
                <span v-if="it.wished" class="wish-flag" title="已加入意向收藏（发现 → 意向收藏可查看）">已收藏</span>
                <span v-if="it.disliked" class="dislike-flag" title="已标记不感兴趣（详情面板可撤销）">不感兴趣</span>
                <span class="viewed-flag" title="已在应用内打开过在线详情">已查看</span>
                <span v-if="it.cached" class="cached-flag" title="详情缓存仍在本地">已缓存</span>
              </div>
              <span class="cover-hint ds-caption">
                <el-icon><View /></el-icon>看详情
              </span>
            </div>
            <div class="card-main">
              <div class="vid-row">
                <span class="vid text-ellipsis">{{ it.vid || it.videoId || '—' }}</span>
                <span class="view-time ds-num">{{ timeText(it.viewedAt) }}</span>
              </div>
              <div class="title clamp-2">{{ it.title || '（无标题）' }}</div>
              <div class="card-sub">
                <span v-if="it.firstViewedAt && it.firstViewedAt !== it.viewedAt" class="first-tag ds-num">
                  首看 {{ timeText(it.firstViewedAt) }}
                </span>
                <button
                  v-if="it.vid"
                  type="button" class="code-chip"
                  :title="`复制番号 ${it.vid}`"
                  @click.stop="copyVid(it.vid)">
                  <el-icon><DocumentCopy /></el-icon>{{ it.vid }}
                </button>
                <button
                  v-if="it.vid"
                  type="button" class="mini-op"
                  title="按番号在本地库中查找"
                  @click.stop="emit('searchVid', it.vid)">
                  库中查看
                </button>
                <button
                  v-if="it.detailUrl"
                  type="button" class="mini-op"
                  title="在系统浏览器中打开来源页"
                  @click.stop="openInBrowser(it.detailUrl)">
                  <el-icon><Link /></el-icon>来源
                </button>
              </div>
            </div>
          </div>
        </div>
      </el-scrollbar>
    </StateBlock>

    <!-- 真分页提示：触底会发 IPC，页数 / 总数都是过滤后的口径 -->
    <div v-if="loadingMore" class="load-more-hint">
      <el-icon class="load-more-arrow is-loading"><ArrowDown /></el-icon>
      正在加载第 {{ Math.min(page + 1, pages) }} 页… · 已加载 {{ items.length }} 部
    </div>
    <div v-else-if="hasMore" class="load-more-hint">
      <el-icon class="load-more-arrow"><ArrowDown /></el-icon>
      向下滚动加载更多 · 已加载 {{ page }} 页 · {{ items.length }} 部
    </div>
    <div v-else-if="!loading && items.length" class="load-end-hint ds-num">
      — 已加载 {{ page }} 页 · {{ items.length }} 部 · 共 {{ pages }} 页 —
    </div>

    <VideoDetailPanel
      :visible="detailVisible"
      :item="detailItem"
      @close="detailVisible = false"
      @search-vid="vid => { detailVisible = false; emit('searchVid', vid); }"
      @wish-changed="onWishChanged" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { ArrowDown, DocumentCopy, Film, Link, Refresh, Search, View } from '@element-plus/icons-vue';
import StateBlock from '@/components/common/StateBlock.vue';
import VideoDetailPanel from '@/components/discover/VideoDetailPanel.vue';
import { useApi } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';
import { openInBrowser } from '@/utils/open-external';
import { applyWishFlag, type WishChange } from '@/utils/wish-flags';
import type {
  VideoRankItem, ViewHistoryListParams, ViewHistoryItem, ViewHistorySite,
} from '@/types';

const emit = defineEmits<{ searchVid: [vid: string] }>();
const { api } = useApi();

const PAGE_SIZE = 30;

const SITE_FILTERS = [
  { key: 'all', label: '全部来源' },
  { key: 'javlib', label: 'JavLibrary' },
  { key: 'javdb', label: 'JavDB' },
  { key: 'javbus', label: 'JavBus' },
  { key: 'netflav', label: 'Netflav' },
] as const;
type SiteFilter = typeof SITE_FILTERS[number]['key'];

const CACHE_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'cached', label: '已缓存' },
  { key: 'uncached', label: '缓存已清理' },
] as const;
type CacheFilter = typeof CACHE_FILTERS[number]['key'];

const SORT_FILTERS = [
  { key: 'recent', label: '最近查看' },
  { key: 'oldest', label: '最早查看' },
  { key: 'first', label: '首次查看' },
] as const;
type SortFilter = typeof SORT_FILTERS[number]['key'];

const items = ref<ViewHistoryItem[]>([]);
const total = ref(0);
const pages = ref(0);
const page = ref(1);
const loading = ref(false);
const loadingMore = ref(false);
const error = ref('');
const listScrollRef = ref<any>(null);
const brokenCover = reactive<Record<string, boolean>>({});

const siteFilter = ref<SiteFilter>('all');
const cacheFilter = ref<CacheFilter>('all');
const sortKey = ref<SortFilter>('recent');
const searchInput = ref('');
const keyword = ref('');
let searchTimer: ReturnType<typeof setTimeout> | undefined;
/** 每次请求递增，切筛选 / 搜索时丢弃在途旧响应（防止旧数据覆盖新条件） */
let requestSeq = 0;

const hasMore = computed(() => page.value < pages.value);

function queryOf(p: number): ViewHistoryListParams {
  return {
    page: p,
    pageSize: PAGE_SIZE,
    site: siteFilter.value,
    cached: cacheFilter.value,
    keyword: keyword.value,
    sort: sortKey.value,
  };
}

function resetScroll(): void {
  const wrap = listScrollRef.value?.wrapRef as HTMLElement | undefined;
  if (wrap) wrap.scrollTop = 0;
}

async function load(reset: boolean): Promise<void> {
  const seq = ++requestSeq;
  if (reset) {
    page.value = 1;
    items.value = [];
  }
  loading.value = true;
  error.value = '';
  const r = await runAction(
    () => api.discovery.viewedList(queryOf(page.value)),
    { silent: true, label: '读取在线查看历史', onError: msg => { error.value = msg; } },
  );
  // 先丢弃在途旧响应，再收 loading：否则旧请求会提前关掉新请求的加载态
  if (seq !== requestSeq) return;
  loading.value = false;
  if (!r.ok || !r.data) return;
  const data = r.data;
  items.value = reset ? (data.items || []) : [...items.value, ...(data.items || [])];
  total.value = Number(data.total) || 0;
  pages.value = Number(data.pages) || 0;
  page.value = Number(data.page) || 1;
}

/** 统一「筛选 / 搜索 / 排序变化后重查」入口：清空旧数据 + 回顶 + 从第一页拉 */
function reload(): void {
  requestSeq++;
  loadingMore.value = false;
  resetScroll();
  void load(true);
}

async function loadMore(): Promise<void> {
  if (loading.value || loadingMore.value || !hasMore.value) return;
  const next = page.value + 1;
  const seq = ++requestSeq;
  loadingMore.value = true;
  const r = await runAction(
    () => api.discovery.viewedList(queryOf(next)),
    { silent: true, label: '加载在线查看历史下一页', onError: msg => { error.value = msg; } },
  );
  if (seq !== requestSeq) return;
  loadingMore.value = false;
  if (!r.ok || !r.data) return;
  const data = r.data;
  // 追加而不是整体替换：滚动位置与已读卡片保持稳定
  const known = new Set(items.value.map(x => x.dedupeKey));
  items.value = [...items.value, ...(data.items || []).filter(x => !known.has(x.dedupeKey))];
  total.value = Number(data.total) || 0;
  pages.value = Number(data.pages) || 0;
  page.value = Number(data.page) || next;
}

function onScroll(): void {
  const wrap = listScrollRef.value?.wrapRef as HTMLElement | undefined;
  if (!wrap) return;
  if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 200) void loadMore();
}

/* ---------- 筛选 / 搜索 ---------- */
function onSiteChange(key: SiteFilter): void {
  if (siteFilter.value === key) return;
  siteFilter.value = key;
  reload();
}
function onCacheChange(key: CacheFilter): void {
  if (cacheFilter.value === key) return;
  cacheFilter.value = key;
  reload();
}
function onSortChange(key: SortFilter): void {
  if (sortKey.value === key) return;
  sortKey.value = key;
  reload();
}
function onSearchInput(): void {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => onSearchNow(), 260);
}
function onSearchNow(): void {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = undefined;
  }
  const next = searchInput.value.trim();
  if (next === keyword.value) return;
  keyword.value = next;
  reload();
}

/* ---------- 详情面板：历史条目直接当作榜单卡片复用同一套在线详情 ---------- */
const detailVisible = ref(false);
const detailItem = ref<VideoRankItem | null>(null);

function onWishChanged(change: WishChange): void {
  applyWishFlag(items.value, change);
}

function openDetail(it: ViewHistoryItem): void {
  detailItem.value = {
    rank: 0,
    videoId: it.videoId,
    vid: it.vid,
    title: it.title,
    coverUrl: it.coverUrl,
    coverFallbackUrl: '',
    detailUrl: it.detailUrl,
    viewed: true,
    cached: it.cached,
  };
  detailVisible.value = true;
}

/* ---------- 展示辅助 ---------- */
const SITE_LABEL: Record<ViewHistorySite, string> = {
  javlib: 'JavLibrary', javdb: 'JavDB', javbus: 'JavBus', netflav: 'Netflav',
};
function siteLabel(site: ViewHistorySite): string {
  return SITE_LABEL[site] || '在线';
}
function timeText(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
async function copyVid(vid: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(vid);
    ElMessage.success(`已复制番号：${vid}`);
  } catch {
    ElMessage.warning('复制失败，请手动选择番号文本');
  }
}

onMounted(() => { void load(true); });
</script>

<style scoped>
.viewed-panel { container: viewed / inline-size; }

/* ===== 工具栏（与新片速递同款单行） ===== */
.panel-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-3); flex-wrap: wrap;
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.head-left { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; flex-wrap: wrap; }
.head-right { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; flex-wrap: wrap; }
.head-search { width: 210px; }
.head-state { font-size: var(--fs-sm); color: var(--el-color-primary); font-weight: var(--fw-semibold); }
.head-state.failed { color: var(--el-color-danger); }
.head-meta-sep { color: var(--divider-color); font-size: var(--fs-xs); }
.head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); }

/* ===== 筛选胶囊（与新片速递 filter-bar 同构） ===== */
.filter-bar {
  display: flex; align-items: center; flex-wrap: wrap;
  gap: var(--sp-3) var(--sp-5);
  padding: var(--sp-2) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.fb-group { display: inline-flex; align-items: center; gap: var(--sp-2); min-width: 0; }
.fb-label {
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wide, .08em); color: var(--window-muted-fg);
  user-select: none; flex-shrink: 0;
}
.fb-pills { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.fb-pill {
  height: 26px; padding: 0 12px;
  font-size: var(--fs-xs); font-weight: var(--fw-medium);
  letter-spacing: var(--ls-snug); white-space: nowrap;
  border-radius: var(--r-full);
  border: 1px solid transparent;
  background: transparent; color: var(--window-sub-fg);
  cursor: pointer; user-select: none;
  transition: color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.fb-pill:hover { color: var(--window-fg); background: var(--sidebar-hover-bg); }
.fb-pill.active {
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--el-color-primary) 38%, transparent);
  font-weight: var(--fw-semibold);
}
.fb-pill.client { border-color: var(--divider-color); }
.fb-pill.client.active {
  color: #fff;
  background: var(--el-color-primary);
  border-color: var(--el-color-primary);
}
.fb-group.fb-client { border-left: 1px solid var(--divider-color); padding-left: var(--sp-4); }
.fb-hint { font-size: var(--fs-2xs); color: var(--window-muted-fg); opacity: .8; }

/* ===== 网格卡片：与新片速递一致（220px / 16:10 横版封面） ===== */
.panel-body { flex: 1 1 auto; min-height: 0; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: var(--sp-4) var(--sp-3);
  padding: var(--sp-4);
}
.card {
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  padding: var(--sp-3);
  cursor: pointer;
  transition: transform var(--dur-base) var(--ease-spring),
              box-shadow var(--dur-base) var(--ease-standard),
              border-color var(--dur-base) var(--ease-standard);
}
.card:hover {
  transform: translateY(-5px);
  border-color: var(--cf-frame-hi);
  box-shadow: var(--elev-3);
}
.cover-box.ds-frame {
  padding: 4px;
  aspect-ratio: 16 / 10;
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--cf-mat);
}
.card:hover .cover-box.ds-frame {
  border-color: var(--cf-frame-hi);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--el-color-primary) 25%, transparent);
}
.cover-box img {
  width: 100%; height: 100%; display: block;
  object-fit: cover; object-position: top center;
  border-radius: var(--r-xs);
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.card:hover .cover-box img { transform: scale(1.055); }
.cover-fallback {
  padding: 0 var(--sp-2);
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  line-height: var(--lh-snug); text-align: center;
  color: var(--window-muted-fg);
}
.site-flag {
  position: absolute; top: var(--sp-1); left: var(--sp-1);
  padding: 0 var(--sp-2); border-radius: var(--r-full);
  font-size: var(--fs-2xs); line-height: 18px; color: #fff;
  background: rgba(90, 100, 120, .9);
}
.site-flag.site-javdb { background: rgba(230, 162, 60, .92); }
.site-flag.site-javbus { background: rgba(103, 194, 58, .9); }
.site-flag.site-netflav { background: rgba(64, 158, 255, .92); }
.flags {
  position: absolute; right: 0; top: 0; z-index: 2;
  display: flex; flex-direction: column; align-items: flex-end; gap: 2px;
}
.viewed-flag, .cached-flag, .wish-flag, .dislike-flag {
  padding: 0 5px;
  font-size: var(--fs-2xs); line-height: 15px;
  border-radius: var(--r-sm); color: #fff;
}
.viewed-flag { background: rgba(64, 158, 255, .92); }
.cached-flag { background: rgba(120, 130, 150, .9); }
.wish-flag { background: rgba(230, 162, 60, .92); }
.dislike-flag { background: rgba(190, 80, 90, .92); }
.cover-hint.ds-caption {
  z-index: 3;
  gap: 4px;
  letter-spacing: var(--ls-wide);
}
.card:hover .cover-hint.ds-caption { opacity: 1; transform: translateY(0); }

.card-main { margin-top: var(--sp-3); }
.vid-row {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-2);
}
.vid {
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wider); font-variant-numeric: tabular-nums;
  color: var(--window-fg);
}
.view-time { flex-shrink: 0; font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.title {
  margin-top: 2px; font-size: var(--fs-xs);
  line-height: var(--lh-snug); color: var(--window-muted-fg);
  min-height: 30px;
}
.clamp-2 {
  display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2;
  -webkit-box-orient: vertical; overflow: hidden;
}
.card-sub {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-1); margin-top: var(--sp-1);
  font-size: var(--fs-xs); color: var(--window-muted-fg);
}
.first-tag { font-size: var(--fs-2xs); color: var(--el-color-info); }
.code-chip {
  display: inline-flex; align-items: center; gap: 3px;
  max-width: 58%;
  padding: 0 var(--sp-1); border-radius: var(--r-full);
  border: 1px solid var(--divider-color);
  background: var(--sidebar-hover-bg);
  color: var(--window-sub-fg);
  font-size: var(--fs-2xs); line-height: 18px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.code-chip:hover {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.mini-op {
  display: inline-flex; align-items: center; gap: 2px;
  flex-shrink: 0; padding: 0 var(--sp-1);
  border: 0; border-radius: var(--r-sm);
  background: transparent; color: var(--window-muted-fg);
  font-size: var(--fs-2xs); cursor: pointer;
}
.mini-op:hover { color: var(--el-color-primary); background: var(--sidebar-hover-bg); }

/* ===== 骨架 / 无限滚动提示 ===== */
.ph-img {
  width: 100%; aspect-ratio: 16 / 10;
  border-radius: var(--r-md); background: var(--cf-mat);
}
.ph-line {
  height: 11px; width: 80%; margin-top: var(--sp-2);
  border-radius: var(--r-sm); background: var(--sidebar-hover-bg);
}
.ph-line.short { width: 55%; }
.load-more-hint {
  display: flex; align-items: center; justify-content: center;
  gap: var(--sp-2); flex-shrink: 0;
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
  border-top: 1px solid var(--divider-color);
  font-size: var(--fs-xs); color: var(--window-muted-fg);
}
.load-more-arrow {
  font-size: var(--fs-sm);
  color: var(--el-color-primary);
  animation: viewed-nudge 1.8s var(--ease-standard) infinite;
}
@keyframes viewed-nudge {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(2px); }
}
.load-end-hint {
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
  border-top: 1px solid var(--divider-color); flex-shrink: 0;
  text-align: center; font-size: var(--fs-xs); color: var(--window-muted-fg);
}

@container viewed (max-width: 760px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); }
}
@container viewed (max-width: 560px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
  .head-search { width: 160px; }
}
</style>
