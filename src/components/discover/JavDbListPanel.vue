<!--
  JavDbListPanel.vue - 发现栏 DB tab（javdb580.com 列表解析浏览）
  ------------------------------------------------------------
  只解析站点固定 tab 的列表内容：全部 / 有码 / 欧美（主进程合并多页，渲染层一次性拿到全量）。
  工具栏：与其他发现栏目同款单行 panel-head —— 左侧状态/时间/数量，右侧栏目 radio
          + 筛选下拉(vft) + 站点排序下拉(vst，随档变化) + 本地排序下拉(评分/评价，纯客户端)
          + 刷新。筛选/站点排序切换 URL 重新拉取；本地排序只作用于已加载数据。
  卡片：本栏目独有的横版尺寸封面（16:10，220px 网格，object-position: top 保住海报上部人脸区）
        + 番号 + 标题 + 评分 + 日期 + 标签（可播放/中字/含磁链/今日新种）。
  加载：无限滚动（客户端按 30 条一批放开可见数，滚动到底追加，无网络请求）。
  封面走主进程代理（c0.jdbstatic.com 被墙）落盘持久化，批量预检 + 失败负缓存同 NetflavPanel。
  点击卡片 → 按番号跳本地库搜索（emit searchVid，MainView 接发现页同款 onDiscoverSearchVid）。
  注意：不能叫 JavdbPanel.vue —— 那个名字已被「内嵌站点浏览」面板占用。
-->
<template>
  <div class="jdb-panel ds-view-root">
    <!-- 工具栏：与其他发现栏目同款单行（左元信息 / 右切换 + 操作）。
         栏目切换（全部/有码/欧美）是真下钻，收进右侧 radio-group；筛选(vft)、
         站点排序(vst)、本地排序(评分/评价) 压成三个紧凑下拉，不再各占一行。 -->
    <div class="panel-head">
      <div class="head-left">
        <FetchStateTag :loading="loading" :payload="fetchState" />
        <template v-if="localTip">
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="fetch-time ds-num">获取于 {{ localTip }}</span>
        </template>
        <span v-if="!loading && cards.length" class="head-meta-sep" aria-hidden="true">·</span>
        <span v-if="!loading && cards.length" class="head-stat ds-num">共 {{ cards.length }} 部</span>
      </div>
      <div class="head-right">
        <el-radio-group :model-value="activeTab" size="small" @change="onTab">
          <el-radio-button v-for="t in TABS" :key="t.key" :value="t.key">{{ t.label }}</el-radio-button>
        </el-radio-group>
        <el-button size="small" :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
      </div>
    </div>

    <!-- 筛选 / 排序工具条：三组语义独立——
         ① 筛选（站点 vft）② 站点排序（vst，随筛选档变化）
         ③ 数据排序（评分/评价，纯客户端，默认不选中，只对已加载数据生效） -->
    <div class="filter-bar">
      <div class="fb-group">
        <span class="fb-label">筛选</span>
        <div class="fb-pills">
          <button
            v-for="f in FILTERS" :key="f.key"
            type="button" class="fb-pill"
            :class="{ active: filterKey === f.key, disabled: loading }"
            :disabled="loading"
            @click="onFilterChange(f.key)">
            {{ f.label }}
          </button>
        </div>
      </div>

      <div v-if="siteSorts.length" class="fb-group">
        <span class="fb-label">排序</span>
        <div class="fb-pills">
          <button
            v-for="s in siteSorts" :key="s.vst"
            type="button" class="fb-pill"
            :class="{ active: siteSortKey === s.vst, disabled: loading }"
            :disabled="loading"
            @click="onSiteSortChange(s.vst)">
            {{ s.label }}
          </button>
        </div>
      </div>
      <span v-else class="fb-sort-fixed ds-num">按发布日期排序</span>

      <div class="fb-group fb-client">
        <span class="fb-label">数据排序</span>
        <div class="fb-pills">
          <button
            v-for="c in CLIENT_SORTS" :key="c.key"
            type="button" class="fb-pill client"
            :class="{ active: clientSort === c.key }"
            :title="`${c.label}（仅对已加载数据生效）`"
            @click="toggleClientSort(c.key)">
            {{ c.label }}
          </button>
        </div>
      </div>
      <span class="fb-hint">数据排序仅对已加载内容生效</span>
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
            <div class="ph-img ds-frame"></div>
            <div class="ph-line ds-skeleton"></div>
            <div class="ph-line short ds-skeleton"></div>
          </div>
        </div>
      </template>

      <el-scrollbar ref="listScrollRef" class="panel-body" @scroll="onListScroll">
        <div class="grid">
          <div
            v-for="(m, i) in visibleCards"
            :key="m.videoId + i"
            class="card ds-enter"
            :title="`点击查看详情：${m.title}`"
            @click="openDetail(m)">
            <div class="cover-box ds-frame">
              <img
                v-if="imageSrc[m.videoId]"
                :src="imageSrc[m.videoId]"
                class="ds-img-cover" loading="lazy" referrerpolicy="no-referrer"
                @error="onImgFail(m.videoId)" />
              <div v-else class="cover-fallback ds-num">{{ m.vid || '—' }}</div>
              <span v-if="m.canPlay" class="play-flag" :class="{ cn: m.cnSub }">{{ m.cnSub ? '中字可播放' : '可播放' }}</span>
              <span class="cover-hint ds-caption">
                <el-icon><View /></el-icon>查看详情
              </span>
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

    <!-- 无限滚动提示：客户端切片是瞬时完成的，没有「加载中」状态，
         因此用静态下箭头提示可继续滚动，不挂转圈图标（转圈会误导为「正在请求却卡住」） -->
    <div v-if="hasMore" class="load-more-hint">
      <el-icon class="load-more-arrow"><ArrowDown /></el-icon>
      向下滚动加载更多 · 已显示 {{ visibleCards.length }} / {{ totalCount }}
    </div>
    <div v-else-if="!loading && cards.length" class="load-end-hint ds-num">
      — 已全部加载 {{ totalCount }} 部 —
    </div>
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
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { ArrowDown, DocumentCopy, Film, Refresh, View } from '@element-plus/icons-vue';
import StateBlock from '@/components/common/StateBlock.vue';
import FetchStateTag from '@/components/discover/FetchStateTag.vue';
import VideoDetailPanel from '@/components/discover/VideoDetailPanel.vue';
import { useApi } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';
import { formatFetchAt } from '@/utils/format';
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

/** 无限滚动每批放开的条数（数据由主进程一次性合并多页返回，渲染层只切片） */
const PAGE_SIZE = 30;

const loading = ref(false);
const error = ref('');
const activeTab = ref<TabKey>((props.tab as TabKey) || 'all');
const cards = ref<JdbCard[]>([]);
const localTip = ref('');
/** 缓存元信息：供头部 FetchStateTag 显示「缓存 / 本地」状态（与其他发现栏目同款） */
const fetchMeta = ref<{ fromLocal: boolean; fetchedAt: number } | null>(null);
const fetchState = computed(() => {
  if (!fetchMeta.value) return null;
  // 传完整时间戳串给 FetchStateTag：它内部会再 formatFetchAt 一次用于 tooltip，
  // 若这里先格式化成 '11-21 00:22'，二次解析会因缺年份落到 Invalid Date。
  const d = new Date(fetchMeta.value.fetchedAt);
  const p = (n: number) => String(n).padStart(2, '0');
  return {
    fromCache: fetchMeta.value.fromLocal,
    fetchedAtText: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`,
  };
});
/** 无限滚动：当前可见条数（客户端切片，数据已全量在内存，滚动到底逐批放开） */
const visibleCount = ref(PAGE_SIZE);
const listScrollRef = ref<any>(null);

/* ---------- 筛选 / 排序 ----------
   筛选档：站点 vft 参数，切换即重新拉取（对齐 javdb580 toolbar，默认「含磁链」）。
   站点排序档：站点 vst 参数，同样重新拉取；选项随筛选档变化（见 SITE_SORTS）。
   本地排序：评分/评价非站点功能，纯客户端对已加载数据排序，默认「默认」=不选中。 */
const FILTERS = [
  { key: 'magnet',     label: '含磁链' },
  { key: 'subtitle',   label: '含字幕' },
  { key: 'review',     label: '含短评' },
  { key: 'playable',   label: '可播放' },
  { key: 'cnplayable', label: '中字可播放' },
  { key: 'all',        label: '全部' },
] as const;
type FilterKey = typeof FILTERS[number]['key'];
const filterKey = ref<FilterKey>('magnet');

interface SiteSortOption { vst: number; label: string }
/** 站点排序档（与后端 javdb-browse.service.ts 的 SITE_SORTS 保持一致）：
 *   含磁链 → 磁链更新(2,默认)/发布日期(1)；可播放/中字可播放 → 更新时间(3,默认)/发布日期(1)；
 *   全部/含字幕/含短评 → 无排序按钮。 */
const SITE_SORTS: Partial<Record<FilterKey, SiteSortOption[]>> = {
  magnet: [{ vst: 2, label: '磁链更新排序' }, { vst: 1, label: '发布日期排序' }],
  subtitle: [{ vst: 2, label: '磁链更新排序' }, { vst: 1, label: '发布日期排序' }],
  playable: [{ vst: 3, label: '更新时间排序' }, { vst: 1, label: '发布日期排序' }],
  cnplayable: [{ vst: 3, label: '更新时间排序' }, { vst: 1, label: '发布日期排序' }],
};
const siteSorts = computed<SiteSortOption[]>(() => SITE_SORTS[filterKey.value] || []);
/** 当前生效的站点排序值；无排序按钮的档为 undefined */
const siteSortKey = ref<number | undefined>(defaultVstOf("magnet"));
function defaultVstOf(key: FilterKey): number | undefined {
  return SITE_SORTS[key]?.[0]?.vst;
}
/** 数据排序（客户端）：评分/评价，默认不选中（'' = 保持站点返回顺序） */
type ClientSortKey = 'score' | 'votes';
const CLIENT_SORTS: Array<{ key: ClientSortKey; label: string }> = [
  { key: 'score', label: '评分排序' },
  { key: 'votes', label: '评价排序' },
];
const clientSort = ref<ClientSortKey | ''>('');
function toggleClientSort(k: ClientSortKey): void {
  clientSort.value = clientSort.value === k ? '' : k;
  resetVisible();
}

const imageSrc = moduleImageSrc;
const imageLoading = moduleImageLoading;

/* ---------- 派生 ---------- */
/** 本地排序后的列表：默认档不排序（保留站点 vft/vst 返回顺序），其余按评分/评价对已加载数据排序 */
const sortedCards = computed<JdbCard[]>(() => {
  const list = [...cards.value];
  if (!clientSort.value) return list;
  const key = clientSort.value;
  const sign = -1;
  list.sort((a, b) => {
    if (key === 'votes') return ((a.votes || 0) - (b.votes || 0)) * sign;
    return ((a.score || 0) - (b.score || 0)) * sign;
  });
  return list;
});
/** 无限滚动：排序结果里放开前 visibleCount 条 */
const visibleCards = computed(() => sortedCards.value.slice(0, visibleCount.value));
const totalCount = computed(() => sortedCards.value.length);
const hasMore = computed(() => visibleCount.value < totalCount.value);

/** 滚动到底（余量 200px）→ 追加一批；数据已在内存，无网络请求 */
function onListScroll(): void {
  if (!hasMore.value) return;
  const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (!wrap) return;
  if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 200) {
    visibleCount.value = Math.min(visibleCount.value + PAGE_SIZE, totalCount.value);
  }
}
/** 数据/栏目变化后重置可见条数与滚动位置（否则停在上次底部，看不到新数据） */
function resetVisible(): void {
  visibleCount.value = PAGE_SIZE;
  const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (wrap) wrap.scrollTop = 0;
}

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
function cacheKey(tab: TabKey, filter: FilterKey, vst?: number): string {
  return `${tab}:${filter}:${vst ?? 0}`;
}

async function load(tab: TabKey, filter: FilterKey, vst?: number, force = false): Promise<void> {
  if (!hasApi || !api?.discovery?.javdbTab) {
    error.value = '当前环境不支持新片速递列表';
    return;
  }
  const key = cacheKey(tab, filter, vst);
  // 模块缓存命中：秒开（零 IPC）
  if (!force && modulePages.has(key)) {
    const cached = modulePages.get(key)!;
    cards.value = cached.cards;
    localTip.value = localTipOf(cached.fetchedAt);
    fetchMeta.value = { fromLocal: true, fetchedAt: cached.fetchedAt };
    resetVisible();
    return;
  }
  loading.value = true;
  error.value = '';
  const r = await runAction(() => api.discovery.javdbTab({ tab, filter, vst, force }), {
    silent: true, label: '获取新片速递列表',
    onError: msg => { error.value = msg; },
  });
  loading.value = false;
  if (!r.ok || !r.data) return;
  error.value = '';
  const list = (r.data.cards || []) as JdbCard[];
  cards.value = list;
  const fetchedAt = r.data.fetchedAt || Date.now();
  modulePages.set(key, { cards: list, fetchedAt });
  localTip.value = r.data.fetchedAt ? localTipOf(r.data.fetchedAt) : '';
  fetchMeta.value = { fromLocal: !!r.data.fromLocal, fetchedAt };
  resetVisible();
  // 已缓存封面批量预检（重启后秒铺），miss 的进下载队列
  const items = list.map(c => ({ key: c.videoId, url: c.cover }));
  await precheckImages(items);
  queueImages(items);
}

/** 统一「切换后重新拉取」入口：清空旧数据 + 复位滚动 + 拉新档 */
function reload(): void {
  resetVisible();
  cards.value = [];
  error.value = '';
  void load(activeTab.value, filterKey.value, siteSortKey.value);
}

function onTab(key: TabKey): void {
  if (activeTab.value === key) return;
  activeTab.value = key;
  reload();
}

/** 筛选切换：先把站点排序档重置到新筛选的默认值（含磁链=2/可播放·中字=3/其余无），
 *  再拉取一次。用显式 @change 而非 watch(filterKey)，避免与 vst 变更各触发一次重复加载。 */
function onFilterChange(key: FilterKey): void {
  if (filterKey.value === key) return;
  filterKey.value = key;
  siteSortKey.value = defaultVstOf(key) as number;
  reload();
}

/** 站点排序切换：vst 参与 URL，重新拉取 */
function onSiteSortChange(vst: number): void {
  if (siteSortKey.value === vst) return;
  siteSortKey.value = vst;
  reload();
}

function refresh(): void {
  clearImageFailures();
  void load(activeTab.value, filterKey.value, siteSortKey.value, true);
}

function localTipOf(ms: number): string {
  return formatFetchAt(ms);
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

/** 侧栏切换 tab → 沿用当前筛选/站点排序档重新拉取 */
watch(() => props.tab, (t?: string) => {
  if (t && t !== activeTab.value) {
    activeTab.value = t as TabKey;
    reload();
  }
});

onMounted(() => { void load(activeTab.value, filterKey.value, siteSortKey.value); });

/** 数据/栏目变化后：把当前可见卡片封面排进图片代理队列 */
watch([cards, activeTab], () => {
  queueImages(cards.value.map(c => ({ key: c.videoId, url: c.cover })));
}, { immediate: true });
</script>

<style scoped>
/* 根容器十件套由 .ds-view-root 提供；与 NetflavPanel 同构 */
.jdb-panel { container: jdb / inline-size; }

/* ===== 面板工具栏（与 BestRatedPanel 同款单行） ===== */
/* ===== 筛选/排序工具条：三组语义（筛选=站点vft / 排序=站点vst / 数据排序=客户端） ===== */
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
.fb-pill:disabled { opacity: .5; cursor: default; }
.fb-pill.client { border-color: var(--divider-color); }
.fb-pill.client.active {
  color: #fff;
  background: var(--el-color-primary);
  border-color: var(--el-color-primary);
}
.fb-sort-fixed { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.fb-hint { font-size: var(--fs-2xs); color: var(--window-muted-fg); opacity: .8; }
.fb-group.fb-client { border-left: 1px solid var(--divider-color); padding-left: var(--sp-4); }

.panel-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0; flex-wrap: wrap;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.head-left { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; flex-wrap: wrap; }
.head-meta-sep { color: var(--divider-color); font-size: var(--fs-xs); }
.fetch-time, .head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.head-right { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; flex-wrap: wrap; }
/* 筛选/站点排序/本地排序三个紧凑下拉：与右侧切换、刷新同一行；站点排序文案较长（磁链更新排序）略加宽 */
/* ===== 网格与卡片：本栏目独有的横版尺寸（220px 网格 + 16:10 封面） ===== */
.panel-body { flex: 1 1 auto; min-height: 0; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: var(--sp-4) var(--sp-3); padding: var(--sp-4);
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
/* 装裱画框：横版 16:10（javdb 海报是竖图，object-position: top 保住上部人脸区，
   裁掉的是下部身位——这是本栏目刻意的横版卡片尺寸，不与其他竖版榜单统一） */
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
  object-fit: cover;
  object-position: top center;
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
.play-flag {
  position: absolute; top: var(--sp-1); left: var(--sp-1);
  padding: 0 var(--sp-2); border-radius: var(--r-full);
  font-size: var(--fs-2xs); line-height: 18px;
  color: #fff;
  background: color-mix(in srgb, var(--el-color-success) 75%, transparent);
}
.play-flag.cn { background: color-mix(in srgb, var(--el-color-primary) 75%, transparent); }
/* 策展展签：悬停滑入，与 DiscoverView 卡片同款 */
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
/* 静态下箭头：客户端切片瞬时完成，没有真实的「加载中」过程，
   常驻转圈只会误导用户以为卡住；用静态提示表达「还能往下滚」 */
.load-more-arrow {
  font-size: var(--fs-sm);
  color: var(--el-color-primary);
  animation: jdb-nudge 1.8s var(--ease-standard) infinite;
}
@keyframes jdb-nudge {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(2px); }
}
.load-end-hint {
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
  border-top: 1px solid var(--divider-color); flex-shrink: 0;
  text-align: center; font-size: var(--fs-xs); color: var(--window-muted-fg);
}

@container jdb (max-width: 760px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); }
}
@container jdb (max-width: 560px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
}
</style>
