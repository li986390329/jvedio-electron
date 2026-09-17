<!--
  任务面板：实时展示「同步(补全)/扫描/下载/截图」等任务，并支持操作。
  数据源统一走 task.store（事件驱动实时刷新 + 轮询兜底），避免与各页面重复订阅。
  支持：取消（进行中）/ 重试（失败或取消）/ 移除（面板隐藏）/ 全部取消 / 清空已完成 / 查看日志。
-->
<template>
  <div class="task-panel w-full h-full min-w-0 min-h-0 flex-col flex">
    <div class="tp-head">
      <el-tabs v-model="kind" size="small" class="tp-tabs">
        <el-tab-pane name="all"        label="全部任务" />
        <el-tab-pane name="screenshot" label="截图" />
        <el-tab-pane name="scan"       label="扫描" />
        <el-tab-pane name="download"   label="下载" />
        <el-tab-pane name="scrape"     label="补全" />
        <el-tab-pane name="actor"      label="演员" />
        <el-tab-pane name="import"     label="导入" />
        <el-tab-pane name="export"     label="导出" />
      </el-tabs>
      <div class="tp-actions">
        <el-button size="small" text type="success" :icon="RefreshRight" :disabled="!failedSelected.length" @click="onRecoverSelected">
          恢复失败<el-badge v-if="failedSelected.length" :value="failedSelected.length" class="tp-badge" type="success" />
        </el-button>
        <el-button size="small" text type="danger" :icon="Delete" :disabled="!selectedRows.length" @click="onDeleteSelected">
          删除选中<el-badge v-if="selectedRows.length" :value="selectedRows.length" class="tp-badge" type="danger" />
        </el-button>
        <el-button size="small" text :icon="Refresh" :loading="taskStore.loading" @click="taskStore.refresh()">刷新</el-button>
        <el-button size="small" text type="warning" :icon="Close" :disabled="!taskStore.hasActive" @click="onCancelAll">全部取消</el-button>
        <el-button size="small" text type="info" :icon="Delete" :disabled="!taskStore.finishedCount" @click="onClearFinished">清空已完成</el-button>
      </div>
    </div>

    <div class="body flex-1 min-h-0 overflow-auto p-10">
      <el-table ref="tableRef" :data="filtered" stripe height="100%" @selection-change="onSelectionChange">
        <el-table-column type="selection" width="44" />
        <el-table-column label="状态" width="96" align="center">
          <template #default="{row}">
            <el-tag size="small" :type="tagType(row.status)" effect="light" round>{{ stateText(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="类型" width="90">
          <template #default="{row}">{{ kindLabel(row.kind) }}</template>
        </el-table-column>
        <el-table-column label="任务名" min-width="240" show-overflow-tooltip>
          <template #default="{row}">
            <span>{{ row.name }}</span>
            <span v-if="row.vid" class="vid-chip">{{ row.vid }}</span>
          </template>
        </el-table-column>
        <el-table-column label="进度" min-width="180">
          <template #default="{row}">
            <el-progress :percentage="row.progress" :status="progStatus(row.status)" :stroke-width="6" />
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="180" show-overflow-tooltip>
          <template #default="{row}">
            <span class="msg-cell">{{ row.message || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="耗时" width="90" align="center">
          <template #default="{row}">{{ fmtElapsed(row.elapsedMs) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="220" align="right">
          <template #default="{row}">
            <el-button
              v-if="canCancel(row)"
              size="small" text type="warning"
              @click="onCancel(row)">取消</el-button>
            <el-button
              v-if="canResume(row)"
              size="small" text type="primary"
              @click="onResume(row)">继续</el-button>
            <el-button
              v-if="canRedownload(row)"
              size="small" text type="success"
              @click="onRedownload(row)">重新下载</el-button>
            <el-button size="small" text type="info" @click="onShowLog(row)">日志</el-button>
            <el-button size="small" text type="danger" @click="taskStore.remove(row.key)">移除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!filtered.length" :description="taskStore.loaded ? '暂无任务' : '加载中...'" />
    </div>

    <el-dialog v-model="logVisible" title="任务日志" width="620px" append-to-body>
      <pre class="log-pre">{{ logText }}</pre>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { Refresh, Close, Delete, RefreshRight } from '@element-plus/icons-vue';
import { useTaskStore } from '@/stores/task.store';
import type { TaskItem } from '@/stores/task.store';

const props = withDefaults(defineProps<{
  /** 从 Tab payload 带入的初始分类（如点击状态栏「补全」进入时只看补全任务） */
  filterKind?: string;
}>(), { filterKind: '' });

const tableRef = ref<any>(null)
const selectedRows = ref<TaskItem[]>([])
const failedSelected = computed(() => selectedRows.value.filter(r => r.status === 3))

function onSelectionChange(rows: TaskItem[]): void {
  selectedRows.value = rows || []
}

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
  try { tableRef.value?.clearSelection?.() } catch { /* ignore */ }
  selectedRows.value = []
}

const VALID_KINDS = ['all', 'screenshot', 'scan', 'download', 'scrape', 'actor', 'import', 'export'];
const kind = ref(VALID_KINDS.includes(props.filterKind) ? props.filterKind : 'all');

const taskStore = useTaskStore();
let stop: (() => void) | null = null;

/* ---------- 文案/样式映射 ---------- */
const LABELS: Record<string, string> = {
  screenshot: '截图', scan: '扫描', download: '下载',
  import: '导入', scrape: '补全', export: '导出', actor: '演员',
  compress: '压缩',
};
function kindLabel(k: string): string { return LABELS[k] || k; }
const STATE_TEXT = ['等待中', '进行中', '已完成', '失败', '已取消'] as const;
function stateText(s: number): string { return STATE_TEXT[s] ?? '未知'; }
const TAG_TYPES = ['info', 'primary', 'success', 'danger', 'warning'] as const;
function tagType(s: number): 'info' | 'primary' | 'success' | 'danger' | 'warning' {
  return TAG_TYPES[s] ?? 'info';
}
function progStatus(s: number): '' | 'success' | 'warning' | 'exception' {
  if (s === 2) return 'success';
  if (s === 3) return 'exception';
  if (s === 4) return 'warning';
  return '';
}
function fmtElapsed(ms?: number): string {
  if (!ms || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m${s % 60}s`;
}

const filtered = computed(() =>
  kind.value === 'all'
    ? taskStore.visibleTasks
    : taskStore.visibleTasks.filter(t => t.kind === kind.value)
);

/** 支持「继续」的任务类型：仅这 4 类接入了 task:resume（有持久化载荷可重建）
 *  actor 同步 / import / export 未纳入任务持久化，点继续会失败，故不显示该按钮 */
const RESUMABLE_KINDS = ['download', 'screenshot', 'scrape', 'scan', 'compress'];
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

onMounted(() => { stop = taskStore.start(); });
onBeforeUnmount(() => { if (stop) { stop(); stop = null; } });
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
.tp-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; flex-shrink: 0;
  padding: 4px 12px 0; border-bottom: 1px solid var(--divider-color); background: var(--tabbar-bg);
}
.tp-tabs { flex: 1; min-width: 0; }
.tp-tabs :deep(.el-tabs__header) { margin-bottom: 0; }
.tp-actions { flex-shrink: 0; display: flex; align-items: center; gap: 4px; }
.tp-badge { margin-left: 2px; }
.tp-badge :deep(.el-badge__content) { height: 16px; line-height: 16px; padding: 0 5px; border: none; }
.vid-chip {
  display: inline-block; margin-left: 8px; padding: 1px 6px;
  border-radius: 4px; font-size: 11px; font-weight: 700;
  color: var(--chip-primary-fg); background: var(--chip-primary-bg);
}
.msg-cell { font-size: 12px; color: var(--window-muted-fg); }
.log-pre {
  max-height: 50vh; overflow: auto; margin: 0;
  font-family: ui-monospace, Consolas, monospace; font-size: 12px; line-height: 1.6;
  background: #0b0d10; color: #d4d4d4; border-radius: 8px; padding: 10px 14px;
  white-space: pre-wrap; word-break: break-all;
}
</style>
