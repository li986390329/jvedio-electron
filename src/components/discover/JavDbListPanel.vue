<!--
  JavDbListPanel.vue - 发现栏 DB tab（javdb580.com 列表解析浏览）
  ------------------------------------------------------------
  只解析站点固定 tab 的列表内容：全部 / 有码 / 欧美（主进程合并多页，渲染层一次性拿到全量）。
  工具栏：与其他发现栏目同款单行 panel-head —— 左侧状态/时间/数量，右侧栏目 radio
          + 筛选下拉(vft) + 站点排序下拉(vst，随档变化) + 本地排序下拉(评分/评价，纯客户端)
          + 刷新。筛选/站点排序切换 URL 重新拉取；本地排序只作用于已加载数据。
  卡片：本栏目独有的横版尺寸封面（16:10，220px 网格，object-position: top 保住海报上部人脸区）
        + 番号 + 标题 + 评分 + 日期 + 标签（可播放/中字/含磁链/今日新种）
        + 右上状态角标（已收藏/已在库，与高评价同款，IPC 实时回填不落列表缓存）。
  加载：真无限滚动（首屏 1 页，滚动到底向主进程请求下一页并追加，按 videoId 去重）。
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
        <span v-if="!loading && cards.length" class="head-stat ds-num">已加载 {{ loadedPages }} 页 · {{ cards.length }} 部</span>
        <template v-if="!loading && inLibraryCount">
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="head-stat ds-num">本地已收录 {{ inLibraryCount }} 部</span>
        </template>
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
            v-for="(m, i) in sortedCards"
            :key="m.videoId + i"
            class="card ds-enter"
            :class="{ owned: m.inLibrary }"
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
              <!-- 与高评价 / JavBus 同款两枚状态角标：意向收藏 / 本地库已收录（左上留给可播放标记） -->
              <div class="flags">
                <span v-if="m.wished" class="wish-flag" title="已加入意向收藏（发现 → 意向收藏可查看）">已收藏</span>
                <span v-if="m.disliked" class="dislike-flag" title="已标记不感兴趣（详情面板可撤销）">不感兴趣</span>
                <span v-if="m.viewed" class="viewed-flag" title="已在应用内打开过在线详情（发现 → 在线查看）">已查看</span>
                <span v-if="m.cached" class="cached-flag" title="详情已缓存到本地，可在「在线查看」中找到">已缓存</span>
                <span v-if="m.inLibrary" class="owned-flag" title="本地库已收录该番号">已在库</span>
              </div>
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
      @search-vid="vid => emit('searchVid', vid)"
      @wish-changed="onWishChanged"
      @dislike-changed="onDislikeChanged" />

    <!-- 真分页提示：触底会发 IPC，所以「加载中」是真实状态；主进程连续失败过多/达上限才置 hasMore=false -->
    <div v-if="loadingMore" class="load-more-hint">
      <el-icon class="load-more-arrow is-loading"><ArrowDown /></el-icon>
      正在加载第 {{ loadedPages + 1 }} 页… · 已加载 {{ totalCount }} 部
    </div>
    <div v-else-if="loadMoreFailed && hasMore" class="load-more-hint is-failed">
      上一页加载失败 · 继续向下滚动自动重试 · 已加载 {{ totalCount }} 部
    </div>
    <div v-else-if="hasMore" class="load-more-hint">
      <el-icon class="load-more-arrow"><ArrowDown /></el-icon>
      向下滚动加载更多 · 已加载 {{ loadedPages }} 页 · {{ totalCount }} 部
    </div>
    <div v-else-if="!loading && cards.length" class="load-end-hint ds-num">
      — 已加载 {{ loadedPages }} 页 · {{ totalCount }} 部 —
    </div>
  </div>
</template>

<script lang="ts">
/* ---------- 模块级缓存（跨挂载，与 NetflavPanel 同一套秒开体验） ---------- */
export interface JdbCard {
  videoId: string; vid: string; title: string; cover: string;
  score: number; votes: number; date: string;
  canPlay?: boolean; cnSub?: boolean; hasMagnet?: boolean; freshTag?: string;
  /** 与高评价榜单同口径的本地状态（主进程每次 IPC 实时比对，不落列表缓存） */
  wished?: boolean; disliked?: boolean; viewed?: boolean; cached?: boolean; inLibrary?: boolean; dataId?: number; localCoverPath?: string;
}
/** 已加载列表缓存：`${tab}:${filter}:${vst}` → 全量卡片（本次会话内有效，续页后整体更新） */
const modulePages = new Map<string, { cards: JdbCard[]; fetchedAt: number; hasMore?: boolean; pages?: number }>();
/** 图片代理结果（file://）：磁盘持久化在主进程，内存映射跨挂载保留 */
const moduleImageSrc = reactive<Record<string, string>>({});
const moduleImageLoading = reactive<Record<string, boolean>>({});
/** 代理失败负缓存：失败 key 60s 内不再重试（2026-11-29 加 TTL，网络恢复后允许自动重试；刷新时清空） */
const moduleImageFailed = new Map<string, number>();
const IMAGE_FAIL_TTL_MS = 60_000;
function imageFailedRecently(key: string): boolean {
  const at = moduleImageFailed.get(key);
  if (at === undefined) return false;
  if (Date.now() - at > IMAGE_FAIL_TTL_MS) { moduleImageFailed.delete(key); return false; }
  return true;
}
function markImageFailed(key: string): void {
  moduleImageFailed.set(key, Date.now());
}
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { ArrowDown, DocumentCopy, Film, Refresh, View } from '@element-plus/icons-vue';
import StateBlock from '@/components/common/StateBlock.vue';
import FetchStateTag from '@/components/discover/FetchStateTag.vue';
import VideoDetailPanel from '@/components/discover/VideoDetailPanel.vue';
import { useApi } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';
import { formatFetchAt } from '@/utils/format';
import { loadBrowsePos, saveBrowsePos, clearBrowsePos } from '@/components/discover/composables/browse-position';
import { applyDislikeFlag, type DislikeChange } from '@/utils/dislike-flags';
import { applyWishFlag, type WishChange } from '@/utils/wish-flags';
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
/** 无限滚动：主进程是否还有下一页 / 续页请求在途（真分页，触底发 IPC） */
const hasMore = ref(true);
const loadingMore = ref(false);
/** 已加载的站点页数（主进程会话累积，头部「已加载 N 页」指示） */
const loadedPages = ref(0);
/** 续页失败后的重试冷却：失败 3s 内不再发下一页请求（防触底连撞同一页） */
let loadMoreRetryAt = 0;
/** 续页失败标记：底部提示「继续滚动自动重试」，任一次成功即清除。
 *  主进程已做连续失败容忍（瞬时失败不再永久关 hasMore），这里配合不再永久杀续页。 */
const loadMoreFailed = ref(false);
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
  resetScroll();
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
const totalCount = computed(() => sortedCards.value.length);
/** 与高评价同款：头部显示本次已抓卡片中本地库命中的数量 */
const inLibraryCount = computed(() => cards.value.filter(c => c.inLibrary).length);

/** 触底（余量 200px）→ 向主进程请求下一页；同一时刻只允许一个续页请求 */
function onListScroll(): void {
  const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (!wrap) return;
  // 浏览位置记忆：滚动时防抖记下 scrollTop（切 tab 回来 / 重启应用恢复）
  saveBrowsePos(`javdbList:${cacheKey(activeTab.value, filterKey.value, siteSortKey.value)}`, { scrollTop: wrap.scrollTop });
  if (loading.value || loadingMore.value || !hasMore.value) return;
  if (Date.now() < loadMoreRetryAt) return;
  if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 200) {
    void loadMore();
  }
}

/** 真正加载下一页：主进程按会话追加并去重，整个结果集回传后整体替换（保留已加载卡片） */
async function loadMore(): Promise<void> {
  if (loading.value || loadingMore.value || !hasMore.value) return;
  if (!hasApi || !api?.discovery?.javdbTab) return;
  loadingMore.value = true;
  const r = await runAction(() => api.discovery.javdbTab({
    tab: activeTab.value, filter: filterKey.value, vst: siteSortKey.value, more: true,
  }), {
    silent: true, label: '加载新片速递下一页',
    onError: msg => { error.value = msg; },
  });
  loadingMore.value = false;
  if (!r.ok || !r.data) {
    // 【失败容忍】不再永久杀 hasMore（主进程同款语义）：短暂失败很常见
    // （javdb580 限流敏感 + 封面代理并发抢带宽），3s 冷却后触底自动重试同一页
    loadMoreRetryAt = Date.now() + 3000;
    loadMoreFailed.value = true;
    return;
  }
  error.value = '';
  loadMoreFailed.value = false;
  loadMoreRetryAt = 0;
  const list = (r.data.cards || []) as JdbCard[];
  cards.value = list;
  hasMore.value = r.data.hasMore !== false;
  loadedPages.value = Number(r.data.pages) || loadedPages.value;
  const key = cacheKey(activeTab.value, filterKey.value, siteSortKey.value);
  if (list.length) modulePages.set(key, { cards: list, fetchedAt: r.data.fetchedAt || Date.now(), hasMore: hasMore.value, pages: loadedPages.value });
  const items = list.map(c => ({ key: c.videoId, url: c.cover }));
  void precheckImages(items);
  queueImages(items);
}

/** 数据/栏目变化后复位滚动位置（否则停在上次底部，看不到新数据） */
function resetScroll(): void {
  const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (wrap) wrap.scrollTop = 0;
}

/* ---------- 浏览位置记忆（跨 tab 切换 / 应用重启恢复） ---------- */
/** 仅挂载后首次 load 生效：切 tab/筛选/排序与强制刷新都从顶部开始 */
let restorePending = true;

/** 按保存值恢复 scrollTop。主进程 24h 缓存本就回传全部累积卡片，恢复纯客户端；
 *  近顶部（<200px）不值得恢复，常规首屏即可。 */
function restoreBrowsePosition(): void {
  const saved = loadBrowsePos(`javdbList:${cacheKey(activeTab.value, filterKey.value, siteSortKey.value)}`);
  if (!saved || (saved.scrollTop ?? 0) < 200) return;
  void nextTick(() => {
    const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
    if (!wrap) return;
    const maxTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
    wrap.scrollTop = Math.min(saved.scrollTop ?? 0, maxTop);
  });
}

/** 挂载后首次 load 成功时恢复上次浏览位置，此后切 tab/筛选/刷新不再恢复 */
function tryRestoreOnMount(): void {
  if (!restorePending) return;
  restorePending = false;
  restoreBrowsePosition();
}

/* ---------- 图片代理：并发队列 + 批量预检 + 失败负缓存（同 NetflavPanel） ---------- */
let imageQueue: Array<{ key: string; url: string }> = [];
let imageActive = 0;
const IMG_CONCURRENCY = 5;

function queueImages(items: Array<{ key: string; url?: string }>): void {
  for (const it of items) {
    if (!it.url || !/^https?:\/\//i.test(it.url)) continue;
    if (imageSrc[it.key] || imageLoading[it.key] || imageFailedRecently(it.key)) continue;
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
        else markImageFailed(next.key);
      } catch { markImageFailed(next.key); }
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
    && !imageSrc[it.key] && !imageLoading[it.key] && !imageFailedRecently(it.key));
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
  markImageFailed(key);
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
  // 强制刷新 = 明确从头读，清掉位置记忆
  if (force) clearBrowsePos(`javdbList:${key}`);
  // 模块缓存命中：秒开（零 IPC）。空数组缓存视为未命中——0 部往往是上次抓取失败的
  // 空壳，命中它会「无影片 + 零请求日志」（2026-11-26 实测），必须重新走 IPC。
  if (!force && modulePages.has(key)) {
    const cached = modulePages.get(key)!;
    if (cached.cards && cached.cards.length) {
      cards.value = cached.cards;
      loadedPages.value = cached.pages || 1;
      localTip.value = localTipOf(cached.fetchedAt);
      fetchMeta.value = { fromLocal: true, fetchedAt: cached.fetchedAt };
      // 模块缓存只存卡片，hasMore 由主进程会话负责；缓存里的旧标记可能是
      // 上次超时留下的 false，信它会导致切回 tab 后再也不请求下一页。
      hasMore.value = true;
      loadMoreFailed.value = false;
      loadMoreRetryAt = 0;
      resetScroll();
      tryRestoreOnMount();
      return;
    }
    modulePages.delete(key);
  }
  loading.value = true;
  error.value = '';
  const r = await runAction(() => api.discovery.javdbTab({ tab, filter, vst, force }), {
    silent: true, label: '获取新片速递列表',
    onError: msg => { error.value = msg; },
  });
  loading.value = false;
  // 在途守卫：请求期间切了 tab/筛选/排序，旧档位的响应作废
  if (tab !== activeTab.value || filter !== filterKey.value || vst !== siteSortKey.value) return;
  if (!r.ok || !r.data) return;
  error.value = '';
  loadMoreFailed.value = false;
  loadMoreRetryAt = 0;
  const list = (r.data.cards || []) as JdbCard[];
  cards.value = list;
  const fetchedAt = r.data.fetchedAt || Date.now();
  hasMore.value = r.data.hasMore !== false;
  loadedPages.value = Number(r.data.pages) || (list.length ? 1 : 0);
  // 空结果不进模块缓存：下次点击要能重新请求，而不是一直空着
  if (list.length) modulePages.set(key, { cards: list, fetchedAt, hasMore: hasMore.value, pages: loadedPages.value });
  else modulePages.delete(key);
  localTip.value = r.data.fetchedAt ? localTipOf(r.data.fetchedAt) : '';
  fetchMeta.value = { fromLocal: !!r.data.fromLocal, fetchedAt };
  resetScroll();
  tryRestoreOnMount();
  // 已缓存封面批量预检（重启后秒铺），miss 的进下载队列
  const items = list.map(c => ({ key: c.videoId, url: c.cover }));
  await precheckImages(items);
  queueImages(items);
}

/** 统一「切换后重新拉取」入口：清空旧数据 + 复位滚动 + 拉新档 */
function reload(): void {
  restorePending = false;
  resetScroll();
  hasMore.value = true;
  loadMoreFailed.value = false;
  loadMoreRetryAt = 0;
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
  restorePending = false;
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

/** 详情面板标记/撤销后即时同步卡片角标 */
function onDislikeChanged(change: DislikeChange): void {
  applyDislikeFlag(cards.value, change);
}

function onWishChanged(change: WishChange): void {
  applyWishFlag(cards.value, change);
  // 切筛选/切 tab 会沿用 modulePages 里的缓存卡片，这里同步改
  for (const page of modulePages.values()) applyWishFlag(page.cards, change);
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
/* 已在库：整卡描边用成功色，与高评价榜单一致 */
.card.owned {
  border-color: color-mix(in srgb, var(--el-color-success) 45%, var(--divider-color));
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
/* 状态角标竖排挂右上（左上留给可播放标记）：收藏=琥珀、已在库=绿，与高评价同款 */
.flags {
  position: absolute; right: 0; top: 0; z-index: 2;
  display: flex; flex-direction: column; align-items: flex-end; gap: 2px;
}
.owned-flag,
.wish-flag,
.dislike-flag,
.viewed-flag,
.cached-flag {
  padding: 0 5px;
  font-size: var(--fs-2xs);
  line-height: 15px;
  border-radius: var(--r-sm);
  color: #fff;
}
.owned-flag { background: rgba(103, 194, 58, .9); }
.wish-flag { background: rgba(230, 162, 60, .92); }
.dislike-flag { background: rgba(245, 108, 108, .92); }
.viewed-flag { background: rgba(64, 158, 255, .92); }
.cached-flag { background: rgba(120, 130, 150, .9); }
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
/* 续页失败提示：warning 语义色，与「继续滚动自动重试」的可恢复语气一致 */
.load-more-hint.is-failed { color: var(--el-color-warning); }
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
