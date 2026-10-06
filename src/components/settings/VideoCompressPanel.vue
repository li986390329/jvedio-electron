<!--
  设置 → 视频压缩 VideoCompressPanel.vue
  ------------------------------------------------------------
  1) ffmpeg 环境自检（自动识别系统全局安装 / 打包内置 / 自定义路径）
  2) 默认压缩参数（档位 / 输出方式 / 备份 / 并发 / 线程）
  3) 批量压缩：按体积筛出候选影片，提交后台任务
-->
<template>
  <div class="vcp">
    <!-- ===== ffmpeg 环境 ===== -->
    <div class="block">
      <div class="block-head">
        <span class="block-title">FFmpeg 环境</span>
        <div class="spacer" />
        <el-button size="small" :icon="Refresh" :loading="checking" @click="checkEnv">重新检测</el-button>
      </div>

      <el-descriptions :column="1" size="small" border>
        <el-descriptions-item label="状态">
          <el-tag v-if="!env" size="small" type="info">未检测</el-tag>
          <el-tag v-else-if="env.ok" size="small" type="success">可用</el-tag>
          <el-tag v-else size="small" type="danger">不可用</el-tag>
          <span v-if="env?.source && env.ok" class="src-tag">
            {{ sourceText }}
          </span>
        </el-descriptions-item>
        <el-descriptions-item label="ffmpeg">
          <span class="mono">{{ env?.ffmpeg || '—' }}</span>
          <span v-if="env?.version" class="ver">（{{ env.version }}）</span>
        </el-descriptions-item>
        <el-descriptions-item label="ffprobe">
          <span class="mono">{{ env?.ffprobe || '—' }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="硬件加速">
          <template v-if="env?.ok">
            <el-tag
              v-for="v in hwAvailable" :key="v" size="small" type="warning" effect="dark" class="gap">
              {{ hwLabel(v) }}
            </el-tag>
            <span v-if="!hwAvailable.length && !hwTesting" class="hint">
              未检测到可用硬件编码 → 全部走 CPU，速度慢很多
            </span>
            <span v-if="hwTesting" class="hint">检测中…</span>
            <span v-if="hwGpuName" class="ver"> · {{ hwGpuName }}<template v-if="hwDriver">（驱动 {{ hwDriver }}）</template></span>
          </template>
          <span v-else>—</span>
        </el-descriptions-item>
        <el-descriptions-item label="编码器">
          <template v-if="env?.ok">
            <el-tag size="small" :type="env.encoders?.libx264 ? 'success' : 'danger'" effect="plain">H.264</el-tag>
            <el-tag size="small" :type="env.encoders?.libx265 ? 'success' : 'danger'" effect="plain" class="gap">H.265</el-tag>
            <el-tag size="small" :type="env.encoders?.aac ? 'success' : 'info'" effect="plain" class="gap">AAC</el-tag>
          </template>
          <span v-else>—</span>
        </el-descriptions-item>
      </el-descriptions>

      <el-alert
        v-if="env?.ok && !hwAvailable.length && !hwTesting" type="warning" :closable="false" show-icon
        class="mt8" title="未启用硬件加速">
        <template #default>
          当前压缩全部由 CPU 完成，一部大文件可能要十几小时。
          <template v-if="hwFailureText">
            <br><span class="mono">检测详情：{{ hwFailureText }}</span>
          </template>
          <template v-if="hwAdvice">
            <br><b>处理办法：</b>{{ hwAdvice }}
          </template>
          <template v-if="!hwAdvice">
            <br>请确认机器有 NVIDIA / Intel 核显 / AMD 显卡，驱动正常且 ffmpeg 编译了对应编码器
            （命令行 <span class="mono">ffmpeg -encoders | findstr nvenc</span> 应有输出）。
          </template>
        </template>
      </el-alert>

      <el-alert
        v-if="env && !env.ok" type="error" :closable="false" show-icon class="mt8"
        :title="env.error || '未检测到 ffmpeg，压缩与截图功能都不可用'">
        <template #default>
          请确认已在系统 PATH 中安装 ffmpeg（命令行执行 ffmpeg -version 可正常输出），或在下方手动指定 ffmpeg.exe 路径。
        </template>
      </el-alert>

      <div class="row mt8">
        <span class="lbl">自定义 ffmpeg 路径</span>
        <el-input
          v-model="form.FFmpegPath" size="small" placeholder="留空 = 自动探测（系统 PATH 优先）"
          class="grow" />
        <el-button size="small" :icon="FolderOpened" @click="pickFfmpeg">浏览…</el-button>
      </div>
    </div>

    <!-- ===== 默认压缩参数 ===== -->
    <div class="block">
      <div class="block-head"><span class="block-title">默认压缩参数</span></div>

      <div class="row">
        <span class="lbl">压缩档位</span>
        <div class="presets">
          <div
            class="preset-item"
            :class="{ active: form.PresetId === 'auto' }"
            @click="form.PresetId = 'auto'">
            <div class="preset-head">
              <span class="preset-name">自动（跟随硬件）</span>
              <el-tag size="small" type="primary" effect="dark">推荐</el-tag>
            </div>
            <div class="preset-desc">
              有可用显卡编码器时自动用显卡档（约快 10 倍），否则回落到 CPU 档
              <template v-if="hwAvailable.length">
                · 当前将选用「{{ recommendedPresetName }}」
              </template>
            </div>
          </div>
          <template v-for="g in presetGroups" :key="g.key">
            <div v-if="g.items.length" class="preset-group">
              <span class="preset-group-title">{{ g.title }}</span>
            </div>
            <div
              v-for="p in g.items" :key="p.id"
              class="preset-item"
              :class="{ active: form.PresetId === p.id, disabled: p.hw && !hwAvailable.includes(p.hw) }"
              @click="pickPreset(p)">
              <div class="preset-head">
                <span class="preset-name">{{ p.name }}</span>
                <el-tag v-if="p.lossless" size="small" type="success" effect="dark">无损</el-tag>
                <el-tag v-else-if="p.hw" size="small" type="warning" effect="dark">GPU · 极快</el-tag>
              </div>
              <div class="preset-desc">{{ p.desc }}</div>
            </div>
          </template>
          <div v-if="!presets.length" class="hint">未获取到压缩预设</div>
          <el-alert
            v-if="slowerThanHw" type="info" :closable="false" show-icon class="mt8"
            title="检测到可用显卡加速">
            <template #default>
              当前选的是 CPU 档位。切到「自动（跟随硬件）」或显卡档可显著提速（实测约 10 倍），
              改用 <span class="mono">{{ recommendedPresetName || '显卡档' }}</span> 即可。
            </template>
          </el-alert>
        </div>
      </div>

      <div class="row">
        <span class="lbl">输出方式</span>
        <el-radio-group v-model="form.Mode" size="small">
          <el-radio-button value="replace">替换原文件</el-radio-button>
          <el-radio-button value="new-file">保留原文件另存</el-radio-button>
        </el-radio-group>
      </div>

      <div class="row">
        <span class="lbl">原文件备份</span>
        <el-switch v-model="form.KeepBackup" size="small" />
        <span class="hint">替换原文件时，把原文件另存为 .jvbackup（确认无误后自行删除）</span>
      </div>

      <div class="row">
        <span class="lbl">同时压缩</span>
        <el-input-number v-model="form.Concurrency" :min="1" :max="4" size="small" />
        <span class="hint">编码吃 CPU，保持 1 最不影响界面；机器很强可调到 2~4</span>
      </div>

      <div class="row">
        <span class="lbl">编码线程</span>
        <el-input-number v-model="form.Threads" :min="0" :max="32" size="small" />
        <span class="hint">0 = ffmpeg 自动；想留 CPU 给其它程序可手动限制（如 4）</span>
      </div>
    </div>

    <!-- ===== 批量压缩 ===== -->
    <div class="block">
      <div class="block-head">
        <span class="block-title">批量压缩</span>
        <div class="spacer" />
        <el-button size="small" :icon="Search" :loading="loadingCandidates" @click="loadCandidates">
          查找候选
        </el-button>
        <el-button
          size="small" type="primary" :icon="Coin" :disabled="!pickedIds.length"
          @click="startBatch">
          压缩选中（{{ pickedIds.length }}）
        </el-button>
      </div>

      <div class="row">
        <span class="lbl">只压缩大于</span>
        <el-input-number v-model="minSizeMB" :min="0" :max="100000" :step="500" size="small" />
        <span class="hint">MB（0 = 不限）；按体积从大到小排列，最多取 {{ limit }} 部</span>
      </div>

      <el-table
        v-if="candidates.length"
        ref="tableRef" :data="candidates" size="small" border stripe
        max-height="320" row-key="DataID" @selection-change="onSel">
        <el-table-column type="selection" width="42" reserve-selection />
        <el-table-column label="番号" width="130">
          <template #default="{ row }">{{ row.VID || '(无番号)' }}</template>
        </el-table-column>
        <el-table-column label="路径" min-width="280">
          <template #default="{ row }">
            <span class="path-text" :title="row.Path">{{ row.Path }}</span>
          </template>
        </el-table-column>
        <el-table-column label="体积" width="100" align="right">
          <template #default="{ row }">{{ formatSize(row.Size) }}</template>
        </el-table-column>
      </el-table>
      <div v-else class="hint mt8">
        {{ loadingCandidates ? '正在查找…' : '点击「查找候选」从当前库读取影片（体积从大到小）' }}
      </div>

      <div class="tip">
        压缩在后台执行，不会卡住界面；提交后可到主界面「任务面板」查看进度或取消。
        已经是目标编码的影片会自动跳过重编码（只复制），避免无谓的画质损失。<br>
        <b>提速建议</b>：优先选「显卡加速」档位（通常快 20~40 倍）；仍用 CPU 时，把速度设为「速度优先」、
        必要时限制分辨率上限（如 4K→1080p 可再快 3~4 倍）。
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { Refresh, FolderOpened, Search, Coin } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { CompressConfigDefaults } from '../../../electron/services/config-service';
import { useCompressDialog } from '@/composables/use-compress-dialog';

const props = defineProps<{ compress: CompressConfigDefaults }>();
const { api, hasApi } = useApi();
const compressDlg = useCompressDialog();

/** 与 ScanSourcePanel 一致：直接改父级传进来的响应式对象，由设置页统一保存 */
const form = props.compress;

/* ---------- 环境检测 ---------- */
const checking = ref(false);
const env = ref<any>(null);
const presets = ref<any[]>([]);

const sourceText = computed(() => {
  const s = env.value?.source;
  if (s === 'system') return '（系统全局安装，PATH 中找到）';
  if (s === 'bundled') return '（应用内置版本）';
  if (s === 'custom') return '（设置里指定的路径）';
  return '';
});

type HwVendor = 'nvenc' | 'qsv' | 'amf';
const HW_LABEL: Record<HwVendor, string> = { nvenc: 'NVIDIA NVENC', qsv: 'Intel QSV', amf: 'AMD AMF' };
const hwAvailable = computed<HwVendor[]>(() => env.value?.hw?.available || []);
const hwGpuName = computed(() => env.value?.hw?.gpuName || '');
const hwTesting = computed(() => !!checking.value && !env.value?.hw?.tested);
const hwFailureText = computed(() => {
  const f = env.value?.hw?.failures || {};
  return Object.keys(f).map(k => `${hwLabel(k as HwVendor)}：${f[k]}`).join('　|　');
});
function hwLabel(v: HwVendor): string { return HW_LABEL[v] || v; }
const hwDriver = computed(() => env.value?.hw?.driver || '');

/** 根据冒烟失败的具体原因给出针对性处理办法 */
const hwAdvice = computed(() => {
  const f = Object.values(env.value?.hw?.failures || {}).join(' ');
  if (/Driver does not support|minimum required Nvidia driver|nvenc API/i.test(f)) {
    const m = /Required:\s*([\d.]+).*?Found:\s*([\d.]+)/i.exec(f);
    if (m) {
      return `显卡驱动提供的 NVENC API 是 ${m[2]}，当前 ffmpeg 需要 ${m[1]}，` +
        '需要升级 NVIDIA 驱动。注意 GTX 10 系（Pascal）的最终驱动分支是 580/581，它提供 API 13.0，' +
        '刚好满足 ffmpeg 7.x/8.x；不要升级到 ffmpeg 9.0+（要求 API 13.1 / 驱动 610，Pascal 无法达到）。';
    }
    return '显卡驱动版本低于当前 ffmpeg 的要求，请把 NVIDIA 驱动升级到 580/581 分支后重新检测。';
  }
  if (/no device|device creation|Cannot open|failed to open|init failed/i.test(f)) {
    return '找不到硬件设备，多为 BIOS 里禁用了核显（Intel QSV）；进 BIOS 打开 iGPU 并安装核显驱动后重新检测。';
  }
  if (f) return '硬件编码器初始化失败，请确认显卡驱动为最新，或改用 CPU 档位。';
  return '';
});

const presetGroups = computed(() => ([
  { key: 'lossless', title: '无损（不重编码）', items: presets.value.filter((p: any) => p.group === 'lossless') },
  { key: 'gpu', title: '显卡加速（推荐）', items: presets.value.filter((p: any) => p.group === 'gpu') },
  { key: 'cpu', title: 'CPU 软编码', items: presets.value.filter((p: any) => p.group === 'cpu') },
]));

/** 「自动」档实际会落到哪个预设 */
const recommendedPresetName = computed(() => {
  const id = env.value?.hw?.recommendedPresetId;
  const p = presets.value.find((x: any) => x.id === id);
  return p ? p.name : (id || '');
});

/** 显卡可用却手动选了 CPU 档 → 提醒有更快的选项 */
const slowerThanHw = computed(() => {
  if (!hwAvailable.value.length) return false;
  const p = presets.value.find((x: any) => x.id === form.PresetId);
  return !!p && p.group === 'cpu';
});

function pickPreset(p: any): void {
  if (p.hw && !hwAvailable.value.includes(p.hw)) {
    ElMessage.warning('本机没有可用的硬件编码器，请选择 CPU 档位');
    return;
  }
  form.PresetId = p.id;
}

async function checkEnv(): Promise<void> {
  if (!hasApi) return;
  checking.value = true;
  try {
    // 自定义路径改动后要让它立即生效，所以这里把当前值推给主进程
    try { await api.config.set('CompressConfig', JSON.parse(JSON.stringify(form))); } catch { /* ignore */ }
    const [p, c] = await Promise.all([api.ffmpeg.presets(), api.ffmpeg.check()]);
    if (p?.ok && Array.isArray(p.data)) presets.value = p.data;
    env.value = c?.ok ? c.data : { ok: false, error: c?.error || '检测失败' };
  } catch (e: any) {
    env.value = { ok: false, error: e?.message || String(e) };
  } finally {
    checking.value = false;
  }
}

async function pickFfmpeg(): Promise<void> {
  if (!hasApi || !api?.dialog?.openFile) { ElMessage.info('当前环境不支持选择文件'); return; }
  try {
    const r: any = await api.dialog.openFile({
      title: '选择 ffmpeg.exe',
      filters: [{ name: '可执行文件', extensions: ['exe'] }],
      properties: ['openFile'],
    });
    const p = Array.isArray(r?.data) ? r.data[0] : (r?.data ?? r);
    if (p) { form.FFmpegPath = String(p); void checkEnv(); }
  } catch (e: any) {
    ElMessage.error('选择失败：' + (e?.message || e));
  }
}

/* ---------- 批量候选 ---------- */
const loadingCandidates = ref(false);
const candidates = ref<any[]>([]);
const pickedIds = ref<number[]>([]);
const minSizeMB = ref(1000);
const limit = 2000;

function formatSize(n: number): string {
  const v = Number(n || 0);
  if (!v) return '—';
  const gb = v / 1024 / 1024 / 1024;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(v / 1024 / 1024).toFixed(0)} MB`;
}

async function loadCandidates(): Promise<void> {
  if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
  loadingCandidates.value = true;
  try {
    const r: any = await api.ffmpeg.compressCandidates({ minSizeMB: minSizeMB.value, limit });
    if (!r?.ok) { ElMessage.error('查询失败：' + (r?.error || '未知错误')); candidates.value = []; return; }
    candidates.value = Array.isArray(r.data) ? r.data : [];
    if (!candidates.value.length) ElMessage.info('没有符合条件的影片');
  } catch (e: any) {
    ElMessage.error('查询异常：' + (e?.message || e));
  } finally {
    loadingCandidates.value = false;
  }
}

function onSel(rows: any[]): void {
  pickedIds.value = (rows || []).map(x => Number(x.DataID));
}

function startBatch(): void {
  if (!pickedIds.value.length) return;
  const picked = candidates.value.filter(x => pickedIds.value.includes(Number(x.DataID)));
  // 复用挂在 App.vue 的全局压缩对话框（MainView 在设置页是卸载状态）
  compressDlg.open(picked.map(x => ({
    DataID: Number(x.DataID), VID: x.VID || '', Title: x.Title || '',
    Path: String(x.Path || ''), Size: Number(x.Size || 0),
  })));
}

onMounted(() => { void checkEnv(); });
</script>

<style scoped>
.vcp { display: flex; flex-direction: column; gap: 18px; }
.block { display: flex; flex-direction: column; }
.block-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 10px; }
.block-title { font-size: var(--fs-md); font-weight: var(--fw-semibold); }
.spacer { flex: 1; }
.row { display: flex; align-items: center; gap: var(--sp-2); margin-top: 8px; flex-wrap: wrap; }
.lbl { width: 110px; flex-shrink: 0; font-size: var(--fs-base); color: var(--window-muted-fg); }
.grow { flex: 1; min-width: 200px; }
.hint { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.mt8 { margin-top: 8px; }
.gap { margin-left: 6px; }
.mono { font-family: Consolas, monospace; font-size: var(--fs-sm); word-break: break-all; }
.ver { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.src-tag { font-size: var(--fs-sm); color: var(--window-muted-fg); margin-left: 6px; }
.presets { display: flex; flex-direction: column; gap: 6px; flex: 1; min-width: 0; }
.preset-group { margin-top: 4px; }
.preset-group-title { font-size: var(--fs-sm); font-weight: var(--fw-semibold); color: var(--window-muted-fg); }
.preset-item {
  padding: 8px 10px; border: 1px solid var(--divider-color); border-radius: 8px;
  cursor: pointer; transition: border-color .15s, background .15s;
}
.preset-item:hover { border-color: var(--el-color-primary-light-5); }
.preset-item.active { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.preset-item.disabled { opacity: .5; cursor: not-allowed; }
.preset-head { display: flex; align-items: center; gap: 6px; }
.preset-name { font-size: var(--fs-base); font-weight: var(--fw-semibold); }
.preset-desc { font-size: var(--fs-sm); color: var(--window-muted-fg); margin-top: 3px; line-height: 1.5; }
.path-text { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm); }
.tip { margin-top: 10px; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }
</style>
