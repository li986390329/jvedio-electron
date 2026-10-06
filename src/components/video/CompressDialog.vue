<!--
  视频压缩对话框 CompressDialog.vue
  ------------------------------------------------------------
  单部 / 批量压缩统一入口：选预设 → 选加速选项 → 提交后台任务。
  任务在主进程跑（不阻塞界面），进度在「任务面板」里看。
  支持 GPU 硬件编码（NVENC / QSV / AMF），速度可达 CPU 的 20~40 倍。
-->
<template>
  <el-dialog
    v-model="innerVisible" title="视频压缩" width="660px" append-to-body
    :close-on-click-modal="false">
    <div class="cd-root">
      <div class="cd-line">
        <span class="cd-lbl">待压缩</span>
        <span class="cd-val">
          共 <b>{{ list.length }}</b> 部
          <span v-if="totalSize">（{{ formatSize(totalSize) }}）</span>
        </span>
      </div>

      <div class="cd-line">
        <span class="cd-lbl">压缩档位</span>
        <div class="cd-presets">
          <template v-for="g in presetGroups" :key="g.key">
            <div v-if="g.items.length" class="preset-group">
              <span class="preset-group-title">{{ g.title }}</span>
              <span v-if="g.key === 'gpu'" class="preset-group-sub" :class="{ warn: !hwAvailable.length }">
                {{ hwAvailable.length ? `已启用 ${hwLabels}` : (hwTesting ? '检测中…' : '未检测到可用硬件编码') }}
                <template v-if="hwGpuName"> · {{ hwGpuName }}</template>
              </span>
            </div>
            <div
              v-for="p in g.items" :key="p.id"
              class="preset-item"
              :class="{ active: form.presetId === p.id, disabled: isPresetDisabled(p) }"
              @click="pickPreset(p)">
              <div class="preset-head">
                <span class="preset-name">{{ p.name }}</span>
                <el-tag v-if="p.lossless" size="small" type="success" effect="dark">无损</el-tag>
                <el-tag v-else-if="p.hw" size="small" type="warning" effect="dark">GPU · 极快</el-tag>
                <el-tag v-else-if="p.group === 'cpu'" size="small" effect="plain">CPU · 慢</el-tag>
              </div>
              <div class="preset-desc">{{ p.desc }}</div>
              <div v-if="isPresetDisabled(p)" class="preset-warn">本机硬件编码器不可用，已自动置灰</div>
            </div>
          </template>
          <div v-if="!presets.length" class="cd-empty">未获取到压缩预设</div>
        </div>
      </div>

      <div class="cd-line">
        <span class="cd-lbl">速度</span>
        <el-radio-group v-model="form.speed" size="small">
          <el-radio-button value="fast">速度优先</el-radio-button>
          <el-radio-button value="balanced">均衡</el-radio-button>
          <el-radio-button value="quality">压缩率优先</el-radio-button>
        </el-radio-group>
        <span class="cd-hint">
          {{ form.speed === 'fast' ? '最快，体积略大' : form.speed === 'quality' ? '最省体积，耗时明显更长' : '速度与体积兼顾' }}
        </span>
      </div>

      <div class="cd-line">
        <span class="cd-lbl">分辨率上限</span>
        <el-select v-model="form.maxHeight" size="small" style="width: 148px">
          <el-option :value="0" label="保持原始" />
          <el-option :value="2160" label="4K · 2160p" />
          <el-option :value="1440" label="2K · 1440p" />
          <el-option :value="1080" label="1080p" />
          <el-option :value="720" label="720p" />
        </el-select>
        <span class="cd-hint">只缩不放；4K→1080p 可再快 3~4 倍，但画质不可逆</span>
      </div>

      <div class="cd-line">
        <span class="cd-lbl">硬件解码</span>
        <el-switch v-model="form.hwaccel" size="small" :disabled="!isGpuPreset" />
        <span class="cd-hint">
          {{ isGpuPreset
            ? (form.hwaccel ? `用 ${hwaccelName} 解码，整条链路走显卡，CPU 占用大幅下降` : '关闭则用 CPU 解码（兼容性更好，稍慢）')
            : '仅硬件编码档位可用' }}
        </span>
      </div>

      <div class="cd-line">
        <span class="cd-lbl">输出方式</span>
        <el-radio-group v-model="form.mode" size="small">
          <el-radio-button value="replace">替换原文件</el-radio-button>
          <el-radio-button value="new-file">保留原文件另存</el-radio-button>
        </el-radio-group>
      </div>

      <div v-if="form.mode === 'replace'" class="cd-line">
        <span class="cd-lbl">原文件备份</span>
        <el-switch v-model="form.keepBackup" size="small" />
        <span class="cd-hint">
          {{ form.keepBackup ? '原文件会另存为 .jvbackup，确认没问题后可手动删除' : '压缩成功后删除原文件（有临时文件中转，失败会自动回滚）' }}
        </span>
      </div>

      <div class="cd-line">
        <span class="cd-lbl">同时压缩</span>
        <el-input-number v-model="form.concurrency" :min="0" :max="4" size="small" />
        <span class="cd-hint">
          {{
            form.concurrency > 0
              ? (isGpuPreset ? '显卡编码可提到 2，多数显卡能撑住' : '编码很吃 CPU，建议保持 1，避免影响界面响应')
              : '0 = 自动：检测到可用显卡就跑 2 路，纯 CPU 且核心 ≥12 才跑 2 路，否则 1 路'
          }}
        </span>
      </div>

      <div class="cd-line">
        <span class="cd-lbl">编码线程</span>
        <el-input-number v-model="form.threads" :min="0" :max="32" size="small" :disabled="isGpuPreset" />
        <span class="cd-hint">{{ isGpuPreset ? '显卡编码不受此限制' : '0 = 交给 ffmpeg 自动决定' }}</span>
      </div>

      <el-alert
        v-if="envChecked && !envOk" type="error" :closable="false" show-icon
        class="cd-alert" title="未检测到可用的 ffmpeg">
        <template #default>
          {{ envError || '请在「设置 → 视频压缩」里指定 ffmpeg 路径，或把 ffmpeg 加入系统 PATH' }}
        </template>
      </el-alert>
      <el-alert
        v-else-if="envChecked && !encoderOk" type="warning" :closable="false" show-icon
        class="cd-alert" title="当前 ffmpeg 缺少对应的视频编码器">
        <template #default>建议改用「H.264」档位或「无损重封装」，否则压缩可能失败</template>
      </el-alert>

      <div class="cd-tip">
        压缩在后台执行，不会卡住界面；进度与取消请到主界面「任务面板」查看。
        音轨默认原样复制，字幕/画质不受影响。<br>
        提示：压缩期间请关闭播放器与资源管理器预览，否则替换原文件会因占用失败。
      </div>
    </div>

    <template #footer>
      <el-button size="small" @click="innerVisible = false">取消</el-button>
      <el-button size="small" type="primary" :loading="submitting" @click="onSubmit">
        开始压缩（{{ list.length }}）
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { useApi } from '@/composables/use-api';
import { useCompressDialog, type CompressCandidate } from '@/composables/use-compress-dialog';

type HwVendor = 'nvenc' | 'qsv' | 'amf';

const props = defineProps<{ visible: boolean; videos: CompressCandidate[] }>();
const emit = defineEmits<{ (e: 'update:visible', v: boolean): void; (e: 'submitted', n: number): void }>();

const { api, hasApi } = useApi();

const HW_LABEL: Record<HwVendor, string> = { nvenc: 'NVIDIA', qsv: 'Intel 核显', amf: 'AMD' };
const HWACCEL_NAME: Record<HwVendor, string> = { nvenc: 'CUDA', qsv: 'QSV', amf: 'D3D11VA' };

const innerVisible = computed({
  get: () => props.visible,
  set: (v: boolean) => emit('update:visible', v),
});
const list = computed<CompressCandidate[]>(() => props.videos || []);
const totalSize = computed(() => list.value.reduce((s, x) => s + Number(x.Size || 0), 0));

const presets = ref<any[]>([]);
const submitting = ref(false);
const envChecked = ref(false);
const envOk = ref(true);
const envError = ref('');
const encoders = ref<{ libx264: boolean; libx265: boolean; aac: boolean }>({ libx264: false, libx265: false, aac: false });
const hwAvailable = ref<HwVendor[]>([]);
const hwGpuName = ref('');
const hwTesting = ref(true);
const userPicked = ref(false);

const form = reactive({
  presetId: 'visual-lossless-h265',
  speed: 'fast' as 'fast' | 'balanced' | 'quality',
  maxHeight: 0,
  hwaccel: true,
  mode: 'replace' as 'replace' | 'new-file',
  keepBackup: false,
  // 0 = 自动（由主进程按显卡/CPU 决定），避免默认写死 1 而放弃硬件并发
  concurrency: 0,
  threads: 0,
});

const currentPreset = computed<any>(() => presets.value.find(x => x.id === form.presetId) || null);
const isGpuPreset = computed(() => !!currentPreset.value?.hw);
const hwaccelName = computed(() => HWACCEL_NAME[currentPreset.value?.hw as HwVendor] || '');
const hwLabels = computed(() => hwAvailable.value.map(v => HW_LABEL[v]).join(' / '));

const presetGroups = computed(() => ([
  { key: 'lossless', title: '无损（不重编码）', items: presets.value.filter(p => p.group === 'lossless') },
  { key: 'gpu', title: '显卡加速（推荐）', items: presets.value.filter(p => p.group === 'gpu') },
  { key: 'cpu', title: 'CPU 软编码', items: presets.value.filter(p => p.group === 'cpu') },
]));

function isPresetDisabled(p: any): boolean {
  return !!p.hw && !hwAvailable.value.includes(p.hw);
}

function pickPreset(p: any): void {
  if (isPresetDisabled(p)) {
    ElMessage.warning('本机没有可用的硬件编码器，请选择 CPU 档位');
    return;
  }
  form.presetId = p.id;
  userPicked.value = true;
}

const encoderOk = computed(() => {
  const p = currentPreset.value;
  if (!p || p.videoCodec === 'copy') return true;
  if (p.hw) return hwAvailable.value.includes(p.hw);
  return String(p.videoCodec).includes('265') ? encoders.value.libx265 : encoders.value.libx264;
});

function formatSize(n: number): string {
  if (!n) return '';
  const gb = n / 1024 / 1024 / 1024;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(n / 1024 / 1024).toFixed(0)} MB`;
}

function applyHw(hw: any): void {
  hwAvailable.value = Array.isArray(hw?.available) ? hw.available : [];
  hwGpuName.value = hw?.gpuName || '';
  hwTesting.value = false;
  // 用户没手动选过 → 自动切到硬件推荐档位
  if (!userPicked.value && hw?.recommendedPresetId
    && presets.value.some(p => p.id === hw.recommendedPresetId)) {
    form.presetId = hw.recommendedPresetId;
  }
  // 当前选中档位的硬件不可用 → 回退到推荐档
  if (isPresetDisabled(currentPreset.value) && hw?.recommendedPresetId) {
    form.presetId = hw.recommendedPresetId;
  }
}

async function loadEnv(): Promise<void> {
  if (!hasApi) return;
  try {
    const [p, c, all] = await Promise.all([
      api.ffmpeg.presets(), api.ffmpeg.check(),
      api.config ? api.config.getAll() : Promise.resolve(null),
    ]);
    if (p?.ok && Array.isArray(p.data) && p.data.length) {
      presets.value = p.data;
      if (!p.data.some((x: any) => x.id === form.presetId)) form.presetId = p.data[0].id;
      // 沿用设置里保存的默认参数（用户没手动改过时才生效）
      // PresetId 为 'auto' 时不覆盖，交给 applyHw() 按本机硬件挑最优档
      // config:getAll 返回 { ok, data } 信封，需取 .data（与 SettingsView 一致）
      const allRaw: any = all;
      const cc = allRaw?.CompressConfig ?? allRaw?.data?.CompressConfig;
      if (cc && !userPicked.value) {
        if (cc.PresetId && cc.PresetId !== 'auto' && p.data.some((x: any) => x.id === cc.PresetId)) {
          form.presetId = cc.PresetId;
        }
        if (cc.Speed) form.speed = cc.Speed;
        if (typeof cc.MaxHeight === 'number') form.maxHeight = cc.MaxHeight;
        if (typeof cc.Concurrency === 'number' && cc.Concurrency > 0) form.concurrency = cc.Concurrency;
        if (typeof cc.Threads === 'number') form.threads = cc.Threads;
        if (typeof cc.KeepBackup === 'boolean') form.keepBackup = cc.KeepBackup;
        if (cc.Mode === 'replace' || cc.Mode === 'new-file') form.mode = cc.Mode;
      }
    }
    if (c?.ok && c.data) {
      envChecked.value = true;
      envOk.value = !!c.data.ok;
      envError.value = c.data.error || '';
      if (c.data.encoders) encoders.value = c.data.encoders;
      if (c.data.hw) applyHw(c.data.hw);
    } else {
      envChecked.value = true;
      envOk.value = false;
      envError.value = c?.error || '';
    }
    // 硬件探测单独再取一次（有缓存时瞬时），避免首帧被冒烟测试拖慢
    void api.ffmpeg.hwencoders().then((r: any) => { if (r?.ok && r.data) applyHw(r.data); });
  } catch { /* 环境检测失败不阻塞，提交时后端会再报 */ }
}

async function onSubmit(): Promise<void> {
  if (!list.value.length) { ElMessage.warning('没有待压缩的影片'); return; }
  if (!hasApi) { ElMessage.warning('当前环境不支持压缩'); return; }
  submitting.value = true;
  try {
    const hw = currentPreset.value?.hw as HwVendor | undefined;
    const payload = list.value.map(x => ({
      input: x.Path,
      dataId: x.DataID,
      presetId: form.presetId,
      mode: form.mode,
      keepBackup: form.keepBackup,
      threads: form.threads || 0,
      speed: form.speed,
      maxHeight: form.maxHeight || 0,
      hwaccel: hw && form.hwaccel ? (hw === 'nvenc' ? 'cuda' : hw === 'qsv' ? 'qsv' : 'd3d11va') : '',
    }));
    const r: any = await api.ffmpeg.compressBatch(payload, form.concurrency);
    if (!r?.ok) { ElMessage.error('提交失败：' + (r?.error || '未知错误')); return; }
    ElMessage.success(`已提交 ${payload.length} 个压缩任务，可在任务面板查看进度`);
    emit('submitted', payload.length);
    innerVisible.value = false;
  } catch (e: any) {
    ElMessage.error('提交异常：' + (e?.message || e));
  } finally {
    submitting.value = false;
  }
}

onMounted(() => { void loadEnv(); });
watch(() => props.visible, (v) => { if (v && !presets.value.length) void loadEnv(); });
</script>

<style scoped>
.cd-root { display: flex; flex-direction: column; gap: var(--sp-3); }
.cd-line { display: flex; align-items: flex-start; gap: var(--sp-3); flex-wrap: wrap; }
.cd-lbl { width: 76px; flex-shrink: 0; font-size: var(--fs-base); color: var(--window-muted-fg); line-height: 24px; }
.cd-val { font-size: var(--fs-base); line-height: 24px; }
.cd-hint { font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 24px; }
.cd-empty { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.cd-presets { display: flex; flex-direction: column; gap: var(--sp-2); flex: 1; min-width: 0; }
.preset-group { display: flex; align-items: center; gap: var(--sp-2); margin-top: 4px; }
.preset-group-title { font-size: var(--fs-sm); font-weight: var(--fw-semibold); color: var(--window-muted-fg); }
.preset-group-sub { font-size: var(--fs-sm); color: var(--el-color-success); }
.preset-group-sub.warn { color: var(--el-color-warning); }
.preset-item {
  padding: var(--sp-2) var(--sp-3); border: 1px solid var(--divider-color); border-radius: 8px;
  cursor: pointer; transition: border-color .15s, background .15s;
}
.preset-item:hover { border-color: var(--el-color-primary-light-5); }
.preset-item.active {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}
.preset-item.disabled { opacity: .5; cursor: not-allowed; }
.preset-head { display: flex; align-items: center; gap: var(--sp-2); }
.preset-name { font-size: var(--fs-base); font-weight: var(--fw-semibold); }
.preset-desc { font-size: var(--fs-sm); color: var(--window-muted-fg); margin-top: 3px; line-height: 1.5; }
.preset-warn { font-size: var(--fs-sm); color: var(--el-color-warning); margin-top: 3px; }
.cd-alert { margin-top: 2px; }
.cd-tip { font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }
</style>
