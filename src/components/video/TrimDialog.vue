<!--
  截断片头（去广告）对话框
  ------------------------------------------------------------
  对选中的一部 / 多部影片截掉开头 N 秒。
  - 默认「覆盖原文件」：截断后直接替换源文件（覆盖前会校验产出可播放，校验不过自动退化为另存）
  - 取消勾选则保留源文件、同目录另存一份带后缀的新文件
  - 秒数支持「预设快捷选择」（配置可增删，存到 TrimConfig），也支持临时自定义
  - 两种模式：
      copy   流拷贝：秒级完成、画质音质零损失，起点吸附到最近关键帧
      encode 重新编码：精确到指定秒，但耗时长、体积会变化
-->
<template>
  <el-dialog
    v-model="vis"
    title="截断片头（去广告）"
    width="660px"
    append-to-body
    :close-on-click-modal="false">
    <div v-if="!videos.length" class="empty">没有可处理的影片</div>

    <template v-else>
      <div class="sec">
        <div class="sec-title">截断秒数</div>
        <div class="preset-row">
          <el-tag
            v-for="s in presets"
            :key="s"
            class="preset-tag"
            :type="seconds === s ? 'primary' : 'info'"
            :effect="seconds === s ? 'dark' : 'plain'"
            closable
            @click="seconds = s"
            @close="removePreset(s)">
            {{ s }}s
          </el-tag>
        </div>
        <div class="custom-row">
          <span class="lbl">自定义</span>
          <el-input-number v-model="customSec" :min="1" :max="86400" :step="5" size="small" controls-position="right" />
          <el-button size="small" plain :disabled="presets.includes(customSec)" @click="addPreset">
            <el-icon style="margin-right:3px"><Plus /></el-icon>加入预设
          </el-button>
        </div>
        <div class="hint">
          当前：<b>{{ seconds }}s</b>
          <span v-if="mode === 'copy'">
            · 流拷贝模式为无损切割，实际起点会吸附到最近的关键帧，通常比设定值早 0~3 秒
          </span>
          <span v-else>· 重新编码模式精确到设定秒，但耗时显著更长</span>
        </div>
      </div>

      <div class="sec">
        <div class="sec-title">处理方式</div>
        <el-radio-group v-model="mode" size="small">
          <el-radio-button value="copy">流拷贝（快·无损）</el-radio-button>
          <el-radio-button value="encode">重新编码（精确·慢）</el-radio-button>
        </el-radio-group>
        <div v-if="mode === 'encode'" class="sub-row">
          <span class="lbl">画质 CRF</span>
          <el-input-number v-model="crf" :min="0" :max="51" size="small" controls-position="right" />
          <span class="tip">越小越清晰（18~23 常用），体积也会更大</span>
        </div>
        <div v-if="mode === 'encode'" class="sub-row">
          <span class="lbl">编码速度</span>
          <el-select v-model="preset" size="small" style="width:130px">
            <el-option v-for="p in PRESET_OPTIONS" :key="p" :label="p" :value="p" />
          </el-select>
          <span class="tip">越靠前越快、体积越大</span>
        </div>
        <div class="sub-row">
          <span class="lbl">并发数</span>
          <el-input-number v-model="concurrency" :min="1" :max="4" size="small" controls-position="right" />
          <span class="tip">机械硬盘建议 1；输出到另一块磁盘或 SSD 可用 2~4</span>
        </div>
      </div>

      <div class="sec">
        <div class="sec-title">输出设置</div>
        <div class="sub-row">
          <span class="lbl">覆盖原文件</span>
          <el-switch v-model="overwrite" size="small" />
          <span class="tip">{{ overwrite ? '截断后直接替换源文件（默认）' : '保留源文件，另存一份新文件' }}</span>
        </div>
        <template v-if="!overwrite">
          <div class="sub-row">
            <span class="lbl">后缀</span>
            <el-input v-model="suffix" size="small" style="width:140px" placeholder="_cut" />
            <span class="tip">{{ outputDir.trim() ? '输出到下方目录' : '新文件与源文件同目录' }}</span>
          </div>
          <div class="sub-row">
            <span class="lbl">输出目录</span>
            <el-input
              v-model="outputDir"
              size="small"
              style="flex:1;min-width:200px"
              placeholder="留空 = 与源文件同目录" />
            <el-button size="small" @click="pickOutputDir">浏览…</el-button>
            <el-button size="small" text @click="outputDir = ''">清空</el-button>
          </div>
          <div v-if="outputDir.trim()" class="hint">
            输出到：<b>{{ outputDir }}</b>
          </div>
        </template>
        <div class="sub-row">
          <span class="lbl">文件头优化</span>
          <el-switch v-model="faststart" size="small" />
          <span class="tip">仅「网络边下边播」需要；开启后 ffmpeg 会把整个文件再重写一遍，大文件耗时约翻倍</span>
        </div>
        <div v-if="overwrite" class="hint">
          覆盖模式会<b>直接替换</b>源文件；正式覆盖前程序会先用 ffprobe 校验新文件可正常播放，
          校验不过则自动改为另存一份（<b>{{ suffix || '_cut' }}</b> 后缀），不会丢失原片。
        </div>
        <div v-else-if="mode === 'copy'" class="hint">
          流拷贝只搬运数据，速度取决于磁盘：机械硬盘同盘读写通常 40~80 MB/s。
          想更快可把「输出目录」指到<b>另一块磁盘</b>（读写不争抢磁头），
          或把影片目录加入 Windows Defender 排除项（避免写入被实时扫描）。
        </div>
        <div class="preview">
          <div v-for="it in previewList" :key="it.path" class="pv-row">
            <span class="pv-src">{{ it.src }}</span>
            <el-icon class="pv-arrow"><Right /></el-icon>
            <span class="pv-dst">{{ it.dst }}</span>
          </div>
          <div v-if="videos.length > previewList.length" class="pv-more">
            …以及另外 {{ videos.length - previewList.length }} 部
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <el-button size="small" @click="vis = false">取消</el-button>
      <el-button size="small" type="primary" :disabled="!videos.length || seconds <= 0" @click="onSubmit">
        开始截断（{{ videos.length }} 部）
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Plus, Right } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { TrimCandidate } from '@/composables/use-trim-dialog';

/** 截断配置（结构与主进程 TrimConfig 一致） */
interface TrimConfigShape {
  Presets: number[];
  DefaultSeconds: number;
  Mode: 'copy' | 'encode';
  Suffix: string;
  Crf: number;
  Concurrency: number;
  Preset: string;
  Faststart: boolean;
  OutputDir: string | null;
  Overwrite: boolean;
}

/** encode 模式可选的编码速度档（越靠前越快、体积越大） */
const PRESET_OPTIONS = [
  'ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow',
];

const props = defineProps<{
  visible: boolean;
  videos: TrimCandidate[];
}>();
const emit = defineEmits<{
  'update:visible': [v: boolean];
  submitted: [];
}>();

const { api, hasApi } = useApi();

const vis = computed({
  get: () => props.visible,
  set: (v: boolean) => emit('update:visible', v),
});

const seconds = ref(90);
const customSec = ref(90);
const presets = ref<number[]>([90, 100, 120, 150]);
const mode = ref<'copy' | 'encode'>('copy');
const crf = ref(20);
const suffix = ref('_cut');
const concurrency = ref(1);
const preset = ref('veryfast');
const faststart = ref(false);
const outputDir = ref('');
/** 覆盖原文件（默认勾选）：截断后直接替换源文件 */
const overwrite = ref(true);
const submitting = ref(false);

/** 载入配置（每次打开都重新拉一次，保证与设置里的修改一致） */
async function loadConfig(): Promise<void> {
  if (!hasApi || !api?.ffmpeg?.trimConfig) return;
  try {
    const r = await api.ffmpeg.trimConfig();
    const c = (r?.data || {}) as TrimConfigShape;
    if (Array.isArray(c.Presets) && c.Presets.length) presets.value = c.Presets.slice();
    if (Number(c.DefaultSeconds) > 0) seconds.value = Number(c.DefaultSeconds);
    mode.value = c.Mode === 'encode' ? 'encode' : 'copy';
    if (typeof c.Suffix === 'string' && c.Suffix) suffix.value = c.Suffix;
    if (Number.isFinite(Number(c.Crf))) crf.value = Number(c.Crf);
    if (Number.isFinite(Number(c.Concurrency))) concurrency.value = Number(c.Concurrency);
    if (typeof c.Preset === 'string' && PRESET_OPTIONS.includes(c.Preset)) preset.value = c.Preset;
    faststart.value = !!c.Faststart;
    outputDir.value = typeof c.OutputDir === 'string' ? c.OutputDir : '';
    overwrite.value = c.Overwrite !== false; // 默认勾选
  } catch { /* 配置读取失败就用界面默认值 */ }
}

watch(() => props.visible, v => { if (v) void loadConfig(); }, { immediate: true });

function addPreset(): void {
  const n = Math.round(Number(customSec.value) || 0);
  if (n <= 0) return;
  if (!presets.value.includes(n)) presets.value = [...presets.value, n].sort((a, b) => a - b);
  seconds.value = n;
}
function removePreset(s: number): void {
  presets.value = presets.value.filter(x => x !== s);
  if (seconds.value === s) seconds.value = presets.value[0] ?? customSec.value;
}

/** 输出文件名预览：xxx.mp4 + '_cut' → xxx_cut.mp4（可输出到独立目录） */
function outputNameOf(p: string): string {
  const i = p.lastIndexOf('\\') >= 0 ? Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')) : p.lastIndexOf('/');
  const srcDir = i >= 0 ? p.slice(0, i + 1) : '';
  const dir = outputDir.value.trim() ? outputDir.value.trim() : srcDir;
  const file = i >= 0 ? p.slice(i + 1) : p;
  const dot = file.lastIndexOf('.');
  const base = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : '';
  const sep = dir && !/[\\/]$/.test(dir) ? (/\\/.test(dir) ? '\\' : '/') : '';
  return `${dir}${sep}${base}${suffix.value || '_cut'}${ext}`;
}

/** 选择输出目录：指到另一块物理磁盘可显著加快（读写不再争抢同一磁头） */
async function pickOutputDir(): Promise<void> {
  if (!hasApi || !(api as any)?.dialog?.openDirectory) return;
  try {
    const r: any = await (api as any).dialog.openDirectory({ title: '选择截断输出目录' });
    const d = r?.data;
    if (d) outputDir.value = String(d);
  } catch { /* 用户取消或不支持，忽略 */ }
}

const previewList = computed(() => props.videos.slice(0, 5).map(it => {
  const src = it.Path.split(/[\\/]/).pop() || it.Path
  const dst = overwrite.value
    ? `${src}（覆盖原文件）`
    : (outputNameOf(it.Path).split(/[\\/]/).pop() || outputNameOf(it.Path))
  return { path: it.Path, src, dst }
}));

async function persistConfig(): Promise<void> {
  if (!hasApi || !api?.ffmpeg?.setTrimConfig) return;
  try {
    await api.ffmpeg.setTrimConfig({
      Presets: presets.value.length ? presets.value : [seconds.value],
      DefaultSeconds: seconds.value,
      Mode: mode.value,
      Suffix: suffix.value,
      Crf: crf.value,
      Concurrency: concurrency.value,
      Preset: preset.value,
      Faststart: faststart.value,
      OutputDir: outputDir.value.trim() || null,
      Overwrite: overwrite.value,
    });
  } catch { /* 配置保存失败不影响任务提交 */ }
}

async function onSubmit(): Promise<void> {
  if (submitting.value) return;
  const sec = Math.round(Number(seconds.value) || 0);
  if (sec <= 0) { ElMessage.warning('请先选择或填写要截掉的秒数'); return }
  const list = props.videos
    .filter(x => !!x.Path)
    .map(x => ({
      input: x.Path,
      dataId: Number(x.DataID) || undefined,
      startSec: sec,
      mode: mode.value,
      crf: mode.value === 'encode' ? crf.value : undefined,
      preset: mode.value === 'encode' ? preset.value : undefined,
      outputSuffix: suffix.value || '_cut',
      outputDir: outputDir.value.trim() || undefined,
      faststart: faststart.value,
      overwrite: overwrite.value,
    }));
  if (!list.length) { ElMessage.warning('没有可处理的影片（缺少本地文件路径）'); return }

  submitting.value = true;
  try {
    void persistConfig();
    const r = await api.ffmpeg.trimBatch(list, concurrency.value);
    if (!r?.ok) {
      ElMessage.error(r?.error || '提交截断任务失败');
      return;
    }
    ElMessage.success(`已提交 ${list.length} 个截断任务，可在任务面板查看进度`);
    emit('submitted');
    vis.value = false;
  } catch (e: any) {
    ElMessage.error(e?.message || String(e));
  } finally {
    submitting.value = false;
  }
}
</script>

<style scoped>
.sec { margin-bottom: 14px; }
.sec-title { font-size: var(--fs-base); font-weight: var(--fw-semibold); margin-bottom: 8px; color: var(--window-fg); }
.preset-row { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-bottom: 8px; }
.preset-tag { cursor: pointer; user-select: none; }
.custom-row, .sub-row { display: flex; align-items: center; gap: var(--sp-2); margin-top: 8px; flex-wrap: wrap; }
.lbl { font-size: var(--fs-sm); color: var(--window-muted-fg); width: 52px; flex-shrink: 0; }
.tip { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.hint { margin-top: 8px; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }
.hint b { color: var(--el-color-primary); }
.preview {
  margin-top: 8px; padding: var(--sp-2) var(--sp-3); max-height: 140px; overflow: auto;
  border: 1px solid var(--divider-color, #ebeef5); border-radius: 6px;
  background: var(--tabbar-bg, rgba(127, 127, 127, 0.06));
}
.pv-row { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); padding: 2px 0; }
.pv-src { color: var(--window-muted-fg); max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pv-dst { color: var(--el-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pv-arrow { flex-shrink: 0; color: var(--window-muted-fg); }
.pv-more { font-size: var(--fs-sm); color: var(--window-muted-fg); padding-top: 4px; }
.empty { padding: 20px; text-align: center; color: var(--window-muted-fg); }
</style>
