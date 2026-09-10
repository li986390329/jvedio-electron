<!--
  扫描进度对话框 ScanProgressDialog.vue
  纯展示层：由 MainView 持有扫描生命周期，通过 pushProgress()/finish() 驱动。
  这样 MainView 能在扫描结束时同步刷新列表、提示自动同步入队数量，
  而不会出现「对话框订阅了事件、列表却没刷新」的割裂。
-->
<template>
  <el-dialog
    v-model="visible"
    title="扫描进度"
    width="660px"
    :close-on-click-modal="false"
    :before-close="onBeforeClose"
    @close="$emit('close')"
    append-to-body>
    <div class="scan-dialog">
      <div class="scan-phase">
        当前阶段：<span class="phase-name">{{ phaseName }}</span>
        <el-tag style="margin-left:10px" :type="phaseTagType">{{ phaseText }}</el-tag>
        <span v-if="syncedQueued > 0" class="sync-chip">
          <el-icon :size="12"><MagicStick /></el-icon>已入同步队列 {{ syncedQueued }}
        </span>
      </div>

      <el-progress
        :percentage="progress"
        :status="failed ? 'exception' : (done ? 'success' : (canceled ? 'warning' : undefined))"
        :stroke-width="14"
        :text-inside="true" />

      <div class="scan-stats">
        <div class="stat"><span class="n">{{ scanned }}</span><span class="l">已扫描</span></div>
        <div class="stat"><span class="n success">{{ imported }}</span><span class="l">新增</span></div>
        <div class="stat"><span class="n info">{{ skipped }}</span><span class="l">跳过（重复）</span></div>
        <div class="stat"><span class="n danger">{{ failed }}</span><span class="l">失败</span></div>
      </div>

      <div class="log-box" ref="logBoxRef">
        <div v-for="(line, i) in logs" :key="i" class="log-line" :class="line.type">
          <span class="t">[{{ line.time }}]</span>
          <span class="m">{{ line.msg }}</span>
        </div>
        <div v-if="!logs.length" class="log-empty">等待开始...</div>
      </div>

      <!-- 重复记录：同 VID / 同 Hash 的多个本地文件，扫描完成后可在此选择保留哪个 -->
      <div v-if="finished && duplicateGroups.length" class="dup-section">
        <div class="dup-head">
          <el-icon :size="15"><WarnTriangleFilled /></el-icon>
          <span>重复记录（{{ duplicateGroups.length }} 组）—— 选择保留的本地文件</span>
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
          <el-button size="small" type="primary" :loading="resolving" @click="applyDup(g)">应用</el-button>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button v-if="!done && !canceled && !failed" :icon="CloseBold" type="warning" @click="onCancel">
        取消扫描
      </el-button>
      <el-button :icon="List" @click="$emit('open-task')">任务面板</el-button>
      <el-button type="primary" :disabled="!finished" @click="visible = false">
        {{ finished ? '完成' : '后台运行' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { CloseBold, List, MagicStick, WarnTriangleFilled } from '@element-plus/icons-vue';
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
const logs = ref<{ time: string; type: 'info' | 'ok' | 'warn' | 'err'; msg: string }[]>([]);
const logBoxRef = ref<HTMLElement | null>(null);

/* ---------- 重复记录（同 VID / 同 Hash 的多个本地文件，可选保留哪个） ---------- */
interface DupCandidate { dataId: number; path: string; size: number; hash: string; fileExists: boolean }
interface DupGroup { key: string; vid?: string; hash?: string; size: number; candidates: DupCandidate[]; keepDataId: number }
const dbId = ref(0);
const duplicateGroups = ref<DupGroup[]>([]);
const selected = reactive<Record<string, number>>({});
const dupLoading = ref(false);
const resolving = ref(false);

const PHASE_MAP: Record<string, string> = {
  scan: '遍历目录',
  find: '扫描未同步影片',
  parse: '解析文件（VID / Hash）',
  import: '去重入库',
  nfo: '导入 NFO',
  notimport: '记录未导入原因',
  sync: '自动同步未同步影片',
  failfno: '生成报告',
  done: '完成',
};
const PHASE_SEQ = ['scan', 'parse', 'import', 'nfo', 'notimport', 'sync', 'failfno', 'done'];

const done = computed(() => progress.value >= 100 && !failed.value);
const phaseName = computed(() => PHASE_MAP[phase.value] || phase.value);
const phaseText = computed(() =>
  failed.value ? '失败' : done.value ? '已完成' : canceled.value ? '已取消' : '运行中');
const phaseTagType = computed(() =>
  failed.value ? 'danger' : done.value ? 'success' : canceled.value ? 'warning' : 'primary');

function log(type: 'info' | 'ok' | 'warn' | 'err', msg: string): void {
  if (!msg) return;
  const d = new Date();
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  logs.value.push({ time, type, msg });
  if (logs.value.length > 500) logs.value.splice(0, logs.value.length - 500);
  nextTick(() => {
    if (logBoxRef.value) logBoxRef.value.scrollTop = logBoxRef.value.scrollHeight;
  });
}

function open(): void {
  visible.value = true;
  finished.value = false;
  canceled.value = false;
  failed.value = false;
  progress.value = 0;
  phase.value = 'scan';
  scanned.value = imported.value = updated.value = skipped.value = failedCount.value = syncedQueued.value = 0;
  dbId.value = 0;
  duplicateGroups.value = [];
  for (const k of Object.keys(selected)) delete selected[k];
  logs.value = [];
  log('info', '正在启动扫描任务…');
}

/** 由 MainView 转发 scan:progress 事件 */
function pushProgress(p: ProgressPayload): void {
  if (!p) return;
  progress.value = Math.max(0, Math.min(100, Number(p.progress) || 0));
  if (p.phase) phase.value = p.phase;
  if (typeof p.totalFound === 'number') scanned.value = p.totalFound;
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
  // 扫描完成后拉取「重复记录」，供用户选择保留哪个本地文件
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

async function onCancel(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定取消当前扫描吗？已入库的数据会保留。', '取消扫描', { type: 'warning' });
  } catch { return; }
  if (hasApi && api?.scan?.cancel) {
    try { await api.scan.cancel(); } catch { /* ignore */ }
  }
  canceled.value = true;
  finished.value = true;
  log('warn', '用户取消扫描');
  emit('cancel');
}

function onBeforeClose(doneFn: () => void): void {
  if (!finished.value) ElMessage.info('扫描仍在进行，已转入后台运行');
  doneFn();
}

defineExpose({ open, pushProgress, finish });
</script>

<style scoped>
.scan-dialog { display: flex; flex-direction: column; gap: 14px; }
.scan-phase { display: flex; align-items: center; font-size: 13px; color: var(--window-sub-fg); }
.scan-phase .phase-name { color: var(--window-fg); font-weight: 600; }
.sync-chip {
  display: inline-flex; align-items: center; gap: 4px; margin-left: 10px;
  padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600;
  color: var(--el-color-primary); background: var(--el-color-primary-light-8);
}
.scan-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
.stat {
  background: var(--sidebar-bg); border-radius: 10px; padding: 10px 14px;
  display: flex; flex-direction: column; gap: 4px;
}
.stat .n { font-size: 22px; font-weight: 700; }
.stat .n.success { color: var(--el-color-success); }
.stat .n.info { color: var(--el-color-info); }
.stat .n.danger { color: var(--el-color-danger); }
.stat .l { font-size: 12px; color: var(--window-muted-fg); }
.log-box {
  height: 220px; overflow: auto; background: #0b0d10; color: #d4d4d4;
  border-radius: 10px; padding: 10px 14px;
  font-family: ui-monospace, Consolas, monospace; font-size: 12px;
}
.log-line { padding: 2px 0; }
.log-line .t { color: #6b7280; margin-right: 8px; }
.log-line.ok .m { color: #7ee787; }
.log-line.warn .m { color: #ffa657; }
.log-line.err .m { color: #ff7b72; }
.log-empty { color: #6b7280; padding: 10px 0; }
.dup-section {
  border: 1px solid var(--el-color-warning-light-5, #f0d9a8);
  border-radius: 10px; padding: 10px 12px; background: var(--el-color-warning-light-9, #2a2418);
}
.dup-head {
  display: flex; align-items: center; gap: 6px;
  font-size: 13px; font-weight: 600; color: var(--el-color-warning);
  margin-bottom: 8px;
}
.dup-loading { font-size: 12.5px; color: var(--window-muted-fg); padding: 6px 0; }
.dup-group { padding: 8px 0; border-top: 1px dashed var(--divider-color); }
.dup-group:first-of-type { border-top: none; }
.dup-g-title { font-size: 12.5px; margin-bottom: 6px; }
.dup-g-title b { color: var(--window-fg); font-family: Consolas, Menlo, monospace; }
.dup-g-title .muted { color: var(--window-muted-fg); font-weight: 400; }
.dup-radios { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }
.dup-cand { display: flex; align-items: center; }
.dup-cand.missing :deep(.cand-path) { color: var(--el-color-danger); }
.cand-path {
  font-family: Consolas, Menlo, monospace; font-size: 12px; color: var(--window-fg);
  max-width: 460px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block;
}
.cand-meta { margin-left: 8px; font-size: 11.5px; color: var(--window-muted-fg); }
</style>
