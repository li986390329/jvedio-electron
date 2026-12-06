<!--
  JavBusPanel.vue - 发现栏 JavBus tab（javsee.bond 固定分类列表解析浏览）
  ------------------------------------------------------------
  只解析站点四个固定分类的列表内容：有码 / 无码 / 高清 / 字幕（真源=站点导航 href）。
  工具栏：与其他发现栏目同款单行 panel-head —— 左侧状态/时间/数量，右侧分类 radio + 刷新。
  卡片：竖版封面（2:3，与 javsee 原站一致；180px 网格），番号 + 标题 + 日期 + 新种标记。
  加载：真无限滚动（主进程首屏 3 页，触底 more:true 逐页续抓；渲染层客户端按 30 条一批放开）。
  封面走 javdbImage 代理通道落盘（key 前缀 jb_ 隔离），批量预检 + 失败负缓存。
  点击卡片 → 弹在线详情（VideoDetailPanel，番号/标题/封面 seed 兜底）。
-->
<template>
  <div class="jb-panel ds-view-root">
    <div class="panel-head">
      <div class="head-left">
        <FetchStateTag :loading="loading" :payload="fetchState" />
        <template v-if="localTip">
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="fetch-time ds-num">获取于 {{ localTip }}</span>
        </template>
        <template v-if="!loading && cards.length">
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="head-stat ds-num">已加载 {{ loadedPages }} 页 · {{ cards.length }} 部</span>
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

    <StateBlock
      :loading="loading"
      :error="error"
      :has-data="cards.length > 0"
      :blocking="false"
      fill
      loading-text="正在获取 JavBus 影片列表…"
      empty-text="该分类暂无影片，点击「刷新」或换一个分类">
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
            :class="{ owned: m.inLibrary }"
            :title="`点击查看详情：${m.title}`"
            @click="openDetail(m)">
            <div class="cover-box ds-frame">
              <img
                v-if="imageSrc[cacheKeyOf(m)]"
                :src="imageSrc[cacheKeyOf(m)]"
                class="ds-img-cover" loading="lazy" referrerpolicy="no-referrer"
                @error="onImgFail(cacheKeyOf(m))" />
              <div v-else class="cover-fallback ds-num">{{ m.vid || '—' }}</div>
              <span v-if="m.freshTag" class="fresh-flag">{{ m.freshTag }}</span>
              <!-- 与高评价同款两枚状态角标：意向收藏 / 本地库已收录 -->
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
                <button
                  v-if="m.vid"
                  type="button" class="code-chip"
                  :title="`复制番号 ${m.vid}`"
                  @click.stop="copyVid(m.vid)">
                  <el-icon><DocumentCopy /></el-icon>{{ m.vid }}
                </button>
              </div>
              <div class="title clamp-2">{{ m.title }}</div>
              <div v-if="m.date" class="card-sub"><span class="ds-num">{{ m.date }}</span></div>
            </div>
          </div>
        </div>
      </el-scrollbar>
    </StateBlock>

    <VideoDetailPanel
      :visible="detailVisible"
      :item="detailItem"
      @close="detailVisible = false"
      @search-vid="vid => emit('searchVid', vid)"
      @wish-changed="onWishChanged"
      @dislike-changed="onDislikeChanged" />

    <div v-if="loadingMore" class="load-more-hint">
      <el-icon class="load-more-arrow is-loading"><ArrowDown /></el-icon>
      正在加载第 {{ loadedPages + 1 }} 页… · 已显示 {{ visibleCards.length }} / {{ totalCount }}
    </div>
    <div v-else-if="loadMoreFailed && hasMore" class="load-more-hint is-failed">
      上一页加载失败 · 继续向下滚动自动重试 · 已显示 {{ visibleCards.length }} / {{ totalCount }}
    </div>
    <div v-else-if="hasMore" class="load-more-hint">
      <el-icon class="load-more-arrow"><ArrowDown /></el-icon>
      向下滚动加载更多 · 已加载 {{ loadedPages }} 页 · 已显示 {{ visibleCards.length }} / {{ totalCount }}
    </div>
    <div v-else-if="!loading && cards.length" class="load-end-hint ds-num">
      — 已加载 {{ loadedPages }} 页 · {{ totalCount }} 部 —
    </div>
  </div>
</template>

<script lang="ts">
/* ---------- 模块级缓存（跨挂载，秒开） ---------- */
export interface JbCard {
  videoId: string; vid: string; title: string; cover: string;
  date: string; freshTag?: string;
  /** 该卡片来自哪个 JavBus 镜像；详情 URL 必须沿用（老缓存缺省 → 用当前 base） */
  baseUrl?: string;
  /** 与高评价榜单同口径的本地状态（主进程每次 IPC 实时比对，不落列表缓存） */
  wished?: boolean; disliked?: boolean; viewed?: boolean; cached?: boolean; inLibrary?: boolean; dataId?: number; localCoverPath?: string;
}
/** 已抓页面缓存：tab → 卡片（本次会话内有效） */
const modulePages = new Map<string, { cards: JbCard[]; fetchedAt: number; hasMore: boolean; baseUrl: string; pages?: number }>();
/** 图片代理结果（file://）：磁盘持久化在主进程，内存映射跨挂载保留 */
const moduleImageSrc = reactive<Record<string, string>>({});
const moduleImageLoading = reactive<Record<string, boolean>>({});
const moduleImageFailed = new Map<string, number>();
/** 失败黑名单 60s TTL（2026-11-29）：网络抖动恢复后允许重试，而不是裂图到换 tab */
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
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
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

const { api, hasApi } = useApi();
const emit = defineEmits<{ searchVid: [vid: string] }>();

const TABS = [
  { key: 'censored',   label: '有码' },
  { key: 'uncensored', label: '无码' },
  { key: 'hd',         label: '高清' },
  { key: 'sub',        label: '字幕' },
] as const;
type TabKey = typeof TABS[number]['key'];

/** 每次触底放开的条数（数据来自主进程已抓卡片，远端续页由 loadMore 发起） */
const PAGE_SIZE = 30;

const loading = ref(false);
const error = ref('');
const activeTab = ref<TabKey>('censored');
/** 主进程预热出的最快 JavBus 域名（列表/详情统一用，绝不写死 javsee.bond） */
const currentBase = ref('https://www.javsee.bond');
const cards = ref<JbCard[]>([]);
const localTip = ref('');
const fetchMeta = ref<{ fromLocal: boolean; fetchedAt: number } | null>(null);
const fetchState = computed(() => {
  if (!fetchMeta.value) return null;
  const d = new Date(fetchMeta.value.fetchedAt);
  const p = (n: number) => String(n).padStart(2, '0');
  return {
    fromCache: fetchMeta.value.fromLocal,
    fetchedAtText: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`,
  };
});

const visibleCount = ref(PAGE_SIZE);
const listScrollRef = ref<any>(null);
const loadingMore = ref(false);
/** 已加载的站点页数（主进程会话累积，头部「已加载 N 页」指示） */
const loadedPages = ref(0);
/** 续页失败后的重试冷却：失败 3s 内不再发下一页请求（防触底连撞同一页） */
let loadMoreRetryAt = 0;
/** 续页失败标记：底部提示「继续滚动自动重试」，任一次成功即清除 */
const loadMoreFailed = ref(false);
/** 后端是否还有未抓的站点页（由 javbusTab 返回的 hasMore 驱动） */
const hasMoreRemote = ref(true);
const visibleCards = computed(() => cards.value.slice(0, visibleCount.value));
const totalCount = computed(() => cards.value.length);
/** 与高评价同款：头部显示本次已抓卡片中本地库命中的数量 */
const inLibraryCount = computed(() => cards.value.filter(c => c.inLibrary).length);
const hasMore = computed(() => visibleCount.value < totalCount.value || (hasMoreRemote.value && totalCount.value > 0));

/** 滚动到底（余量 200px）：先放开内存切片，放完再发请求向主进程续抓下一页 */
function onListScroll(): void {
  const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (!wrap) return;
  // 浏览位置记忆：滚动时防抖记下 scrollTop 与已放开的切片数（挂载恢复时成对使用）
  saveBrowsePos(`javbus:${activeTab.value}`, { scrollTop: wrap.scrollTop, visibleCount: visibleCount.value });
  if (loading.value || loadingMore.value || !hasMore.value) return;
  if (Date.now() < loadMoreRetryAt) return;
  if (wrap.scrollTop + wrap.clientHeight < wrap.scrollHeight - 200) return;
  if (visibleCount.value < totalCount.value) {
    visibleCount.value = Math.min(visibleCount.value + PAGE_SIZE, totalCount.value);
  } else if (hasMoreRemote.value) {
    void loadMore();
  }
}

/** 触底续页：请求主进程抓下一站点页并追加（inflight 由主进程按 tab 合并） */
async function loadMore(): Promise<void> {
  if (loadingMore.value || !hasMoreRemote.value || !hasApi || !api?.discovery?.javbusTab) return;
  const reqTab = activeTab.value;
  loadingMore.value = true;
  try {
    const r = await runAction(() => api.discovery.javbusTab({ tab: reqTab, more: true }), {
      silent: true, label: '加载更多 JavBus 影片',
      onError: msg => { error.value = msg; },
    });
    if (reqTab !== activeTab.value) return;   // 切换了分类，丢弃旧结果
    if (!r.ok || !r.data) {
      // 【失败容忍】不再永久杀续页（主进程同款语义）：3s 冷却后触底自动重试
      loadMoreRetryAt = Date.now() + 3000;
      loadMoreFailed.value = true;
      return;
    }
    loadMoreRetryAt = 0;
    loadMoreFailed.value = false;
    const all = (r.data.cards || []) as JbCard[];
    if (r.data.baseUrl) currentBase.value = r.data.baseUrl;
    const oldCount = cards.value.length;
    const added = all.slice(oldCount);
    cards.value = all;
    hasMoreRemote.value = !!r.data.hasMore;
    loadedPages.value = Number(r.data.pages) || loadedPages.value;
    if (r.data.fetchedAt) {
      localTip.value = formatFetchAt(r.data.fetchedAt);
      fetchMeta.value = { fromLocal: !!r.data.fromLocal, fetchedAt: r.data.fetchedAt };
    }
    modulePages.set(reqTab, { cards: all, fetchedAt: r.data.fetchedAt || Date.now(), hasMore: hasMoreRemote.value, baseUrl: currentBase.value, pages: loadedPages.value });
    if (added.length) {
      await precheckImages(added);
      queueImages(added);
      visibleCount.value = Math.min(visibleCount.value + PAGE_SIZE, cards.value.length);
    }
  } finally {
    loadingMore.value = false;
  }
}
function resetVisible(): void {
  visibleCount.value = PAGE_SIZE;
  const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (wrap) wrap.scrollTop = 0;
}

/* ---------- 浏览位置记忆（跨 tab 切换 / 应用重启恢复） ---------- */
/** 仅挂载后首次 load 生效：切分类 / 强制刷新都从顶部开始（用户显式换源语义） */
let restorePending = true;

/** 按保存值恢复 visibleCount + scrollTop。主进程 24h 缓存本就回传全部累积卡片，
 *  纯客户端恢复零额外 IPC；数据比上次少（缓存过期重抓后站点页面收敛）时 clamp。
 *  近顶部（<200px）不值得恢复，常规 30 条首屏即可，继续滚动自然放开。 */
function restoreBrowsePosition(): void {
  const saved = loadBrowsePos(`javbus:${activeTab.value}`);
  if (!saved || (saved.scrollTop ?? 0) < 200) return;
  if (saved.visibleCount && saved.visibleCount > PAGE_SIZE) {
    visibleCount.value = Math.min(saved.visibleCount, Math.max(cards.value.length, PAGE_SIZE));
  }
  void nextTick(() => {
    const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
    if (!wrap) return;
    const maxTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
    wrap.scrollTop = Math.min(saved.scrollTop ?? 0, maxTop);
  });
}

/* ---------- 图片代理：复用 javdbImage 通道，key 前缀 jb_ 隔离缓存 ---------- */
const imageSrc = moduleImageSrc;
const imageLoading = moduleImageLoading;

function cacheKeyOf(m: JbCard): string { return `jb_${m.vid || m.videoId}`; }

let imageQueue: Array<{ key: string; url: string }> = [];
let imageActive = 0;
const IMG_CONCURRENCY = 5;

function queueImages(items: Array<JbCard>): void {
  for (const m of items) {
    const key = cacheKeyOf(m);
    const url = m.cover;
    if (!url || !/^https?:\/\//i.test(url)) continue;
    if (imageSrc[key] || imageLoading[key] || imageFailedRecently(key)) continue;
    imageLoading[key] = true;
    imageQueue.push({ key, url });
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

async function precheckImages(items: JbCard[]): Promise<void> {
  const pending = items.map(m => ({ key: cacheKeyOf(m), url: m.cover }))
    .filter(it => it.url && /^https?:\/\//i.test(it.url)
      && !imageSrc[it.key] && !imageLoading[it.key] && !imageFailedRecently(it.key));
  if (!pending.length || !hasApi || !api?.discovery?.javdbImageBatch) return;
  try {
    const r = await api.discovery.javdbImageBatch({ items: pending });
    if (!r || !r.ok || !r.data?.files) return;
    for (const f of r.data.files) imageSrc[f.key] = 'file:///' + String(f.file).replace(/\\/g, '/');
  } catch { /* 预检失败走单张队列 */ }
}

function onImgFail(key: string): void {
  delete imageSrc[key];
  markImageFailed(key);
}

/* ---------- 数据加载 ---------- */
async function load(tab: TabKey, force = false): Promise<void> {
  if (!hasApi || !api?.discovery?.javbusTab) {
    error.value = '当前环境不支持 JavBus 列表';
    return;
  }
  // 强制刷新 = 明确从头读，清掉位置记忆
  if (force) clearBrowsePos(`javbus:${tab}`);
  // 模块缓存命中：秒开（零 IPC）
  if (!force && modulePages.has(tab)) {
    const cached = modulePages.get(tab)!;
    cards.value = cached.cards;
    if (cached.baseUrl) currentBase.value = cached.baseUrl;
    hasMoreRemote.value = cached.hasMore;
    loadedPages.value = cached.pages || 1;
    localTip.value = formatFetchAt(cached.fetchedAt);
    fetchMeta.value = { fromLocal: true, fetchedAt: cached.fetchedAt };
    loadMoreFailed.value = false;
    loadMoreRetryAt = 0;
    resetVisible();
    tryRestoreOnMount();
    return;
  }
  loading.value = true;
  error.value = '';
  const r = await runAction(() => api.discovery.javbusTab({ tab, force }), {
    silent: true, label: '获取 JavBus 列表',
    onError: msg => { error.value = msg; },
  });
  loading.value = false;
  // 在途守卫：请求期间切了分类，旧分类的响应作废（loadMore 已有同款守卫）
  if (tab !== activeTab.value) return;
  if (!r.ok || !r.data) return;
  error.value = '';
  loadMoreFailed.value = false;
  loadMoreRetryAt = 0;
  const list = (r.data.cards || []) as JbCard[];
  if (r.data.baseUrl) currentBase.value = r.data.baseUrl;
  cards.value = list;
  hasMoreRemote.value = !!r.data.hasMore;
  loadedPages.value = Number(r.data.pages) || (list.length ? 1 : 0);
  const fetchedAt = r.data.fetchedAt || Date.now();
  if (fetchedAt) modulePages.set(tab, { cards: list, fetchedAt, hasMore: hasMoreRemote.value, baseUrl: currentBase.value, pages: loadedPages.value });
  localTip.value = fetchedAt ? formatFetchAt(fetchedAt) : '';
  fetchMeta.value = { fromLocal: !!r.data.fromLocal, fetchedAt };
  resetVisible();
  tryRestoreOnMount();
  await precheckImages(list);
  queueImages(list);
}

/** 挂载后首次 load 成功时恢复上次浏览位置，此后切分类/刷新不再恢复 */
function tryRestoreOnMount(): void {
  if (!restorePending) return;
  restorePending = false;
  restoreBrowsePosition();
}

function reload(): void {
  restorePending = false;
  resetVisible();
  cards.value = [];
  hasMoreRemote.value = true;
  loadMoreFailed.value = false;
  loadMoreRetryAt = 0;
  error.value = '';
  void load(activeTab.value);
}

function onTab(key: TabKey): void {
  if (activeTab.value === key) return;
  activeTab.value = key;
  reload();
}

function refresh(): void {
  restorePending = false;
  moduleImageFailed.clear();
  void load(activeTab.value, true);
}

/* ---------- 影片详情弹窗（复用发现页 VideoDetailPanel） ---------- */
const detailVisible = ref(false);
const detailItem = ref<VideoRankItem | null>(null);

/** 卡片点击 → 弹在线详情：detailUrl 指向 javbus 影片页（{base}/{vid}），
 *  列表已知字段作 seed，详情解析失败/未返回对应字段时兜底。 */
function openDetail(m: JbCard): void {
  detailItem.value = {
    rank: 0,
    videoId: m.videoId,
    vid: m.vid || '',
    title: m.title || m.vid || '',
    coverUrl: m.cover,
    coverFallbackUrl: '',
    detailUrl: `${m.baseUrl || currentBase.value}/${m.videoId}`,
  };
  detailVisible.value = true;
}

/** 详情面板标记/撤销后即时同步卡片角标 */
function onDislikeChanged(change: DislikeChange): void {
  applyDislikeFlag(cards.value, change);
}

function onWishChanged(change: WishChange): void {
  applyWishFlag(cards.value, change);
  // 切 tab 会沿用 modulePages 里的缓存卡片，这里同步改，避免「切走再回来角标又没」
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

onMounted(() => { void load(activeTab.value); });
</script>

<style scoped>
.jb-panel { container: jb / inline-size; }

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

.panel-body { flex: 1 1 auto; min-height: 0; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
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
.cover-box.ds-frame {
  padding: 4px;
  aspect-ratio: 2 / 3;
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
.fresh-flag {
  position: absolute; top: var(--sp-1); left: var(--sp-1);
  padding: 0 var(--sp-2); border-radius: var(--r-full);
  font-size: var(--fs-2xs); line-height: 18px;
  color: #fff;
  background: color-mix(in srgb, var(--el-color-success) 75%, transparent);
}
/* 状态角标竖排挂右上（左上留给新种标记）：收藏=琥珀、已在库=绿，与高评价同款 */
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
.cover-hint.ds-caption { z-index: 3; gap: 4px; letter-spacing: var(--ls-wide); }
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

.ph-img { width: 100%; aspect-ratio: 2 / 3; border-radius: var(--r-md); background: var(--cf-mat); }
.ph-line { height: 11px; width: 80%; margin-top: var(--sp-2); border-radius: var(--r-sm); background: var(--sidebar-hover-bg); }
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
.load-more-arrow {
  font-size: var(--fs-sm);
  color: var(--el-color-primary);
  animation: jb-nudge 1.8s var(--ease-standard) infinite;
}
@keyframes jb-nudge {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(2px); }
}
.load-end-hint {
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
  border-top: 1px solid var(--divider-color); flex-shrink: 0;
  text-align: center; font-size: var(--fs-xs); color: var(--window-muted-fg);
}

@container jb (max-width: 760px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
}
@container jb (max-width: 560px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); }
}
</style>
