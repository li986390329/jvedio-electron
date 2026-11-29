<!--
  播放器控制面板 VideoPlayer.vue（mpv 内核版）
  ------------------------------------------------------------
  【架构】mpv 播放内核：画面由 mpv.exe 以 --wid 嵌入播放器窗口渲染
  （FFmpeg 全格式 + 系统硬解，大文件/HEVC/QuickTime 均流畅），
  本组件运行在**透明控制层窗口**里，只负责 UI 与控制命令：
    进度条独立一行置顶；按钮行 = 时间（左）｜停止·上一曲·播放/暂停·下一曲·音量｜…｜字幕·倍速·截断·设置·全屏（右）
  能力：
    - 停止：mpv stop → **释放文件句柄**（截断/移动文件前先停，避免占用）
    - 倍速为 hover 弹出菜单（实色背景，修复深色底上看不清的问题）
    - 字幕：mpv 原生渲染（srt/vtt/ass/ssa，支持 ASS 特效），
      延迟/位置/字号/字体/颜色映射到 mpv 的 sub-* 属性，设置持久化
    - 时间轴/暂停态/音量由 mpv 属性推送驱动（主进程已对 time-pos 节流）
  降级：加载失败展示「用外部播放器打开」（emit requestExternal）。
-->
<template>
  <div
    ref="rootRef"
    class="vp-root"
    :class="{ 'is-fullscreen': isFullscreen, 'controls-hidden': isFullscreen && !controlsVisible }">
    <!-- 画面区：这里只是透明占位，真正的画面由 mpv 画在控制层窗口下面 -->
    <div class="vp-stage" @dblclick="toggleFullscreen" @mousemove="bumpControls">
      <div class="vp-video-slot" />

      <div v-if="!ready && !errorMsg && !stopped" class="vp-mask">
        <span class="vp-spinner" />
        <p>加载中…</p>
      </div>

      <div v-if="errorMsg" class="vp-mask is-error">
        <p class="err-t">{{ errorMsg }}</p>
        <p class="err-s">该格式可能不被内置播放器支持，可用外部播放器打开</p>
        <button class="vp-stop-btn is-primary" @click="emit('requestExternal')">用外部播放器打开</button>
      </div>

      <!-- 停止后的提示层：文件句柄已释放，可执行截断 / 移动 / 删除 -->
      <div v-if="stopped" class="vp-mask is-stopped">
        <div class="vp-stop-card" role="dialog" aria-label="已停止播放">
          <!-- 停止图标放进一枚圆形徽标：孤零零一个方块既不像图标也不像状态，
               有了容器才读得出「这是一个状态」而不是画面里多出来的色块 -->
          <span class="vp-stop-badge" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20">
              <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
            </svg>
          </span>
          <p class="vp-stop-t">已停止播放</p>
          <p class="vp-stop-s">视频文件已释放，可执行截断 / 移动 / 删除等操作</p>
          <!-- 【坑】这里的按钮不能用 .vp-btn —— 那是控制条上 42×42 的图标按钮，
               只有 .primary 单独覆盖了 width:auto，"关闭窗口" 这类纯文字按钮
               会被死死框在 42×42 里、文字直接溢出。停止层用自己的 .vp-stop-btn。 -->
          <div class="vp-stop-ops">
            <button class="vp-stop-btn is-primary" @click="togglePlay">重新播放</button>
            <button class="vp-stop-btn" @click="emit('close')">关闭窗口</button>
          </div>
        </div>
      </div>

      <!-- 暂停时中央大播放键 -->
      <button
        v-if="ready && !playing && !errorMsg && !stopped"
        class="vp-center"
        title="播放 (Space)"
        @click="togglePlay">
        <svg viewBox="0 0 24 24" width="42" height="42"><path fill="currentColor" d="M8 5v14l11-7z" /></svg>
      </button>

      <!-- 快进/快退提示 -->
      <div v-if="flash" class="vp-flash">{{ flash }}</div>
    </div>

    <!-- 控制条：常规时实色贴底（视频通过 video-margins 自动避让，不遮画面）；
         全屏时渐变悬浮在画面上、鼠标静止 3s 自动隐藏 -->
    <div
      ref="barRef"
      class="vp-bar"
      :class="{ hidden: !controlsVisible }"
      @mouseenter="bumpControls"
      @mouseleave="scheduleHide">
      <!-- 总进度条：独立一行置顶，与功能栏分离（参考 PotPlayer 布局） -->
      <div class="vp-row vp-seek-row">
        <input
          class="vp-seek"
          type="range"
          min="0"
          :max="duration || 0"
          step="0.1"
          :value="current"
          :disabled="!ready || !duration"
          :style="{ '--seek-pct': seekPct + '%' }"
          @input="onScrubInput"
          @change="onScrubChange" />
      </div>

      <!-- 三段式：左（时间）｜中（停止·上/下曲·音量）｜右（字幕·倍速·截断·设置·全屏） -->
      <div class="vp-row vp-ops">
        <!-- ===== 左段：时间 ===== -->
        <div class="vp-seg vp-seg-left">
          <span class="vp-time">{{ fmt(current) }} <i class="sep">/</i> {{ fmt(duration) }}</span>
        </div>

        <!-- ===== 中段：传输控制 + 音量（固定居中） ===== -->
        <div class="vp-seg vp-seg-center">
          <!-- 停止：释放视频文件占用 -->
          <button class="vp-btn" title="停止（释放视频占用）" :disabled="!ready && !playing" @click="stop">
            <svg viewBox="0 0 24 24" width="22" height="22"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" /></svg>
          </button>

          <!-- 上一曲 / 下一曲：播放记录中导航 -->
          <button class="vp-btn" title="上一个" :disabled="!hasPrev" @click="emit('prev')">
            <svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M6 5h2.5v14H6zM20 5v14L9.5 12z" /></svg>
          </button>
          <button class="vp-btn is-main" :title="playing ? '暂停 (Space)' : '播放 (Space)'" @click="togglePlay">
            <svg v-if="!playing" viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M8 5v14l11-7z" /></svg>
            <svg v-else viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
          </button>
          <button class="vp-btn" title="下一个" :disabled="!hasNext" @click="emit('next')">
            <svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M15.5 5H18v14h-2.5zM4 5v14l10.5-7z" /></svg>
          </button>

          <!-- 音量：轨道刻意做短（64px），避免过宽破坏中段居中观感 -->
          <button class="vp-btn" :title="muted ? '取消静音 (M)' : '静音 (M)'" @click="toggleMute">
            <svg v-if="!muted && volume > 0" viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z"/></svg>
            <svg v-else viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm18.5-1.5-1.4-1.4L17 9.2 14.4 6.6 13 8l2.6 2.6L13 13.2l1.4 1.4L17 12l2.6 2.6 1.4-1.4L18.4 10.4z"/></svg>
          </button>
          <input
            class="vp-vol"
            type="range"
            min="0" max="1" step="0.01"
            :value="muted ? 0 : volume"
            title="音量"
            @input="onVolumeInput" />
        </div>

        <!-- ===== 右段：功能按钮 ===== -->
        <div class="vp-seg vp-seg-right">
          <!-- 字幕开关（有字幕时点击切换显示/隐藏，无字幕时打开选择） -->
          <button
            class="vp-btn"
            :class="{ on: hasSubtitle && !subSettings.hide }"
            :title="hasSubtitle ? (subSettings.hide ? '显示字幕' : '隐藏字幕') : '加载字幕'"
            @click="onSubtitleBtn">
            <!-- 描边版字幕图标：fill 版在 22px 下会糊成一整块 -->
            <svg viewBox="0 0 24 24" width="22" height="22">
              <rect x="3" y="5" width="18" height="14" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.7" />
              <path d="M6.5 15.5h5M13.5 15.5h4M6.5 12h11" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none" />
            </svg>
          </button>

          <!-- 倍速：hover 弹出（实色底，避免看不清） -->
          <div
            class="vp-rate-wrap"
            @mouseenter="openRatePop"
            @mouseleave="closeRatePop">
            <button class="vp-pill">{{ rate }}x</button>
            <Transition name="vp-pop">
              <div v-if="ratePop" class="vp-pop">
                <button
                  v-for="r in RATES" :key="r"
                  class="vp-pop-item"
                  :class="{ active: r === rate }"
                  @click="setRate(r)">{{ r }}x</button>
              </div>
            </Transition>
          </div>

          <!-- 截断片头：交给父级（需要文件路径与关窗流程） -->
          <button class="vp-btn" title="截断片头（自动释放视频）" @click="emit('trim')">
            <el-icon :size="21"><Scissor /></el-icon>
          </button>

          <!-- 字幕设置 -->
          <button class="vp-btn" title="字幕设置" @click="showSubSettings = true">
            <el-icon :size="21"><Setting /></el-icon>
          </button>

          <button class="vp-btn" title="全屏 (F)" @click="toggleFullscreen">
            <svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>
          </button>
        </div>
      </div>
    </div>

    <!-- 远程字幕搜索面板（右键菜单/功能栏/字幕设置共用入口） -->
    <SubtitleSearchDialog
      ref="subSearchRef"
      @downloaded="onRemoteSubtitleDownloaded" />

    <!-- 字幕设置面板（设置项映射到 mpv 的 sub-* 属性） -->
    <el-dialog
      v-model="showSubSettings"
      title="字幕设置"
      width="480px"
      class="vp-sub-dialog"
      append-to-body
      :close-on-click-modal="true">
      <div class="sub-form">
        <div class="sub-sec">
          <div class="sub-sec-t">字幕选择</div>
          <div class="sub-row">
            <span class="sub-file" :title="subSettings.file || ''">
              {{ subSettings.file ? basename(subSettings.file) : '未加载字幕' }}
            </span>
            <button class="sub-btn primary" @click="pickSubtitle">添加字幕</button>
            <button class="sub-btn" @click="openSubtitleSearch">搜索远程</button>
            <button class="sub-btn" :disabled="!subSettings.file" @click="removeSubtitle">移除</button>
          </div>
          <label class="sub-check">
            <input v-model="subSettings.hide" type="checkbox" @change="persistSub" />
            隐藏字幕（保留加载，不上屏）
          </label>
        </div>

        <div class="sub-sec">
          <div class="sub-sec-t">字幕同步</div>
          <div class="sub-row">
            <button class="sub-btn" @click="nudgeDelay(-0.5)">− 0.5s</button>
            <span class="sub-delay">{{ subSettings.delay.toFixed(1) }} 秒</span>
            <button class="sub-btn" @click="nudgeDelay(0.5)">+ 0.5s</button>
            <span class="sub-hint">正数 = 字幕延后</span>
          </div>
        </div>

        <div class="sub-sec">
          <div class="sub-sec-t">字幕位置</div>
          <div class="sub-row">
            <span class="sub-hint">顶部</span>
            <input
              v-model.number="subSettings.position"
              class="sub-slider"
              type="range" min="0" max="100" step="1"
              @change="persistSub" />
            <span class="sub-hint">底部</span>
          </div>
        </div>

        <div class="sub-sec">
          <div class="sub-sec-t">文字设置</div>
          <div class="sub-row">
            <select v-model="subSettings.fontFamily" class="sub-select" @change="persistSub">
              <option v-for="f in FONTS" :key="f" :value="f">{{ f }}</option>
            </select>
            <select v-model.number="subSettings.fontSize" class="sub-select" @change="persistSub">
              <option v-for="n in FONT_SIZES" :key="n" :value="n">{{ n }}</option>
            </select>
            <input
              v-model="subSettings.color"
              class="sub-color"
              type="color"
              title="字幕颜色"
              @change="persistSub" />
          </div>
        </div>

        <div class="sub-foot">
          <button class="sub-btn" @click="resetSub">⟲ 重置</button>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Scissor, Setting } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { runActionData } from '@/composables/use-async-action';
import SubtitleSearchDialog from './SubtitleSearchDialog.vue';
import { basename, formatClock } from '@/utils/format';
import {
  loadSubtitleSettings, saveSubtitleSettings,
  DEFAULT_SUBTITLE_SETTINGS, type SubtitleSettings,
} from './subtitles';

const props = withDefaults(defineProps<{
  /** 本地文件绝对路径（mpv 直接读文件，不需要任何 URL 协议） */
  path: string;
  /** 库内 DataID（可选，仅用于记录） */
  dataId?: number | string;
  /** 库 ID（可选） */
  dbId?: number;
  /** 播放记录里是否存在上一个 / 下一个（控制上/下一曲按钮可用性） */
  hasPrev?: boolean;
  hasNext?: boolean;
  /**
   * 右侧需要给 UI 让出的宽度（px）：播放记录抽屉打开时由父级给出。
   * mpv 用 video-margin-ratio-right 把画面挤到左边 —— 抽屉是浮层，
   * 不避让的话视频就是在抽屉底下被**切掉**一条（全屏时尤其明显）。
   * 抽屉收起必须回 0，否则右侧永远缺一块。
   */
  reserveRight?: number;
}>(), {
  hasPrev: false,
  hasNext: false,
  reserveRight: 0,
});

const emit = defineEmits<{
  /** 请求用外部播放器打开（降级通路） */
  requestExternal: [];
  /** 播放结束 */
  ended: [];
  /** 上一个 / 下一个（播放记录导航，由父级切换片源） */
  prev: [];
  next: [];
  /** 截断片头（父级负责：停止 → 提交任务 → 关窗） */
  trim: [];
  /** 控制栏显隐变化（全屏时父级据此同步隐藏/展示标题栏） */
  controlsChange: [visible: boolean];
  /** 请求关闭播放器窗口（停止态提示层上的「关闭窗口」） */
  close: [];
}>();

const { api, hasApi } = useApi();

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
/** ↑ / ↓ 的音量步进（0~1 UI 值，即 10%） */
const VOLUME_STEP = 0.1;
const FONTS = ['默认', '微软雅黑', '黑体', '宋体', '楷体', 'Arial', 'Georgia'];
const FONT_SIZES = [14, 16, 18, 20, 22, 26, 30, 36];

const rootRef = ref<HTMLElement | null>(null);
const playing = ref(false);
const ready = ref(false);
/** 已停止：mpv 已 stop（文件句柄释放），再点播放会重新加载 */
const stopped = ref(false);
const current = ref(0);
const duration = ref(0);
const volume = ref(1);
const muted = ref(false);
const rate = ref(1);
const isFullscreen = ref(false);
const errorMsg = ref('');
const flash = ref('');
/** 拖动进度条期间：忽略 time-pos 推送 */
const scrubbing = ref(false);
/** ← / → 每次快退 / 快进的秒数（设置页配置，默认 5；配置缺失/非法时回退默认值） */
const seekSeconds = ref(5);
let flashTimer: any = null;

/* ==================== 字幕 ==================== */
const showSubSettings = ref(false);
const subSearchRef = ref<InstanceType<typeof SubtitleSearchDialog> | null>(null);
const subSettings = reactive<SubtitleSettings>(loadSubtitleSettings());
const hasSubtitle = computed(() => !!subSettings.file);

/** 总进度条已播放百分比，用于 CSS 变量给已播放/未播放分色 */
const seekPct = computed(() => {
  const d = duration.value || 0;
  if (!d) return 0;
  return Math.min(100, Math.max(0, (current.value / d) * 100));
});

/** 把一条字幕设置写入 mpv 属性（mpv 未运行等场景静默忽略） */
async function applySubProp(name: string, value: any): Promise<void> {
  try {
    await api?.mpv?.setProp?.({ name, value });
  } catch { /* ignore */ }
}

/** 把字幕设置同步到 mpv 的 sub-* 属性（mpv 原生渲染，ASS 特效无损） */
function applySubToMpv(): void {
  const s = subSettings;
  void applySubProp('sub-visibility', !s.hide);
  void applySubProp('sub-delay', s.delay);
  // mpv sub-pos：0=顶 100=底，与设置语义一致
  void applySubProp('sub-pos', s.position);
  // 字号：基准 22px → sub-scale 缩放系数
  void applySubProp('sub-scale', Math.max(0.3, s.fontSize / 22));
  if (s.fontFamily !== '默认') void applySubProp('sub-font', s.fontFamily);
  void applySubProp('sub-color', s.color);
}

function persistSub(): void {
  saveSubtitleSettings({ ...subSettings });
  applySubToMpv();
}

/**
 * 切换文件后把已选字幕重新注入 mpv（PV-1）：
 * 换片 / 重载时 mpv 会清空外部轨道，若不在 file-loaded 重新加载，字幕会"消失"。
 * 用重入锁避免 start-file/file-loaded 连续触发时并发注入。
 */
let subReinjecting = false;
async function reinjectSubtitle(): Promise<void> {
  if (!subSettings.file || subReinjecting) return;
  subReinjecting = true;
  try {
    await api.mpv.subtitle(subSettings.file);
    applySubToMpv(); // 同步位置/字号/颜色等属性
  } catch { /* 注入失败静默忽略 */ }
  finally { subReinjecting = false; }
}

function nudgeDelay(d: number): void {
  subSettings.delay = Math.round((subSettings.delay + d) * 10) / 10;
  persistSub();
  showFlash(`字幕 ${subSettings.delay > 0 ? '+' : ''}${subSettings.delay.toFixed(1)}s`);
}

function resetSub(): void {
  const keepFile = subSettings.file;
  Object.assign(subSettings, DEFAULT_SUBTITLE_SETTINGS, { file: keepFile });
  persistSub();
}

/** 挑选本地字幕文件 → 交给 mpv 加载（原生渲染） */
async function pickSubtitle(): Promise<void> {
  if (!hasApi || !api?.dialog?.openFile) return;
  try {
    const r: any = await api.dialog.openFile({
      title: '选择字幕文件',
      filters: [{ name: '字幕文件', extensions: ['srt', 'vtt', 'ass', 'ssa'] }, { name: '所有文件', extensions: ['*'] }],
    });
    if (r?.ok && r.data) {
      const file = String(r.data);
      subSettings.file = file;
      subSettings.hide = false;
      persistSub();
      try {
        await api.mpv.subtitle(file);
        ElMessage.success(`已加载字幕：${basename(file)}`);
      } catch {
        ElMessage.error('字幕加载失败');
      }
    }
  } catch (e: any) {
    ElMessage.error(String(e?.message || e));
  }
}

function removeSubtitle(): void {
  subSettings.file = '';
  subSettings.hide = true;
  persistSub();
}

function onSubtitleBtn(): void {
  if (hasSubtitle.value) {
    subSettings.hide = !subSettings.hide;
    persistSub();
  } else {
    // 无字幕：默认打开远程搜索面板（本地文件在面板/设置里仍可选）
    openSubtitleSearch();
  }
}

/** 远程字幕搜索面板（功能栏/右键菜单/字幕设置共用入口） */
function openSubtitleSearch(): void {
  if (!props.path) {
    ElMessage.warning('没有正在播放的本地视频');
    return;
  }
  subSearchRef.value?.open(props.path);
}

/** 远程字幕下载完成：挂载 mpv + 持久化（与视频同目录同基名，下次播放 --sub-auto=all 自动加载） */
async function onRemoteSubtitleDownloaded(file: string): Promise<void> {
  subSettings.file = file;
  subSettings.hide = false;
  persistSub();
  try {
    await api.mpv.subtitle(file);
    ElMessage.success(`字幕已下载并加载：${basename(file)}（已保存到视频同目录）`);
  } catch {
    ElMessage.success(`字幕已下载：${basename(file)}（下次播放自动加载）`);
  }
}

/* ==================== 播放控制 ==================== */
/** 时间轴刻度必须等宽：小时恒补零，否则播到 1 小时后整条会左右跳动 */
function fmt(sec: number): string {
  return formatClock(sec, 'always');
}

function showFlash(text: string): void {
  flash.value = text;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flash.value = ''; }, 700);
}

/** 重新加载当前文件（停止后再播） */
async function reload(): Promise<void> {
  if (!hasApi || !api?.mpv?.load || !props.path) return;
  stopped.value = false;
  errorMsg.value = '';
  try {
    const r: any = await api.mpv.load({
      path: props.path,
      dataId: props.dataId ? Number(props.dataId) : 0,
      dbId: props.dbId || 0,
    });
    if (r && r.ok === false) errorMsg.value = r.error || 'mpv 加载失败';
  } catch (e: any) {
    errorMsg.value = String(e?.message || e);
  }
}

/**
 * 主动拉取 mpv 当前状态（UI 挂载后必须调一次）。
 * ------------------------------------------------------------------
 * observe_property 只在值**变化**时推送，而 mpv 默认就是 pause=false；
 * 再加上控制层 overlay 窗口是在 mpv 启动**之后**才创建的，
 * 启动阶段那批"初始值推送"没有接收方、被直接丢弃。
 * 结果就是：画面明明在播，中间却一直挂着那个大播放键。
 */
async function pullState(): Promise<void> {
  if (!hasApi || !api?.mpv?.state) return;
  try {
    const r: any = await api.mpv.state();
    const d = r?.data;
    if (!d) return;
    if (typeof d.paused === 'boolean') playing.value = !d.paused;
    if (typeof d.volume === 'number') volume.value = Math.min(1, Math.max(0, d.volume / 100));
    if (typeof d.mute === 'boolean') muted.value = d.mute;
    if (typeof d.speed === 'number') rate.value = d.speed;
    if (typeof d.timePos === 'number') current.value = d.timePos;
    if (typeof d.duration === 'number' && d.duration > 0) {
      duration.value = d.duration;
      ready.value = true;
    }
  } catch { /* mpv 未运行等场景静默忽略 */ }
}

function togglePlay(): void {
  if (!hasApi || !api?.mpv) return;
  // 停止后重新播放：mpv 已 stop，需要重新 loadfile
  if (stopped.value) { void reload(); return; }
  void api.mpv.toggle();
}

/** 停止：释放媒体句柄（此后文件可被截断 / 移动 / 删除） */
function stop(): void {
  if (!hasApi || !api?.mpv) return;
  void api.mpv.stop();
  playing.value = false;
  ready.value = false;
  current.value = 0;
  stopped.value = true;
  showFlash('已停止');
}

/**
 * 清掉上一部片子的「终态」：已停止蒙层 / 错误提示 / 旧进度。
 * ------------------------------------------------------------------
 * 【坑】stopped 只在 stop() 里置 true、在 togglePlay()→reload() 里复位，
 * 而「从主窗口再点一次播放」走的是父级 loadSrc() → mpv.load，两个函数都不经过 ——
 * 于是新片子已经在播了，画面上还挂着「已停止播放」那层（提示一直不消失）。
 * 所以复位必须挂在「换片」和「mpv 真的加载了文件」这两个信号上，而不是某个按钮。
 */
function resetPlaybackState(): void {
  stopped.value = false;
  errorMsg.value = '';
  ready.value = false;
  playing.value = false;
  current.value = 0;
  duration.value = 0;
  // 【字幕串载修复】换片时检查持久化的字幕路径：文件基名以新视频基名开头
  // （下载命名即 视频基名.语言.ext）才保留 —— 否则是上一个视频的字幕，清掉。
  // 只清渲染层状态与 UI；mpv 侧由 loadfile 的 external-files= 兜底。
  const newPath = props.path || '';
  const prevSub = subSettings.file;
  if (prevSub) {
    const newBase = (newPath || '').replace(/\.[^.]*$/, '').trim();
    const subName = basename(prevSub);
    if (!newBase || !subName.toLowerCase().startsWith(newBase.toLowerCase())) {
      subSettings.file = '';
      subSettings.hide = true;
      persistSub();
    }
  }
}
// 换片即复位（父级 path 变化：点播放记录 / player:open / 自动接下一段）
watch(() => props.path, resetPlaybackState);

/**
 * 读取快捷键配置（静默）。
 * ConfigService.read 会把新增键补进老配置，这里再兜一层范围校验：
 * 配置缺失 / 手工改坏时回退 5 秒，不让快进步长变成 undefined / NaN。
 * 窗口重新获得焦点时也重读：设置页改完秒数切回播放器即可生效。
 */
async function loadPlayerConfig(): Promise<void> {
  if (!hasApi || !api?.config?.get) return;
  const cfg = await runActionData<{ PlayerSeekSeconds?: number }>(
    () => api.config.get('WindowConfig.Settings'),
    { silent: true },
  );
  const sec = Number(cfg?.PlayerSeekSeconds);
  if (Number.isFinite(sec) && sec >= 1 && sec <= 120) seekSeconds.value = Math.round(sec);
}

function seekBy(delta: number): void {
  if (!hasApi || !api?.mpv || !duration.value || stopped.value) return;
  void api.mpv.seek(delta, 'relative');
  showFlash(`${delta > 0 ? '+' : ''}${delta}s`);
}

function toggleMute(): void {
  if (!hasApi || !api?.mpv) return;
  void api.mpv.mute(!muted.value);
}

/**
 * 设置音量（UI 0~1 → mpv 0~100）。
 * 【坑】原来键盘 / 滑杆把 muted 置回 false 却没通知 mpv，mpv 侧仍保持 mute，
 * 表现为「图标显示有声、实际没声」；升音量时显式下发 mute(false)。
 */
function applyVolume(v: number, unmuteOnRaise = false): void {
  if (!hasApi || !api?.mpv) return;
  const nv = Math.min(1, Math.max(0, Math.round(v * 100) / 100));
  volume.value = nv;
  if (nv === 0) {
    muted.value = true;
  } else if (unmuteOnRaise && muted.value) {
    muted.value = false;
    void api.mpv.mute(false);
  }
  // UI 是 0~1，mpv 是 0~100
  void api.mpv.volume(Math.round(nv * 100));
}

function onVolumeInput(e: Event): void {
  const val = Number((e.target as HTMLInputElement).value);
  applyVolume(val, true);
}

/* ---------- 倍速：hover 弹出 ---------- */
const ratePop = ref(false);
let ratePopTimer: any = null;
function openRatePop(): void {
  clearTimeout(ratePopTimer);
  ratePop.value = true;
}
function closeRatePop(): void {
  clearTimeout(ratePopTimer);
  ratePopTimer = setTimeout(() => { ratePop.value = false; }, 150);
}
function setRate(r: number): void {
  rate.value = r;
  if (hasApi && api?.mpv) void api.mpv.speed(r);
  ratePop.value = false;
}

/* ---------- 全屏：全屏的是播放器主窗口（画面在它上面），不是本控制层 ---------- */
function toggleFullscreen(): void {
  if (hasApi && (api.window as any)?.toggleFullScreen) {
    void (api.window as any).toggleFullScreen();
  }
}

/* ---------- 控制栏显隐：全屏时鼠标静止 3s 自动隐藏 ---------- */
const controlsVisible = ref(true);
let idleTimer: any = null;

/** 鼠标活动 / 悬停控制栏：显示并重置计时 */
function bumpControls(): void {
  controlsVisible.value = true;
  if (isFullscreen.value) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      // 仅在「全屏 + 正在播放」时隐藏；暂停时常驻（方便操作）
      if (isFullscreen.value && playing.value) controlsVisible.value = false;
    }, 3000);
  } else {
    clearTimeout(idleTimer);
  }
}
/** 移出控制栏：全屏下重新进入 3s 倒计时 */
function scheduleHide(): void {
  if (!isFullscreen.value) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (isFullscreen.value && playing.value) controlsVisible.value = false;
  }, 3000);
}

/* ---------- 进度条 ---------- */
function onScrubInput(e: Event): void {
  scrubbing.value = true;
  current.value = Number((e.target as HTMLInputElement).value);
}
function onScrubChange(e: Event): void {
  const t = Number((e.target as HTMLInputElement).value);
  current.value = t;
  scrubbing.value = false;
  if (hasApi && api?.mpv) void api.mpv.seek(t, 'absolute');
}

/* ---------- 键盘快捷键 ---------- */
/**
 * 输入框 / 下拉 / 其它 range（如字幕位置条）保留原生键盘行为；
 * 播放器自己的进度条 / 音量条则要交给下面的快捷键 ——
 * 否则焦点在 range 上时被浏览器按 step 消费（进度 0.1 秒、音量 0.01），
 * 表现就是「点过进度条后左右键只走一点点」。
 */
function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const input = el as HTMLInputElement;
  if (input.type === 'range') {
    return !(input.classList.contains('vp-seek') || input.classList.contains('vp-vol'));
  }
  return true;
}

function onKey(e: KeyboardEvent): void {
  if (isTypingTarget(e.target)) return;
  switch (e.key) {
    case ' ': e.preventDefault(); togglePlay(); break;
    case 'ArrowLeft': e.preventDefault(); seekBy(-seekSeconds.value); break;
    case 'ArrowRight': e.preventDefault(); seekBy(seekSeconds.value); break;
    case 'ArrowUp':
      e.preventDefault();
      applyVolume(volume.value + VOLUME_STEP, true);
      showFlash(`音量 ${Math.round(volume.value * 100)}%`);
      break;
    case 'ArrowDown':
      e.preventDefault();
      applyVolume(volume.value - VOLUME_STEP);
      showFlash(`音量 ${Math.round(volume.value * 100)}%`);
      break;
    case 'm': case 'M': toggleMute(); break;
    case 'f': case 'F': toggleFullscreen(); break;
    case 'Escape': if (isFullscreen.value) toggleFullscreen(); break;
  }
}

/** 重新聚焦播放器时重读快捷键设置（设置页改完不必重开播放器） */
function onWindowFocus(): void {
  void loadPlayerConfig();
}

/* ---------- 生命周期 ---------- */
let unsubProp: (() => void) | null = null;
let unsubState: (() => void) | null = null;
let unsubEvent: (() => void) | null = null;
/** 初始状态拉取的重试定时器（控制层可能先于 mpv 就绪） */
let stateRetryTimers: any[] = [];
/** 就绪兜底计时：长时间收不到状态就给提示，避免永远转圈 */
let readyTimer: any = null;

onMounted(() => {
  window.addEventListener('keydown', onKey);
  window.addEventListener('focus', onWindowFocus);
  window.addEventListener('mousemove', onWindowMouseMove);
  void loadPlayerConfig();

  // mpv 属性推送驱动 UI（主进程已对 time-pos 节流到约 4Hz，无渲染压力）
  if (hasApi && api?.mpv?.onProp) {
    unsubProp = api.mpv.onProp(({ name, value }: { name: string; value: any }) => {
      switch (name) {
        case 'time-pos':
          if (!scrubbing.value) current.value = Number(value) || 0;
          break;
        case 'duration':
          duration.value = Number(value) || 0;
          if (duration.value > 0) ready.value = true;
          break;
        case 'pause':
          playing.value = !value;
          //  resumed：mpv 明确在播了，停止态/错误态必须让位（兜住 resetPlaybackState 漏掉的路径）
          if (!value) { stopped.value = false; errorMsg.value = ''; }
          bumpControls();
          break;
        case 'volume':
          volume.value = Math.min(1, Math.max(0, (Number(value) || 0) / 100));
          break;
        case 'mute':
          muted.value = !!value;
          break;
        case 'speed':
          rate.value = Number(value) || 1;
          break;
        case 'eof-reached':
          if (value) {
            playing.value = false;
            emit('ended');
          }
          break;
      }
    });
  }
  // 播放器主窗口的全屏状态（全屏的是 playerWin，本窗口只是控制层）
  if (hasApi && api?.window?.onStateChange) {
    unsubState = api.window.onStateChange((s: any) => {
      if (s && typeof s.fullscreen === 'boolean') isFullscreen.value = s.fullscreen;
    });
  }
  // mpv 事件：文件一旦打开完成就认定为就绪，并同步一次真实状态
  // （此时 pause/volume 等才真正落到新片源上，避免沿用上一个文件的状态）
  if (hasApi && api?.mpv?.onEvent) {
    unsubEvent = api.mpv.onEvent((ev: any) => {
      const n = String(ev?.event || '');
      if (n === 'file-loaded' || n === 'start-file') {
        // mpv 真的把文件打开了：上一部片子留下的「已停止 / 加载失败」在这里一并清掉
        stopped.value = false;
        errorMsg.value = '';
        ready.value = true;
        void pullState();
        updateVideoMargin();
        // 文件真正打开完成后，重新注入此前已选字幕（换片会清空外部轨道，PV-1）
        if (n === 'file-loaded') void reinjectSubtitle();
      }
    });
  }
  // 初始化全屏态（窗口复用场景：可能已经处于全屏）
  if (hasApi && (api.window as any)?.isFullScreen) {
    (api.window as any).isFullScreen()
      .then((v: any) => { isFullscreen.value = !!v; })
      .catch(() => { /* ignore */ });
  }
  // 【初始状态同步】必须主动拉一次，否则会出现"画面在播 / 中间挂着播放键"
  void pullState();
  // 控制层窗口可能比 mpv 更早就绪（首次拉取时 mpv 还没起来），补几次重试兜住这个竞态
  stateRetryTimers = [400, 1200, 2600].map((ms) =>
    setTimeout(() => { if (!ready.value) void pullState(); }, ms)
  );
  // 已有字幕设置时同步到 mpv（组件重建 / 窗口复用场景）
  applySubToMpv();

  // 兜底：20 秒仍未就绪→提示，避免永远转圈（可用外部播放器兜底）
  readyTimer = setTimeout(() => {
    if (!ready.value && !errorMsg.value && !stopped.value) {
      errorMsg.value = '加载超时：未收到播放状态，可用外部播放器打开';
    }
  }, 20000);

  // 视频避让：底部/顶部给控制栏与标题栏，右侧给播放记录抽屉（抽屉由父级告知宽度）。
  // 尺寸/全屏/栏显隐/抽屉占位变化都要重算。
  watch(isFullscreen, updateVideoMargin);
  watch(controlsVisible, updateVideoMargin);
  watch(() => props.reserveRight, updateVideoMargin);
  // 控制栏显隐同步给父级：全屏时标题栏要跟着一起隐藏/展示
  watch(controlsVisible, (v) => emit('controlsChange', v));
  if (barRef.value && typeof ResizeObserver !== 'undefined') {
    barResizeOb = new ResizeObserver(() => updateVideoMargin());
    barResizeOb.observe(barRef.value);
  }
  window.addEventListener('resize', updateVideoMargin);
  updateVideoMargin();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('focus', onWindowFocus);
  window.removeEventListener('mousemove', onWindowMouseMove);
  window.removeEventListener('resize', updateVideoMargin);
  stateRetryTimers.forEach((t) => clearTimeout(t));
  stateRetryTimers = [];
  unsubProp?.();
  unsubState?.();
  unsubEvent?.();
  clearTimeout(readyTimer);
  clearTimeout(flashTimer);
  clearTimeout(ratePopTimer);
  clearTimeout(idleTimer);
  barResizeOb?.disconnect();
});

/** 全屏下任何鼠标移动都唤醒控制栏（监听在 window 上，画面外移动也生效） */
function onWindowMouseMove(): void {
  // 【坑】只在「已隐藏」时才唤醒，会漏掉「还没隐藏但鼠标一直在动」的情况：
  // 那期间 idleTimer 从不被重置，3s 一到照常隐藏，刚显示又立刻收起来回跳。
  // 改成只要在全屏里动鼠标就重置计时，隐藏只发生在「真的不动」之后。
  if (isFullscreen.value) bumpControls();
}

/* ---------- 视频区域避让控制栏 ----------
 * mpv 画面默认铺满整个窗口，非全屏时控制栏是实色贴底条，会把画面底部盖掉一块。
 * 用 mpv 的 video-margin-ratio-bottom（0~1，占窗口高度比例）让视频自动避开控制栏；
 * 全屏时控制栏是悬浮渐变条 + 定时消失，画面应铺满 → 上下边距归 0。
 * 右侧不同：播放记录抽屉是全屏里唯一「真占地方」的浮层，它在的时候画面必须让位，
 * 否则右侧就是被**切掉**而不是被盖住（看片时右侧永远缺一条，很刺眼）。
 * 【坑】属性名曾误写成 video-margins-b（mpv 里不存在该属性，会被 property not found
 *      直接拒绝），画面因此从未避让过 —— 正确名称见 mpv --list-options。 */
const barRef = ref<HTMLElement | null>(null);
let lastMarginB = -1;
let lastMarginT = -1;
let lastMarginR = -1;
let barResizeOb: ResizeObserver | null = null;

function updateVideoMargin(): void {
  if (!hasApi || !api?.mpv?.setProp) return;
  const wh = window.innerHeight;
  const ww = window.innerWidth;
  let bottom = 0;
  let top = 0;
  if (!isFullscreen.value && wh > 0) {
    // 底部：让给实色功能栏（非全屏时它不悬浮，视频必须避让，否则下半截被吃掉）
    if (controlsVisible.value && barRef.value) {
      bottom = Math.min(0.6, barRef.value.offsetHeight / wh);
    }
    // 顶部：让给标题栏（同样是非全屏时的实色/渐变条）
    const tb = document.querySelector('.title-bar') as HTMLElement | null;
    if (tb) top = Math.min(0.3, tb.offsetHeight / wh);
  }
  // 右侧：抽屉占位时才避让。**不受全屏限制** —— 全屏里抽屉同样在画面上
  let right = 0;
  if (props.reserveRight > 0 && ww > 0) right = Math.min(0.6, props.reserveRight / ww);
  if (Math.abs(bottom - lastMarginB) >= 0.001) {
    lastMarginB = bottom;
    void api.mpv.setProp({ name: 'video-margin-ratio-bottom', value: bottom });
  }
  if (Math.abs(top - lastMarginT) >= 0.001) {
    lastMarginT = top;
    void api.mpv.setProp({ name: 'video-margin-ratio-top', value: top });
  }
  if (Math.abs(right - lastMarginR) >= 0.001) {
    lastMarginR = right;
    void api.mpv.setProp({ name: 'video-margin-ratio-right', value: right });
  }
}

/** 供父级使用：停止释放文件、读取当前播放时间（截断预填）、播放/暂停与设置入口（右键菜单用） */
defineExpose({
  stop,
  togglePlay,
  toggleFullscreen,
  /** 父级重新 mpv.load 前调用：清掉「已停止」等上一部片子留下的终态 */
  resetPlaybackState,
  /** 父级浮层（播放记录抽屉）上鼠标活动时调用：全屏下别让控制栏/抽屉自己收掉 */
  bumpControls,
  openSubtitleSettings: () => { showSubSettings.value = true; },
  openSubtitleSearch: () => { openSubtitleSearch(); },
  get currentTime(): number {
    return current.value;
  },
  get durationSec(): number {
    return duration.value;
  },
});
</script>

<style scoped>
.vp-root {
  /* 播放器是恒暗界面（底下就是视频画面），亮色主题也不该跟着翻白，
     因此这里自建一套局部色板，而不是引用 --window-* 主题变量。
     收在这里而不是散在各处写死十六进制：改一处即可整体调色。 */
  --vp-fg:        #eaeaea;
  --vp-fg-dim:    #d2d2d6;
  --vp-fg-mute:   #a1a1a8;
  --vp-surface:   #161618;
  --vp-line:      #2c2c30;
  --vp-track:     #3a3a40;
  --vp-pop-bg:    #232327;
  --vp-pop-line:  #3f3f46;

  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  /* 【mpv 架构】本组件运行在透明控制层窗口里：背景必须全透明，
     否则会挡住下面 mpv 渲染的画面 */
  background: transparent;
  color: var(--vp-fg);
  user-select: none;
  /* 控制条要按播放器窗口自身的宽度收缩，而不是视口宽度（独立窗口 ≠ 浏览器视口） */
  container: vp / inline-size;
}
.vp-root.is-fullscreen { background: transparent; }

.vp-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  isolation: isolate;
}
/* 画面占位：透明，让出整个区域给 mpv */
.vp-video-slot {
  position: absolute;
  inset: 0;
  background: transparent;
  pointer-events: none;
}

/* 遮罩：加载中 / 错误 / 已停止 */
.vp-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  background: rgba(0, 0, 0, .55);
  font-size: var(--fs-base);
  z-index: 6;
}
.vp-mask p { margin: 0; }
.vp-mask.is-error .err-t { font-size: var(--fs-md); font-weight: var(--fw-semibold); }
.vp-mask.is-error .err-s { font-size: var(--fs-sm); color: var(--vp-fg-mute); }

/* 停止态：提示做成一张卡片，并给出「重新播放 / 关闭窗口」两个出口。
   原来只有一行文字 + 一个按钮，用户停在画面上既不知道还能干什么、
   也没有体面的退出方式（只能去点系统关闭）。 */
.vp-mask.is-stopped { background: rgba(0, 0, 0, .58); }
.vp-stop-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  /* 徽标 → 标题 → 说明 → 按钮：逐级拉开间距，让「标题与说明是一段话、
     按钮是另一类东西」这个层次看得出来（此前统一 8px，四行挤成一坨） */
  gap: var(--sp-2);
  max-width: 380px;
  padding: var(--sp-6) var(--sp-7);
  border: 1px solid rgba(255, 255, 255, .10);
  border-radius: var(--r-lg);
  /* 实色：卡片压在视频画面上，半透明会被亮画面吃掉 */
  background: rgba(20, 20, 24, .93);
  box-shadow: 0 18px 48px rgba(0, 0, 0, .52);
  text-align: center;
  animation: vp-stop-in var(--dur-base) var(--ease-decelerate);
}
@keyframes vp-stop-in {
  from { opacity: 0; transform: translateY(10px) scale(.98); }
  to   { opacity: 1; transform: none; }
}
/* 状态徽标：低对比的圆形底盘 + 停止方块，比裸露的方块更像「状态」 */
.vp-stop-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px; height: 44px;
  margin-bottom: var(--sp-1);
  border-radius: 50%;
  color: var(--vp-fg-mute);
  background: rgba(255, 255, 255, .07);
  border: 1px solid rgba(255, 255, 255, .10);
}
.vp-stop-t {
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
}
.vp-stop-s {
  font-size: var(--fs-sm);
  color: var(--vp-fg-mute);
  line-height: var(--lh-normal);
  /* 说明文字最长，限宽让它自然折成两行而不是顶到卡片边缘 */
  max-width: 300px;
}
.vp-stop-ops {
  display: flex;
  gap: var(--sp-2);
  margin-top: var(--sp-3);
  flex-wrap: wrap;
  justify-content: center;
}
/* 停止层的按钮：宽度由文字决定（不再是 42×42 的图标方框），
   主次两个出口样式区分开 —— 主操作实色、次操作描边，一眼看出哪个是推荐动作 */
.vp-stop-btn {
  height: 34px;
  padding: 0 var(--sp-5);
  border-radius: var(--r-md);
  border: 1px solid rgba(255, 255, 255, .16);
  background: transparent;
  color: var(--vp-fg);
  font-family: inherit;
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    transform var(--dur-fast) var(--ease-accelerate);
}
.vp-stop-btn:hover { background: rgba(255, 255, 255, .10); }
.vp-stop-btn:active { transform: scale(.97); }
.vp-stop-btn.is-primary {
  border-color: transparent;
  background: var(--el-color-primary, #409eff);
  color: #fff;
}
.vp-stop-btn.is-primary:hover { background: var(--el-color-primary-light-3, #79bbff); }
.vp-stop-btn:focus-visible {
  outline: 2px solid var(--el-color-primary, #409eff);
  outline-offset: 2px;
}

.vp-spinner {
  width: 26px; height: 26px;
  border: 3px solid rgba(255, 255, 255, .25);
  border-top-color: #fff;
  border-radius: 50%;
  animation: vp-spin .8s linear infinite;
}
@keyframes vp-spin { to { transform: rotate(360deg); } }

.vp-center {
  position: absolute;
  width: 78px; height: 78px;
  border-radius: 50%;
  border: none;
  background: rgba(0, 0, 0, .5);
  color: #fff;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
  box-shadow: 0 8px 28px rgba(0, 0, 0, .35);
  transition:
    background var(--dur-fast) var(--ease-standard),
    transform var(--dur-base) var(--ease-spring);
  z-index: 7;
}
.vp-center:hover { background: rgba(0, 0, 0, .72); transform: scale(1.06); }
.vp-center:active { transform: scale(.94); }
.vp-center:focus-visible {
  outline: 2px solid var(--el-color-primary, #409eff);
  outline-offset: 3px;
}

.vp-flash {
  position: absolute;
  top: 18px; left: 50%;
  transform: translateX(-50%);
  padding: 5px var(--sp-4);
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, .6);
  font-size: var(--fs-base);
  pointer-events: none;
  z-index: 8;
  /* 提示条是「出现 → 停留 → 消失」的短生命周期元素，入场不做动画会显得硬弹出来。
     注意 translateX(-50%) 必须写进关键帧：animation 的 transform 会整条覆盖元素上的
     transform，漏写会让提示条瞬间跳到左边再弹回中间。 */
  animation: vp-flash-in var(--dur-base) var(--ease-decelerate);
}
@keyframes vp-flash-in {
  from { opacity: 0; transform: translateX(-50%) translateY(-8px); }
  to   { opacity: 1; transform: translateX(-50%) translateY(0); }
}

/* ====== 控制条：进度条置顶 + 三段式按钮行（左时间｜中传输+音量｜右功能） ====== */
.vp-bar {
  flex: 0 0 auto;
  padding: var(--sp-3) var(--sp-4);
  background: var(--vp-surface);            /* 实色底：控件不与画面混色，倍速弹窗清晰 */
  border-top: 1px solid var(--vp-line);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
/* 全屏：控制栏悬浮在画面上（渐变半透明底），3s 无操作自动滑出隐藏 */
.vp-root.is-fullscreen .vp-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  /* 全屏：控制栏悬浮在画面之上，背景全透明（只有一层很淡的渐变保证按钮可读） */
  background: linear-gradient(to top, rgba(0, 0, 0, .55), rgba(0, 0, 0, .18) 62%, transparent);
  border-top: none;
  backdrop-filter: none;
  z-index: 15;
  transition: opacity .25s ease, transform .25s ease;
}
.vp-root.is-fullscreen .vp-bar.hidden {
  opacity: 0;
  transform: translateY(100%);
  pointer-events: none;
}
/* 全屏且控制栏隐藏时连光标一起隐藏 */
.vp-root.is-fullscreen.controls-hidden { cursor: none; }
.vp-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.vp-ops { gap: 5px; }
.vp-gap { flex: 1 1 auto; }
.sep { font-style: normal; opacity: .5; }

/* 进度条独立一行：置顶、全宽，thumb 加大便于拖拽。
   已播放段用主题色，未播放段用灰色，通过 --seek-pct 动态分色 */
.vp-seek-row {
  width: 100%;
  padding: 0 2px;
}
.vp-seek {
  --seek-pct: 0%;
  width: 100%;
  height: 5px;
  border-radius: var(--r-full);
  -webkit-appearance: none;
  appearance: none;
  background: linear-gradient(to right,
    var(--el-color-primary, #409eff) 0%,
    var(--el-color-primary, #409eff) var(--seek-pct),
    var(--vp-track) var(--seek-pct),
    var(--vp-track) 100%);
  outline: none;
  cursor: pointer;
  /* 悬停时轨道变粗：把「这条可以拖」说得更清楚，同时给拖拽一个更宽的命中区。
     只动 height，range 的 thumb 会自行居中，不需要额外校正。 */
  transition: height var(--dur-fast) var(--ease-standard);
}
.vp-seek:hover,
.vp-seek:focus-visible { height: 8px; }
.vp-seek::-webkit-slider-thumb { width: 14px; height: 14px; }
.vp-seek::-moz-range-track {
  height: 5px;
  border-radius: 3px;
  background: linear-gradient(to right,
    var(--el-color-primary, #409eff) 0%,
    var(--el-color-primary, #409eff) var(--seek-pct),
    var(--vp-track) var(--seek-pct),
    var(--vp-track) 100%);
}
.vp-seek::-moz-range-thumb { width: 14px; height: 14px; }

/* 三段式：左右等宽(flex:1)夹住中段，使中段始终视觉居中 */
.vp-seg {
  display: flex;
  align-items: center;
  min-width: 0;
}
.vp-seg-left { flex: 1 1 0; gap: var(--sp-3); justify-content: flex-start; }
.vp-seg-center { flex: 0 0 auto; gap: var(--sp-1); }
.vp-seg-right { flex: 1 1 0; gap: var(--sp-1); justify-content: flex-end; }

.vp-time {
  font-size: var(--fs-base);
  font-variant-numeric: tabular-nums;
  color: var(--vp-fg-dim);
  white-space: nowrap;
  flex: 0 0 auto;
}

/* 音量轨道刻意短，避免过宽破坏中段居中观感 */
.vp-vol { width: 64px; flex: 0 0 auto; height: 4px; }

/* range 统一样式（seek 单独用渐变分色，vol 保持纯色短轨道） */
.vp-vol {
  -webkit-appearance: none;
  appearance: none;
  border-radius: 3px;
  background: var(--vp-track);
  outline: none;
  cursor: pointer;
}
.vp-seek::-webkit-slider-thumb, .vp-vol::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px; height: 14px;
  border-radius: 50%;
  background: var(--el-color-primary, #409eff);
  cursor: pointer;
  /* 常态只露出实心圆点；悬停/拖拽时长出一圈主色光环，手指/光标的位置一眼可见。
     slider thumb 上不做 transform（各内核支持不一），只用 box-shadow —— 它不参与布局。 */
  box-shadow: 0 0 0 0 rgba(64, 158, 255, 0);
  transition: box-shadow var(--dur-fast) var(--ease-standard);
}
.vp-seek:hover::-webkit-slider-thumb,
.vp-seek:focus-visible::-webkit-slider-thumb,
.vp-vol:hover::-webkit-slider-thumb {
  box-shadow: 0 0 0 5px rgba(64, 158, 255, .24);
}
.vp-seek::-moz-range-thumb, .vp-vol::-moz-range-thumb {
  width: 14px; height: 14px; border: none;
  border-radius: 50%;
  background: var(--el-color-primary, #409eff);
  cursor: pointer;
  box-shadow: 0 0 0 0 rgba(64, 158, 255, 0);
  transition: box-shadow var(--dur-fast) var(--ease-standard);
}
.vp-seek:hover::-moz-range-thumb,
.vp-vol:hover::-moz-range-thumb { box-shadow: 0 0 0 5px rgba(64, 158, 255, .24); }

.vp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 42px; height: 42px;
  border: none;
  border-radius: var(--r-md);
  background: transparent;
  color: var(--vp-fg);
  cursor: pointer;
  /* 按下时轻缩一下：看不见画面的纯图标按钮，按压反馈是唯一的「我按到了」确认 */
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    transform var(--dur-fast) var(--ease-accelerate);
  flex: 0 0 auto;
}
/* 播放/暂停是主操作，稍大一圈便于定位 */
.vp-btn.is-main { width: 48px; height: 48px; }
.vp-btn:hover:not(:disabled) { background: rgba(255, 255, 255, .14); }
.vp-btn:active:not(:disabled) { transform: scale(.9); }
.vp-btn:disabled { opacity: .35; cursor: default; }
.vp-btn.on { color: var(--el-color-primary, #409eff); }
.vp-btn:focus-visible {
  outline: 2px solid var(--el-color-primary, #409eff);
  outline-offset: -3px;
}
.vp-btn.primary {
  width: auto;
  padding: var(--sp-2) var(--sp-5);
  background: var(--el-color-primary, #409eff);
  color: #fff;
  font-size: var(--fs-base);
}

/* 倍速：胶囊 + hover 弹出（实色底） */
.vp-rate-wrap { position: relative; flex: 0 0 auto; }
.vp-pill {
  height: 34px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--vp-pop-line);
  background: var(--vp-pop-bg);
  color: var(--vp-fg);
  font-size: var(--fs-base);
  cursor: pointer;
  white-space: nowrap;
}
.vp-pill:hover { border-color: var(--el-color-primary, #409eff); color: var(--el-color-primary, #409eff); }
.vp-pop {
  position: absolute;
  bottom: 40px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  padding: 4px;
  border-radius: 8px;
  background: var(--vp-pop-bg);           /* 实色：修复倍速弹窗看不清 */
  border: 1px solid var(--vp-pop-line);
  box-shadow: 0 6px 20px rgba(0, 0, 0, .5);
  z-index: 20;
  min-width: 72px;
}
.vp-pop-item {
  border: none;
  background: transparent;
  color: var(--vp-fg-dim);
  font-size: var(--fs-sm);
  padding: var(--sp-2) var(--sp-5);
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.vp-pop-item:hover { background: rgba(255, 255, 255, .1); }
.vp-pop-item.active { color: var(--el-color-primary, #409eff); font-weight: var(--fw-bold); }
.vp-pop-enter-active, .vp-pop-leave-active { transition: opacity .12s, transform .12s; }
.vp-pop-enter-from, .vp-pop-leave-to { opacity: 0; transform: translateX(-50%) translateY(4px); }

/* ====== 字幕设置面板 ======
   弹窗 append-to-body 后挂在 body 上，但它仍然是「播放器的一部分」——
   播放器是恒暗界面，这里一律用 --vp-* 而不是 --window-*，
   否则亮色主题下会在视频画面上弹出一块白面板，非常跳。 */
.vp-sub-dialog {
  background: #1a1a1f;
  border: 1px solid var(--vp-line, #2c2c30);
  border-radius: var(--r-lg, 12px);
  box-shadow: 0 24px 60px rgba(0, 0, 0, .6);
}
/* el-dialog 自己的内部节点不在本组件模板里，拿不到 scoped 属性 → 必须 :deep */
.vp-sub-dialog :deep(.el-dialog__title) { color: var(--vp-fg, #eaeaea); font-size: var(--fs-md); }
.vp-sub-dialog :deep(.el-dialog__headerbtn .el-dialog__close) { color: var(--vp-fg-mute, #a1a1a8); }
.vp-sub-dialog :deep(.el-dialog__headerbtn:hover .el-dialog__close) { color: var(--vp-fg, #eaeaea); }

.sub-form { display: flex; flex-direction: column; gap: var(--sp-4); padding: 2px var(--sp-1); }
.sub-sec { display: flex; flex-direction: column; gap: var(--sp-2); }
.sub-sec-t { font-size: var(--fs-sm); font-weight: var(--fw-bold); color: var(--vp-fg-dim, #d2d2d6); letter-spacing: var(--ls-wide); }
.sub-row { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; }
.sub-file {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-sm);
  color: var(--vp-fg-mute, #a1a1a8);
  padding: 5px var(--sp-3);
  border: 1px dashed var(--vp-line, #2c2c30);
  border-radius: var(--r-md);
}
.sub-btn {
  padding: 5px var(--sp-3);
  font-size: var(--fs-sm);
  border-radius: var(--r-md);
  border: 1px solid var(--vp-line, #2c2c30);
  background: transparent;
  color: var(--vp-fg-dim, #d2d2d6);
  cursor: pointer;
  transition:
    border-color var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard);
}
.sub-btn:hover:not(:disabled) {
  border-color: var(--el-color-primary, #409eff);
  color: var(--el-color-primary-light-3, #79bbff);
  background: rgba(64, 158, 255, .10);
}
.sub-btn:disabled { opacity: .45; cursor: default; }
.sub-btn.primary {
  background: var(--el-color-primary, #409eff);
  border-color: var(--el-color-primary, #409eff);
  color: #fff;
}
.sub-btn.primary:hover:not(:disabled) { color: #fff; filter: brightness(1.08); background: var(--el-color-primary, #409eff); }
.sub-check { display: inline-flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--vp-fg-dim, #d2d2d6); cursor: pointer; }
.sub-delay { min-width: 52px; text-align: center; font-variant-numeric: tabular-nums; font-size: var(--fs-base); color: var(--vp-fg, #eaeaea); }
.sub-hint { font-size: var(--fs-xs); color: var(--vp-fg-mute, #a1a1a8); }
.sub-slider { flex: 1 1 auto; }
.sub-select {
  height: 30px;
  border-radius: var(--r-md);
  border: 1px solid var(--vp-line, #2c2c30);
  background: #232328;
  color: var(--vp-fg, #eaeaea);
  font-size: var(--fs-sm);
  padding: 0 6px;
}
.sub-select:focus-visible { outline: 2px solid var(--el-color-primary, #409eff); outline-offset: 1px; }
.sub-color {
  width: 42px; height: 30px;
  padding: 2px;
  border: 1px solid var(--vp-line, #2c2c30);
  border-radius: var(--r-md);
  background: transparent;
  cursor: pointer;
}
.sub-foot { display: flex; justify-content: flex-end; }

/* ====== 窄窗口：控制条按播放器窗口自身宽度收缩 ======
   用容器查询而不是 @media：虽然这是独立窗口，但全屏时控制条会变成 absolute 悬浮层、
   宽度跟着画面走，此时再按视口宽判断就会失准。 */
@container vp (max-width: 680px) {
  .vp-btn { width: 36px; height: 36px; }
  .vp-btn.is-main { width: 42px; height: 42px; }
  /* 音量轨是可牺牲的：静音按钮仍在，功能不丢 */
  .vp-vol { display: none; }
}
@container vp (max-width: 540px) {
  .vp-bar { padding: var(--sp-2) var(--sp-3); }
  .vp-time { font-size: var(--fs-sm); }
  .vp-pill { height: 30px; padding: 0 var(--sp-3); }
}
</style>
