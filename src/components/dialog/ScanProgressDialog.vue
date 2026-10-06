<!--
  扫描进度对话框 ScanProgressDialog.vue
  纯展示层：由 MainView 持有扫描生命周期，通过 pushProgress()/finish() 驱动。
  这样 MainView 能在扫描结束时同步刷新列表、提示自动同步入队数量，
  而不会出现「对话框订阅了事件、列表却没刷新」的割裂。
-->
<template>
  <el-dialog
    v-model="visible"
    :title="''"
    width="720px"
    :show-close="false"
    :close-on-click-modal="false"
    :before-close="onBeforeClose"
    @close="$emit('close')"
    append-to-body
    class="scan-progress-dlg">
    <template #header>
      <div class="sp-head">
        <div class="sp-head-icon" :class="headState">
          <el-icon v-if="headState === 'running'"><Loading /></el-icon>
          <el-icon v-else-if="headState === 'success'"><CircleCheckFilled /></el-icon>
          <el-icon v-else-if="headState === 'failed'"><CircleCloseFilled /></el-icon>
          <el-icon v-else-if="headState === 'canceled'"><WarningFilled /></el-icon>
        </div>
        <div class="sp-head-text">
          <div class="sp-title">扫描进度</div>
          <div class="sp-sub">
            <template v-if="headState === 'running'">{{ phaseName }} · 已用 {{ elapsedText }}</template>
            <template v-else-if="headState === 'success'">已完成 · 用时 {{ durationText }}</template>
            <template v-else-if="headState === 'failed'">扫描失败</template>
            <template v-else-if="headState === 'canceled'">已取消</template>
          </div>
        </div>
        <div class="sp-head-right">
          <el-tag v-if="syncedQueued > 0" type="primary" effect="light" round class="sp-sync-chip">
            <el-icon><MagicStick /></el-icon>
            <span>已入同步队列 {{ syncedQueued }}</span>
          </el-tag>
        </div>
        <button class="sp-close" type="button" aria-label="关闭" @click="onHeaderClose">
          <el-icon><Close /></el-icon>
        </button>
      </div>
    </template>

    <div class="scan-dialog">
      <!-- 阶段流水线：一眼看清当前所处环节 -->
      <div class="sp-steps">
        <div
          v-for="(s, i) in STEPS"
          :key="s.key"
          class="sp-step"
          :class="stepClass(i)">
          <div class="sp-step-dot">
            <el-icon v-if="stepState(i) === 'done'"><Check /></el-icon>
            <el-icon v-else-if="stepState(i) === 'active'"><Loading /></el-icon>
            <el-icon v-else-if="stepState(i) === 'error'"><CloseBold /></el-icon>
            <span v-else>{{ i + 1 }}</span>
          </div>
          <div class="sp-step-label">{{ s.label }}</div>
          <div v-if="i < STEPS.length - 1" class="sp-step-bar" :class="{ filled: i < currentStep }"></div>
        </div>
      </div>

      <!-- 进度条 + 当前处理文件 -->
      <div class="sp-progress">
        <el-progress
          :percentage="progress"
          :status="failed ? 'exception' : (done ? 'success' : (canceled ? 'warning' : undefined))"
          :stroke-width="12"
          :text-inside="true" />
      </div>
      <div v-if="headState === 'running' && currentFile" class="sp-current">
        <el-icon><Document /></el-icon>
        <span class="sp-current-label">正在处理</span>
        <span class="sp-current-file text-ellipsis" :title="currentFile">{{ currentFile }}</span>
      </div>

      <!-- 统计网格 -->
      <div class="sp-stats">
        <div class="sp-stat">
          <div class="sp-stat-n">{{ scanned }}</div>
          <div class="sp-stat-l">扫描文件</div>
        </div>
        <div class="sp-stat success">
          <div class="sp-stat-n">{{ imported }}</div>
          <div class="sp-stat-l">新增</div>
        </div>
        <div class="sp-stat info">
          <div class="sp-stat-n">{{ updated }}</div>
          <div class="sp-stat-l">更新</div>
        </div>
        <div class="sp-stat warning">
          <div class="sp-stat-n">{{ skipped }}</div>
          <div class="sp-stat-l">跳过（重复）</div>
        </div>
        <div class="sp-stat danger">
          <div class="sp-stat-n">{{ failedCount }}</div>
          <div class="sp-stat-l">失败</div>
        </div>
      </div>

      <!-- 运行日志（主题感知，自动滚动可关） -->
      <div class="sp-log-wrap">
        <div class="sp-log-head">
          <span class="sp-log-title">运行日志</span>
          <el-switch
            v-model="autoScroll"
            size="small"
            inline-prompt
            active-text="自动滚动"
            inactive-text="手动" />
        </div>
        <div class="log-box" ref="logBoxRef">
          <div v-for="(line, i) in logs" :key="i" class="log-line" :class="line.type">
            <span class="t">[{{ line.time }}]</span>
            <span class="m">{{ line.msg }}</span>
          </div>
          <div v-if="!logs.length" class="log-empty">等待开始...</div>
        </div>
      </div>

      <!-- 重复记录：同 VID / 同 Hash 的多个本地文件，扫描完成后可在此选择保留哪个 -->
      <div v-if="finished && duplicateGroups.length" class="dup-section">
        <div class="dup-head">
          <el-icon :size="15"><WarnTriangleFilled /></el-icon>
          <span class="dup-head-text">重复记录（{{ duplicateGroups.length }} 组）—— 选择每组保留的本地文件</span>
          <el-button
            size="small"
            type="primary"
            :loading="resolvingAll"
            :disabled="resolving"
            class="dup-apply-all"
            @click="applyAll">
            应用全部（保留默认）
          </el-button>
        </div>
        <div v-if="dupLoading" class="dup-loading">正在分析重复项…</div>
        <div v-for="g in duplicateGroups" :key="g.key" class="dup-group">
          <div class="dup-g-title">
            <b>{{ g.vid || g.hash }}</b>
            <span class="muted"> · {{ g.candidates.length }} 个文件 · 默认保留「文件存在且体积最大」者</span>
          </div>
          <el-radio-group v-model="selected[g.key]" class="dup-radios">
            <label
              v-for="c in g.candidates"
              :key="c.dataId"
              class="dup-cand"
              :class="{ missing: !c.fileExists }">
              <el-radio :value="c.dataId">
                <span class="cand-path" :title="c.path">{{ c.path }}</span>
                <span class="cand-meta">{{ (c.size / 1048576).toFixed(1) }} MB · {{ c.fileExists ? '文件存在' : '文件已丢失' }}</span>
              </el-radio>
            </label>
          </el-radio-group>
          <el-button size="small" type="primary" plain :loading="resolving" :disabled="resolvingAll" @click="applyDup(g)">应用</el-button>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="sp-footer">
        <div class="sp-footer-left">
          <el-button :icon="List" @click="$emit('open-task')">任务面板</el-button>
          <el-button
            v-if="headState === 'running'"
            :icon="CloseBold"
            type="warning"
            plain
            @click="onCancel">
            取消扫描
          </el-button>
        </div>
        <div class="sp-footer-right">
          <el-button v-if="headState === 'running'" @click="onBackground">后台运行</el-button>
          <el-button v-else type="primary" @click="visible = false">完成</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Check, CircleCheckFilled, CircleCloseFilled, Close, CloseBold,
  Document, List, Loading, MagicStick, WarnTriangleFilled, WarningFilled,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

const emit = defineEmits<{ cancel: []; 'open-task': []; close: [] }>();
const { api, hasApi } = useApi();

interface ProgressPayload {
  progress?: number;
  msg?: string;
  phase?: string;
  currentFile?: string;
  totalFound?: number;
  newAdded?: number;
  updated?: number;
  skipped?: number;
  syncedQueued?: number;
}

/* ---------- 阶段流水线：把后端 phase 映射为可视步骤 ---------- */
const STEPS = [
  { key: 'scan', label: '遍历目录', phases: ['scan'] },
  { key: 'parse', label: '解析文件', phases: ['parse'] },
  { key: 'import', label: '去重入库', phases: ['import'] },
  { key: 'nfo', label: '导入 NFO', phases: ['nfo'] },
  { key: 'notimport', label: '未导入', phases: ['notimport'] },
  { key: 'sync', label: '自动同步', phases: ['sync', 'failfno'] },
  { key: 'done', label: '完成', phases: ['done'] },
] as const;

const PHASE_TO_STEP: Record<string, number> = (() => {
  const map: Record<string, number> = {};
  STEPS.forEach((s, i) => s.phases.forEach(p => (map[p] = i)));
  return map;
})();

const visible = ref(false);
const finished = ref(false);
const canceled = ref(false);
const failed = ref(false);
const progress = ref(0);
const phase = ref('scan');
const scanned = ref(0);
const imported = ref(0);
const updated = ref(0);
const skipped = ref(0);
const failedCount = ref(0);
const syncedQueued = ref(0);
const currentFile = ref('');
const logs = ref<{ time: string; type: 'info' | 'ok' | 'warn' | 'err'; msg: string }[]>([]);
const logBoxRef = ref<HTMLElement | null>(null);
const autoScroll = ref(true);

/* 计时：运行中每秒刷新已用时间，结束后冻结总耗时 */
const now = ref(Date.now());
const startTs = ref(0);
const endTs = ref(0);
let timer: ReturnType<typeof setInterval> | null = null;

/* ---------- 重复记录 ---------- */
interface DupCandidate { dataId: number; path: string; size: number; hash: string; fileExists: boolean }
interface DupGroup { key: string; vid?: string; hash?: string; size: number; candidates: DupCandidate[]; keepDataId: number }
const dbId = ref(0);
const duplicateGroups = ref<DupGroup[]>([]);
const selected = reactive<Record<string, number>>({});
const dupLoading = ref(false);
const resolving = ref(false);
const resolvingAll = ref(false);

const PHASE_MAP: Record<string, string> = {
  scan: '遍历目录', find: '扫描未同步影片', parse: '解析文件（VID / Hash）',
  import: '去重入库', nfo: '导入 NFO', notimport: '记录未导入原因',
  sync: '自动同步未同步影片', failfno: '生成报告', done: '完成',
};

const done = computed(() => progress.value >= 100 && !failed.value && !canceled.value);
const headState = computed<'running' | 'success' | 'failed' | 'canceled'>(() => {
  if (failed.value) return 'failed';
  if (canceled.value) return 'canceled';
  if (done.value) return 'success';
  return 'running';
});
const phaseName = computed(() => PHASE_MAP[phase.value] || phase.value);

const currentStep = computed(() => {
  const idx = PHASE_TO_STEP[phase.value];
  return typeof idx === 'number' ? idx : 0;
});

function stepState(i: number): 'done' | 'active' | 'pending' | 'error' | 'canceled' {
  if (headState.value === 'failed') {
    if (i < currentStep.value) return 'done';
    if (i === currentStep.value) return 'error';
    return 'pending';
  }
  if (headState.value === 'canceled') {
    if (i < currentStep.value) return 'done';
    if (i === currentStep.value) return 'canceled';
    return 'pending';
  }
  if (i < currentStep.value) return 'done';
  if (i === currentStep.value) return 'active';
  return 'pending';
}
function stepClass(i: number): string {
  return `is-${stepState(i)}`;
}

const elapsedMs = computed(() => ((endTs.value || now.value) - startTs.value));
const elapsedText = computed(() => fmtDuration(elapsedMs.value));
const durationText = computed(() => fmtDuration((endTs.value || now.value) - startTs.value));

function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return `${m} 分 ${rs} 秒`;
  const h = Math.floor(m / 60);
  return `${h} 时 ${m % 60} 分`;
}

function startTimer(): void {
  stopTimer();
  timer = setInterval(() => { now.value = Date.now(); }, 1000);
}
function stopTimer(): void {
  if (timer) { clearInterval(timer); timer = null; }
}

function log(type: 'info' | 'ok' | 'warn' | 'err', msg: string): void {
  if (!msg) return;
  const d = new Date();
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  logs.value.push({ time, type, msg });
  if (logs.value.length > 500) logs.value.splice(0, logs.value.length - 500);
  if (autoScroll.value) {
    nextTick(() => {
      if (logBoxRef.value) logBoxRef.value.scrollTop = logBoxRef.value.scrollHeight;
    });
  }
}

function open(): void {
  visible.value = true;
  finished.value = false;
  canceled.value = false;
  failed.value = false;
  progress.value = 0;
  phase.value = 'scan';
  currentFile.value = '';
  scanned.value = imported.value = updated.value = skipped.value = failedCount.value = syncedQueued.value = 0;
  dbId.value = 0;
  duplicateGroups.value = [];
  for (const k of Object.keys(selected)) delete selected[k];
  logs.value = [];
  startTs.value = Date.now();
  endTs.value = 0;
  now.value = startTs.value;
  startTimer();
  log('info', '正在启动扫描任务…');
}

/** 由 MainView 转发 scan:progress 事件 */
function pushProgress(p: ProgressPayload): void {
  if (!p) return;
  progress.value = Math.max(0, Math.min(100, Number(p.progress) || 0));
  if (p.phase) phase.value = p.phase;
  if (typeof p.totalFound === 'number') scanned.value = p.totalFound;
  if (p.currentFile) currentFile.value = String(p.currentFile);
  if (typeof p.newAdded === 'number') imported.value = p.newAdded;
  if (typeof p.updated === 'number') updated.value = p.updated;
  if (typeof p.skipped === 'number') skipped.value = p.skipped;
  if (typeof p.syncedQueued === 'number') syncedQueued.value = p.syncedQueued;
  if (p.msg) {
    const m = String(p.msg);
    const type: 'info' | 'ok' | 'warn' | 'err' =
      /失败|错误|异常/.test(m) ? 'err'
        : /取消/.test(m) ? 'warn'
          : /完成|同步|新增|入库/.test(m) ? 'ok' : 'info';
    log(type, m);
  }
}

/** 由 MainView 在 scan:complete 时调用 */
function finish(result: { ok: boolean; result?: any; error?: string }): void {
  finished.value = true;
  stopTimer();
  endTs.value = Date.now();
  if (!result?.ok) {
    failed.value = true;
    log('err', `扫描失败：${result?.error || '未知错误'}`);
    return;
  }
  const r = result.result || {};
  dbId.value = Number(r.dbId) || 0;
  imported.value = r.newAdded ?? imported.value;
  updated.value = r.updated ?? updated.value;
  skipped.value = r.skipped ?? skipped.value;
  failedCount.value = r.failed ?? failedCount.value;
  syncedQueued.value = r.syncedQueued ?? syncedQueued.value;
  progress.value = 100;
  phase.value = 'done';
  log('ok', `扫描完成：新增 ${imported.value}，更新 ${updated.value}，跳过 ${skipped.value}` +
    (syncedQueued.value > 0 ? `，已加入同步队列 ${syncedQueued.value} 条` : ''));
  void loadDuplicates();
}

/** 拉取重复记录（同 VID / 同 Hash 的多个不同本地文件） */
async function loadDuplicates(): Promise<void> {
  if (!dbId.value || !hasApi || !api?.scan?.duplicates) return;
  dupLoading.value = true;
  try {
    const r: any = await api.scan.duplicates({ dbId: dbId.value });
    const groups: DupGroup[] = (r?.ok && Array.isArray(r.data)) ? r.data : [];
    duplicateGroups.value = groups;
    for (const g of groups) selected[g.key] = g.keepDataId;
    if (groups.length) {
      log('ok', `发现 ${groups.length} 组重复记录，可在下方选择保留的本地文件`);
    }
  } catch {
    /* 查重失败不影响已完成提示 */
  } finally {
    dupLoading.value = false;
  }
}

/** 应用某组的选择：保留选中的本地文件，其余候选清空路径（自动隐藏） */
async function applyDup(g: DupGroup): Promise<void> {
  const keep = selected[g.key];
  if (!keep) { ElMessage.warning('请先选择要保留的文件'); return; }
  const others = g.candidates.filter(c => c.dataId !== keep).map(c => c.dataId);
  resolving.value = true;
  try {
    const r: any = await api.scan.resolveDuplicate({ dbId: dbId.value, keepDataId: keep, otherDataIds: others });
    if (r?.ok) {
      ElMessage.success('已应用：仅保留所选的本地文件');
      duplicateGroups.value = duplicateGroups.value.filter(x => x.key !== g.key);
      delete selected[g.key];
    } else {
      ElMessage.error('应用失败：' + (r?.error || '未知错误'));
    }
  } catch (e: any) {
    ElMessage.error('应用异常：' + (e?.message || e));
  } finally {
    resolving.value = false;
  }
}

/** 批量应用全部组（使用各组当前选中，默认即各组 keepDataId），单次事务提交 */
async function applyAll(): Promise<void> {
  if (!duplicateGroups.value.length) return;
  const items = duplicateGroups.value.map(g => {
    const keep = selected[g.key] ?? g.keepDataId;
    return {
      keepDataId: keep,
      otherDataIds: g.candidates.filter(c => c.dataId !== keep).map(c => c.dataId),
    };
  });
  resolvingAll.value = true;
  try {
    const r: any = await api.scan.resolveDuplicates({ dbId: dbId.value, items });
    if (r?.ok) {
      ElMessage.success(`已应用 ${items.length} 组重复记录，仅保留所选本地文件`);
      duplicateGroups.value = [];
    } else {
      ElMessage.error('批量应用失败：' + (r?.error || '未知错误'));
    }
  } catch (e: any) {
    ElMessage.error('批量应用异常：' + (e?.message || e));
  } finally {
    resolvingAll.value = false;
  }
}

async function onCancel(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定取消当前扫描吗？已入库的数据会保留。', '取消扫描', { type: 'warning' });
  } catch { return; }
  if (hasApi && api?.scan?.cancel) {
    try { await api.scan.cancel(); } catch { /* ignore */ }
  }
  canceled.value = true;
  finished.value = true;
  stopTimer();
  endTs.value = Date.now();
  log('warn', '用户取消扫描');
  emit('cancel');
}

function onBackground(): void {
  ElMessage.info('扫描转入后台运行，可在任务面板查看进度');
  visible.value = false;
}

function onHeaderClose(): void {
  onBeforeClose(() => { visible.value = false; });
}

function onBeforeClose(doneFn: () => void): void {
  if (!finished.value) ElMessage.info('扫描仍在进行，已转入后台运行');
  doneFn();
}

onBeforeUnmount(() => stopTimer());

defineExpose({ open, pushProgress, finish });
</script>

<style scoped>
.scan-progress-dlg :deep(.el-dialog__header) { padding: 0; margin: 0; }
.scan-progress-dlg :deep(.el-dialog__body) { padding: 0 20px 8px; }
.scan-progress-dlg :deep(.el-dialog__footer) { padding: 10px 20px 16px; }

/* ---------- 头部 ---------- */
.sp-head {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-4) var(--sp-5); border-bottom: 1px solid var(--divider-color);
  background: var(--window-bg);
}
.sp-head-icon {
  width: 40px; height: 40px; border-radius: 50%; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center; font-size: var(--fs-xl);
}
.sp-head-icon.running { color: var(--el-color-primary); background: var(--chip-primary-bg); animation: sp-spin 1.1s linear infinite; }
.sp-head-icon.success { color: #fff; background: var(--el-color-success); }
.sp-head-icon.failed { color: #fff; background: var(--el-color-danger); }
.sp-head-icon.canceled { color: #fff; background: var(--el-color-warning); }
.sp-head-text { flex: 1; min-width: 0; }
.sp-title { font-size: var(--fs-lg); font-weight: var(--fw-bold); color: var(--window-fg); }
.sp-sub { font-size: var(--fs-sm); color: var(--window-muted-fg); margin-top: 2px; }
.sp-head-right { flex-shrink: 0; }
.sp-sync-chip { display: inline-flex; align-items: center; gap: var(--sp-1); font-weight: var(--fw-semibold); }
.sp-close {
  flex-shrink: 0; border: none; background: transparent; cursor: pointer;
  width: 30px; height: 30px; border-radius: 6px; color: var(--window-muted-fg);
  display: flex; align-items: center; justify-content: center; font-size: var(--fs-lg);
}
.sp-close:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }

@keyframes sp-spin { to { transform: rotate(360deg); } }

.scan-dialog { display: flex; flex-direction: column; gap: var(--sp-4); padding-top: 16px; }

/* ---------- 阶段流水线 ---------- */
.sp-steps { display: flex; align-items: flex-start; }
.sp-step { position: relative; flex: 1; display: flex; flex-direction: column; align-items: center; gap: var(--sp-2); }
.sp-step-dot {
  width: 28px; height: 28px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  font-size: var(--fs-base); font-weight: var(--fw-bold);
  background: var(--sidebar-bg); color: var(--window-muted-fg);
  border: 2px solid var(--divider-color); transition: all .25s;
  z-index: 1;
}
.sp-step-label { font-size: var(--fs-xs); color: var(--window-muted-fg); white-space: nowrap; }
.sp-step-bar {
  position: absolute; top: 14px; left: 50%; width: 100%; height: 2px;
  background: var(--divider-color); z-index: 0;
}
.sp-step-bar.filled { background: var(--el-color-success); }

.sp-step.is-done .sp-step-dot { background: var(--el-color-success); color: #fff; border-color: var(--el-color-success); }
.sp-step.is-done .sp-step-label { color: var(--window-sub-fg); }
.sp-step.is-active .sp-step-dot {
  background: var(--el-color-primary); color: #fff; border-color: var(--el-color-primary);
  box-shadow: 0 0 0 4px var(--chip-primary-bg);
}
.sp-step.is-active .sp-step-label { color: var(--el-color-primary); font-weight: var(--fw-semibold); }
.sp-step.is-error .sp-step-dot { background: var(--el-color-danger); color: #fff; border-color: var(--el-color-danger); }
.sp-step.is-error .sp-step-label { color: var(--el-color-danger); }
.sp-step.is-canceled .sp-step-dot { background: var(--el-color-warning); color: #fff; border-color: var(--el-color-warning); }
.sp-step.is-canceled .sp-step-label { color: var(--el-color-warning); }

/* ---------- 进度条 + 当前文件 ---------- */
.sp-progress { padding: 0 2px; }
.sp-current {
  display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm);
  color: var(--window-sub-fg); padding: 0 2px;
}
.sp-current-label { color: var(--window-muted-fg); flex-shrink: 0; }
.sp-current-file { color: var(--window-fg); font-family: ui-monospace, Consolas, monospace; }

/* ---------- 统计网格 ---------- */
.sp-stats { display: grid; grid-template-columns: repeat(5, 1fr); gap: var(--sp-3); }
.sp-stat {
  background: var(--sidebar-bg); border: 1px solid var(--divider-color);
  border-radius: 10px; padding: var(--sp-3) var(--sp-2); display: flex; flex-direction: column; gap: var(--sp-1);
  align-items: center;
}
.sp-stat-n { font-size: var(--fs-xl); font-weight: var(--fw-bold); color: var(--window-fg); line-height: 1; }
.sp-stat-l { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.sp-stat.success .sp-stat-n { color: var(--el-color-success); }
.sp-stat.info .sp-stat-n { color: var(--el-color-info); }
.sp-stat.warning .sp-stat-n { color: var(--el-color-warning); }
.sp-stat.danger .sp-stat-n { color: var(--el-color-danger); }

/* ---------- 日志 ---------- */
.sp-log-wrap { display: flex; flex-direction: column; gap: var(--sp-2); }
.sp-log-head { display: flex; align-items: center; justify-content: space-between; }
.sp-log-title { font-size: var(--fs-base); font-weight: var(--fw-semibold); color: var(--window-fg); }
.log-box {
  height: 200px; overflow: auto;
  background: var(--sidebar-bg); border: 1px solid var(--divider-color);
  border-radius: 10px; padding: var(--sp-3) var(--sp-4);
  font-family: ui-monospace, Consolas, monospace; font-size: var(--fs-sm); color: var(--window-fg);
}
.log-line { padding: 2px 0; word-break: break-all; }
.log-line .t { color: var(--window-muted-fg); opacity: .7; margin-right: 8px; }
.log-line.ok .m { color: var(--chip-success-fg); }
.log-line.warn .m { color: var(--chip-warning-fg); }
.log-line.err .m { color: var(--chip-danger-fg); }
.log-empty { color: var(--window-muted-fg); padding: 10px 0; }

/* ---------- 重复记录 ---------- */
.dup-section {
  border: 1px solid var(--chip-warning-border, #F1CC94);
  border-radius: 10px; padding: var(--sp-3) var(--sp-3);
  background: var(--chip-warning-bg, #FBF3E3);
}
.dup-head {
  display: flex; align-items: center; gap: var(--sp-2);
  font-size: var(--fs-base); font-weight: var(--fw-semibold); color: var(--chip-warning-fg, #AD7A2D);
  margin-bottom: 8px;
}
.dup-head-text { flex: 1; min-width: 0; }
.dup-apply-all { flex-shrink: 0; }
.dup-loading { font-size: var(--fs-sm); color: var(--window-muted-fg); padding: 6px 0; }
.dup-group { padding: 8px 0; border-top: 1px dashed var(--divider-color); }
.dup-group:first-of-type { border-top: none; }
.dup-g-title { font-size: var(--fs-sm); margin-bottom: 6px; }
.dup-g-title b { color: var(--window-fg); font-family: Consolas, Menlo, monospace; }
.dup-g-title .muted { color: var(--window-muted-fg); font-weight: 400; }
.dup-radios { display: flex; flex-direction: column; gap: var(--sp-1); margin-bottom: 8px; }
.dup-cand { display: flex; align-items: center; }
.dup-cand.missing :deep(.cand-path) { color: var(--el-color-danger); }
.cand-path {
  font-family: Consolas, Menlo, monospace; font-size: var(--fs-sm); color: var(--window-fg);
  max-width: 460px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block;
}
.cand-meta { margin-left: 8px; font-size: var(--fs-xs); color: var(--window-muted-fg); }

/* ---------- 底部 ---------- */
.sp-footer { display: flex; align-items: center; justify-content: space-between; }
.sp-footer-left, .sp-footer-right { display: flex; align-items: center; gap: var(--sp-3); }
</style>
