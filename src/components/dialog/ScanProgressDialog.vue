<!--
  扫描进度对话框 ScanProgressDialog.vue
  03-核心业务功能.md §B1 对应 ScanTask.DoWork 进度分段 30/60/70/80/90/100
  通过 scan:progress 事件订阅主进程推送
--><template>
  <el-dialog
    v-model="visible"
    title="扫描进度"
    width="640px"
    :close-on-click-modal="false"
    :before-close="onBeforeClose"
    append-to-body>
    <div class="scan-dialog">
      <div class="scan-phase">
        当前阶段：<span class="phase-name">{{ phaseName }}</span>
        <el-tag style="margin-left:10px" :type="phaseTagType">{{ phaseText }}</el-tag>
      </div>

      <el-progress
        :percentage="progress"
        :status="done ? 'success' : (canceled ? 'warning' : undefined)"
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
    </div>

    <template #footer>
      <el-button v-if="!done && !canceled" :icon="CloseBold" type="warning" @click="onCancel">取消扫描</el-button>
      <el-button :icon="RefreshRight" :disabled="!done && !canceled" @click="onRerun">重新扫描</el-button>
      <el-button type="primary" :disabled="!done && !canceled" @click="visible = false">
        {{ done ? '完成' : (canceled ? '已取消' : '后台运行') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { CloseBold, RefreshRight } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

const { hasApi } = useApi();
const visible = ref(false);
const running = ref(false);
const canceled = ref(false);
const progress = ref(0);
const phase = ref(0);
const scanned = ref(0);
const imported = ref(0);
const skipped = ref(0);
const failed = ref(0);
const logs = ref<{ time: string; type: 'info'|'ok'|'warn'|'err'; msg: string }[]>([]);
const logBoxRef = ref<HTMLElement | null>(null);

const PHASES = [
  { name: '遍历目录',       mark: 30 },
  { name: '解析文件（VID / Hash）', mark: 60 },
  { name: '去重入库',       mark: 70 },
  { name: '导入 NFO',       mark: 80 },
  { name: '写标签（HD/中字/新加入）', mark: 90 },
  { name: '写入演员关系',   mark: 100 },
];
const done = computed(() => progress.value >= 100);
const phaseName = computed(() => PHASES[Math.min(phase.value, PHASES.length - 1)].name);
const phaseText = computed(() => done.value ? '已完成' : (canceled.value ? '已取消' : '运行中'));
const phaseTagType = computed(() => done.value ? 'success' : (canceled.value ? 'warning' : 'primary'));

function log(type: 'info'|'ok'|'warn'|'err', msg: string) {
  const d = new Date();
  const time = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
  logs.value.push({ time, type, msg });
  if (logs.value.length > 500) logs.value.splice(0, logs.value.length - 500);
  nextTick(() => {
    if (logBoxRef.value) logBoxRef.value.scrollTop = logBoxRef.value.scrollHeight;
  });
}

let unsubProg: (() => void) | null = null;
let unsubComp: (() => void) | null = null;

async function startMockRun(scanPaths: string[] = []) {
  log('info', `启动扫描（模拟）: ${scanPaths.join('; ') || '(使用库默认扫描目录)'}`);
  const total = 80 + Math.floor(Math.random() * 60);
  for (let i = 0; i <= total; i++) {
    if (canceled.value) { log('warn', `已取消，共扫描 ${i} 个文件`); break; }
    scanned.value = i;
    progress.value = Math.floor((i / total) * 100);
    // phase 更新
    for (let p = 0; p < PHASES.length; p++) {
      if (progress.value <= PHASES[p].mark) { phase.value = p; break; }
    }
    const r = Math.random();
    if (r < 0.75) { imported.value++; log('ok', `新增 [示例-${String(i).padStart(3,'0')}]`); }
    else if (r < 0.95) { skipped.value++; log('info', `已存在：示例-${String(i).padStart(3,'0')}`); }
    else { failed.value++; log('err', `读取失败：坏文件 ${i}`); }
    await new Promise(r => setTimeout(r, 20));
  }
  if (!canceled.value) {
    progress.value = 100; phase.value = PHASES.length - 1;
    log('ok', `扫描完成：共 ${scanned.value}，新增 ${imported.value}，跳过 ${skipped.value}，失败 ${failed.value}`);
  }
  running.value = false;
}

export interface ScanOpenOptions {
  scanPaths?: string[];
  dbId?: number;
  dataType?: number;
  minFileSize?: number;
  fetchVID?: boolean;
}

async function open(opts: ScanOpenOptions = {}) {
  visible.value = true;
  canceled.value = false;
  progress.value = 0; phase.value = 0;
  scanned.value = imported.value = skipped.value = failed.value = 0;
  logs.value = [];
  running.value = true;

  if (hasApi && window.api?.scan) {
    try {
      if (window.api.scan.onProgress) {
        unsubProg = window.api.scan.onProgress((p: any) => {
          progress.value = p?.progress ?? 0;
          log(p?.msg?.includes('失败') ? 'err' : 'info', p?.msg || '');
        });
      }
      if (window.api.scan.onComplete) {
        unsubComp = window.api.scan.onComplete((res: any) => {
          progress.value = 100;
          imported.value = res?.imported ?? imported.value;
          skipped.value = res?.skipped ?? skipped.value;
          failed.value = res?.failed ?? failed.value;
          running.value = false;
          log('ok', res?.summary || '扫描完成');
        });
      }
      await window.api.scan.start({ ...opts, dbId: opts.dbId || 1 });
    } catch (e: any) {
      log('err', `启动扫描失败: ${e?.message || e}`);
      running.value = false;
    }
  } else {
    // 无 IPC 环境走模拟
    void startMockRun(opts.scanPaths || []);
  }
}

async function onCancel() {
  try {
    await ElMessageBox.confirm('确定取消当前扫描吗？已导入的数据会保留。', '取消扫描', { type: 'warning' });
    canceled.value = true;
    if (hasApi && window.api?.scan) try { await window.api.scan.cancel(); } catch {}
    running.value = false;
    log('warn', '用户取消扫描');
  } catch {}
}
function onRerun() { open({}); }
function onBeforeClose(doneFn: any) {
  if (running.value) {
    ElMessage.info('扫描仍在进行，已转入后台运行');
  }
  doneFn();
}

watch(visible, (v) => {
  if (!v) { // 关闭时清理订阅
    if (unsubProg) try { unsubProg(); } catch {}
    if (unsubComp) try { unsubComp(); } catch {}
    unsubProg = unsubComp = null;
  }
});
onBeforeUnmount(() => {
  if (unsubProg) try { unsubProg(); } catch {}
  if (unsubComp) try { unsubComp(); } catch {}
});

defineExpose({ open });
</script>

<style scoped>
.scan-dialog { display:flex; flex-direction:column; gap: 14px; }
.scan-phase { font-size: 13px; color: var(--window-sub-fg); }
.scan-phase .phase-name { color: var(--window-fg); font-weight: 600; }
.scan-stats { display:grid; grid-template-columns: repeat(4,1fr); gap: 10px; }
.stat { background: var(--sidebar-bg); border-radius:10px; padding:10px 14px; display:flex; flex-direction:column; gap:4px; }
.stat .n { font-size:22px; font-weight:700; }
.stat .n.success { color: var(--el-color-success); }
.stat .n.info { color: var(--el-color-info); }
.stat .n.danger { color: var(--el-color-danger); }
.stat .l { font-size:12px; color: var(--window-muted-fg); }
.log-box {
  height: 220px; overflow:auto; background: #0b0d10; color: #d4d4d4;
  border-radius: 10px; padding: 10px 14px; font-family: ui-monospace, Consolas, monospace; font-size: 12px;
}
html:not(.dark) .log-box { background: #0b0d10; }
.log-line { padding: 2px 0; }
.log-line .t { color: #6b7280; margin-right:8px; }
.log-line.ok .m { color: #7ee787; }
.log-line.warn .m { color: #ffa657; }
.log-line.err .m { color: #ff7b72; }
.log-empty { color:#6b7280; padding: 10px 0; }
</style>
