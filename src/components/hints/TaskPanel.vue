<!--
  任务面板：实时展示「同步(补全)/扫描/下载/截图」等任务，并支持操作。
  数据源统一走 task.store（事件驱动实时刷新 + 轮询兜底），避免与各页面重复订阅。
  支持：取消（进行中）/ 重试（失败或取消）/ 移除（面板隐藏）/ 全部取消 / 清空已完成 / 查看日志。

  【性能】这里**没有用 el-table**，而是自绘虚拟滚动列表：
   - el-table 无虚拟滚动，切换分类时会一次性创建上千个组件（每行最多 5 个 el-button、
     外加 el-checkbox / el-tag / 两列 show-overflow-tooltip 的 popper），任务多的分类切过去会卡 1~2s；
   - 虚拟列表只渲染「视口内 + 上下缓冲」的约 25 行，DOM 规模与任务总数无关，
     几千条任务也是瞬间切换；
   - 行内元素全部用原生标签（input/span/button）+ CSS，不挂 Element Plus 组件；
   - 选中态用「key 集合」自己维护，数据刷新后天然保留，
     不再需要 el-table 的 reserve-selection 与 toggleRowSelection 逐行回选。
-->
<template>
  <div class="task-panel w-full h-full min-w-0 min-h-0 flex-col flex">
    <!-- ① 标题栏：标题 + 总览 + 全局操作（与选中批量操作分离） -->
    <div class="tp-head">
      <div class="tp-title">
        <span class="tp-title-text">任务中心</span>
        <!-- 这些数字随事件流实时跳动，必须等宽（9→10 时整行不抖） -->
        <span class="tp-overview">
          <em v-if="overview.running" class="ov ov-run ds-num">进行中 {{ overview.running }}</em>
          <em v-if="overview.pending" class="ov ov-wait ds-num">等待 {{ overview.pending }}</em>
          <em v-if="overview.failed" class="ov ov-fail ds-num">失败 {{ overview.failed }}</em>
          <em v-else-if="!overview.total" class="ov">暂无任务</em>
          <em v-else class="ov ds-num">共 {{ overview.total }} 条</em>
        </span>
      </div>
      <div class="tp-actions">
        <el-button size="small" text :icon="Refresh" :loading="taskStore.loading" @click="taskStore.refresh()">刷新</el-button>
        <el-button size="small" text type="warning" :icon="Close" :disabled="!taskStore.hasActive" @click="onCancelAll">全部取消</el-button>
        <el-button size="small" text type="info" :icon="Delete" :disabled="!taskStore.finishedCount" @click="onClearFinished">清空已完成</el-button>
      </div>
    </div>

    <!-- ② 分类筛选：胶囊条，每个带总数 + 进行中蓝点 + 失败红色徽标，一眼看清哪类有事 -->
    <div class="tp-filters">
      <button
        v-for="f in filters"
        :key="f.key"
        class="tp-chip"
        :class="{ active: kind === f.key }"
        type="button"
        @click="kind = f.key">
        <span class="tp-chip-label">{{ f.label }}</span>
        <span class="tp-chip-count ds-num">{{ chipTotal(f.key) }}</span>
        <span v-if="chipActive(f.key)" class="tp-dot tp-dot-run" :title="`${chipActive(f.key)} 个进行中`" />
        <span v-if="chipFailed(f.key)" class="tp-chip-badge tp-chip-badge-err" :title="`${chipFailed(f.key)} 个失败`">{{ chipFailed(f.key) }}</span>
      </button>
    </div>

    <!-- ③ 批量操作条：仅当选中时浮现，与全局操作分离 -->
    <Transition name="bulk">
      <div v-if="selectedCount" class="tp-bulk">
      <span class="tp-bulk-info">已选 <b class="ds-num">{{ selectedCount }}</b> 项</span>
      <span class="tp-bulk-spacer" />
      <el-button size="small" text type="success" :icon="RefreshRight" :disabled="!failedSelected.length" @click="onRecoverSelected">
        恢复失败<el-badge v-if="failedSelected.length" :value="failedSelected.length" class="tp-badge" type="success" />
      </el-button>
      <el-button size="small" text type="danger" :icon="Delete" :disabled="!selectedRows.length" @click="onDeleteSelected">
        删除选中<el-badge v-if="selectedRows.length" :value="selectedRows.length" class="tp-badge" type="danger" />
      </el-button>
      <el-button size="small" text @click="clearSelection">取消选择</el-button>
      </div>
    </Transition>

    <div class="tp-body flex-1 min-h-0 flex-col flex">
      <!-- 虚拟滚动视口：只有可见的那几十行会真正进入 DOM -->
      <div ref="viewportRef" class="vt-viewport flex-1 min-h-0" @scroll.passive="onScroll">
        <!-- 表头：与数据行共用同一套 grid 列宽保证对齐；sticky 吸顶，
             且放在滚动容器内部，横向滚动时能与数据行一起移动 -->
        <div class="vt-row vt-head" :class="{ 'is-stuck': scrollTop > 0 }">
          <div class="vt-cell vt-chk">
            <input
              type="checkbox"
              :checked="allChecked"
              :indeterminate="someSelected && !allChecked"
              :disabled="!filtered.length"
              aria-label="全选"
              @change="onToggleAll" />
          </div>
          <div class="vt-cell vt-center">状态</div>
          <div class="vt-cell">类型</div>
          <div class="vt-cell">任务名</div>
          <div class="vt-cell">进度</div>
          <div class="vt-cell">说明</div>
          <div class="vt-cell vt-num">耗时</div>
          <div class="vt-cell vt-ops">操作</div>
        </div>
        <template v-if="filtered.length">
          <div class="vt-total" :style="{ height: totalHeight + 'px' }">
            <div class="vt-window" :style="{ transform: `translateY(${offsetY}px)` }">
              <div
                v-for="(row, i) in visibleRows"
                :key="row.key"
                class="vt-row"
                :class="{ 'is-odd': (startIndex + i) % 2 === 1 }">
                <div class="vt-cell vt-chk">
                  <input
                    type="checkbox"
                    :checked="selectedKeys.has(row.key)"
                    :aria-label="row.name"
                    @change="onToggleRow(row, $event)" />
                </div>
                <div class="vt-cell vt-center">
                  <span class="tp-tag" :class="tagClass(row.status)">{{ stateText(row.status) }}</span>
                </div>
                <div class="vt-cell vt-kind">{{ kindLabel(row.kind) }}</div>
                <div class="vt-cell vt-name" :title="row.name">
                  <span class="nm">{{ row.name }}</span>
                  <span v-if="row.vid" class="vid-chip">{{ row.vid }}</span>
                </div>
                <div class="vt-cell">
                  <div class="mini-prog" :class="progClass(row.status)">
                    <div class="mini-prog-track">
                      <div class="mini-prog-bar" :style="{ width: clampPct(row.progress) + '%' }" />
                    </div>
                    <span class="mini-prog-num ds-num">{{ clampPct(row.progress) }}%</span>
                  </div>
                </div>
                <div class="vt-cell vt-msg" :title="row.message || ''">{{ row.message || '—' }}</div>
                <div class="vt-cell vt-num ds-num">{{ fmtElapsed(row.elapsedMs) }}</div>
                <div class="vt-cell vt-ops">
                  <button v-if="canCancel(row)" class="lnk is-warn" @click.stop="onCancel(row)">取消</button>
                  <button v-if="canResume(row)" class="lnk is-pri" @click.stop="onResume(row)">继续</button>
                  <button v-if="canRedownload(row)" class="lnk is-ok" @click.stop="onRedownload(row)">重新下载</button>
                  <button class="lnk" @click.stop="onShowLog(row)">日志</button>
                  <button class="lnk is-dan" @click.stop="taskStore.remove(row.key)">移除</button>
                </div>
              </div>
            </div>
          </div>
        </template>
        <div v-else-if="!taskStore.loaded" class="vt-skeleton">
          <div
            v-for="i in 6"
            :key="i"
            class="sk-row ds-skeleton"
            :style="{ width: `${92 - i * 7}%` }" />
        </div>
        <el-empty v-else description="暂无任务" />
      </div>
    </div>

    <el-dialog v-model="logVisible" title="任务日志" width="620px" append-to-body>
      <pre class="log-pre">{{ logText }}</pre>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Refresh, Close, Delete, RefreshRight } from '@element-plus/icons-vue';
import { useTaskStore } from '@/stores/task.store';
import type { TaskItem } from '@/stores/task.store';
import { formatElapsed } from '@/utils/format';

const props = withDefaults(defineProps<{
  /** 从 Tab payload 带入的初始分类（如点击状态栏「补全」进入时只看补全任务） */
  filterKind?: string;
}>(), { filterKind: '' });

/** store 必须在使用它的 watch/computed 之前声明：
 *  watch 的 getter 会在 setup 阶段立即执行一次以收集依赖，
 *  若此时 taskStore 尚未声明会触发 TDZ 报错（Cannot access 'taskStore' before initialization），
 *  进而中断整个渲染更新队列（表现为切换 Tab 后整页空白、TabBar 也不更新）。 */
const taskStore = useTaskStore();
let stop: (() => void) | null = null;

/** 分类筛选条目：顺序即展示顺序；'all' 为汇总视图 */
const filters = [
  { key: 'all',        label: '全部' },
  { key: 'scrape',     label: '补全' },
  { key: 'scan',       label: '扫描' },
  { key: 'archive',    label: '归档' },
  { key: 'download',   label: '下载' },
  { key: 'screenshot', label: '截图' },
  { key: 'actor',      label: '演员' },
  { key: 'compress',   label: '压缩' },
  { key: 'trim',       label: '截断' },
  { key: 'subtitle',   label: '字幕' },
] as const;
const VALID_KINDS = filters.map(f => f.key);
const kind = ref<string>(VALID_KINDS.includes(props.filterKind as any) ? props.filterKind : 'all');

const filtered = computed(() =>
  kind.value === 'all'
    ? taskStore.visibleTasks
    : taskStore.visibleTasks.filter(t => t.kind === kind.value)
);

/* ---------- 分类计数（基于 visibleTasks，与列表一致：移除后计数同步下降） ---------- */
const kindBuckets = computed(() => {
  const total: Record<string, number> = {};
  const active: Record<string, number> = {};
  const failed: Record<string, number> = {};
  for (const t of taskStore.visibleTasks) {
    total[t.kind] = (total[t.kind] || 0) + 1;
    if (t.status === 0 || t.status === 1) active[t.kind] = (active[t.kind] || 0) + 1;
    if (t.status === 3) failed[t.kind] = (failed[t.kind] || 0) + 1;
  }
  return { total, active, failed };
});
function chipTotal(k: string): number {
  return k === 'all' ? taskStore.visibleTasks.length : (kindBuckets.value.total[k] || 0);
}
function chipActive(k: string): number {
  return k === 'all' ? (taskStore.runningCount + taskStore.pendingCount) : (kindBuckets.value.active[k] || 0);
}
function chipFailed(k: string): number {
  return k === 'all' ? taskStore.failedCount : (kindBuckets.value.failed[k] || 0);
}

/* ---------- 顶部总览（进行中 / 等待 / 失败 / 总数） ---------- */
const overview = computed(() => ({
  total: taskStore.visibleTasks.length,
  running: taskStore.runningCount,
  pending: taskStore.pendingCount,
  failed: taskStore.failedCount,
}));

/**
 * 选中态：只存行 key（不存行对象）。
 * 轮询刷新会替换整个任务数组，但 key 稳定，所以勾选能天然保留，
 * 不再需要 el-table 的 reserve-selection + 逐行 toggleRowSelection 回选
 * （那套逻辑每次刷新都要遍历整个分类、并为每行触发一次表格更新，是切换卡顿的元凶之一）。
 * 注意：这些 computed 依赖 filtered，必须声明在 filtered 之后，避免 TDZ。
 */
const selectedKeys = ref<Set<string>>(new Set<string>());
const selectedRows = computed(() => filtered.value.filter(t => selectedKeys.value.has(t.key)));
const failedSelected = computed(() => selectedRows.value.filter(r => r.status === 3));
const selectedCount = computed(() => selectedRows.value.length);
const allChecked = computed(() => filtered.value.length > 0 && selectedCount.value === filtered.value.length);
const someSelected = computed(() => selectedCount.value > 0);

function onToggleRow(row: TaskItem, e: Event): void {
  const checked = (e.target as HTMLInputElement).checked;
  const s = new Set(selectedKeys.value);
  if (checked) s.add(row.key); else s.delete(row.key);
  selectedKeys.value = s;
}
function onToggleAll(e: Event): void {
  const checked = (e.target as HTMLInputElement).checked;
  const s = new Set(selectedKeys.value);
  for (const t of filtered.value) {
    if (checked) s.add(t.key); else s.delete(t.key);
  }
  selectedKeys.value = s;
}

/* ---------- 虚拟滚动 ----------
   只渲染「视口内 + 上下缓冲」的行：DOM 里的行数恒为几十行，
   与当前分类有多少条任务无关，因此切换分类 / 滚动都是瞬时的。 */
const ROW_H = 40;
/** 上下各多渲染几行，避免快速滚动时出现空白 */
const BUFFER = 6;
const viewportRef = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewH = ref(400);

const totalHeight = computed(() => filtered.value.length * ROW_H);
const startIndex = computed(() => Math.max(0, Math.floor(scrollTop.value / ROW_H) - BUFFER));
const endIndex = computed(() =>
  Math.min(filtered.value.length, Math.ceil((scrollTop.value + viewH.value) / ROW_H) + BUFFER)
);
const offsetY = computed(() => startIndex.value * ROW_H);
const visibleRows = computed(() => filtered.value.slice(startIndex.value, endIndex.value));

/** 滚动事件用 rAF 合并：一帧最多更新一次，避免高频重算 */
let rafId = 0;
function onScroll(): void {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    const el = viewportRef.value;
    if (el) scrollTop.value = el.scrollTop;
  });
}

/** 切换分类回到顶部（否则会停在上一分类的滚动位置，看起来像"没内容"） */
watch(kind, () => {
  scrollTop.value = 0;
  if (viewportRef.value) viewportRef.value.scrollTop = 0;
});

/** 批量删除选中的任务（含失败任务） */
async function onDeleteSelected(): Promise<void> {
  const ids = selectedRows.value.map(r => r.id)
  if (!ids.length) return
  const n = await taskStore.removeTasks(ids)
  ElMessage.success(`已删除 ${n} 个任务`)
  clearSelection()
}
/** 批量恢复选中的失败任务（重新入队） */
async function onRecoverSelected(): Promise<void> {
  if (!failedSelected.value.length) return
  const n = await taskStore.recoverTasks(failedSelected.value)
  ElMessage.success(`已恢复 ${n} 个失败任务`)
  clearSelection()
}
function clearSelection(): void {
  selectedKeys.value = new Set<string>()
}

/* ---------- 文案/样式映射 ---------- */
const LABELS: Record<string, string> = {
  screenshot: '截图', scan: '扫描', archive: '归档', download: '下载',
  scrape: '补全', actor: '演员', compress: '压缩', trim: '截断', subtitle: '字幕',
};
function kindLabel(k: string): string { return LABELS[k] || k; }
const STATE_TEXT = ['等待中', '进行中', '已完成', '失败', '已取消'] as const;
function stateText(s: number): string { return STATE_TEXT[s] ?? '未知'; }
/** 状态标签的 CSS 类（原生 span + CSS，替代每行的 el-tag 组件） */
const TAG_CLASSES = ['is-info', 'is-primary', 'is-success', 'is-danger', 'is-warning'] as const;
function tagClass(s: number): string { return TAG_CLASSES[s] ?? 'is-info'; }
/** 进度百分比夹到 0~100，避免脏数据撑破进度条 */
function clampPct(v: number): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(100, Math.round(n));
}
/** 轻量 CSS 进度条的状态配色（对应原 el-progress 的 status） */
function progClass(s: number): string {
  if (s === 2) return 'is-success';
  if (s === 3) return 'is-exception';
  if (s === 4) return 'is-warning';
  return '';
}
/** 表格列窄，用紧凑写法（12s / 3m20s），没有耗时就留占位 */
function fmtElapsed(ms?: number): string {
  if (!ms || ms < 0) return '—';
  return formatElapsed(ms / 1000, { style: 'compact' });
}

/** 支持「继续」的任务类型：仅这 4 类接入了 task:resume（有持久化载荷可重建）
 *  actor 同步 / import / export 未纳入任务持久化，点继续会失败，故不显示该按钮 */
const RESUMABLE_KINDS = ['download', 'screenshot', 'scrape', 'scan', 'compress', 'trim', 'subtitle'];
/** 继续：失败/取消的任务可继续（下载走断点续传，其它类型重新执行） */
function canResume(row: TaskItem): boolean {
  if (!RESUMABLE_KINDS.includes(row.kind)) return false;
  return row.status === 3 || row.status === 4;
}
/** 重新下载：下载任务（已完成/失败/取消）可整文件重下 */
function canRedownload(row: TaskItem): boolean {
  return row.kind === 'download' && (row.status === 2 || row.status === 3 || row.status === 4);
}
/** 取消：进行中/等待中的任务均可取消（任务/刮削/演员已分别接入对应的 cancel 通道） */
function canCancel(row: TaskItem): boolean {
  return row.status === 0 || row.status === 1;
}

async function onCancel(row: TaskItem): Promise<void> {
  const ok = await taskStore.cancel(row.id, row.kind);
  ElMessage[ok ? 'success' : 'error'](ok ? '已发送取消请求' : (taskStore.lastError || '取消失败'));
}
async function onResume(row: TaskItem): Promise<void> {
  const ok = await taskStore.resume(row);
  ElMessage[ok ? 'success' : 'error'](ok ? '已继续任务' : (taskStore.lastError || '继续失败'));
}
async function onRedownload(row: TaskItem): Promise<void> {
  // 下载任务的「重新下载」走 task:restart（DownloadManager 会先删残留再整文件重拉）
  const ok = await taskStore.retry(row);
  ElMessage[ok ? 'success' : 'error'](ok ? '已重新下载' : (taskStore.lastError || '重新下载失败'));
}
async function onCancelAll(): Promise<void> {
  const ok = await taskStore.cancelAll();
  ElMessage[ok ? 'success' : 'warning'](ok ? '已请求取消全部任务' : '全部取消失败');
}
async function onClearFinished(): Promise<void> {
  const n = await taskStore.clearFinished();
  ElMessage.success(`已清理 ${n} 条已完成/失败/取消的记录`);
}

/* ---------- 日志 ---------- */
const logVisible = ref(false);
const logText = ref('');
async function onShowLog(row: TaskItem): Promise<void> {
  logVisible.value = true;
  logText.value = '加载中...';
  const lines = await taskStore.logsOf(row.id);
  logText.value = lines.length ? lines.join('\n') : '（该任务没有日志）';
}

/** 视口高度跟随容器变化（窗口缩放 / 面板布局变化），否则可见行数算错会出现空白 */
let ro: ResizeObserver | null = null;

onMounted(() => {
  stop = taskStore.start();
  const el = viewportRef.value;
  if (!el) return;
  viewH.value = el.clientHeight || 400;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => { viewH.value = el.clientHeight || 400; });
    ro.observe(el);
  }
});
onBeforeUnmount(() => {
  if (ro) { ro.disconnect(); ro = null; }
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  if (stop) { stop(); stop = null; }
});
</script>

<style scoped>
.w-full { width: 100%; }
.h-full { height: 100%; }
.flex-col { flex-direction: column; }
.flex { display: flex; }
.flex-1 { flex: 1; }
.min-w-0 { min-width: 0; }
.min-h-0 { min-height: 0; }
.overflow-auto { overflow: auto; }
.p-10 { padding: 10px; }
/* ① 标题栏：标题 + 总览 + 全局操作，两栏对齐 */
.tp-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-2); flex-shrink: 0;
  padding: var(--sp-2) var(--sp-3);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.tp-title { display: flex; align-items: baseline; gap: var(--sp-3); min-width: 0; flex-wrap: wrap; }
.tp-title-text {
  font-size: var(--fs-md); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--window-fg); white-space: nowrap;
}
.tp-overview { display: inline-flex; align-items: center; gap: var(--sp-2); font-style: normal; }
.ov {
  padding: 2px var(--sp-2); border-radius: var(--r-full);
  font-size: var(--fs-xs); line-height: 18px;
  color: var(--window-muted-fg); background: rgba(127, 127, 127, 0.14); white-space: nowrap;
}
.ov-run  { color: var(--el-color-primary); background: var(--el-color-primary-light-9, #ecf5ff); }
.ov-wait { color: var(--fg-info);    background: var(--el-color-info-light-9, #f4f4f5); }
.ov-fail { color: var(--fg-danger);  background: var(--el-color-danger-light-9, #fef0f0); }
.tp-actions { flex-shrink: 0; display: flex; align-items: center; gap: var(--sp-1); }

/* ② 分类筛选胶囊条：横向滚动，每个带计数 / 状态徽标 */
.tp-filters {
  display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0;
  padding: var(--sp-2) var(--sp-3); overflow-x: auto; overflow-y: hidden;
  border-bottom: 1px solid var(--divider-color); background: var(--window-bg);
  scrollbar-width: none;
}
.tp-filters::-webkit-scrollbar { display: none; }
.tp-chip {
  position: relative; display: inline-flex; align-items: center; gap: var(--sp-2);
  flex-shrink: 0; padding: var(--sp-1) var(--sp-2);
  border-radius: var(--r-full); cursor: pointer;
  font-size: var(--fs-sm); line-height: 1; white-space: nowrap; user-select: none;
  color: var(--window-fg); background: var(--el-fill-color-light, rgba(127, 127, 127, 0.1));
  border: 1px solid transparent;
  transition: background var(--dur-fast) var(--ease-standard),
              color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
.tp-chip:hover {
  background: var(--el-fill-color, rgba(127, 127, 127, 0.18));
  transform: translateY(-1px);
}
/* 亮色下 --el-fill-color-light→--el-fill-color 这一步只有 1.045:1，
   一排筛选胶囊里看不出鼠标停在哪颗；换成全站统一的悬停托盘（1.23:1）。 */
html:not(.dark) .tp-chip:hover { background: var(--sidebar-hover-bg); }
.tp-chip:active { transform: translateY(0); }
.tp-chip.active {
  color: var(--el-color-primary); background: var(--el-color-primary-light-9, #ecf5ff);
  border-color: var(--el-color-primary-light-5, #a0cfff); font-weight: var(--fw-semibold);
}
.tp-chip-label { font-weight: inherit; }
.tp-chip-count { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.tp-chip.active .tp-chip-count { color: var(--el-color-primary); }
.tp-dot { width: 6px; height: 6px; border-radius: var(--r-full); display: inline-block; }
.tp-dot-run { background: var(--el-color-primary); }
.tp-chip-badge {
  position: absolute; top: -6px; right: -6px; min-width: 16px; height: 16px;
  padding: 0 var(--sp-1); border-radius: var(--r-full);
  font-size: var(--fs-2xs); line-height: 16px;
  text-align: center; color: #fff; font-weight: var(--fw-bold);
}
.tp-chip-badge-err { background: var(--el-color-danger); }

/* ③ 批量操作条：选中时浮现，与全局操作分离 */
.tp-bulk {
  display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0;
  padding: var(--sp-2) var(--sp-3); border-bottom: 1px solid var(--divider-color);
  background: var(--el-color-primary-light-9, #ecf5ff);
}
.bulk-enter-active, .bulk-leave-active {
  transition: opacity var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-standard);
}
.bulk-enter-from, .bulk-leave-to { opacity: 0; transform: translateY(-6px); }
.tp-bulk-info { font-size: var(--fs-sm); color: var(--window-fg); white-space: nowrap; }
.tp-bulk-info b { color: var(--el-color-primary); }
.tp-bulk-spacer { flex: 1; }

.tp-badge { margin-left: 2px; }
.tp-badge :deep(.el-badge__content) { height: 16px; line-height: 16px; padding: 0 5px; border: none; }
.vid-chip {
  display: inline-block; margin-left: var(--sp-2); padding: 1px var(--sp-2);
  border-radius: var(--r-xs); font-size: var(--fs-xs); font-weight: var(--fw-bold);
  color: var(--chip-primary-fg); background: var(--chip-primary-bg);
}
.tp-body { overflow: hidden; }

/* 首次加载骨架：与全应用一致的 shimmer 语言 */
.vt-skeleton { padding: var(--sp-3) var(--sp-4); }
.sk-row { height: 14px; margin-bottom: var(--sp-3); }

/* ---------- 虚拟滚动列表 ----------
   表头与数据行共用同一套 grid 列宽，保证列对齐。 */
.vt-row {
  display: grid;
  grid-template-columns:
    40px 84px 70px minmax(160px, 1.1fr) 150px minmax(140px, 1fr) 76px 220px;
  align-items: center;
  height: 40px;
  min-width: 900px;
  box-sizing: border-box;
  padding: 0 10px;
  font-size: var(--fs-sm);
  color: var(--window-fg);
  border-bottom: 1px solid var(--divider-color, rgba(127, 127, 127, 0.14));
}
.vt-head {
  position: sticky;
  top: 0;
  z-index: 2;
  font-weight: var(--fw-semibold);
  color: var(--window-muted-fg);
  background: var(--tabbar-bg, rgba(127, 127, 127, 0.06));
  transition: box-shadow var(--dur-fast) var(--ease-standard);
}
/* 滚动起来后表头落一层极淡阴影，明确「它压在内容之上」 */
.vt-head.is-stuck { box-shadow: 0 4px 10px rgba(16, 24, 40, .07); }
html.dark .vt-head.is-stuck { box-shadow: 0 4px 10px rgba(0, 0, 0, .35); }
.vt-viewport { overflow: auto; position: relative; }
/* 撑出全部行高的占位层，让滚动条长度与任务总数一致 */
.vt-total { position: relative; width: 100%; }
/* 真正装行的窗口，用 translateY 平移到当前可见区间 */
.vt-window { position: absolute; top: 0; left: 0; right: 0; will-change: transform; }
.vt-row.is-odd { background: rgba(127, 127, 127, 0.05); }
.vt-row:not(.vt-head):hover { background: var(--el-fill-color-light, rgba(127, 127, 127, 0.1)); }

.vt-cell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 8px; }
.vt-center { text-align: center; }
.vt-num { text-align: center; color: var(--window-muted-fg); }
.vt-kind { color: var(--window-muted-fg); }
.vt-msg { color: var(--window-muted-fg); }
.vt-ops {
  display: flex; align-items: center; justify-content: flex-end;
  gap: 2px; padding-right: 0; overflow: visible;
}
.vt-chk { display: flex; align-items: center; justify-content: center; padding-right: 0; }
.vt-chk input { cursor: pointer; margin: 0; }

/* 状态标签：原生 span + CSS，替代每行的 el-tag 组件 */
.tp-tag {
  display: inline-block; padding: 1px 8px;
  border-radius: 10px; font-size: var(--fs-xs); line-height: 16px;
}
.tp-tag.is-info    { color: var(--fg-info);    background: var(--el-color-info-light-9,    #f4f4f5); }
.tp-tag.is-primary { color: var(--el-color-primary); background: var(--el-color-primary-light-9, #ecf5ff); }
.tp-tag.is-success { color: var(--fg-success); background: var(--el-color-success-light-9, #f0f9eb); }
.tp-tag.is-danger  { color: var(--fg-danger);  background: var(--el-color-danger-light-9,  #fef0f0); }
.tp-tag.is-warning { color: var(--fg-warning); background: var(--el-color-warning-light-9, #fdf6ec); }

/* 行内操作按钮：原生 button + CSS，替代每行的 5 个 el-button 组件 */
.lnk {
  border: none; background: none; margin: 0; padding: 2px var(--sp-1);
  font-size: var(--fs-sm); cursor: pointer; border-radius: var(--r-xs);
  color: var(--fg-info);
  font-family: inherit;
  transition: background var(--dur-fast) var(--ease-standard),
              color var(--dur-fast) var(--ease-standard);
}
.lnk:hover { background: rgba(127, 127, 127, 0.14); }
.lnk.is-pri  { color: var(--el-color-primary); }
.lnk.is-warn { color: var(--fg-warning); }
.lnk.is-ok   { color: var(--fg-success); }
.lnk.is-dan  { color: var(--fg-danger); }

/* 轻量进度条：替代 el-progress，减少每行挂载的组件数 */
.mini-prog {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
}
.mini-prog-track {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  height: 6px;
  border-radius: 3px;
  background: var(--el-fill-color-lighter, #ebeef5);
  overflow: hidden;
}
.mini-prog-bar {
  height: 100%;
  width: 0;
  border-radius: 3px;
  background: var(--el-color-primary);
  transition: width var(--dur-base) var(--ease-standard);
}
.mini-prog.is-success .mini-prog-bar { background: var(--el-color-success); }
.mini-prog.is-exception .mini-prog-bar { background: var(--el-color-danger); }
.mini-prog.is-warning .mini-prog-bar { background: var(--el-color-warning); }
.mini-prog-num {
  flex-shrink: 0;
  width: 36px;
  text-align: right;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}

.log-pre {
  max-height: 50vh; overflow: auto; margin: 0;
  font-family: ui-monospace, Consolas, monospace;
  font-size: var(--fs-sm); line-height: var(--lh-relaxed);
  background: #0b0d10; color: #d4d4d4;
  border-radius: var(--r-md); padding: var(--sp-3) var(--sp-4);
  white-space: pre-wrap; word-break: break-all;
}
</style>
