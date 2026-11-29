<!--
  磁盘分析：按「真实文件占用 × 评分」找出可清理影片。
  删除只碰源文件：库内刮削信息/Hash 保留，仅在全部文件删除成功后清空 Path/PathExist。
  视觉沿用 .ds-view-root + .panel-head + StateBlock，网格/工具栏按内容区宽度收敛。
-->
<template>
  <div class="disk-panel ds-view-root">
    <div class="panel-head">
      <div class="head-left">
        <template v-if="snapshot">
          <span class="head-stat ds-num">扫描于 {{ formatFetchAt(snapshot.generatedAt) }}</span>
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="head-stat ds-num">显示 {{ rows.length }} / {{ store.items.length }} 部 · {{ summary?.fileCount || 0 }} 个文件</span>
          <el-tag v-if="snapshot.truncated" size="small" type="warning" effect="plain">结果已截断</el-tag>
        </template>
        <span v-else class="head-stat">统计当前影片库的真实文件占用</span>
      </div>
      <div class="head-right">
        <!-- 统计是辅助信息：默认收起，把垂直空间让给影片列表；需要时一键展开 -->
        <el-button size="small" text :icon="showCharts ? ArrowUp : ArrowDown" @click="showCharts = !showCharts">
          {{ showCharts ? '收起统计' : '统计分布' }}
        </el-button>
        <el-button size="small" :icon="Refresh" :loading="store.loading" @click="refresh">重新扫描</el-button>
      </div>
    </div>

    <template v-if="summary">
      <div class="overview">
        <div class="stat-card">
          <span class="stat-label">实际占用</span>
          <strong class="stat-value ds-num">{{ formatBytes(summary.totalBytes) }}</strong>
          <span class="stat-foot">快照 {{ formatBytes(summary.dbBytes) }}</span>
        </div>
        <div class="stat-card accent-danger">
          <span class="stat-label">低分 / 未评分占用</span>
          <strong class="stat-value ds-num danger">{{ formatBytes(summary.lowRatedBytes) }}</strong>
          <span class="stat-foot">{{ summary.lowRatedCount }} 部 · 优先评估</span>
        </div>
        <div class="stat-card accent-warn">
          <span class="stat-label">≥10 GB 影片</span>
          <strong class="stat-value ds-num warn">{{ summary.hugeCount }}</strong>
          <span class="stat-foot">最大 {{ formatBytes(summary.largestBytes) }}</span>
        </div>
        <div class="stat-card accent-danger">
          <span class="stat-label">文件缺失</span>
          <strong class="stat-value ds-num">{{ summary.missingCount }}</strong>
          <span class="stat-foot">快照约 {{ formatBytes(summary.missingBytes) }}</span>
        </div>
      </div>

      <div v-if="showCharts" class="charts">
        <section class="chart-card">
          <h3 class="chart-title">体积分布 <span class="chart-unit">按占用</span></h3>
          <div class="chart-lines">
            <div v-for="b in summary.sizeBuckets" :key="b.key" class="chart-line">
              <span class="chart-label">{{ b.label }}</span>
              <div class="chart-track"><div class="chart-fill" :style="barStyle(b.bytes, maxSizeBucket)"></div></div>
              <span class="chart-value ds-num" :title="`${b.count} 部`">{{ formatBytes(b.bytes) }}</span>
            </div>
          </div>
        </section>
        <section class="chart-card">
          <h3 class="chart-title">评分分布 <span class="chart-unit">按占用</span></h3>
          <div class="chart-lines">
            <div v-for="b in summary.ratingBuckets" :key="b.key" class="chart-line">
              <span class="chart-label">{{ b.label }}</span>
              <div class="chart-track"><div class="chart-fill rating" :style="barStyle(b.bytes, maxRatingBucket)"></div></div>
              <span class="chart-value ds-num" :title="`${b.count} 部`">{{ formatBytes(b.bytes) }}</span>
            </div>
          </div>
        </section>
        <section class="chart-card">
          <h3 class="chart-title">占用最高的目录</h3>
          <div class="chart-lines">
            <div v-for="d in summary.topDirs.slice(0, 6)" :key="d.dir" class="chart-line dir-line">
              <span class="chart-label" :title="d.dir">{{ d.dir }}</span>
              <div class="chart-track"><div class="chart-fill dir" :style="barStyle(d.bytes, maxDirBytes)"></div></div>
              <span class="chart-value ds-num" :title="`${d.count} 部`">{{ formatBytes(d.bytes) }}</span>
            </div>
            <p v-if="!summary.topDirs.length" class="chart-empty">暂无目录数据</p>
          </div>
        </section>
      </div>
    </template>

    <div class="filters">
      <div class="filter-group">
        <span class="fb-label">筛选</span>
        <el-input v-model="keyword" size="small" clearable placeholder="标题 / 番号 / 路径" class="f-search" />
        <el-select v-model="ratingFilter" size="small" class="f-select">
          <el-option label="全部评分" value="all" />
          <el-option label="未评分" value="none" />
          <el-option label="1–2 星" value="low" />
          <el-option label="3 星" value="mid" />
          <el-option label="4–5 星" value="high" />
        </el-select>
        <el-select v-model="sizeFilter" size="small" class="f-select">
          <el-option label="全部体积" value="all" />
          <el-option label="≥10 GB" value="huge" />
          <el-option label="≥5 GB" value="big" />
          <el-option label="≥1 GB" value="mid" />
          <el-option label="≥500 MB" value="small" />
          <el-option label="文件缺失" value="missing" />
        </el-select>
        <el-checkbox v-model="onlyMissing" size="small">只看缺失</el-checkbox>
      </div>
      <div class="filter-group filter-group-sort">
        <span class="fb-label">排序</span>
        <el-select v-model="sortKey" size="small" class="f-select f-sort">
          <el-option label="可释放优先" value="waste" />
          <el-option label="体积从大到小" value="sizeDesc" />
          <el-option label="评分从低到高" value="ratingAsc" />
          <el-option label="体积从小到大" value="sizeAsc" />
        </el-select>
        <span class="filter-hint" title="可释放优先 = 体积 ×（1 − 评分/5）；未评分按满分可释放计算">可释放优先 = 体积 ×（1 − 评分/5）</span>
      </div>
    </div>

    <StateBlock
      :loading="store.loading"
      :error="store.error"
      :has-data="rows.length > 0"
      :blocking="false"
      fill
      loading-text="正在逐个读取影片文件大小…"
      empty-text="当前库没有可分析的影片，或筛选条件下没有结果">
      <template #empty-icon><el-icon :size="36"><PieChart /></el-icon></template>
      <template #empty-action>
        <el-button size="small" type="primary" @click="refresh">重新扫描</el-button>
      </template>
      <template #skeleton>
        <div class="skeleton-list">
          <div v-for="n in 8" :key="n" class="skeleton-row ds-skeleton"></div>
        </div>
      </template>

      <div class="list-wrap">
        <!-- 全选并入列头：省掉独立操作栏的整行高度 -->
        <div class="list-colhead">
          <el-checkbox
            :model-value="allChecked"
            :indeterminate="someChecked && !allChecked"
            size="small"
            @change="onSelectAll" />
          <span></span><span>影片</span>
          <span class="col-rating">评分</span><span>占用</span>
          <span class="col-path">路径</span><span class="col-actions"></span>
        </div>

        <!-- 虚拟滚动：只渲染视口内 + 上下缓冲行，千行库也只存在几十个 DOM 节点。
             行内不再挂 .ds-enter —— 滚动时反复入场会闪，TaskPanel 同样不设入场。 -->
        <div ref="viewportRef" class="list-viewport" @scroll.passive="onScroll">
          <div class="list-virtual" :style="{ height: totalHeight + 'px' }">
            <div class="list-window" :style="{ transform: `translateY(${offsetY}px)` }">
              <div
                v-for="row in visibleRows" :key="row.dataId"
                class="disk-row"
                :class="{ 'is-missing': row.missing, 'is-selected': selected.has(row.dataId) }"
                @click="toggle(row.dataId, !selected.has(row.dataId))">
                <!-- stop 阻止冒泡到行，否则复选框会被 toggle 两次 -->
                <el-checkbox
                  :model-value="selected.has(row.dataId)"
                  size="small"
                  @click.stop
                  @change="(v: unknown) => toggle(row.dataId, !!v)" />
                <div class="thumb">
                  <img v-if="thumbOf(row) && !broken.has(row.dataId)" class="ds-img-cover" :src="thumbOf(row)" alt="" @error="markBroken(row.dataId)" />
                  <span v-else class="thumb-ph">{{ row.vid ? row.vid.slice(0, 1) : '—' }}</span>
                </div>
                <div class="title-cell">
                  <div class="title-line">
                    <span class="row-title" :title="row.title">{{ row.title }}</span>
                    <span v-if="isCandidate(row)" class="candidate-tag" title="体积大且评分低，建议优先评估">建议清理</span>
                  </div>
                  <div class="row-sub">
                    <span>{{ row.vid || '无番号' }}</span>
                    <span class="sub-sep" aria-hidden="true">·</span>
                    <span>{{ row.releaseDate || '无日期' }}</span>
                    <span class="sub-sep" aria-hidden="true">·</span>
                    <span>{{ formatClock(row.duration) }}</span>
                    <template v-if="row.isSubSection">
                      <span class="sub-sep" aria-hidden="true">·</span>
                      <span>{{ row.fileCount }} 段</span>
                    </template>
                  </div>
                </div>
                <div class="rating-cell" :class="{ unrated: row.ratingSource === 'none' }">
                  <span class="rating-num ds-num">{{ row.rating.toFixed(1) }}</span>
                  <el-rate class="rating-stars" :model-value="row.rating" disabled size="small" :max="5" />
                </div>
                <div class="size-cell">
                  <strong class="ds-num">{{ formatBytes(row.size) }}</strong>
                  <small v-if="isStale(row)" class="ds-num" :title="`入库快照 ${formatBytes(row.dbSize)}`">快照 {{ formatBytes(row.dbSize) }}</small>
                  <small v-else-if="row.missing" class="missing-note">文件已缺失</small>
                </div>
                <div class="path-cell" :title="row.path">{{ row.path }}</div>
                <div class="row-actions">
                  <!-- 快速播放确认内容：独立按钮，不让点击行误播 -->
                  <el-button
                    text size="small" type="primary" :icon="VideoPlay"
                    :disabled="row.missing"
                    :title="row.missing ? '文件已缺失，无法播放' : '播放确认内容'"
                    @click.stop="playRow(row)" />
                  <el-button text size="small" @click.stop="emit('open-detail', row.dataId)">详情</el-button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 删除操作浮层：只在有选中时出现，不占布局高度 -->
        <transition name="selbar">
          <div v-if="selectedRows.length" class="selection-bar">
            <span class="sel-count">已选 <strong class="ds-num">{{ selectedRows.length }}</strong> 部 · <span class="ds-num">{{ formatBytes(selectedBytes) }}</span></span>
            <el-button
              type="danger"
              size="small"
              :icon="Delete"
              :loading="store.deleting"
              @click="confirmDelete">
              删除选中文件
            </el-button>
          </div>
        </transition>
      </div>
    </StateBlock>
  </div>
</template>

<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ArrowDown, ArrowUp, Delete, PieChart, Refresh, VideoPlay } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import StateBlock from '@/components/common/StateBlock.vue';
import { useDiskAnalyzeStore } from '@/stores/disk-analyze.store';
import { useVideoStore } from '@/stores/video.store';
import { usePlayer } from '@/composables/use-player';
import { formatBytes, formatClock, formatFetchAt } from '@/utils/format';
import { parseImageUrls, thumbUrl, toFileUrl } from '@/utils/image.utils';
import type { DiskAnalyzeItem } from '@/types';

const props = defineProps<{ dbId: number }>();
const emit = defineEmits<{ (e: 'open-detail', dataId: number): void }>();

const store = useDiskAnalyzeStore();
const videoStore = useVideoStore();
const player = usePlayer();
const snapshot = computed(() => store.snapshot);
const summary = computed(() => store.summary);
const keyword = ref('');
const ratingFilter = ref('all');
const sizeFilter = ref('all');
const sortKey = ref('waste');
const onlyMissing = ref(false);
/** 统计分布默认收起：影片列表才是这个 Tab 的主角 */
const showCharts = ref(false);
const selected = ref<Set<number>>(new Set());
const broken = ref<Set<number>>(new Set());

type RatingKey = 'none' | 'low' | 'mid' | 'high';
function ratingKey(row: DiskAnalyzeItem): RatingKey {
  if (row.ratingSource === 'none') return 'none';
  if (row.rating <= 2) return 'low';
  if (row.rating < 4) return 'mid';
  return 'high';
}

const SIZE_MIN: Record<string, number> = {
  huge: 10 * 1024 ** 3,
  big: 5 * 1024 ** 3,
  mid: 1024 ** 3,
  small: 500 * 1024 ** 2,
};

/** 筛选与排序只在渲染层做：统计快照一次生成，切条件不再打主进程 */
const rows = computed<DiskAnalyzeItem[]>(() => {
  const kw = keyword.value.trim().toLowerCase();
  const list = store.items.filter((r) => {
    if (kw && !`${r.title} ${r.vid} ${r.path}`.toLowerCase().includes(kw)) return false;
    if (ratingFilter.value !== 'all' && ratingKey(r) !== ratingFilter.value) return false;
    if (sizeFilter.value === 'missing' && !r.missing) return false;
    if (sizeFilter.value !== 'all' && sizeFilter.value !== 'missing' && r.size < (SIZE_MIN[sizeFilter.value] || 0)) return false;
    if (onlyMissing.value && !r.missing) return false;
    return true;
  });
  const by: Record<string, (a: DiskAnalyzeItem, b: DiskAnalyzeItem) => number> = {
    waste: (a, b) => b.wasteScore - a.wasteScore || b.size - a.size,
    sizeDesc: (a, b) => b.size - a.size || a.rating - b.rating,
    ratingAsc: (a, b) => a.rating - b.rating || b.size - a.size,
    sizeAsc: (a, b) => a.size - b.size || a.rating - b.rating,
  };
  return [...list].sort(by[sortKey.value] || by.waste);
});

watch([keyword, ratingFilter, sizeFilter, sortKey, onlyMissing], () => {
  // 筛选变化后清选择，避免隐藏的已选项被误删
  selected.value = new Set();
});

const selectedRows = computed(() => rows.value.filter(r => selected.value.has(r.dataId)));
const selectedBytes = computed(() => selectedRows.value.reduce((s, r) => s + r.size, 0));
const allChecked = computed(() => rows.value.length > 0 && rows.value.every(r => selected.value.has(r.dataId)));
const someChecked = computed(() => rows.value.some(r => selected.value.has(r.dataId)));

function toggle(dataId: number, checked: boolean): void {
  const next = new Set(selected.value);
  if (checked) next.add(dataId); else next.delete(dataId);
  selected.value = next;
}
function onSelectAll(value: unknown): void {
  const checked = !!value;
  const next = new Set(selected.value);
  for (const r of rows.value) { if (checked) next.add(r.dataId); else next.delete(r.dataId); }
  selected.value = next;
}

/* ---------- 虚拟滚动 ----------
   行高固定 50px（缩略图 30 + 上下 padding 8×2 + 1px 分隔线），
   只渲染视口 ± 6 行。DOM 行数恒定，千行库滚动/筛选都不卡。 */
const ROW_H = 50;
const BUFFER = 6;
const viewportRef = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewH = ref(480);

const totalHeight = computed(() => rows.value.length * ROW_H);
const startIndex = computed(() => Math.max(0, Math.floor(scrollTop.value / ROW_H) - BUFFER));
const endIndex = computed(() => Math.min(rows.value.length, Math.ceil((scrollTop.value + viewH.value) / ROW_H) + BUFFER));
const offsetY = computed(() => startIndex.value * ROW_H);
const visibleRows = computed(() => rows.value.slice(startIndex.value, endIndex.value));

let scrollRaf = 0;
function onScroll(): void {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const el = viewportRef.value;
    if (el) scrollTop.value = el.scrollTop;
  });
}

/** viewport 在数据到达后才挂载，且侧栏可拖拽改变内容区宽度/高度 → 用 ResizeObserver 跟真实尺寸 */
let resizeObs: ResizeObserver | null = null;
watch(viewportRef, (el) => {
  resizeObs?.disconnect();
  resizeObs = null;
  if (!el) return;
  viewH.value = el.clientHeight || viewH.value;
  resizeObs = new ResizeObserver(() => { if (el.clientHeight) viewH.value = el.clientHeight; });
  resizeObs.observe(el);
});
onBeforeUnmount(() => { resizeObs?.disconnect(); resizeObs = null; });

/** 筛选/排序变了：列表已换一批数据，滚动位置必须归零，否则停在中间看着像没结果 */
watch([keyword, ratingFilter, sizeFilter, sortKey, onlyMissing], () => {
  scrollTop.value = 0;
  if (viewportRef.value) viewportRef.value.scrollTop = 0;
});

const maxSizeBucket = computed(() => Math.max(1, ...(summary.value?.sizeBuckets.map(b => b.bytes) || [0])));
const maxRatingBucket = computed(() => Math.max(1, ...(summary.value?.ratingBuckets.map(b => b.bytes) || [0])));
const maxDirBytes = computed(() => Math.max(1, ...(summary.value?.topDirs.map(d => d.bytes) || [0])));
function barStyle(bytes: number, max: number): Record<string, string> {
  return { width: `${max > 0 ? Math.max(0, Math.min(100, (bytes / max) * 100)) : 0}%` };
}
function isCandidate(row: DiskAnalyzeItem): boolean {
  return !row.missing && row.size >= 2 * 1024 ** 3 && row.rating <= 2;
}
function isStale(row: DiskAnalyzeItem): boolean {
  return !row.missing && Math.abs(row.size - row.dbSize) >= 2 * 1024 ** 2;
}
function thumbOf(row: DiskAnalyzeItem): string {
  const parsed = parseImageUrls(row.imageUrls);
  return toFileUrl(thumbUrl(parsed));
}
function markBroken(dataId: number): void {
  const next = new Set(broken.value);
  next.add(dataId);
  broken.value = next;
}

/** 快速播放确认内容：走统一播放入口（内置优先、失败自动回退外部播放器） */
async function playRow(row: DiskAnalyzeItem): Promise<void> {
  if (row.missing) { ElMessage.warning('文件已缺失，无法播放'); return; }
  const ok = await player.play(row.path, row.dataId);
  if (!ok) ElMessage.warning('播放失败，请检查播放器设置或文件是否可访问');
}

/** 用户显式点「重新扫描」：绕过快照缓存，真正重扫全库 */
function refresh(): void { void store.load(props.dbId, true); }

async function confirmDelete(): Promise<void> {
  const picked = selectedRows.value;
  if (!picked.length || store.deleting) return;
  const fileCount = picked.reduce((s, r) => s + r.fileCount, 0);
  const size = picked.reduce((s, r) => s + r.size, 0);
  const paths = picked.slice(0, 5).map(r => r.path);
  const more = picked.length > paths.length ? `\n… 以及其余 ${picked.length - paths.length} 部` : '';
  const message = h('div', { style: { display: 'grid', gap: '8px' } }, [
    h('p', {}, `将从磁盘删除 ${picked.length} 部影片的 ${fileCount} 个文件，预计释放 ${formatBytes(size)}。`),
    h('p', { style: { color: 'var(--fg-danger)', fontWeight: '600' } },
      '此操作不可撤销。库内刮削信息与 Hash 会保留；仅在全部文件删除成功后清空该影片的本地路径。'),
    h('p', { style: { color: 'var(--window-muted-fg)', fontSize: '12px', whiteSpace: 'pre-line' } },
      `文件示例：\n${paths.join('\n')}${more}`),
  ]);
  try {
    await ElMessageBox.confirm(message, '确认删除影片文件', {
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      type: 'warning',
      confirmButtonClass: 'el-button--danger',
    });
  } catch { return; }

  const result = await store.remove(props.dbId, picked.map(r => r.dataId));
  if (result.deleted) {
    // 库内可用影片数已变化：侧栏统计必须失效（与 VideoCard 删文件同一惯例）
    videoStore.bumpStats();
    ElMessage.success(`已删除 ${result.deleted} 部影片文件，释放 ${formatBytes(result.freedBytes)}；库内刮削信息已保留`);
  }
  if (result.failed) ElMessage.warning(`${result.failed} 部删除失败，已保留其库内路径以便重试`);
  selected.value = new Set();
}

onMounted(() => { void store.load(props.dbId); });
watch(() => props.dbId, (id) => {
  // 换库后 DataID 会复用：裂图标记与勾选项必须一起清，否则新库同 ID 影片
  // 会顶着旧库的占位图、隐藏的旧勾选项还可能在下次批量删除里被误删。
  selected.value = new Set();
  broken.value = new Set();
  void store.load(id);
});
</script>

<style scoped>
.disk-panel { container-type: inline-size; }

/* 头部：与其余发现面板同一套（渐变顶栏 + 底部分割线），标题由上方 Tab 表达 */
.panel-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-3); flex-wrap: wrap;
  padding: var(--sp-2) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
  flex-shrink: 0;
}
.head-left { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; flex-wrap: wrap; }
.head-right { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }
.head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); white-space: nowrap; }
.head-meta-sep { color: var(--divider-color); font-size: var(--fs-xs); }

/* 概览：标签 → 数字 → 脚注三级层次，顶部语义色条区分「中性/警示/危险」 */
.overview {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4) 0;
  flex-shrink: 0;
}
.stat-card {
  position: relative; overflow: hidden;
  display: flex; flex-direction: column; gap: 2px; min-width: 0;
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--toolbar-bg) 55%, transparent);
  transition: border-color var(--dur-fast) var(--ease-standard);
}
.stat-card:hover { border-color: color-mix(in srgb, var(--el-color-primary) 35%, var(--divider-color)); }
.stat-card::before {
  content: ''; position: absolute; top: 0; left: 0; right: 0; height: 2px;
  background: var(--accent, transparent);
}
.stat-card.accent-danger { --accent: color-mix(in srgb, var(--fg-danger) 65%, transparent); }
.stat-card.accent-warn { --accent: color-mix(in srgb, var(--fg-warning) 65%, transparent); }
.stat-label { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.stat-value { font-size: var(--fs-xl); font-weight: var(--fw-semibold); line-height: var(--lh-tight); letter-spacing: var(--ls-tight); color: var(--window-fg); }
.stat-value.danger { color: var(--fg-danger); }
.stat-value.warn { color: var(--fg-warning); }
.stat-foot { font-size: var(--fs-2xs); color: var(--window-muted-fg); }

/* 图表：三卡等高（grid 默认 stretch），行数差异用 space-between 均匀铺开，
   避免一张卡矮一截、底部留白的参差感；条长与数值同为「占用」维度 */
.charts {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4) 0;
  flex-shrink: 0;
}
.chart-card {
  display: flex; flex-direction: column;
  min-width: 0; padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--divider-color); border-radius: var(--r-md);
  background: color-mix(in srgb, var(--toolbar-bg) 35%, transparent);
}
.chart-title { display: flex; align-items: baseline; gap: var(--sp-2); margin: 0 0 var(--sp-2); font-size: var(--fs-xs); font-weight: var(--fw-semibold); color: var(--window-fg); flex-shrink: 0; }
.chart-unit { font-size: var(--fs-2xs); font-weight: var(--fw-regular); color: var(--window-muted-fg); }
.chart-lines { display: flex; flex-direction: column; justify-content: space-between; flex: 1 1 auto; min-height: 0; }
.chart-line { display: grid; grid-template-columns: 84px minmax(0, 1fr) 76px; align-items: center; gap: var(--sp-2); }
.chart-line:last-child { margin-bottom: 0; }
.chart-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.chart-track { height: 6px; border-radius: var(--r-full); background: color-mix(in srgb, var(--window-muted-fg) 16%, transparent); overflow: hidden; }
.chart-fill { height: 100%; border-radius: var(--r-full); background: var(--el-color-primary); transition: width var(--dur-base) var(--ease-standard); }
.chart-fill.rating { background: var(--fg-warning); }
.chart-fill.dir { background: var(--fg-success); }
.chart-value { text-align: right; font-size: var(--fs-2xs); color: var(--window-fg); }
.dir-line .chart-label { max-width: 84px; }
.chart-empty { margin: 0; font-size: var(--fs-2xs); color: var(--window-muted-fg); }

/* 筛选栏：与 JavDbListPanel 同一套微标签分组语言，先筛选后排序 */
.filters {
  display: flex; align-items: center; gap: var(--sp-3) var(--sp-4); flex-wrap: wrap;
  padding: var(--sp-2) var(--sp-4);
  flex-shrink: 0;
}
.filter-group { display: inline-flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; min-width: 0; }
.filter-group-sort { border-left: 1px solid var(--divider-color); padding-left: var(--sp-4); }
.fb-label {
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wide); color: var(--window-muted-fg);
  user-select: none; flex-shrink: 0;
}
.f-search { width: 210px; max-width: 100%; }
.f-select { width: 126px; }
.f-sort { width: 140px; }
.filter-hint { font-size: var(--fs-2xs); color: var(--window-muted-fg); }

.list-wrap {
  /* 列模板单一真源：表头与行共用，响应式断点只改这里，避免两处漂移 */
  --row-cols: 24px 46px minmax(180px, 2fr) 92px 112px minmax(160px, 1.4fr) 84px;
  position: relative;
  display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0;
  padding: 0 var(--sp-4) var(--sp-4);
}

.list-colhead {
  display: grid; grid-template-columns: var(--row-cols); align-items: center; gap: var(--sp-2);
  padding: var(--sp-1) 2px;
  border-bottom: 1px solid var(--divider-color);
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wide); color: var(--window-muted-fg);
  flex-shrink: 0;
}
.list-colhead .el-checkbox { height: 16px; }

/* 选中浮层：只在有勾选时出现，absolute 脱离文档流，不挤压列表高度。
   水平居中用 left/right + margin:auto，不挂 transform（浮层避免 transform 包含块问题）。 */
.selection-bar {
  position: absolute; left: 0; right: 0; bottom: var(--sp-4);
  width: max-content; max-width: calc(100% - 24px); margin: 0 auto;
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 6px var(--sp-3);
  border: 1px solid color-mix(in srgb, var(--el-color-danger) 32%, var(--divider-color));
  border-radius: var(--r-full);
  background: color-mix(in srgb, var(--toolbar-bg) 94%, transparent);
  backdrop-filter: blur(8px);
  box-shadow: 0 6px 20px color-mix(in srgb, var(--el-color-primary) 14%, transparent);
  z-index: 4;
}
.sel-count { font-size: var(--fs-xs); color: var(--window-muted-fg); white-space: nowrap; }
.sel-count strong { color: var(--fg-danger); font-weight: var(--fw-semibold); }
.selbar-enter-active, .selbar-leave-active {
  transition: opacity var(--dur-fast) var(--ease-standard), transform var(--dur-fast) var(--ease-standard);
}
.selbar-enter-from, .selbar-leave-to { opacity: 0; transform: translateY(8px); }

/* 虚拟滚动：viewport 负责滚动；virtual 撑出总高度；window 用 translateY 定位可见行 */
.list-viewport { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; }
.list-virtual { position: relative; width: 100%; }
.list-window { position: absolute; top: 0; left: 0; right: 0; will-change: transform; }

.disk-row {
  position: relative;
  display: grid; grid-template-columns: var(--row-cols);
  align-items: center; gap: var(--sp-2);
  min-width: 0; height: 50px; box-sizing: border-box; padding: var(--sp-2) 2px;
  border-bottom: 1px solid color-mix(in srgb, var(--divider-color) 60%, transparent);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard);
}
.disk-row:hover { background: color-mix(in srgb, var(--el-color-primary) 6%, transparent); }
.disk-row.is-selected { background: color-mix(in srgb, var(--el-color-primary) 11%, transparent); }
/* 缺失行不再整体降透明度（会让灰色小字彻底读不清），改用左侧语义色细条标识 */
.disk-row.is-missing::before {
  content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 2px;
  background: color-mix(in srgb, var(--el-color-danger) 55%, transparent);
}
.thumb {
  width: 46px; height: 30px; overflow: hidden; border-radius: var(--r-xs);
  background: color-mix(in srgb, var(--window-muted-fg) 12%, transparent);
}
.thumb-ph { display: flex; width: 100%; height: 100%; align-items: center; justify-content: center; font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.title-cell { min-width: 0; }
.title-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.row-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm); color: var(--window-fg); }
.candidate-tag {
  flex: 0 0 auto; padding: 0 5px; border-radius: var(--r-xs);
  font-size: var(--fs-2xs); color: var(--fg-danger);
  background: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
}
.row-sub { display: flex; align-items: center; gap: 4px; overflow: hidden; white-space: nowrap; font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.sub-sep { color: var(--divider-color); }
.rating-cell { display: flex; flex-direction: column; align-items: flex-start; line-height: 1.2; min-width: 0; }
.rating-num { font-size: var(--fs-sm); font-weight: var(--fw-semibold); color: var(--fg-warning); }
.rating-cell.unrated .rating-num { color: var(--window-muted-fg); }
.rating-stars { height: 14px; }
.rating-stars :deep(.el-rate__icon) { font-size: 11px; margin-right: 1px; }
.rating-cell.unrated .rating-stars :deep(.el-rate__icon) { color: var(--window-muted-fg); }
.size-cell { display: flex; flex-direction: column; align-items: flex-start; line-height: 1.3; min-width: 0; }
.size-cell strong { font-size: var(--fs-sm); font-weight: var(--fw-semibold); color: var(--window-fg); }
.size-cell small { font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.size-cell .missing-note { color: var(--fg-danger); }
.path-cell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.row-actions { display: flex; justify-content: flex-end; align-items: center; gap: 2px; }

.skeleton-list { display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-4); }
.skeleton-row { height: 46px; border-radius: var(--r-sm); }

@container (max-width: 980px) {
  .overview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  /* 窄屏概览折成两行，隐藏脚注避免继续抬高固定区 */
  .stat-foot { display: none; }
  .charts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  /* 第三张卡（目录榜）独占整行，避免两列布局下右半边空缺 */
  .chart-card:last-child { grid-column: 1 / -1; }
  .filter-group-sort { border-left: none; padding-left: 0; }
  .list-wrap { --row-cols: 24px 46px minmax(160px, 2fr) 84px 100px 84px; }
  .col-path, .path-cell { display: none; }
}
@container (max-width: 720px) {
  .charts { grid-template-columns: minmax(0, 1fr); }
  .list-wrap { --row-cols: 24px 40px minmax(120px, 1fr) 104px; }
  .col-rating, .col-actions, .path-cell, .rating-cell, .row-actions, .filter-hint { display: none; }
}
</style>
