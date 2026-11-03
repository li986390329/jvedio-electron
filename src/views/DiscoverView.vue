<!--
  发现栏目 DiscoverView
  侧栏「发现」下四个子栏目：演员排行榜 / 高评价 / 新发行 / JavDB
  前三项经 discovery-service（演员排行榜=star_mostfav.php；高评价/新发行=
  vl_bestrated.php / vl_newrelease.php，经 discovery:videoRanking）。
  【视觉】顶部为分段控件（segmented control）：激活态由一枚滑动指示器承载，
  切换时不重绘背景而是让指示器位移，比「整块换底色」更有质感也更安静。
-->
<template>
  <div class="discover-view">
    <!-- 子栏目切换：分段控件 -->
    <div class="disc-head">
      <div ref="navEl" class="kind-nav" role="tablist" aria-label="发现栏目">
        <span
          class="nav-indicator"
          :class="{ ready: ind.ready }"
          :style="{ transform: `translateX(${ind.x}px)`, width: `${ind.w}px` }"
          aria-hidden="true" />
        <button
          v-for="(k, i) in KINDS"
          :key="k.key"
          type="button"
          role="tab"
          class="kind-btn"
          :class="{ active: active === k.key }"
          :aria-selected="active === k.key"
          :ref="el => setBtn(el, i)"
          @click="select(k.key)">
          {{ k.label }}
        </button>
      </div>
      <p class="head-hint">{{ currentKind?.hint }}</p>
    </div>

    <div class="discover-body">
      <!-- 面板切换：同时进出 + 离场绝对定位，避免 out-in 的空白间隙（DISC-1） -->
      <Transition name="disc-swap">
        <div :key="active" class="panel-wrap">
          <ActorRankingPanel
            v-if="active === 'actorRanking'"
            @search-actor="name => emit('searchActor', name)"
            @search-vid="vid => emit('searchVid', vid)"
            @goto-actor="(...a) => emit('gotoActor', ...a)" />

          <BestRatedPanel
            v-else-if="active === 'bestRated' || active === 'newRelease'"
            :kind="active === 'newRelease' ? 'newRelease' : 'bestRated'"
            @search-vid="vid => emit('searchVid', vid)"
            @goto-actor="(...a) => emit('gotoActor', ...a)" />

          <WishlistPanel
            v-else-if="active === 'wishlist'"
            @search-vid="vid => emit('searchVid', vid)"
            @goto-actor="(...a) => emit('gotoActor', ...a)" />

          <JavDbPanel v-else-if="active === 'javdb'" />
        </div>
      </Transition>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import ActorRankingPanel from '@/components/discover/ActorRankingPanel.vue';
import BestRatedPanel from '@/components/discover/BestRatedPanel.vue';
import WishlistPanel from '@/components/discover/WishlistPanel.vue';
import JavDbPanel from '@/components/discover/JavDbPanel.vue';
import type { DiscoverKind } from '@/types';

const props = defineProps<{ kind?: DiscoverKind }>();
const emit = defineEmits<{
  searchActor: [name: string];
  searchVid: [vid: string];
  gotoActor: [actorId: number, name: string];
  change: [kind: DiscoverKind];
}>();

const KINDS: { key: DiscoverKind; label: string; hint: string }[] = [
  { key: 'actorRanking', label: '演员排行榜', hint: '按人气排序的演员榜单；点击卡片在本地库检索，「全部作品」在应用内查看该演员的全部作品' },
  { key: 'bestRated',    label: '高评价',     hint: '站内评分最高的影片；点击卡片在应用内查看详情、预览图与下载链接' },
  { key: 'newRelease',   label: '新发行',     hint: '最近发行的影片；点击卡片在应用内查看详情、预览图与下载链接' },
  { key: 'wishlist',     label: '意向收藏',   hint: '详情里点「收藏」的远程影片：列表形式查看封面与信息，并按番号实时比对本地库是否已收录' },
  { key: 'javdb',        label: 'JavDB',      hint: '内嵌站点浏览，会话与代理由主进程统一准备' },
];

const active = ref<DiscoverKind>(props.kind || 'actorRanking');
watch(() => props.kind, v => { if (v && v !== active.value) active.value = v; });

const currentKind = computed(() => KINDS.find(k => k.key === active.value));

function select(k: DiscoverKind): void {
  if (active.value === k) return;
  active.value = k;
  emit('change', k);
}

/* ---------- 滑动指示器：跟随激活项的位置与宽度 ---------- */
const navEl = ref<HTMLElement | null>(null);
const ind = reactive({ x: 0, w: 0, ready: false });
/** 各按钮元素（按下标收集，用于量取 offsetLeft / offsetWidth） */
const btnEls: (HTMLElement | null)[] = [];

function setBtn(el: unknown, i: number): void {
  btnEls[i] = (el as HTMLElement | null) ?? null;
}

function syncIndicator(): void {
  const i = KINDS.findIndex(k => k.key === active.value);
  const el = btnEls[i];
  if (!el || !el.offsetWidth) { ind.ready = false; return; }
  ind.x = el.offsetLeft;
  ind.w = el.offsetWidth;
  ind.ready = true;
}

// 读 offset* 后写 transform / width：指示器是绝对定位、不参与布局，不会触发重排循环
function onResize(): void { syncIndicator(); }

/**
 * 只监听 window.resize 是不够的：本页位于主窗口「侧栏 | 内容区」的右侧，
 * 拖动侧栏分隔条时内容区宽度变了、窗口尺寸却没变，指示器会停在旧位置。
 * 用 ResizeObserver 盯住导航条自身，任何来源的宽度变化都能跟上。
 */
let ro: ResizeObserver | null = null;

onMounted(() => {
  nextTick(syncIndicator);
  window.addEventListener('resize', onResize);
  if (typeof ResizeObserver !== 'undefined' && navEl.value) {
    ro = new ResizeObserver(onResize);
    ro.observe(navEl.value);
  }
});
watch(active, () => nextTick(syncIndicator));
onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize);
  try { ro?.disconnect(); } catch { /* ignore */ }
  ro = null;
});
</script>

<style scoped>
.discover-view {
  width: 100%;
  height: 100%;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--window-bg);
  color: var(--window-fg);
  /* 与演员页同理：真实可用宽由「窗口 − 侧栏」决定，断点必须查容器而不是视口 */
  container: discover / inline-size;
}

/* ===== 头部：分段控件 + 一句栏目说明 ===== */
.disc-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}

.kind-nav {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-full);
  background: var(--sidebar-bg);
  border: 1px solid var(--divider-color);
  flex-shrink: 0;
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}
.kind-nav::-webkit-scrollbar { display: none; }

/* 激活指示：位移而非换底，切换更安静 */
.nav-indicator {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 0;
  border-radius: var(--r-full);
  background: var(--window-bg);
  box-shadow: var(--elev-1);
  opacity: 0;
  pointer-events: none;
  transition:
    transform var(--dur-base) var(--ease-smooth),
    width var(--dur-base) var(--ease-smooth),
    opacity var(--dur-fast) var(--ease-standard);
}
.nav-indicator.ready { opacity: 1; }
html.dark .nav-indicator {
  background: var(--sidebar-hover-bg);
  box-shadow: none;
}

.kind-btn {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: var(--sp-1) var(--sp-3);
  height: 26px;
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  letter-spacing: var(--ls-snug);
  white-space: nowrap;
  border: none;
  border-radius: var(--r-full);
  background: transparent;
  color: var(--window-sub-fg);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard);
}
.kind-btn:hover { color: var(--window-fg); }
/* 亮色下 hover 只改文字色（压在深色片上够用，压在浅色托盘上几乎看不出来），
   补一层悬停托盘；.active 由滑动指示条表达当前栏目，不需要再叠背景。 */
html:not(.dark) .kind-btn:hover { background: var(--sidebar-hover-bg); }
/* 当前栏目靠滑动指示条表达，hover 时不再叠背景，避免"选中的和悬停的"撞成一块 */
html:not(.dark) .kind-btn.active:hover { background: transparent; }
.kind-btn.active {
  color: var(--el-color-primary);
  font-weight: var(--fw-semibold);
}

.head-hint {
  margin: 0;
  min-width: 0;
  flex: 1;
  font-size: var(--fs-xs);
  line-height: var(--lh-normal);
  color: var(--window-muted-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ===== 面板区 ===== */
.discover-body {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
}
.panel-wrap {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
}
.panel-wrap > * { flex: 1; min-width: 0; min-height: 0; }

/* 面板切换：上浮淡入（离场绝对定位，填满 body，避免两块并排跳版） */
.disc-swap-enter-active { transition: opacity var(--dur-base) var(--ease-decelerate), transform var(--dur-base) var(--ease-decelerate); }
.disc-swap-leave-active { transition: opacity var(--dur-base) var(--ease-decelerate), transform var(--dur-base) var(--ease-decelerate); position: absolute; top: 0; left: 0; right: 0; bottom: 0; }
.disc-swap-enter-from { opacity: 0; transform: translateY(8px); }
.disc-swap-leave-to   { opacity: 0; transform: translateY(-4px); }

/* ===== 响应式（容器查询：阈值按内容区实际宽度定） ===== */
@container discover (max-width: 860px) {
  .head-hint { display: none; }
}
@container discover (max-width: 720px) {
  .disc-head { padding: var(--sp-2) var(--sp-3); }
  .kind-nav { flex: 1; }
}
</style>
