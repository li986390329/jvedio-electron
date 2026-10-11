<!--
  关于 Jvedio —— 版本信息 + 自动更新
  ------------------------------------------------------------
  - 显示版本 / Electron / Chromium / Node / 平台
  - 「检查更新」走 app:checkUpdate；有新版时可下载 → 安装并重启
  - 更新进度由主进程 app:updateEvent 推送（checking/available/progress/downloaded/error）
  - 未打包（开发模式）时明确提示不支持更新检查
-->
<template>
  <el-dialog
    v-model="innerVisible"
    title="关于 Jvedio"
    width="480px"
    :close-on-click-modal="true"
    append-to-body>
    <div class="ab-wrap">
      <div class="ab-brand">
        <img class="ab-logo" src="/logo.svg" alt="Jvedio" draggable="false" />
        <div class="ab-meta">
          <div class="ab-name">Jvedio</div>
          <div class="ab-ver">版本 {{ info.version || '-' }}{{ info.packaged ? '' : '（开发版）' }}</div>
        </div>
      </div>

      <el-descriptions :column="1" size="small" border class="ab-desc">
        <el-descriptions-item label="Electron">{{ info.electron || '-' }}</el-descriptions-item>
        <el-descriptions-item label="Chromium">{{ info.chrome || '-' }}</el-descriptions-item>
        <el-descriptions-item label="Node.js">{{ info.node || '-' }}</el-descriptions-item>
        <el-descriptions-item label="平台">{{ platformText }}</el-descriptions-item>
      </el-descriptions>

      <!-- 更新状态 -->
      <div v-if="updateState !== 'idle'" class="ab-update" :class="updateState">
        <template v-if="updateState === 'checking'">
          <el-icon class="is-loading"><Loading /></el-icon>
          <span>正在检查更新…</span>
        </template>
        <template v-else-if="updateState === 'available'">
          <span>发现新版本 {{ updateVersion }}，可下载安装</span>
        </template>
        <template v-else-if="updateState === 'downloading'">
          <span>正在下载更新… {{ Math.round(percent) }}%</span>
          <el-progress :percentage="Math.round(percent)" :stroke-width="6" />
        </template>
        <template v-else-if="updateState === 'downloaded'">
          <span class="ok">更新已下载完成，点击「安装并重启」生效</span>
        </template>
        <template v-else-if="updateState === 'not-available'">
          <span class="ok">当前已是最新版本</span>
        </template>
        <template v-else-if="updateState === 'error'">
          <span class="err">{{ updateError || '检查更新失败' }}</span>
        </template>
      </div>

      <div v-if="updateState === 'available' && releaseNotes" class="ab-notes">
        <div class="ab-notes-t">更新说明</div>
        <div class="ab-notes-b">{{ releaseNotes }}</div>
      </div>

      <div class="ab-hint" v-if="!info.packaged">
        开发模式（未打包）不支持自动更新检查，请使用安装包运行后再试。
      </div>
    </div>

    <template #footer>
      <el-button size="small" @click="innerVisible = false">关闭</el-button>
      <el-button
        v-if="updateState === 'downloaded'"
        size="small" type="primary"
        @click="installUpdate">安装并重启</el-button>
      <el-button
        v-else-if="updateState === 'available'"
        size="small" type="primary" :loading="busy"
        @click="downloadUpdate">下载更新</el-button>
      <el-button
        v-else
        size="small" type="primary" :loading="busy"
        @click="checkUpdate">检查更新</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Loading } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [v: boolean] }>();

const { api, hasApi } = useApi();
const innerVisible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

const info = ref<{
  version: string; packaged: boolean; platform: string;
  electron: string; chrome: string; node: string;
}>({ version: '', packaged: false, platform: '', electron: '', chrome: '', node: '' });

const platformText = computed(() => {
  const p = info.value.platform;
  return p === 'win32' ? 'Windows' : p === 'darwin' ? 'macOS' : p === 'linux' ? 'Linux' : (p || '-');
});

const busy = ref(false);
const updateState = ref<'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'not-available' | 'error'>('idle');
const updateVersion = ref('');
const updateError = ref('');
const releaseNotes = ref('');
const percent = ref(0);

/** 打开对话框时读一次版本信息 */
watch(() => props.modelValue, async (v) => {
  if (!v) return;
  if (!hasApi || !api?.app?.version) return;
  try {
    const r: any = await api.app.version();
    if (r?.ok && r.data) info.value = { ...info.value, ...r.data };
  } catch { /* 读不到就留空 */ }
});

async function checkUpdate(): Promise<void> {
  if (!hasApi || !api?.app?.checkUpdate) { ElMessage.info('当前环境不支持更新检查'); return; }
  busy.value = true;
  updateState.value = 'checking';
  updateError.value = '';
  try {
    const r: any = await api.app.checkUpdate();
    // 结果通过 onUpdateEvent 推送回来；这里只处理同步失败
    if (r && r.ok === false) {
      updateState.value = 'error';
      updateError.value = r.error || '检查更新失败';
    }
  } catch (e: any) {
    updateState.value = 'error';
    updateError.value = String(e?.message || e);
  } finally {
    busy.value = false;
  }
}

async function downloadUpdate(): Promise<void> {
  if (!hasApi || !api?.app?.downloadUpdate) return;
  busy.value = true;
  updateState.value = 'downloading';
  percent.value = 0;
  try {
    const r: any = await api.app.downloadUpdate();
    if (r && r.ok === false) {
      updateState.value = 'error';
      updateError.value = r.error || '下载更新失败';
    }
  } catch (e: any) {
    updateState.value = 'error';
    updateError.value = String(e?.message || e);
  } finally {
    busy.value = false;
  }
}

async function installUpdate(): Promise<void> {
  if (!hasApi || !api?.app?.installUpdate) return;
  try { await api.app.installUpdate(); } catch { /* ignore */ }
}

// 订阅主进程推送的更新进度
let unsub: (() => void) | null = null;
watch(() => hasApi && !!api?.app?.onUpdateEvent, (ok) => {
  if (!ok || unsub) return;
  unsub = api.app.onUpdateEvent((e: {
    type: string; version?: string; releaseNotes?: string; percent?: number; message?: string;
  }) => {
    switch (e?.type) {
      case 'checking': updateState.value = 'checking'; break;
      case 'available':
        updateState.value = 'available';
        updateVersion.value = e.version || '';
        releaseNotes.value = typeof e.releaseNotes === 'string' ? e.releaseNotes : '';
        break;
      case 'not-available': updateState.value = 'not-available'; break;
      case 'progress':
        updateState.value = 'downloading';
        percent.value = Number(e.percent) || 0;
        break;
      case 'downloaded': updateState.value = 'downloaded'; percent.value = 100; break;
      case 'error':
        updateState.value = 'error';
        updateError.value = e.message || '更新失败';
        break;
    }
  });
}, { immediate: true });

onBeforeUnmount(() => { try { unsub?.(); } catch { /* ignore */ } });

/** 供父级调用：打开即自动检查一次更新（侧边栏「检查更新」入口） */
defineExpose({ checkUpdate, open: () => { innerVisible.value = true; } });
</script>

<style scoped>
.ab-wrap { display: flex; flex-direction: column; gap: var(--sp-4); }
.ab-brand { display: flex; align-items: center; gap: var(--sp-3); }
.ab-logo { width: 44px; height: 44px; }
.ab-name { font-size: var(--fs-lg); font-weight: var(--fw-bold); }
.ab-ver { font-size: var(--fs-sm); color: var(--window-muted-fg, #999); margin-top: 2px; }
.ab-desc { margin-top: 2px; }

.ab-update {
  display: flex; flex-direction: column; gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-3);
  border-radius: 8px;
  /* 亮/暗双主题都用一个"能被看见却是背景"的浅填充：
     原先 fallback 是 rgba(255,255,255,.05) —— 那是暗色专用的提亮手法，
     亮色下等于没底色，这块更新信息看起来就是散落在对话框里的裸文字。 */
  background: var(--hover-bg, var(--el-fill-color-light));
  font-size: var(--fs-base);
}
.ab-update .ok { color: var(--el-color-success); }
.ab-update .err { color: var(--el-color-danger); }

.ab-notes { font-size: var(--fs-sm); }
.ab-notes-t { font-weight: var(--fw-semibold); margin-bottom: 4px; }
.ab-notes-b {
  max-height: 120px; overflow: auto;
  color: var(--window-muted-fg, #999);
  white-space: pre-wrap; line-height: 1.6;
}
.ab-hint { font-size: var(--fs-sm); color: var(--el-color-warning); }
</style>
