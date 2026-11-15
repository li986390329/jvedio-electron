<!--
  NetflavPanel.vue - Netflav 浏览（发现栏同级）
  ------------------------------------------------------------
  【UI】与发现页同构，不再自绘一套：
    .ds-view-root 根容器 + 具名容器 / DiscoverView 同款分段控件头 /
    .panel-head 工具栏 / StateBlock 三态 / .grid + .card 网格（147:200 封面）/ .pager。
  四个栏目：推荐给你 / 热门女优（列表→影片）/ 年度精选（年份）/ 其他影片（分类）。
  数据：discovery_netflav_cache 24h 本地优先；封面走主进程代理落盘。
  卡片：点击整卡在观看窗口打开站内影片页；番号 chip 点击复制。
-->
<template>
  <div class="nf-panel ds-view-root">
    <!-- 视图头：分段控件（与 DiscoverView 的 .disc-head 同一套视觉） -->
    <div class="disc-head">
      <div ref="navEl" class="kind-nav" role="tablist" aria-label="Netflav 栏目">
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
      <p class="head-hint">{{ currentHint }}</p>
    </div>

    <!-- 面板工具栏：标题 / 获取时间 / 数量 + 二级筛选 / 刷新 -->
    <div class="panel-head">
      <div class="head-left">
        <el-button
          v-if="showingActressFilms"
          link size="small" :icon="ArrowLeft"
          @click="backToActress">返回</el-button>
        <span class="panel-title">{{ panelTitle }}</span>
        <span v-if="localTip" class="fetch-time">获取于 {{ localTip }}</span>
        <span v-if="!loading && displayCount" class="head-stat ds-num">共 {{ displayCount }} 条</span>
        <span v-if="showingActresses && avatarProgress.total" class="avatar-progress">
          <span class="ds-num">头像 {{ avatarProgress.done }}/{{ avatarProgress.total }}</span>
          <span class="avatar-progress-track"><i :style="{ width: avatarProgress.pct + '%' }"></i></span>
        </span>
      </div>
      <div class="head-right">
        <el-select
          v-if="activeTab === 'year'"
          v-model="yearSel" size="small" class="nf-year-sel"
          placeholder="选择年份">
          <el-option v-for="y in years" :key="y" :label="y" :value="y" />
        </el-select>
        <el-radio-group v-if="activeTab === 'others'" v-model="catSel" size="small">
          <el-radio-button v-for="c in CATS" :key="c.key" :value="c.key">{{ c.label }}</el-radio-button>
        </el-radio-group>
        <el-button size="small" :icon="Refresh" :loading="loading" @click="refreshCurrent">刷新</el-button>
      </div>
    </div>

    <!-- 三态：错误提示条 / 骨架 / 空态 / 正文，判据统一走 view-state.ts -->
    <StateBlock
      :loading="loading"
      :error="error"
      :has-data="displayCount > 0"
      :blocking="false"
      fill
      loading-text="正在获取 Netflav 内容…"
      :empty-text="emptyText">
      <template #empty-icon><el-icon :size="36"><Film /></el-icon></template>

      <div v-if="!loading && !error" class="alert-line">
        <el-icon><InfoFilled /></el-icon>
        <span>{{ showingActresses ? '点击女优查看其影片' : '点击卡片在观看窗口打开 Netflav 影片页；点击番号可复制' }}</span>
      </div>

      <template #skeleton>
        <div :class="showingActresses ? 'actress-grid' : 'grid'">
          <div v-for="n in 10" :key="n" class="card ds-skeleton-card" :class="showingActresses ? 'actress-card' : ''">
            <div class="ph-img ds-skeleton" :class="showingActresses ? 'round' : ''"></div>
            <div class="ph-line ds-skeleton"></div>
            <div v-if="!showingActresses" class="ph-line short ds-skeleton"></div>
          </div>
        </div>
      </template>

      <!-- 热门女优一级列表：与演员排行榜同款「圆形头像 + 名称」，头像走主进程代理 -->
      <el-scrollbar v-if="showingActresses" class="panel-body">
        <div class="actress-grid">
          <div
            v-for="(a, i) in visibleActresses"
            :key="a.listPath"
            class="card actress-card ds-enter"
            :style="{ '--i': i }"
            :title="`查看 ${a.name} 的影片`"
            @click="openActress(a)">
            <div class="nf-avatar" :class="{ 'is-loading': imageLoading[avatarKey(a)] && !imageSrc[avatarKey(a)] }">
              <img
                v-if="imageSrc[avatarKey(a)]"
                :src="imageSrc[avatarKey(a)]"
                :alt="a.name"
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="onImgFail(avatarKey(a))" />
              <div v-else-if="imageLoading[avatarKey(a)]" class="nf-avatar-loading" aria-label="头像加载中">
                <span class="nf-avatar-spinner"></span>
              </div>
              <div v-else class="nf-avatar-fallback">{{ initial(a.name) }}</div>
            </div>
            <span class="nf-name text-ellipsis">{{ a.name }}</span>
            <span v-if="a.videoCount" class="nf-count ds-num">{{ a.videoCount }} 影片</span>
          </div>
        </div>
      </el-scrollbar>

      <!-- 影片卡片网格（推荐 / 年度 / 分类 / 女优影片共用） -->
      <el-scrollbar v-else class="panel-body">
        <div class="grid">
          <div
            v-for="(m, i) in visibleCards"
            :key="m.videoId + i"
            class="card ds-enter"
            :style="{ '--i': i }"
            :title="`点击观看：${m.title}`"
            @click="watchOnNetflav(m)">
            <div class="cover-box">
              <img
                v-if="imageSrc[m.videoId]"
                :src="imageSrc[m.videoId]"
                class="ds-img-cover"
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="onImgFail(m.videoId)" />
              <div v-else class="cover-fallback">{{ m.code || '暂无封面' }}</div>
              <span v-if="m.missav" class="missav-flag">MissAV</span>
              <span class="cover-hint">点击观看</span>
            </div>
            <div class="vid text-ellipsis">{{ m.code || 'Netflav' }}</div>
            <div class="title clamp-2">{{ m.title }}</div>
            <div class="card-sub">
              <span v-if="m.date" class="ds-num">{{ m.date }}</span>
              <button
                v-if="m.code"
                type="button" class="code-chip"
                :title="`复制番号 ${m.code}`"
                @click.stop="copyCode(m.code!)">
                <el-icon><DocumentCopy /></el-icon>{{ m.code }}
              </button>
            </div>
          </div>
        </div>
      </el-scrollbar>
    </StateBlock>

    <div v-if="hasMore" class="pager">
      <el-button size="small" text @click="loadMore">
        加载更多（还有 {{ remainCount }}{{ showingActresses ? ' 位' : ' 条' }}）
      </el-button>
    </div>
  </div>
</template>

<script lang="ts">
/* ---------- 模块级缓存（跨挂载，对齐发现 tab 的秒开体验） ----------
 *  面板随侧栏 tab 切换反复 unmount/mount，数据与图片代理结果若留在组件
 *  实例里就全丢了：数据还好（主进程 24h DB 缓存），但 70+ 张封面/头像
 *  每次都要重新过一遍 IPC 队列，看起来就像整页在重新请求。
 *  模块级保留后：再次进入 tab 直接渲染上一次的数据与 file:// 图片，零 IPC。
 *  （vue/reactive 不在这里 import —— 与 <script setup> 合并成同一模块，那边已有。） */
export interface NfCard {
  videoId: string; title: string; date: string; cover: string;
  desc?: string; missav?: boolean; code?: string;
  sources?: string[];
}
export interface NfHome {
  recommended: NfCard[];
  actresses: Array<{ name: string; listPath: string; avatar?: string; videoCount?: number }>;
  censored: NfCard[];
  uncensored: NfCard[];
  chineseSub: NfCard[];
  years: string[];
  fetchedAt: number;
}

/** 主页聚合（推荐/女优/三分类）：整个会话一份 */
let moduleHome: NfHome | null = null;
/** 女优影片页 listPath → cards / 年份 → cards（本次会话内有效） */
const moduleActressFilms = new Map<string, NfCard[]>();
const moduleYearCards = new Map<string, NfCard[]>();
/** 图片代理结果（file:// 路径）：磁盘持久化在主进程，内存映射跨挂载保留 ——
 *  头像/封面第二次进入 tab 不再逐张重新加载 */
const moduleImageSrc = reactive<Record<string, string>>({});
const moduleImageLoading = reactive<Record<string, boolean>>({});

/** 判断模块缓存里的数据是否够新（主进程 TTL 24h，会话内直接信模块缓存） */
function moduleHomeUsable(): boolean {
  return !!moduleHome;
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { ArrowLeft, DocumentCopy, Film, InfoFilled, Refresh } from '@element-plus/icons-vue';
import StateBlock from '@/components/common/StateBlock.vue';
import { useApi } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';

const props = withDefaults(defineProps<{
  /** 侧栏 payload.kind：recommended / actress / year / others */
  kind?: 'recommended' | 'actress' | 'year' | 'others';
}>(), { kind: 'recommended' });

const { api, hasApi } = useApi();
const emit = defineEmits<{ change: [kind: 'recommended' | 'actress' | 'year' | 'others'] }>();

const TABS = [
  { key: 'recommended', label: '推荐给你', hint: '站点首页「推薦給你」的头条影片，点击卡片在观看窗口打开站内影片页' },
  { key: 'actress',     label: '热门女优', hint: '站點熱門女優；先选女优，再浏览她的影片' },
  { key: 'year',        label: '年度精选', hint: '站点首页底部的 2019~2025 年度精選页；切换年份重新抓取，点「刷新」强制更新' },
  { key: 'others',      label: '其他影片', hint: '有碼 / 無碼 / 中文字幕 三类影片' },
] as const;
const CATS = [
  { key: 'censored',   label: '有码', field: 'censored' },
  { key: 'uncensored', label: '无码', field: 'uncensored' },
  { key: 'chineseSub', label: '中文', field: 'chineseSub' },
] as const;

type TabKey = typeof TABS[number]['key'];
type CatKey = typeof CATS[number]['key'];

const PAGE_STEP = 30;
/** 女优专页合并后可能有上百位，一次全渲染会触发上百个头像代理请求 → 分批 */
const ACTRESS_STEP = 60;
const loading = ref(false);
const error = ref('');
const home = ref<NfHome | null>(null);
const activeTab = ref<TabKey>((props.kind as TabKey) || 'recommended');
const view = ref<'actressList' | 'actressFilms'>('actressList');
const listTitle = ref('');
const currentListPath = ref('');
const yearSel = ref('');
const catSel = ref<CatKey>('censored');
const visibleCount = ref(PAGE_STEP);
const actressVisibleCount = ref(ACTRESS_STEP);
const localTip = ref('');
const yearCards = ref<NfCard[]>([]);
const actressFilms = ref<NfCard[]>([]);

/* ---------- 派生状态 ---------- */
const showingActresses = computed(() => activeTab.value === 'actress' && view.value === 'actressList');
const showingActressFilms = computed(() => activeTab.value === 'actress' && view.value === 'actressFilms');

const cards = computed<NfCard[]>(() => {
  const h = home.value;
  if (!h) return [];
  if (activeTab.value === 'recommended') return h.recommended;
  if (activeTab.value === 'year') return yearCards.value;
  if (activeTab.value === 'actress') return actressFilms.value;
  return h[catSel.value] || [];
});
const visibleCards = computed(() => cards.value.slice(0, visibleCount.value));
const visibleActresses = computed(() => (home.value?.actresses ?? []).slice(0, actressVisibleCount.value));
/** 头像加载进度：只统计有真实头像 URL 的可见女优，代理成功写入 imageSrc 即算完成。
 *  头像图床要逐张走主进程代理，用户需要看到「加载到第几张」而不是一片首字占位。 */
const avatarProgress = computed(() => {
  if (!showingActresses.value) return { done: 0, total: 0, pct: 0 };
  const list = visibleActresses.value.filter(a => /^https?:\/\//i.test(String(a.avatar || '')));
  const done = list.filter(a => !!imageSrc[avatarKey(a)]).length;
  return { done, total: list.length, pct: list.length ? Math.round(done / list.length * 100) : 0 };
});
const displayCount = computed(() => showingActresses.value
  ? (home.value?.actresses?.length ?? 0)
  : cards.value.length);
const remainCount = computed(() => showingActresses.value
  ? Math.max(0, (home.value?.actresses?.length ?? 0) - actressVisibleCount.value)
  : Math.max(0, cards.value.length - visibleCount.value));
const hasMore = computed(() => remainCount.value > 0);
const years = computed(() => [...(home.value?.years || [])].sort().reverse());
const currentHint = computed(() => TABS.find(t => t.key === activeTab.value)?.hint || '');
const panelTitle = computed(() => {
  const base = TABS.find(t => t.key === activeTab.value)?.label || 'Netflav';
  if (showingActressFilms.value) return `${base} · ${listTitle.value}`;
  if (activeTab.value === 'year' && yearSel.value) return `${base} · ${yearSel.value}`;
  if (activeTab.value === 'others') return `${base} · ${CATS.find(c => c.key === catSel.value)?.label || ''}`;
  return base;
});
const emptyText = computed(() => {
  if (showingActresses.value) return '暂无女优数据，点击「刷新」重新获取';
  if (activeTab.value === 'year' && !years.value.length) return '暂无年份数据，点击「刷新」重新获取';
  return '该栏目暂无影片，点击「刷新」重新获取';
});

/* ---------- 图片代理：影片封面 + 女优头像共用一条并发队列 ----------
 *  dmm / imgur 图床被墙，渲染层直连 img 全部裂图。走 discovery:netflavImage
 *  （主进程 net + 本地持久化），首次加载后 file:// 秒出。并发 5 防打爆。
 *  只把 http(s) 真图排队：SSR 里的 data:image 1x1 占位不是图片，
 *  旧写法会把它直接塞进 src，显示成空白/灰块。
 *  imageSrc/imageLoading 用模块级 reactive：磁盘持久化在主进程，内存映射
 *  跨挂载保留 —— 头像/封面第二次进入 tab 不再逐张重新加载。 */
const imageSrc = moduleImageSrc;
const imageLoading = moduleImageLoading;
let imageQueue: Array<{ key: string; url: string }> = [];
let imageActive = 0;
const IMG_CONCURRENCY = 5;

/** 女优头像的缓存 key（主进程会哈希成安全文件名） */
function avatarKey(a: { listPath: string }): string {
  return 'actress:' + a.listPath;
}

function queueImages(items: Array<{ key: string; url?: string }>): void {
  for (const it of items) {
    if (!it.url || !/^https?:\/\//i.test(it.url)) continue;
    if (imageSrc[it.key] || imageLoading[it.key]) continue;
    imageLoading[it.key] = true;
    imageQueue.push({ key: it.key, url: it.url });
  }
  void drainImages();
}

async function drainImages(): Promise<void> {
  if (!hasApi || !api?.discovery?.netflavImage) return;
  while (imageActive < IMG_CONCURRENCY) {
    const next = imageQueue.shift();
    if (!next) break;
    imageActive += 1;
    void (async () => {
      try {
        const r = await api.discovery.netflavImage({ videoId: next.key, url: next.url });
        if (r?.ok && r.data?.file) imageSrc[next.key] = pathToFileUrlOf(r.data.file);
      } catch { /* 失败留首字占位 */ }
      finally {
        delete imageLoading[next.key];
        imageActive -= 1;
        void drainImages();
      }
    })();
  }
}

function pathToFileUrlOf(f: string): string {
  return 'file:///' + f.replace(/\\/g, '/');
}

/** 图片加载失败：删掉该条代理结果，自然回落到首字占位块。
 *  imageLoading 由 drainImages 的 finally 释放，所以下次数据刷新会重新尝试。 */
function onImgFail(key: string): void {
  delete imageSrc[key];
}

function initial(name: string): string {
  return (name || '?').trim().charAt(0) || '?';
}

/* ---------- 分段控件滑动指示器（与 DiscoverView 同款实现） ---------- */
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

/* ---------- 栏目 / 二级筛选 ---------- */
function resetPaging(): void {
  visibleCount.value = PAGE_STEP;
  actressVisibleCount.value = ACTRESS_STEP;
}

function loadMore(): void {
  if (showingActresses.value) actressVisibleCount.value += ACTRESS_STEP;
  else visibleCount.value += PAGE_STEP;
}

function onTab(key: TabKey): void {
  if (activeTab.value === key) return;
  activeTab.value = key;
  resetPaging();
  error.value = '';
  if (key === 'year' && !yearSel.value && years.value.length) yearSel.value = years.value[0];
  if (key === 'actress' && view.value === 'actressFilms') view.value = 'actressList';
  if (key === 'others') ensureCat(false);
  // 面板内切换也同步顶部 Tab 名，行为与 DiscoverView 的 @change 一致
  emit('change', key);
}

function backToActress(): void {
  view.value = 'actressList';
  resetPaging();
}

function ensureCat(force: boolean): void {
  const cat = CATS.find(c => c.key === catSel.value)!;
  const section = (home.value as any)?.[cat.field] as NfCard[] | undefined;
  if (section?.length && !force) return;
  const path = cat.key === 'censored' ? '/censored' : cat.key === 'uncensored' ? '/uncensored' : '/chinese-sub';
  void fetchList(path, cat.label, force, 'catSel');
}

/** 年份 / 分类切换由 v-model 驱动，避免模板事件参数类型在 EP 组件间漂移 */
watch(yearSel, y => { if (y) void fetchYear(y); });
watch(catSel, () => { if (activeTab.value === 'others') ensureCat(false); });

async function openActress(a: { name: string; listPath: string }): Promise<void> {
  listTitle.value = a.name;
  currentListPath.value = a.listPath;
  view.value = 'actressFilms';
  resetPaging();
  await fetchList(a.listPath, a.name, false, 'actressFilms');
}

/** 刷新按钮：只重取当前正在看的那一层数据，而不是永远只刷主页 */
function refreshCurrent(): void {
  if (showingActressFilms.value && currentListPath.value) {
    void fetchList(currentListPath.value, listTitle.value, true, 'actressFilms');
  } else if (activeTab.value === 'year' && yearSel.value) {
    void fetchYear(yearSel.value, true);
  } else if (activeTab.value === 'others') {
    ensureCat(true);
  } else {
    void reload(true);
  }
}

async function fetchList(
  path: string, title: string, force = false,
  target: 'catSel' | 'actressFilms' = 'catSel',
): Promise<void> {
  if (!hasApi || !api?.discovery?.netflavList) return;
  // 女优影片页的模块缓存（本次会话抓过就直接用）
  if (target === 'actressFilms' && !force && moduleActressFilms.has(path)) {
    actressFilms.value = moduleActressFilms.get(path)!;
    return;
  }
  loading.value = true;
  const r = await runAction(() => api.discovery.netflavList({ path, title, force }), {
    silent: true, label: `获取 ${title || path}`,
    onError: msg => { error.value = msg; },
  });
  loading.value = false;
  if (!r.ok || !r.data?.cards) return;
  error.value = '';
  if (target === 'actressFilms') {
    actressFilms.value = r.data.cards as NfCard[];
    moduleActressFilms.set(path, actressFilms.value);
  } else if (home.value) {
    const field = path === '/censored' ? 'censored'
      : path === '/uncensored' ? 'uncensored'
      : path === '/chinese-sub' ? 'chineseSub' : null;
    if (field) (home.value as any)[field] = r.data.cards;
  }
}

async function fetchYear(year: string, force = false): Promise<void> {
  if (!hasApi || !api?.discovery?.netflavYear) return;
  // 年度页的模块缓存（本次会话抓过就直接用）
  if (!force && moduleYearCards.has(year)) {
    yearCards.value = moduleYearCards.get(year)!;
    return;
  }
  loading.value = true;
  const r = await runAction(() => api.discovery.netflavYear({ year, force }), {
    silent: true, label: `获取 ${year} 年度精选`,
    onError: msg => { error.value = msg; },
  });
  loading.value = false;
  if (!r.ok || !r.data?.cards) return;
  error.value = '';
  yearCards.value = r.data.cards as NfCard[];
  moduleYearCards.set(year, yearCards.value);
}

async function reload(force: boolean): Promise<void> {
  if (!hasApi || !api?.discovery?.netflavHome) {
    error.value = '当前环境不支持 Netflav 浏览';
    return;
  }
  // 模块缓存命中（非强制刷新）：直接渲染上次的数据，零 IPC —— 与发现 tab 秒开一致
  if (!force && moduleHomeUsable()) {
    home.value = moduleHome;
    localTip.value = moduleHome!.fetchedAt ? localTipOf(moduleHome!.fetchedAt) : '';
    if (activeTab.value === 'year' && !yearSel.value && years.value.length) yearSel.value = years.value[0];
    if (activeTab.value === 'others') ensureCat(false);
    return;
  }
  loading.value = true;
  error.value = '';
  const r = await runAction(() => api.discovery.netflavHome({ force }), {
    silent: true, label: '获取 Netflav 内容',
    onError: msg => { error.value = msg; },
  });
  loading.value = false;
  if (!r.ok || !r.data) return;
  home.value = r.data as NfHome;
  moduleHome = home.value;
  localTip.value = r.data.fetchedAt ? localTipOf(r.data.fetchedAt) : '';
  if (activeTab.value === 'year' && !yearSel.value && years.value.length) yearSel.value = years.value[0];
  // 从侧栏直接打开「其他影片」时没有经过 onTab，主页若没带该分类数据要补一次
  if (activeTab.value === 'others') ensureCat(false);
}

function localTipOf(ms: number): string {
  const t = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${t.getMonth() + 1}-${t.getDate()} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

function watchOnNetflav(m: NfCard): void {
  if (!hasApi || !api?.onlinewatch) return;
  void (api.onlinewatch as any).open({
    url: `https://netflav5.com/video?id=${m.videoId}`,
    name: 'Netflav',
  });
}

async function copyCode(code: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(code);
    ElMessage.success(`已复制番号：${code}`);
  } catch {
    ElMessage.warning('复制失败，请手动选择番号文本');
  }
}

watch(() => props.kind, (k?: string) => {
  if (k && k !== activeTab.value) {
    activeTab.value = k as TabKey;
    resetPaging();
    if (k === 'year' && !yearSel.value && years.value.length) yearSel.value = years.value[0];
    if (k === 'others') ensureCat(false);
  }
});

onMounted(() => { void reload(false); });

/** 数据/栏目变化后：把「当前可见」卡片封面或女优头像排进图片代理队列。
 *  女优走分批可见列表，避免 /actress 合并后上百位一次性打爆头像请求。 */
watch([visibleCards, visibleActresses, activeTab, home], () => {
  if (showingActresses.value) {
    queueImages(visibleActresses.value.map(a => ({ key: avatarKey(a), url: a.avatar })));
  } else {
    queueImages(visibleCards.value.map(c => ({ key: c.videoId, url: c.cover })));
  }
}, { immediate: true });
</script>

<style scoped>
/* 根容器十件套由 .ds-view-root 提供；这里只声明具名容器，断点按内容区实际宽度 */
.nf-panel { container: nf / inline-size; }

/* ===== 视图头：分段控件（与 DiscoverView.vue 同款，改动请两处同步） ===== */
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
.head-hint {
  margin: 0; min-width: 0; flex: 1;
  font-size: var(--fs-xs); line-height: var(--lh-normal);
  color: var(--window-muted-fg);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* ===== 面板工具栏（与 BestRatedPanel / ActorRankingPanel 同款） ===== */
.panel-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0; flex-wrap: wrap;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.head-left {
  display: flex; align-items: center; gap: var(--sp-2);
  min-width: 0; flex-wrap: wrap;
}
.panel-title {
  font-size: var(--fs-lg); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug); color: var(--window-fg);
}
.fetch-time, .head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.avatar-progress {
  display: inline-flex; align-items: center; gap: var(--sp-2);
  font-size: var(--fs-xs); color: var(--window-muted-fg);
}
.avatar-progress-track {
  width: 64px; height: 4px; border-radius: var(--r-full);
  background: var(--sidebar-hover-bg); overflow: hidden;
}
.avatar-progress-track i {
  display: block; height: 100%; border-radius: inherit;
  background: var(--el-color-primary);
  transition: width var(--dur-base) var(--ease-standard);
}
.head-right { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }
.nf-year-sel { width: 116px; }

.alert-line {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4);
  font-size: var(--fs-xs); color: var(--window-muted-fg); flex-shrink: 0;
}

/* ===== 网格与卡片 ===== */
.panel-body { flex: 1 1 auto; min-height: 0; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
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
  aspect-ratio: 147 / 200;
  border-radius: var(--r-sm); overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex; align-items: center; justify-content: center;
}
.cover-box img {
  width: 100%; height: 100%; object-fit: cover; display: block;
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.card:hover .cover-box img { transform: scale(1.05); }
.cover-fallback {
  padding: 0 var(--sp-2);
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  line-height: var(--lh-snug); text-align: center;
  color: var(--window-muted-fg);
}
.missav-flag {
  position: absolute; top: var(--sp-1); right: var(--sp-1);
  padding: 0 var(--sp-2); border-radius: var(--r-full);
  font-size: var(--fs-2xs); line-height: 18px;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 14%, var(--card-bg));
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 35%, transparent);
}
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

.vid {
  margin-top: var(--sp-2);
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug); color: var(--window-fg);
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

/* 女优列表：与 ActorRankingPanel 的 .rank-card / .avatar-box 同一套视觉，
   圆形头像 + 名称 + 影片数。用 .nf- 前缀避免 scoped 类名跨组件重复；改样式要两处同步。 */
.actress-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: var(--sp-3); padding: var(--sp-4);
}
.actress-card {
  display: flex; flex-direction: column; align-items: center;
  gap: var(--sp-2); text-align: center;
  padding: var(--sp-3) var(--sp-2) var(--sp-2);
}
.nf-avatar {
  position: relative;
  width: 84px; height: 84px;
  margin: var(--sp-1) auto var(--sp-2);
  border-radius: var(--r-full);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex; align-items: center; justify-content: center;
}
.nf-avatar img {
  width: 100%; height: 100%; object-fit: cover; display: block;
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.actress-card:hover .nf-avatar img { transform: scale(1.06); }
.nf-avatar-fallback {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  font-size: var(--fs-2xl); font-weight: var(--fw-bold);
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
/* 头像代理下载中：shimmer + 小转圈，避免「一片首字」看起来像没在加载 */
.nf-avatar.is-loading { background: var(--sidebar-hover-bg); }
.nf-avatar-loading {
  position: relative; width: 100%; height: 100%; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
}
.nf-avatar-loading::after {
  content: ''; position: absolute; inset: 0;
  background: linear-gradient(100deg, transparent 20%,
    color-mix(in srgb, var(--window-bg) 55%, transparent) 50%, transparent 80%);
  transform: translateX(-100%);
  animation: nf-shimmer 1.2s linear infinite;
}
.nf-avatar-spinner {
  position: relative; z-index: 1;
  width: 18px; height: 18px; border-radius: var(--r-full);
  border: 2px solid color-mix(in srgb, var(--el-color-primary) 25%, transparent);
  border-top-color: var(--el-color-primary);
  animation: nf-spin .8s linear infinite;
}
@keyframes nf-shimmer { to { transform: translateX(100%); } }
@keyframes nf-spin { to { transform: rotate(360deg); } }
.nf-name { font-size: var(--fs-sm); font-weight: var(--fw-medium); max-width: 100%; }
.nf-count { font-size: var(--fs-xs); color: var(--window-muted-fg); }

/* ===== 骨架 / 加载更多 ===== */
.ph-img {
  width: 100%; aspect-ratio: 147 / 200;
  border-radius: var(--r-sm); background: var(--sidebar-hover-bg);
}
.ph-line {
  height: 11px; width: 80%; margin-top: var(--sp-2);
  border-radius: var(--r-sm); background: var(--sidebar-hover-bg);
}
.ph-line.short { width: 55%; }
.ph-img.round {
  width: 84px; aspect-ratio: 1; border-radius: var(--r-full);
  margin: var(--sp-1) auto var(--sp-2);
}
.pager {
  display: flex; justify-content: center;
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
  border-top: 1px solid var(--divider-color); flex-shrink: 0;
}

/* ===== 容器查询：侧栏可拖拽，不能用 @media 按窗口宽判断 ===== */
@container nf (max-width: 860px) {
  .head-hint { display: none; }
}
@container nf (max-width: 720px) {
  .disc-head, .panel-head { padding: var(--sp-2) var(--sp-3); }
  .kind-nav { flex: 1; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(126px, 1fr)); }
  .head-right { flex-wrap: wrap; }
}
@container nf (max-width: 560px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); }
  .actress-grid { grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); }
}
</style>
