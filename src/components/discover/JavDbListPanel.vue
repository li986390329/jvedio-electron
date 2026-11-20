<!--
  JavDbListPanel.vue - 发现栏 DB tab（javdb580.com 列表解析浏览）
  ------------------------------------------------------------
  只解析站点固定 tab 的列表内容：全部 / 有码 / 欧美（站点原样分页 ?page=N）。
  卡片：竖版封面（147:200）+ 番号 + 标题 + 评分 + 日期 + 标签（可播放/中字/含磁链/今日新种）。
  封面走主进程代理（c0.jdbstatic.com 被墙）落盘持久化，批量预检 + 失败负缓存同 NetflavPanel。
  点击卡片 → 按番号跳本地库搜索（emit searchVid，MainView 接发现页同款 onDiscoverSearchVid）。
  注意：不能叫 JavdbPanel.vue —— 那个名字已被「内嵌站点浏览」面板占用。
-->
<template>
  <div class="jdb-panel ds-view-root">
    <div class="disc-head">
      <div ref="navEl" class="kind-nav" role="tablist" aria-label="DB 栏目">
        <span
          class="nav-indicator"
          :class="{ ready: ind.ready }"
          :style="{ transform: `translateX(${ind.x}px)`, width: `${ind.w}px` }"
          aria-hidden="true" />
        <button
          v-for="(t, i) in TABS"
          :key="t.key"
          type="button"
          role="tab"
          class="kind-btn"
          :class="{ active: activeTab === t.key }"
          :aria-selected="activeTab === t.key"
          :ref="el => setBtn(el, i)"
          @click="onTab(t.key)">
          {{ t.label }}
        </button>
      </div>
    </div>

    <!-- 面板工具栏：标题 / 获取时间 / 数量 + 刷新 -->
    <div class="panel-head">
      <div class="head-left">
        <span class="panel-title">{{ panelTitle }}</span>
        <span v-if="localTip" class="fetch-time">获取于 {{ localTip }}</span>
        <span v-if="!loading && cards.length" class="head-stat ds-num">共 {{ cards.length }} 部</span>
      </div>
      <div class="head-right">
        <el-button size="small" :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
      </div>
    </div>

    <!-- 筛选（站点 vft 参数）+ 排序（评分/评价 × 正倒序，客户端） -->
    <div class="filter-bar">
      <el-radio-group v-model="filterKey" size="small">
        <el-radio-button v-for="f in FILTERS" :key="f.key" :value="f.key">{{ f.label }}</el-radio-button>
      </el-radio-group>
      <div class="sort-group">
        <span class="sort-label">排序</span>
        <el-select v-model="sortKey" size="small" class="sort-sel" :disabled="loading">
          <el-option v-for="s in SORTS" :key="s.key" :value="s.key" :label="s.label" />
        </el-select>
        <el-button
          size="small" class="sort-dir-btn"
          :title="sortDir === 'desc' ? '倒序（高→低）' : '正序（低→高）'"
          @click="sortDir = sortDir === 'desc' ? 'asc' : 'desc'">
          {{ sortDir === 'desc' ? '↓ 倒序' : '↑ 正序' }}
        </el-button>
      </div>
    </div>

    <!-- 三态：骨架 / 空态 / 正文，判据统一走 view-state.ts -->
    <StateBlock
      :loading="loading"
      :error="error"
      :has-data="sortedCards.length > 0"
      :blocking="false"
      fill
      loading-text="正在获取新片速递列表…"
      empty-text="该筛选下暂无影片，点击「刷新」或换一个筛选">
      <template #empty-icon><el-icon :size="36"><Film /></el-icon></template>

      <template #skeleton>
        <div class="grid">
          <div v-for="n in 10" :key="n" class="card ds-skeleton-card">
            <div class="ph-img ds-skeleton"></div>
            <div class="ph-line ds-skeleton"></div>
            <div class="ph-line short ds-skeleton"></div>
          </div>
        </div>
      </template>

      <el-scrollbar class="panel-body">
        <div class="grid">
          <div
            v-for="(m, i) in pagedCards"
            :key="m.videoId + i"
            class="card ds-enter"
            :style="{ '--i': i }"
            :title="`点击查看详情：${m.title}`"
            @click="openDetail(m)">
            <div class="cover-box">
              <img
                v-if="imageSrc[m.videoId]"
                :src="imageSrc[m.videoId]"
                class="ds-img-cover" loading="lazy" referrerpolicy="no-referrer"
                @error="onImgFail(m.videoId)" />
              <div v-else class="cover-fallback">{{ m.vid || '暂无封面' }}</div>
              <span v-if="m.canPlay" class="play-flag" :class="{ cn: m.cnSub }">{{ m.cnSub ? '中字可播放' : '可播放' }}</span>
              <span class="cover-hint">查看详情</span>
            </div>
            <div class="card-main">
              <div class="vid-row">
                <span class="vid text-ellipsis">{{ m.vid || '—' }}</span>
                <span v-if="m.score > 0" class="score ds-num">{{ m.score.toFixed(2) }}</span>
              </div>
              <div class="title clamp-2">{{ m.title }}</div>
              <div class="card-sub">
                <span v-if="m.date" class="ds-num">{{ m.date }}</span>
                <span v-if="m.freshTag" class="fresh-tag" :title="m.freshTag">{{ m.freshTag }}</span>
                <button
                  v-if="m.vid"
                  type="button" class="code-chip"
                  :title="`复制番号 ${m.vid}`"
                  @click.stop="copyVid(m.vid)">
                  <el-icon><DocumentCopy /></el-icon>{{ m.vid }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </el-scrollbar>
    </StateBlock>

    <!-- 影片详情弹窗：与发现页/Netflav 同一套 VideoDetailPanel。
         详情从 javdb 影片页 og:meta 解析（主进程 videoDetail 的 javdb 分支），
         番号 seed 兜底 —— 在线片源探测/磁力/预告片按 vid 自动工作。 -->
    <VideoDetailPanel
      :visible="detailVisible"
      :item="detailItem"
      @close="detailVisible = false"
      @search-vid="vid => emit('searchVid', vid)" />

    <!-- 客户端分页：排序结果 30/页 -->
    <el-pagination
      v-if="totalCount > PAGE_SIZE"
      v-model:current-page="pageNo"
      class="pager" layout="prev, pager, next" :page-size="PAGE_SIZE"
      :total="totalCount" hide-on-single-page />
  </div>
</template>

<script lang="ts">
/* ---------- 模块级缓存（跨挂载，与 NetflavPanel 同一套秒开体验） ---------- */
export interface JdbCard {
  videoId: string; vid: string; title: string; cover: string;
  score: number; votes: number; date: string;
  canPlay?: boolean; cnSub?: boolean; hasMagnet?: boolean; freshTag?: string;
}
/** 已抓页面缓存：`${tab}:p${page}` → 卡片（本次会话内有效） */
const modulePages = new Map<string, { cards: JdbCard[]; fetchedAt: number }>();
/** 图片代理结果（file://）：磁盘持久化在主进程，内存映射跨挂载保留 */
const moduleImageSrc = reactive<Record<string, string>>({});
const moduleImageLoading = reactive<Record<string, boolean>>({});
/** 代理失败负缓存：失败 key 本会话不再重试（刷新时清空） */
const moduleImageFailed = new Set<string>();
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { DocumentCopy, Film, Refresh } from '@element-plus/icons-vue';
import StateBlock from '@/components/common/StateBlock.vue';
import VideoDetailPanel from '@/components/discover/VideoDetailPanel.vue';
import { useApi } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';
import type { VideoRankItem } from '@/types';

const props = withDefaults(defineProps<{
  /** 侧栏 payload.tab：all / censored / western */
  tab?: 'all' | 'censored' | 'western';
}>(), { tab: 'all' });

const { api, hasApi } = useApi();
const emit = defineEmits<{
  /** 点击卡片 → 按番号跳本地库搜索（发现页同款） */
  searchVid: [vid: string];
}>();

const TABS = [
  { key: 'all',      label: '全部' },
  { key: 'censored', label: '有码' },
  { key: 'western',  label: '欧美' },
] as const;
type TabKey = typeof TABS[number]['key'];

const loading = ref(false);
const error = ref('');
const activeTab = ref<TabKey>((props.tab as TabKey) || 'all');
const pageNo = ref(1);
const cards = ref<JdbCard[]>([]);
const localTip = ref('');

/* ---------- 筛选 / 排序（筛选走站点 vft 参数，排序客户端执行） ---------- */
const FILTERS = [
  { key: 'all',        label: '全部' },
  { key: 'playable',   label: '可播放' },
  { key: 'cnplayable', label: '中字可播放' },
  { key: 'magnet',     label: '含磁链' },
  { key: 'subtitle',   label: '含字幕' },
] as const;
type FilterKey = typeof FILTERS[number]['key'];
const filterKey = ref<FilterKey>('all');
const SORTS = [
  { key: 'score', label: '评分' },
  { key: 'votes', label: '评价' },
] as const;
type SortKey = typeof SORTS[number]['key'];
const sortKey = ref<SortKey>('score');
const sortDir = ref<'desc' | 'asc'>('desc');

const imageSrc = moduleImageSrc;
const imageLoading = moduleImageLoading;

/* ---------- 派生 ---------- */
const panelTitle = computed(() => {
  const base = TABS.find(t => t.key === activeTab.value)?.label || '新片速递';
  return `新片速递 · ${base}`;
});
/** 排序后的列表（筛选已由站点 vft 参数完成） */
const sortedCards = computed<JdbCard[]>(() => {
  const list = [...cards.value];
  const dir = sortDir.value === 'desc' ? -1 : 1;
  list.sort((a, b) => {
    if (sortKey.value === 'votes') return ((a.votes || 0) - (b.votes || 0)) * dir;
    return ((a.score || 0) - (b.score || 0)) * dir;
  });
  return list;
});
/** 客户端分页（30/页）作用于排序结果 */
const pagedCards = computed(() =>
  sortedCards.value.slice((pageNo.value - 1) * PAGE_SIZE, pageNo.value * PAGE_SIZE));
const totalCount = computed(() => sortedCards.value.length);

/* ---------- 分段控件滑动指示器（与 NetflavPanel 同款，改动两处同步） ---------- */
const navEl = ref<HTMLElement | null>(null);
const ind = reactive({ x: 0, w: 0, ready: false });
const btnEls: (HTMLElement | null)[] = [];
function setBtn(el: unknown, i: number): void {
  btnEls[i] = (el as HTMLElement | null) ?? null;
}
function syncIndicator(): void {
  const i = TABS.findIndex(t => t.key === activeTab.value);
  const el = btnEls[i];
  if (!el || !el.offsetWidth) { ind.ready = false; return; }
  ind.x = el.offsetLeft;
  ind.w = el.offsetWidth;
  ind.ready = true;
}
function onResize(): void { syncIndicator(); }
let ro: ResizeObserver | null = null;
onMounted(() => {
  nextTick(syncIndicator);
  window.addEventListener('resize', onResize);
  if (typeof ResizeObserver !== 'undefined' && navEl.value) {
    ro = new ResizeObserver(onResize);
    ro.observe(navEl.value);
  }
});
watch(activeTab, () => nextTick(syncIndicator));
onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize);
  try { ro?.disconnect(); } catch { /* ignore */ }
  ro = null;
});

/* ---------- 图片代理：并发队列 + 批量预检 + 失败负缓存（同 NetflavPanel） ---------- */
let imageQueue: Array<{ key: string; url: string }> = [];
let imageActive = 0;
const IMG_CONCURRENCY = 5;

function queueImages(items: Array<{ key: string; url?: string }>): void {
  for (const it of items) {
    if (!it.url || !/^https?:\/\//i.test(it.url)) continue;
    if (imageSrc[it.key] || imageLoading[it.key] || moduleImageFailed.has(it.key)) continue;
    imageLoading[it.key] = true;
    imageQueue.push({ key: it.key, url: it.url });
  }
  void drainImages();
}

async function drainImages(): Promise<void> {
  if (!hasApi || !api?.discovery?.javdbImage) return;
  while (imageActive < IMG_CONCURRENCY) {
    const next = imageQueue.shift();
    if (!next) break;
    imageActive += 1;
    void (async () => {
      try {
        const r = await api.discovery.javdbImage({ videoId: next.key, url: next.url });
        if (r?.ok && r.data?.file) imageSrc[next.key] = 'file:///' + String(r.data.file).replace(/\\/g, '/');
        else moduleImageFailed.add(next.key);
      } catch { moduleImageFailed.add(next.key); }
      finally {
        delete imageLoading[next.key];
        imageActive -= 1;
        void drainImages();
      }
    })();
  }
}

/** 批量预检：重启后内存映射全空，一次 IPC 拿回全部已缓存封面，miss 的才进下载队列 */
async function precheckImages(items: Array<{ key: string; url?: string }>): Promise<void> {
  const pending = items.filter(it => it.url && /^https?:\/\//i.test(it.url)
    && !imageSrc[it.key] && !imageLoading[it.key] && !moduleImageFailed.has(it.key));
  if (!pending.length || !hasApi || !api?.discovery?.javdbImageBatch) return;
  try {
    const r = await api.discovery.javdbImageBatch({
      items: pending.map(it => ({ key: it.key, url: String(it.url) })),
    });
    // 预检是尽力而为的加速路径：失败静默走单张队列，不打断加载
    if (!r || !r.ok || !r.data?.files) return;
    for (const f of r.data.files) imageSrc[f.key] = 'file:///' + String(f.file).replace(/\\/g, '/');
  } catch { /* 预检失败走单张队列 */ }
}

function onImgFail(key: string): void {
  delete imageSrc[key];
  moduleImageFailed.add(key);
}

function clearImageFailures(): void {
  moduleImageFailed.clear();
}

/* ---------- 数据加载 ---------- */
const PAGE_SIZE = 30;
function cacheKey(tab: TabKey, filter: FilterKey): string {
  return `${tab}:${filter}`;
}

async function load(tab: TabKey, filter: FilterKey, force = false): Promise<void> {
  if (!hasApi || !api?.discovery?.javdbTab) {
    error.value = '当前环境不支持新片速递列表';
    return;
  }
  const key = cacheKey(tab, filter);
  // 模块缓存命中：秒开（零 IPC）
  if (!force && modulePages.has(key)) {
    const cached = modulePages.get(key)!;
    cards.value = cached.cards;
    localTip.value = localTipOf(cached.fetchedAt);
    return;
  }
  loading.value = true;
  error.value = '';
  const r = await runAction(() => api.discovery.javdbTab({ tab, filter, force }), {
    silent: true, label: '获取新片速递列表',
    onError: msg => { error.value = msg; },
  });
  loading.value = false;
  if (!r.ok || !r.data) return;
  error.value = '';
  const list = (r.data.cards || []) as JdbCard[];
  cards.value = list;
  modulePages.set(key, { cards: list, fetchedAt: r.data.fetchedAt || Date.now() });
  localTip.value = r.data.fetchedAt ? localTipOf(r.data.fetchedAt) : '';
  // 已缓存封面批量预检（重启后秒铺），miss 的进下载队列
  const items = list.map(c => ({ key: c.videoId, url: c.cover }));
  await precheckImages(items);
  queueImages(items);
}

function onTab(key: TabKey): void {
  if (activeTab.value === key) return;
  activeTab.value = key;
  pageNo.value = 1;
  cards.value = [];
  error.value = '';
  void load(key, filterKey.value);
}

function refresh(): void {
  clearImageFailures();
  void load(activeTab.value, filterKey.value, true);
}

function localTipOf(ms: number): string {
  const t = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${t.getMonth() + 1}-${t.getDate()} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

/* ---------- 影片详情弹窗（复用发现页 VideoDetailPanel） ---------- */
const detailVisible = ref(false);
const detailItem = ref<VideoRankItem | null>(null);

/** 卡片点击 → 弹在线详情：detailUrl 指向 javdb 影片页（/v/{code}），
 *  主进程 videoDetail 的 javdb 分支用 og:meta 解析 + 种子兜底（番号/标题/封面不丢）。
 *  详情弹窗里的在线片源探测/磁力/预告片按番号自动工作。 */
function openDetail(m: JdbCard): void {
  detailItem.value = {
    rank: 0,
    videoId: m.videoId,
    vid: m.vid || '',
    title: m.title || m.vid || '',
    coverUrl: m.cover,
    coverFallbackUrl: '',
    detailUrl: `https://javdb580.com/v/${m.videoId}?locale=zh-CN`,
  };
  detailVisible.value = true;
}

async function copyVid(vid: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(vid);
    ElMessage.success(`已复制番号：${vid}`);
  } catch {
    ElMessage.warning('复制失败，请手动选择番号文本');
  }
}

/** 筛选切换 → 按站点 vft 参数重新拉取（对齐 javdb toolbar：URL 上加参数重新获取数据） */
watch(filterKey, () => {
  pageNo.value = 1;
  cards.value = [];
  error.value = '';
  void load(activeTab.value, filterKey.value);
});
watch(() => props.tab, (t?: string) => {
  if (t && t !== activeTab.value) {
    activeTab.value = t as TabKey;
    pageNo.value = 1;
    cards.value = [];
    void load(activeTab.value, filterKey.value);
  }
});

onMounted(() => { void load(activeTab.value, filterKey.value); });

/** 数据/栏目变化后：把当前可见卡片封面排进图片代理队列 */
watch([cards, activeTab], () => {
  queueImages(cards.value.map(c => ({ key: c.videoId, url: c.cover })));
}, { immediate: true });
</script>

<style scoped>
/* 根容器十件套由 .ds-view-root 提供；与 NetflavPanel 同构 */
.jdb-panel { container: jdb / inline-size; }

/* ===== 视图头：分段控件（与 NetflavPanel.vue 同款，改动请两处同步） ===== */
.disc-head {
  flex-shrink: 0;
  display: flex; align-items: center; gap: var(--sp-4);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.kind-nav {
  position: relative; display: flex; align-items: center; gap: 2px;
  padding: 3px; border-radius: var(--r-full);
  background: var(--sidebar-bg);
  border: 1px solid var(--divider-color);
  flex-shrink: 0; max-width: 100%; overflow-x: auto; scrollbar-width: none;
}
.kind-nav::-webkit-scrollbar { display: none; }
.nav-indicator {
  position: absolute; top: 3px; bottom: 3px; left: 0;
  border-radius: var(--r-full);
  background: var(--window-bg);
  box-shadow: var(--elev-1);
  opacity: 0; pointer-events: none;
  transition:
    transform var(--dur-base) var(--ease-smooth),
    width var(--dur-base) var(--ease-smooth),
    opacity var(--dur-fast) var(--ease-standard);
}
.nav-indicator.ready { opacity: 1; }
html.dark .nav-indicator { background: var(--sidebar-hover-bg); box-shadow: none; }
.kind-btn {
  position: relative; z-index: 1;
  display: inline-flex; align-items: center; gap: 5px;
  padding: var(--sp-1) var(--sp-3); height: 26px;
  font-size: var(--fs-sm); font-weight: var(--fw-medium);
  letter-spacing: var(--ls-snug); white-space: nowrap;
  border: none; border-radius: var(--r-full);
  background: transparent; color: var(--window-sub-fg);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard);
}
.kind-btn:hover { color: var(--window-fg); }
html:not(.dark) .kind-btn:hover { background: var(--sidebar-hover-bg); }
html:not(.dark) .kind-btn.active:hover { background: transparent; }
.kind-btn.active { color: var(--el-color-primary); font-weight: var(--fw-semibold); }

/* ===== 面板工具栏（与 BestRatedPanel 同款） ===== */
.panel-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0; flex-wrap: wrap;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.head-left { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; flex-wrap: wrap; }
.panel-title {
  font-size: var(--fs-lg); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug); color: var(--window-fg);
}
.fetch-time, .head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.head-right { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }

/* ===== 网格与卡片：横版（对齐 Netflav 16:10；javdb 海报是竖图，
        object-position: top 保住海报上部人脸区，裁掉的是下部身位） ===== */
.panel-body { flex: 1 1 auto; min-height: 0; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: var(--sp-3); padding: var(--sp-4);
}
.card {
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  padding: var(--sp-2);
  cursor: pointer;
  transition: transform var(--dur-fast) var(--ease-spring),
              box-shadow var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.card:hover {
  transform: translateY(-3px);
  border-color: var(--el-color-primary-light-5);
  box-shadow: var(--elev-2);
}
.cover-box {
  position: relative; width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: var(--r-sm); overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex; align-items: center; justify-content: center;
}
.cover-box img { object-position: top center; }
.cover-fallback {
  padding: 0 var(--sp-2);
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  line-height: var(--lh-snug); text-align: center;
  color: var(--window-muted-fg);
}
.play-flag {
  position: absolute; top: var(--sp-1); left: var(--sp-1);
  padding: 0 var(--sp-2); border-radius: var(--r-full);
  font-size: var(--fs-2xs); line-height: 18px;
  color: #fff;
  background: color-mix(in srgb, var(--el-color-success) 75%, transparent);
}
.play-flag.cn { background: color-mix(in srgb, var(--el-color-primary) 75%, transparent); }
.cover-hint {
  position: absolute; left: 0; right: 0; bottom: 0;
  padding: 3px 0 4px; text-align: center;
  font-size: var(--fs-2xs); letter-spacing: var(--ls-snug);
  color: #fff;
  background: linear-gradient(180deg, transparent, var(--overlay-bg));
  opacity: 0; transform: translateY(6px); pointer-events: none;
  transition: opacity var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-decelerate);
}
.card:hover .cover-hint { opacity: 1; transform: translateY(0); }
.card-main { margin-top: var(--sp-2); }
.vid-row {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-2);
}
.vid { font-size: var(--fs-sm); font-weight: var(--fw-semibold); letter-spacing: var(--ls-snug); color: var(--window-fg); }
.score { font-size: var(--fs-xs); color: var(--el-color-warning); font-weight: var(--fw-semibold); }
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
.fresh-tag {
  font-size: var(--fs-2xs); color: var(--el-color-info);
  background: var(--sidebar-hover-bg);
  padding: 0 var(--sp-1); border-radius: var(--r-full);
}
.code-chip {
  display: inline-flex; align-items: center; gap: 3px;
  max-width: 62%;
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

/* ===== 筛选 / 排序条 ===== */
.filter-bar {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-3); flex-wrap: wrap;
  padding: var(--sp-2) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.sort-group { display: inline-flex; align-items: center; gap: var(--sp-2); }
.sort-label { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.sort-sel { width: 88px; }

/* ===== 骨架 / 分页 ===== */
.ph-img {
  width: 100%; aspect-ratio: 16 / 10;
  border-radius: var(--r-sm); background: var(--sidebar-hover-bg);
}
.ph-line {
  height: 11px; width: 80%; margin-top: var(--sp-2);
  border-radius: var(--r-sm); background: var(--sidebar-hover-bg);
}
.ph-line.short { width: 55%; }
.pager {
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
  border-top: 1px solid var(--divider-color); flex-shrink: 0;
}

@container jdb (max-width: 720px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); }
}
@container jdb (max-width: 560px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
}
</style>
