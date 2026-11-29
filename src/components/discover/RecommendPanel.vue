<!--
  猜你喜欢 · 面板（PRD 20261124.txt v1.4）
  卡片视觉与「全部视频」完全一致：网格复用 VideoGrid 的 --card-width 列宽公式
  （默认一行四个），封面不叠加任何推荐专属浮层。
  推荐专属信息收敛为卡片下方一行极简灰字（匹配分 + 主特征），
  「不感兴趣」只在悬停该行时浮出；「更多/减少这类」统一在偏好设置里操作。
  行为不变：曝光 50% 面积 + 连续 500ms、反馈、stale 提示；
  列表改为与其他发现面板一致的无限滚动（触底续页，主进程仍按 20 条/页返回）。
-->
<template>
  <div class="rec-panel ds-view-root">
    <!-- 头部：与其余发现面板同一套 panel-head（标题由上方的 tab 表达，不在此重复） -->
    <div class="panel-head">
      <div class="head-left">
        <template v-if="snapshot">
          <span class="head-stat ds-num">已加载 {{ items.length }} / 共 {{ snapshot.total }} 部</span>
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="head-stat">更新于 {{ formatFetchAt(localStamp(snapshot.generatedAt)) }}</span>
        </template>
        <el-tag v-if="snapshot?.stale" size="small" type="warning" effect="plain">资料已变化</el-tag>
      </div>
      <div class="head-right">
        <div class="rec-toggles">
          <el-checkbox v-model="includeWatched" size="small" @change="onQueryChange">含已看</el-checkbox>
          <el-checkbox v-model="showRecent" size="small" @change="onQueryChange">显示近推</el-checkbox>
        </div>
        <el-button size="small" :icon="Setting" @click="prefVisible = true">偏好</el-button>
        <el-button size="small" :icon="Refresh" :loading="store.loading" @click="refresh">刷新</el-button>
      </div>
    </div>

    <!-- 提示条：有内容时一条状态 + 一条轻量补充，空态文案交给 StateBlock，不重复 -->
    <div v-if="snapshot?.message && items.length" class="rec-notice" role="status">{{ snapshot.message }}</div>
    <div v-if="store.pendingExposureCount && items.length" class="rec-notice rec-notice-sub">
      {{ store.pendingExposureCount }} 条曝光待重试，不影响结果。
    </div>

    <StateBlock
      :loading="store.loading"
      :error="store.error"
      :has-data="items.length > 0"
      :blocking="false"
      fill
      loading-text="正在按本机偏好生成推荐…"
      :empty-text="emptyText">
      <template #empty-icon>
        <el-icon :size="36"><MagicStick /></el-icon>
      </template>
      <template #empty-action>
        <el-button size="small" type="primary" @click="prefVisible = true">设置偏好</el-button>
        <el-button size="small" @click="emit('go-library')">去评分/收藏</el-button>
      </template>
      <template #skeleton>
        <div class="rec-grid" :style="gridStyle">
          <div v-for="n in 12" :key="n" class="rec-skeleton-card">
            <div class="rec-skeleton-cover ds-skeleton"></div>
            <div class="rec-skeleton-line ds-skeleton"></div>
            <div class="rec-skeleton-line short ds-skeleton"></div>
          </div>
        </div>
      </template>

      <el-scrollbar ref="listScrollRef" class="panel-body" @scroll="onListScroll">
        <div class="rec-grid" :style="gridStyle">
          <div
            v-for="item in items"
            :key="item.dataId"
            :ref="el => setCardRef(item.dataId, el)"
            class="rec-card ds-enter"
            :data-data-id="item.dataId">
            <!-- 封面与信息区完全交给 VideoCard，与「全部视频」同一张卡片 -->
            <VideoCard
              :video="toVideo(item.video)"
              @open-detail="emit('open-detail', $event)"
              @play="emit('play', $event)" />

            <!-- 推荐专属信息只有这一行；完整依据放进 title，不占视觉空间；
                 「减少这类」只在有正向理由时展示（fresh 探索位无特征可减，避免死按钮） -->
            <div class="rec-foot">
              <span class="rec-foot-text" :title="reasonTip(item)">{{ shortReason(item) }}</span>
              <button
                v-if="item.reasons.some(r => r.type === 'positive')"
                class="rec-foot-dislike"
                title="减少这类推荐（可撤销）"
                @click.stop="onDislikeFeature(item)">
                <el-icon :size="12"><Remove /></el-icon>
              </button>
              <button class="rec-foot-dislike" title="不感兴趣（可撤销）" @click.stop="onDislike(item)">
                <el-icon :size="12"><Delete /></el-icon>
              </button>
            </div>
          </div>
        </div>
      </el-scrollbar>
    </StateBlock>

    <!-- 无限滚动：与 JavDb/JavBus 面板同一套底部提示（触底余量 200px 续页） -->
    <div v-if="store.loadingMore" class="rec-load-hint" role="status">
      <el-icon class="is-loading"><Loading /></el-icon>正在加载更多推荐…
    </div>
    <div v-else-if="store.hasMore && items.length" class="rec-load-hint">
      <el-icon class="rec-load-arrow"><ArrowDown /></el-icon>
      向下滚动加载更多 · 已显示 {{ items.length }} / {{ snapshot?.total }}
    </div>
    <div v-else-if="!store.loading && items.length" class="rec-load-end ds-num">
      — 已全部加载 {{ snapshot?.total }} 部 —
    </div>

    <!-- 撤销：轻量 snackbar，仅保留撤销入口，不占列表空间 -->
    <Transition name="rec-snack">
      <div v-if="lastFeedback" class="rec-undo">
        <span>{{ lastFeedback.label }}</span>
        <button class="rec-undo-btn" @click="onUndo">撤销</button>
      </div>
    </Transition>

    <RecommendPrefDialog
      :visible="prefVisible"
      :db-id="dbId"
      @close="prefVisible = false"
      @changed="refresh" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { ArrowDown, Delete, Loading, MagicStick, Refresh, Remove, Setting } from '@element-plus/icons-vue';
import VideoCard from '@/components/video/VideoCard.vue';
import StateBlock from '@/components/common/StateBlock.vue';
import RecommendPrefDialog from './RecommendPrefDialog.vue';
import { useRecommendStore } from '@/stores/recommend.store';
import { useVideoStore } from '@/stores/video.store';
import { VideoUtils } from '@/utils/video.utils';
import { formatFetchAt } from '@/utils/format';
import type { RecommendItemDTO } from '@/types/recommend';

const props = defineProps<{ dbId: number }>();
const emit = defineEmits<{
  (e: 'open-detail', video: any): void;
  (e: 'play', video: any): void;
  (e: 'go-library'): void;
}>();

const store = useRecommendStore();
const videoStore = useVideoStore();
const snapshot = computed(() => store.snapshot);
/** 无限滚动：展示已放开的所有页，而不是只有当前页 */
const items = computed(() => store.loadedItems);
const prefVisible = ref(false);
/** 最近一次负反馈（影片级/特征级统一），供 snackbar 撤销 */
const lastFeedback = ref<{ label: string; undo: () => Promise<{ ok: boolean; error?: string }> } | null>(null);
const listScrollRef = ref<any>(null);

/** 与「全部视频」网格共用同一个卡片宽度基准：默认 300 × .75 = 225 → 内容区约 1040px 时正好 4 列 */
const gridStyle = computed(() => ({ '--card-width': `${videoStore.globalImageWidth}px` }));

const includeWatched = computed({
  get: () => store.includeWatched,
  set: (v: boolean) => store.setQuery({ includeWatched: v }),
});
const showRecent = computed({
  get: () => store.showRecent,
  set: (v: boolean) => store.setQuery({ showRecent: v }),
});

function localStamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function toVideo(row: RecommendItemDTO['video']): any {
  return VideoUtils.toViewModel(row as any);
}

const GROUP_LABEL: Record<string, string> = {
  genre: '类型', actor: '演员', studio: '片商', series: '系列', director: '导演',
};
/** 常态只显示「匹配 92 · 剧情」：一个数字 + 一个短特征，不写长句；
 * 命中今日主打时带出叙事；探索位显示探索文案（无匹配分） */
function shortReason(item: RecommendItemDTO): string {
  if (item.explore) {
    const pos = item.reasons.find(r => r.type === 'positive');
    if (pos) {
      const label = GROUP_LABEL[pos.group] || pos.group;
      const name = pos.name && pos.name.length > 10 ? `${pos.name.slice(0, 10)}…` : pos.name;
      return `新口味 · ${label}「${name}」`;
    }
    return '新片尝鲜';
  }
  const positives = item.reasons.filter(r => r.type === 'positive');
  // 主打特征可能不是 impact 最高的理由（多命中影片），有标记就优先展示
  const pos = positives.find(r => r.daily) || positives[0];
  const label = pos ? (GROUP_LABEL[pos.group] || pos.group) : '整体画像';
  const name = pos?.name && pos.name.length > 10 ? `${pos.name.slice(0, 10)}…` : pos?.name;
  const feature = name ? `${label}「${name}」` : label;
  return `匹配 ${item.matchScore} · ${pos?.daily ? '今日主打 ' : ''}${feature}`;
}
/** 完整依据放进原生 tooltip：证据分档、全部正向特征、近期标记，常态零视觉成本 */
function reasonTip(item: RecommendItemDTO): string {
  if (item.explore) {
    const pos = item.reasons.find(r => r.type === 'positive');
    return pos
      ? `探索位 · 拓展口味：与你的${GROUP_LABEL[pos.group] || pos.group}「${pos.name}」相邻，被其他偏好暂时压住`
      : '探索位 · 新片尝鲜：与当前画像无交集，点开观看可帮画像学习；不感兴趣可直接反馈';
  }
  const ev = item.confidence === 'high' ? '依据充分' : item.confidence === 'medium' ? '依据一般' : '依据有限';
  const pos = item.reasons.filter(r => r.type === 'positive').slice(0, 3)
    .map(r => `${r.daily ? '今日主打' : r.inferred ? '推断喜欢' : '喜欢'}${GROUP_LABEL[r.group] || r.group}「${r.name}」`);
  const bits = [`匹配分 ${item.matchScore}（按未舍入匹配度四舍五入）`, ev];
  if (pos.length) bits.push(pos.join('、'));
  if (item.isRecent) bits.push('近期推荐过');
  return bits.join(' · ');
}
const emptyText = computed(() => {
  switch (snapshot.value?.status) {
    case 'cold-start': return '暂无足够偏好生成推荐：可设置偏好，或先给影片评分、收藏、完整观看。';
    case 'only-negative': return '目前只有减少类偏好，请至少设置一个正向偏好。';
    case 'no-candidate': return '当前影片库没有符合偏好的可用影片。';
    case 'all-cooling': return '近期推荐过的影片都在冷却期，可勾选「显示近期推荐过」查看。';
    default: return '暂无符合条件的推荐，试试设置偏好或刷新本地资料';
  }
});

function resetScrollTop(): void {
  const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (wrap) wrap.scrollTop = 0;
}
/** 触底续页：余量与 JavDb/JavBus 面板一致（200px），并发由 store.loadMore 内部拦截 */
function onListScroll(): void {
  const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (!wrap || !store.hasMore) return;
  if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 200) void store.loadMore(props.dbId);
}
function refresh(): void {
  resetScrollTop();
  void store.load(props.dbId, { refresh: true });
}
function onQueryChange(): void {
  refresh();
}

async function onDislike(item: RecommendItemDTO): Promise<void> {
  const r = await store.setDislike({ dbId: props.dbId, dataId: item.dataId, action: 'set' });
  if (r.ok) {
    lastFeedback.value = {
      label: '已减少该影片的推荐',
      undo: () => store.setDislike({ dbId: props.dbId, dataId: item.dataId, action: 'undo' }),
    };
    resetScrollTop();   // 反馈后列表从第一页重算，回到顶部
    ElMessage.success('已减少该影片的推荐');
  } else {
    ElMessage.error(`操作失败：${r.error || '未知错误'}`);
  }
}

/** 特征级负反馈：对卡片展示的主理由特征写入显式 -1（走 setPref 通道，画像立即可见）；
 * 撤销按主进程返回的 prevValue 恢复原值（原来显式喜欢 → 恢复喜欢，无 → 移除） */
async function onDislikeFeature(item: RecommendItemDTO): Promise<void> {
  const positives = item.reasons.filter(r => r.type === 'positive');
  const pos = positives.find(r => r.daily) || positives[0];
  if (!pos) return;
  const label = `已减少${GROUP_LABEL[pos.group] || pos.group}「${pos.name}」的推荐`;
  const r = await store.setPref({
    dbId: props.dbId, key: pos.key, group: pos.group, name: pos.name, value: -1,
  });
  if (r.ok) {
    const prev = r.data?.prevValue ?? 0;
    lastFeedback.value = {
      label,
      undo: () => store.setPref({ dbId: props.dbId, key: pos.key, group: pos.group, name: pos.name, value: prev }),
    };
    resetScrollTop();
    ElMessage.success(label);
  } else {
    ElMessage.error(`操作失败：${r.error || '未知错误'}`);
  }
}

async function onUndo(): Promise<void> {
  const fb = lastFeedback.value;
  if (!fb) return;
  const r = await fb.undo();
  if (r.ok) {
    lastFeedback.value = null;
    resetScrollTop();
    ElMessage.success('已撤销');
  } else {
    ElMessage.error(`撤销失败：${r.error || '未知错误'}`);
  }
}

/* ---------- 曝光：50% 面积 + 连续 500ms，同快照内存去重 ---------- */
const cardEls = new Map<number, HTMLElement>();
const exposed = new Set<number>();
const visibleTimers = new Map<number, ReturnType<typeof setTimeout>>();
let observer: IntersectionObserver | null = null;

function setCardRef(id: number, el: unknown): void {
  const node = el && typeof el === 'object' && '$el' in el ? (el as any).$el as HTMLElement : el as HTMLElement | null;
  if (node instanceof HTMLElement) cardEls.set(id, node);
  else cardEls.delete(id);
}

function setupObserver(): void {
  observer?.disconnect();
  if (typeof IntersectionObserver === 'undefined') return;
  const root = listScrollRef.value?.wrapRef || null;
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const id = Number((entry.target as HTMLElement).dataset.dataId);
      if (!id) continue;
      if (entry.intersectionRatio >= 0.5) {
        if (exposed.has(id) || visibleTimers.has(id)) continue;
        const timer = setTimeout(() => {
          visibleTimers.delete(id);
          if (exposed.has(id) || !snapshot.value) return;
          exposed.add(id);
          void store.recordExposure({ snapshotId: snapshot.value.snapshotId, dataId: id });
        }, 500);
        visibleTimers.set(id, timer);
      } else {
        const timer = visibleTimers.get(id);
        if (timer) { clearTimeout(timer); visibleTimers.delete(id); }
      }
    }
  }, { root, threshold: [0, 0.5, 1] });
  for (const el of cardEls.values()) observer.observe(el);
}

function resetExposure(): void {
  exposed.clear();
  for (const timer of visibleTimers.values()) clearTimeout(timer);
  visibleTimers.clear();
  void nextTick(setupObserver);
}

// 反馈重算沿用 snapshotId 但递增 revision，两者都要重置曝光去重态
watch([() => snapshot.value?.snapshotId, () => snapshot.value?.revision], () => resetExposure());
watch(items, () => void nextTick(setupObserver));
/** 快照是否在今天生成；跨天后进入本 Tab 自动换新（配合主进程每日种子扰动） */
function generatedToday(ms: number): boolean {
  const d = new Date(ms);
  const n = new Date();
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
}

onMounted(() => {
  // 切回本 Tab 时 store 里已保留累积列表与续页位置，不再重复发起首屏请求。
  // 只有首次进入（尚无快照）才加载；点「刷新」才重建快照。
  // 跨天例外：昨天的快照进入今天就自动换新——每日种子/主打特征/阶梯罚分都以日期为准。
  if (!store.snapshot) void store.load(props.dbId);
  else if (!generatedToday(store.snapshot.generatedAt)) void store.load(props.dbId, { refresh: true });
  void nextTick(setupObserver);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  cardEls.clear();   // 卸载后旧 DOM 引用失效，避免再次 observe 陈旧节点
  for (const timer of visibleTimers.values()) clearTimeout(timer);
  visibleTimers.clear();
});
</script>

<style scoped>
.rec-panel { position: relative; }

/* 头部：与 BestRatedPanel 等发现面板同一套（渐变顶栏 + 底部分割线） */
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
  flex-wrap: wrap;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.head-left {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  flex-wrap: wrap;
}
.head-right {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-shrink: 0;
}
.head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); white-space: nowrap; }
.head-meta-sep { color: var(--divider-color); font-size: var(--fs-xs); }
.rec-toggles {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding-right: var(--sp-3);
  margin-right: var(--sp-1);
  border-right: 1px solid var(--divider-color);
}

.panel-body { flex: 1 1 auto; min-height: 0; }
/* 与 VideoGrid 的 .grid-inner.view-grid 完全同一套列宽 / 间距 / 内边距：
   列宽下限 = 设置值 × .75（默认 300 → 225），内容区约 1040px 时正好一行四个。 */
.rec-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(max(140px, calc(var(--card-width, 300px) * .75)), 1fr));
  grid-auto-rows: max-content;
  gap: var(--sp-4) var(--sp-3);
  padding: var(--sp-4);
  align-content: start;
}
/* 【行高对齐】VideoCard 在「全部视频」里是 grid 直接子项，靠 align-items:stretch
   + 内部 .card-meta{flex:1} 拉齐同一行。这里多包了一层 .rec-card，默认 block 会截断
   stretch：外壳等高、里面的卡片却按各自内容高度排（标题 1/2 行、有无标签行），
   rec-foot 随之高低错落。改为纵向 flex 把 stretch 传下去，让卡片本体填满外壳，
   信息区用自身 flex:1 吸收多余高度，同行的封面顶边与 rec-foot 底边就都齐了。 */
.rec-card {
  position: relative;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.rec-card :deep(.video-card) { flex: 1 1 auto; }
/* 下方那一行的小按钮需要盖在相邻卡片上方 */
.rec-card:hover { z-index: 3; }

/* 推荐专属信息：只有这一行，固定高度贴在卡片底部，不随卡片内容伸缩 */
.rec-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 5px;
  padding: 0 2px;
  min-width: 0;
  height: 18px;
  line-height: 1.3;
}
.rec-foot-text {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 反馈入口同样克制：平时不占位，悬停卡片才浮出，透明态不可点 */
.rec-foot-dislike {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--window-muted-fg);
  opacity: 0;
  pointer-events: none;
  cursor: pointer;
  transition: opacity var(--dur-fast) var(--ease-standard),
              color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.rec-card:hover .rec-foot-dislike,
.rec-card:focus-within .rec-foot-dislike { opacity: 1; pointer-events: auto; }
.rec-foot-dislike:hover {
  color: var(--fg-danger);
  background: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
}

/* 提示条：Lightweight，最多两条 */
.rec-notice {
  margin: var(--sp-2) var(--sp-4) 0;
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--el-color-primary) 8%, transparent);
  color: var(--window-muted-fg);
  font-size: var(--fs-xs);
  line-height: var(--lh-snug);
}
.rec-notice-sub { background: transparent; padding-top: 0; }

/* 无限滚动提示：与 JavDb/JavBus 面板同一套底部工具条质感 */
.rec-load-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  flex-shrink: 0;
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
  border-top: 1px solid var(--divider-color);
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.rec-load-hint .is-loading { color: var(--el-color-primary); }
/* 静态下箭头：续页由滚动触发，常驻转圈会误导为「请求卡住」 */
.rec-load-arrow {
  color: var(--el-color-primary);
  animation: rec-nudge 1.8s var(--ease-standard) infinite;
}
@keyframes rec-nudge {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(2px); }
}
.rec-load-end {
  flex-shrink: 0;
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
  border-top: 1px solid var(--divider-color);
  text-align: center;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}

/* 撤销 snackbar：轻量浮层，带主题一致的淡入位移 */
.rec-undo {
  position: absolute;
  left: 50%;
  bottom: var(--sp-6);
  z-index: 20;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-4);
  border-radius: var(--r-full);
  background: var(--cf-label-bg);
  box-shadow: var(--elev-3);
  color: #f4f5f7;
  font-size: var(--fs-xs);
  white-space: nowrap;
}
.rec-undo-btn {
  border: 0;
  background: transparent;
  color: var(--el-color-primary-light-5, #79bbff);
  font-size: var(--fs-xs);
  font-weight: var(--fw-semibold);
  cursor: pointer;
  padding: 2px 4px;
}
.rec-snack-enter-active, .rec-snack-leave-active {
  transition: opacity var(--dur-base) var(--ease-standard), transform var(--dur-base) var(--ease-decelerate);
}
.rec-snack-enter-from, .rec-snack-leave-to { opacity: 0; transform: translate(-50%, 8px); }

/* 骨架屏：与真实卡片同形（封面 + 两行文字），列宽随 rec-grid */
.rec-skeleton-card {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  border-radius: var(--r-lg);
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  padding: var(--sp-2);
}
.rec-skeleton-cover { width: 100%; aspect-ratio: 16 / 10; border-radius: var(--r-sm); }
.rec-skeleton-line { height: 10px; width: 78%; margin-top: var(--sp-1); border-radius: var(--r-sm); }
.rec-skeleton-line.short { width: 52%; }
</style>
