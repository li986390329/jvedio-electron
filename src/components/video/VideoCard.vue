<!--
  视频卡片 VideoCard.vue
  布局（图片 + 紧凑信息区 3 行，压缩卡片高度）：
    图片区：海报/缩略图/预览图（BigPicUrl → SmallPicUrl → 占位图）
    信息区 3 行：
      行1：番号胶囊（Code） + 星级（同排，不再单独占一行）
      行2：视频名称（Title / Title2），2 行截断，hover 显示完整标题
      行3：发行日期（ReleaseDate） + 数值评分（同排）
  交互：
    - 单击图片区域：emit('open-detail', video) → 父组件打开独立详情 BrowserWindow
    - 单击卡片主体空白：emit('click', video) → 父组件单选
    - 双击卡片主体：emit('open-detail', video)
    - 右上角：收藏（点击气泡 stopPropagation）
    - 中间悬浮：播放按钮（stopPropagation）
-->
<template>
  <div
    class="video-card ds-enter"
    :class="{
      'is-le': blurNude,
      'is-favorite': !!video.IsFavorite,
      'is-edit': isEdit,
      'checked': _checked,
    }"
    :style="{ '--card-radius': radius + 'px', '--i': enterIndex, '--cover-aspect': aspect }"
    tabindex="0"
    :aria-label="`${fullTitle}（${video.Code || video.VID || '无番号'}），回车打开详情`"
    @keydown.enter.prevent="onKeyOpenDetail"
    @keydown.space.prevent="emit('click', video)"
    @click="onCardBodyClick($event)"
    @dblclick="onCardDblClick"
    @contextmenu.prevent="onCtxMenu($event)">

    <!-- ====== 1. 图片区（顶部） ====== -->
    <div
      class="card-cover-wrap"
      :class="{ 'has-backdrop': showBackdrop }"
      :style="coverStyle"
      title="单击打开视频详情"
      @click.stop="onCoverClick">
      <!-- 同图模糊延展：横构图封面在竖框里完整显示（contain）时上下会空出一大片，
           用「自身放大 + 大半径模糊」铺满，既保留完整画面，又不会出现黑/灰底。
           只在留白明显时才画这一层 —— 竖构图海报几乎不留白，不必多付一次合成开销。 -->
      <div v-if="showBackdrop" class="cover-backdrop" aria-hidden="true" />
      <img
        v-if="coverUrl"
        :src="coverUrl"
        alt="cover"
        class="card-cover"
        loading="lazy"
        decoding="async"
        @load="onCoverLoad"
        @error="onCoverError" />
      <div v-else class="card-cover placeholder">
        <el-icon :size="56" color="var(--window-muted-fg)"><VideoCamera /></el-icon>
        <div class="ph-hint">{{ video.Code || '无封面' }}</div>
      </div>

      <!-- 收藏角标 -->
      <button
        v-if="!isEdit"
        class="corner-btn fav"
        :title="video.IsFavorite ? '取消收藏' : '收藏'"
        @click.stop="toggleFav">
        <el-icon :size="16"><Star :fill="video.IsFavorite ? 'var(--jvedio-star-color)' : 'none'" /></el-icon>
      </button>

      <!-- 播放按钮（居中悬浮） -->
      <button
        v-if="!isEdit && video.Path"
        class="play-btn"
        title="播放视频"
        @click.stop="playVideo">
        <el-icon :size="24"><VideoPlay /></el-icon>
      </button>

      <!-- 编辑态 勾选框
           注意：el-checkbox 的 change 是「组件事件」，载荷是布尔值而非 Event，
           若写 @change.stop，Vue 的 .stop 修饰会对布尔值调用 stopPropagation() 而抛错
           （e.stopPropagation is not a function），导致 emit('toggle-edit') 永不触发、
           已选数恒为 0。这里改为去掉 .stop，原生 click 的冒泡由外层 label 的 @click.stop 拦截。 -->
      <label v-if="isEdit" class="corner-check" @click.stop="() => {}">
        <el-checkbox v-model="_checked" size="large" @change="onCheckedChange" />
      </label>      <!-- 标签戳：未看/已看/中字/不同步 -->
      <div class="card-stamps">
        <span v-if="video.HideSync" class="stamp nosync">不同步</span>
        <span v-if="video.Watched" class="stamp watched">已看</span>
        <span v-else class="stamp unwatched">未看</span>
        <span v-if="hasSubtitle" class="stamp subtitle">中字</span>
      </div>

      <!-- 续播进度条：贴在封面底部，提示「上次播到哪儿」。
           刻意只占封面内的 5px、不新增信息行 —— 若把进度单独放成卡片底部一行，
           有进度的卡片会比没进度的卡片高出一截，网格会参差不齐。
           百分比只在悬停时显形，常态只留一道细线作为轻量状态提示。 -->
      <div
        v-if="shownResume !== null"
        class="card-resume"
        :title="resumeTip">
        <div class="resume-fill" :style="{ width: resumePct + '%' }" />
        <span class="resume-pct ds-num">{{ resumePct }}%</span>
      </div>
    </div>

    <!-- ====== 信息区（星级 / VID+评分 / 日期+时长 / 名称 / 自定义标签） ====== -->
    <div class="card-meta">
      <!-- 行 1：星级 -->
      <!-- <div class="meta-row meta-rate-row">
        <el-rate
          v-model="rateReadonly"
          disabled
          size="small"
          :max="5"
          class="mini-rate" />
        <span v-if="(video.Rating ?? 0) <= 0" class="meta-rate-empty">未评分</span>
      </div> -->

      <!-- 行 2：VID + 数值评分 -->
      <div class="meta-row">
        <span class="code-chip" :title="video.Code || video.VID || ''">{{ video.Code || video.VID || '未标识' }}</span>
        <span v-if="(video.Rating ?? 0) > 0" class="meta-rating ds-num">
          <el-icon :size="12"><StarFilled /></el-icon>{{ formatRating(video.Rating) }}
        </span>
      </div>

      <!-- 行 3：发行日期 + 时长 -->
      <div class="meta-row">
        <span class="meta-date ds-num">
          <el-icon :size="12"><Calendar /></el-icon>{{ formatDate(video.ReleaseDate) || '未知日期' }}
        </span>
        <span v-if="durationText" class="meta-duration ds-num">
          <el-icon :size="12"><Clock /></el-icon>{{ durationText }}
        </span>
      </div>

      <!-- 行 4：影片名称（2 行截断，hover 看完整标题） -->
      <div class="meta-title text-ellipsis-line2" :title="fullTitle">{{ fullTitle }}</div>

      <!-- 行 5：自定义标签（详情页维护，有则展示，最多 3 个 + 溢出计数） -->
      <div v-if="labelList.length" class="meta-labels">
        <span v-for="l in labelList.slice(0, 3)" :key="l" class="meta-label">{{ l }}</span>
        <span v-if="labelList.length > 3" class="meta-label is-more">+{{ labelList.length - 3 }}</span>
      </div>
    </div>

    <!-- 播放进度已并入封面底部那条 card-resume（含百分比），此处不再重复渲染一条：
         同一数据在卡片上出现两次不仅冗余，还会让卡片多出一行、破坏网格行高一致性。 -->

    <!-- 右键菜单 -->
    <VideoContextMenu
      ref="ctxMenuRef"
      @sync="ctxSync"
      @subtitle="ctxSubtitle"
      @adv-sync="ctxSync"
      @edit="ctxEdit"
      @add-to-list="ctxAddToList"
      @tag-manage="ctxTagManage"
      @open-location="ctxOpenLocation"
      @open-web="ctxOpenWeb"
      @copy-file="ctxCopyFile"
      @clear-info="ctxClearInfo"
      @delete-info="ctxDeleteInfo"
      @delete-file="ctxDeleteFile"
      @toggle-hide-sync="ctxToggleHideSync"
      @ext-nfo="ctxExtNfo"
      @ext-copy-path="ctxExtCopyPath"
      @ext-open-location="ctxExtOpenLocation"
      @ext-compress="ctxExtCompress"
      @ff-compress="ctxFfCompress"
      @ff-trim="ctxFfTrim"
      @ff-screenshot="ctxFfScreenshot"
      @ff-gif="ctxFfGif"
      @ff-media-info="ctxFfMediaInfo"
      @play="ctxPlay"
      @play-external="ctxPlayExternal"
      :hide-sync="!!video.HideSync" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Star, StarFilled, VideoPlay, VideoCamera, Calendar, Clock,
} from '@element-plus/icons-vue';
import type { VideoItemDetail } from '@/types';
import { VideoUtils } from '@/utils/video.utils';
import { useApi } from '@/composables/use-api';
import { usePlayer } from '@/composables/use-player';
import { useVideoStore } from '@/stores/video.store';
import { useSelectionStore } from '@/stores/selection.store';
import {
  coverUrl as bigCoverUrl, thumbUrl, toFileUrl, parseImageUrls,
  cachedRatio, measureRatio, rememberRatio,
} from '@/utils/image.utils';
import VideoContextMenu from './VideoContextMenu.vue';

const props = withDefaults(defineProps<{
  video: VideoItemDetail;
  blurNude?: boolean;
  radius?: number;
  aspect?: string;
  isEdit?: boolean;
  checked?: boolean;
  /** 在当前列表中的索引（Shift 区间多选用） */
  index?: number;
}>(), {
  blurNude: false,
  radius: 12,
  // 横构图优先：库里绝大多数封面是 16:9 / 3:2 的横屏大图（截帧与官方预览图），
  // 竖海报是少数。框取 16:10 —— 比 16:9 略高一点，横图只留极小上下边（由模糊延展层补满），
  // 同时卡片不至于矮成一条。少数竖海报靠延展层铺满两侧，同样不留空。
  aspect: '16 / 10',
  isEdit: false,
  checked: false,
});

const emit = defineEmits<{
  click: [v: VideoItemDetail];
  'open-detail': [v: VideoItemDetail];
  play: [v: VideoItemDetail];
  favorite: [vid: number, isFav: boolean];
  'toggle-edit': [id: number, checked: boolean, mods?: { index?: number; shift?: boolean; ctrl?: boolean }];
  /** 右键「无损压缩」：交给父级（VideoGrid）汇总选中的影片后弹窗 */
  'ctx-compress': [v: VideoItemDetail];
  'ctx-trim': [v: VideoItemDetail];
  /** 右键 FFmpeg 工具：截图 / GIF / 媒体信息，同样交父级统一处理（支持多选批量） */
  'ctx-ff-screenshot': [v: VideoItemDetail];
  'ctx-ff-gif': [v: VideoItemDetail];
  'ctx-ff-media-info': [v: VideoItemDetail];
  /** 刮削完成且已写库，父级可据此刷新列表 */
  scraped: [dataId: number];
}>();

const router = useRouter();
const { api, hasApi } = useApi();
// 统一播放入口（内置/外部自动选择 + 随时可降级到外部）
const player = usePlayer();
const videoStore = useVideoStore();

/**
 * 续播进度（来自内置播放器写入的播放进度）。
 * 返回 0~1 的比例；没有记录 / 已看完 / 时长未知时返回 null（不显示进度条）。
 */
const resumeRatio = computed<number | null>(() => {
  const p = String(props.video?.Path || '');
  if (!p) return null;
  const rec = videoStore.playbackProgress?.[p];
  if (!rec || rec.Finished || rec.PositionSec < 5 || rec.DurationSec <= 0) return null;
  const r = rec.PositionSec / rec.DurationSec;
  return r > 0 && r < 0.98 ? r : null;
});
/**
 * 真正渲染用的进度（带「消失确认」）。
 *
 * 背景：列表每刷新一次就会重新拉一次续播进度，两次拉取之间若出现
 * 「旧响应覆盖新响应」「库未就绪返回空」之类的瞬时空档，进度条就会
 * 出现 → 消失 → 出现地抖几下，最后停在消失（用户反馈的「闪烁多次后消失」）。
 * 进度只是一条状态提示，抖动比短暂陈旧更伤眼，因此：
 *   - 有值 → 立刻显示（不让新进度迟到）；
 *   - 变空 → 连续 800ms 都为空才真的隐藏（瞬时空档被吃掉）。
 * 真正清除进度（播放器里「从头播放」）时最晚 800ms 后消失，感知不到延迟。
 */
const RESUME_HIDE_GRACE = 800;
const shownResume = ref<number | null>(resumeRatio.value);
let resumeHideTimer: ReturnType<typeof setTimeout> | null = null;
watch(resumeRatio, v => {
  if (resumeHideTimer) { clearTimeout(resumeHideTimer); resumeHideTimer = null; }
  if (v !== null) { shownResume.value = v; return; }
  resumeHideTimer = setTimeout(() => {
    resumeHideTimer = null;
    shownResume.value = null;
  }, RESUME_HIDE_GRACE);
}, { immediate: true });
onBeforeUnmount(() => {
  if (resumeHideTimer) { clearTimeout(resumeHideTimer); resumeHideTimer = null; }
});

const resumePct = computed(() => Math.round((shownResume.value ?? 0) * 100));
const resumeTip = computed(() => {
  const p = String(props.video?.Path || '');
  const rec = videoStore.playbackProgress?.[p];
  if (!rec) return '';
  const fmt = (s: number) => {
    const t = Math.max(0, Math.floor(s));
    const m = Math.floor(t / 60), ss = t % 60;
    return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  };
  return `上次播到 ${fmt(rec.PositionSec)} / ${fmt(rec.DurationSec)}，点击播放可续播`;
});
const selection = useSelectionStore();
const ctxMenuRef = ref<InstanceType<typeof VideoContextMenu> | null>(null);

/* ---------- 封面 URL（本地缩略图优先 → 本地海报 → 远程小图/大图兜底） ---------- */
function computeCover(v: any): string | undefined {
  const o = parseImageUrls(v?.ImageUrls)
  // 网格展示尺寸小（默认 ~300px），优先用更小的本地缩略图可显著降低图片解码与内存开销；
  // 本地优先保证不退化成远程请求（仅当本地两者都缺失才回退远程）。
  if (o.smallimage_local) return toFileUrl(o.smallimage_local)
  if (o.bigimage_local) return toFileUrl(o.bigimage_local)
  const thumb = thumbUrl(o)
  if (thumb) return thumb
  const cover = bigCoverUrl(o)
  if (cover) return cover
  return v?.SmallPicUrl || v?.BigPicUrl || undefined
}
const coverUrl = ref<string | undefined>(computeCover(props.video));

/* ---------- 封面构图（真实比例 → 决定要不要补延展层） ---------- */
/**
 * 封面框比例（宽/高）：从 aspect prop 解析，保证「CSS 里的 aspect-ratio」与
 * 「下面判断留白用的 frameRatio」是同一个来源，不会各写一套值悄悄跑偏。
 */
const frameRatio = computed(() => {
  const [a, b] = String(props.aspect || '').split('/').map(s => Number(String(s).trim()));
  return a > 0 && b > 0 ? a / b : 1.6;   // 兜底与 aspect 默认值（16:10）保持一致
});
/** 图片真实比例（宽/高）：先取缓存（命中则首帧就已知），否则等 load 事件 */
const coverRatio = ref<number | null>(cachedRatio(coverUrl.value || ''));
/** 缓存未命中：趁图片还在路上先量一次，量到就写回缓存（跨卡片复用） */
function measureCover(url: string): void {
  measureRatio(url, r => { if (coverUrl.value === url) coverRatio.value = r; });
}
measureCover(coverUrl.value || '');
function onCoverLoad(e: Event): void {
  const img = e.target as HTMLImageElement | null;
  const w = img?.naturalWidth || 0;
  const h = img?.naturalHeight || 0;
  if (w <= 0 || h <= 0) return;
  const r = w / h;
  coverRatio.value = r;
  rememberRatio(coverUrl.value || '', r);
}
/** contain 之后图片占框的比例（短边贴合后另一边的占比）；1 = 严丝合缝 */
const coverFill = computed(() => {
  const r = coverRatio.value;
  if (!r || !frameRatio.value) return 1;
  const f = frameRatio.value;
  return r >= f ? f / r : r / f;
});
/**
 * 是否铺模糊延展层。
 * 阈值 0.95（留白 >5%）：横屏框下，16:9 大图的覆盖率是 0.90，仍会露出上下各 5% 的
 * 空档 —— 那两道细边比大面积留白还刺眼，所以这里把阈值抬高，凡是不完全贴合的都补层。
 * 只有比例正好等于框的图（覆盖率 1.0）才省掉这一层合成。
 */
const showBackdrop = computed(() => {
  if (props.blurNude) return false;      // 马赛克态：延展层比图本身清晰，会泄密
  if (!coverUrl.value || !coverRatio.value) return false;
  return coverFill.value < 0.95;
});
/** 把图片地址交给 CSS 变量（延展层用 background-image 复用同一份已解码的位图） */
const coverStyle = computed(() => {
  const u = coverUrl.value;
  if (!u) return {} as Record<string, string>;
  const safe = String(u).replace(/["\\]/g, m => encodeURIComponent(m));
  return { '--cover-src': `url("${safe}")` };
});

watch(
  () => [(props.video as any).ImageUrls, props.video.BigPicUrl, props.video.SmallPicUrl] as const,
  () => {
    coverUrl.value = computeCover(props.video);
    coverRatio.value = cachedRatio(coverUrl.value || '');
    measureCover(coverUrl.value || '');   // 没量过就补量一次
  },
);
function onCoverError(): void {
  coverRatio.value = null;
  // 大图加载失败就降级小图；再失败留占位
  if (coverUrl.value && props.video.SmallPicUrl && coverUrl.value !== props.video.SmallPicUrl) {
    coverUrl.value = props.video.SmallPicUrl;
  } else {
    coverUrl.value = undefined;
  }
}

/* ---------- 状态 ---------- */
/**
 * 入场错峰序号（喂给 .ds-enter 的 --i）。
 * 按 12 一组循环而不是直接用 index：列表是增量挂载的，第 80 张之后若用真实
 * index，全部落到 min(--i,12) 的封顶值上，表现为「最后一批一起停顿一下再整片出现」。
 * 取模让每一批都从头重新起波浪，观感一致且永不超过 12 档（约 0.5s）。
 */
const enterIndex = computed(() => (props.index ?? 0) % 12);

const _checked = ref(props.checked);
watch(() => props.checked, v => _checked.value = v);

const rateReadonly = computed({
  get: () => props.video.Rating ?? 0,
  set: () => { /* 只读 */ },
});
const hasSubtitle = computed(() => VideoUtils.hasCnSubtitle(props.video));
/** 原文件名（从 Path 还原 basename，去掉扩展名）：未刮削/未命名的影片用它兜底展示 */
const fileBase = computed(() => {
  const p = (props.video as any).Path || ''
  if (!p) return ''
  const base = p.split(/[\\/]/).pop() || ''
  return base.replace(/\.[^.]+$/, '')
})
/** 完整标题（无标题时依次回退 Title2 / 番号 / 原文件名 / 占位），用于卡片展示 + hover 全文本 */
const fullTitle = computed(() => props.video.Title || props.video.Title2 || props.video.Code || fileBase.value || '未命名视频');

/** 时长文案：库里 Duration 单位为「分钟」，无数据则不展示该行元素 */
const durationText = computed(() => {
  const d = Number((props.video as any).Duration || 0);
  if (!d || Number.isNaN(d)) return '';
  if (d >= 60) {
    const h = Math.floor(d / 60);
    const m = Math.round(d % 60);
    return m ? `${h}h${m}m` : `${h}h`;
  }
  return `${Math.round(d)}分钟`;
});

/** 自定义标签（详情页维护）：可能是数组，也可能是空格/逗号分隔的字符串 */
const labelList = computed<string[]>(() => {
  const raw = (props.video as any).LabelList;
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(/[,，、\s]+/).filter(Boolean);
  }
  return [];
});

/* ---------- 格式化 ---------- */
function formatDate(d?: number | string): string {
  if (!d) return '';
  const s = String(d);
  if (s.length === 8) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const dt = new Date(Number(d));
  if (isNaN(dt.getTime())) return s.slice(0, 10);
  return dt.toISOString().slice(0, 10);
}
function formatRating(r: number | null | undefined): string {
  if (r == null || isNaN(Number(r))) return '0.0';
  const n = Number(r);
  if (n <= 0) return '0.0';
  return n.toFixed(1);
}

/* ---------- 交互 ---------- */
function toggleChecked(mods?: { index?: number; shift?: boolean; ctrl?: boolean }): void {
  _checked.value = !_checked.value;
  emit('toggle-edit', props.video.Id, _checked.value, {
    index: props.index,
    shift: mods?.shift,
    ctrl: mods?.ctrl,
  });
}
function onCardBodyClick(e: MouseEvent): void {
  // 编辑态：点卡片即勾选；按住 Shift 走区间多选
  if (props.isEdit) { toggleChecked({ shift: e.shiftKey }); return; }
  // 非编辑态：Ctrl/Cmd + 单击 = 快捷勾选，不必先进入选择模式
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    selection.toggle(props.video.Id);
    selection.setAnchor(props.index ?? -1);
    return;
  }
  emit('click', props.video);
}
function onCardDblClick(): void {
  if (props.isEdit) return;
  emit('open-detail', props.video);
}
/** 键盘等价操作：卡片可聚焦（tabindex），回车等同双击 = 打开详情 */
function onKeyOpenDetail(): void {
  if (props.isEdit) { toggleChecked(); return; }
  emit('open-detail', props.video);
}
function onCoverClick(e: MouseEvent): void {
  // 编辑态下点击勾选框本身只由 el-checkbox 的 change 处理，
  // 这里若再 toggle 一次会与之抵消，导致「点了却没勾上」。
  if (props.isEdit && (e.target as HTMLElement)?.closest?.('.corner-check')) return;
  // 编辑态下点击图片 = 勾选/取消，而不是打开详情窗口
  if (props.isEdit) { toggleChecked({ shift: e.shiftKey }); return; }
  // Ctrl/Cmd + 单击图片同样只勾选
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    selection.toggle(props.video.Id);
    selection.setAnchor(props.index ?? -1);
    return;
  }
  // 单击图片 = 打开独立详情窗口（按最新需求："单击图片进入视频详情窗口，独立窗口"）
  emit('open-detail', props.video);
}
function toggleFav(): void {
  props.video.IsFavorite = !props.video.IsFavorite;
  emit('favorite', props.video.Id, props.video.IsFavorite);
}
function playVideo(): void { emit('play', props.video); }
function onCtxMenu(e: MouseEvent): void {
  e.preventDefault();
  e.stopPropagation();
  ctxMenuRef.value?.open(e.clientX, e.clientY);
}
function onCheckedChange(e: any): void {
  emit('toggle-edit', props.video.Id, _checked.value, {
    index: props.index,
    shift: !!e?.shiftKey,
  });
}

/* ---------- 右键菜单操作 ---------- */

/**
 * 右键「播放」：交给父级（MainView）统一处理，
 * 由 usePlayer 决定走内置播放器还是外部播放器（内置失败自动降级）。
 */
function ctxPlay(): void {
  if (!props.video?.Path) { ElMessage.warning('该条目没有本地播放路径'); return; }
  emit('play', props.video);
}

/**
 * 右键「用外部播放器打开」：绕过「使用内置播放器」设置，直接走外部通路。
 * 这条通路始终可用 —— 内置播放器尚未完善或格式不支持时，仍可随时外播。
 */
async function ctxPlayExternal(): Promise<void> {
  if (!props.video?.Path) { ElMessage.warning('该条目没有本地播放路径'); return; }
  await player.playExternal(props.video.Path, dataId.value || undefined);
}

/** 番号（VID/Code），用于刮削识别 */
const dataIdStr = computed(() => String(props.video.VID || props.video.Code || '').trim());
/** 数据库主键 DataID，所有写库/打开类 IPC 都必须用这个，不能用 VID */
const dataId = computed(() => Number(props.video.Id ?? props.video.DataID ?? 0));
export type WebType = 'bus' | 'db' | 'library' | 'fc2' | 'r18'

/**
 * 右键「生成中文字幕」：离线为这部影片生成中文字幕（ASR + 可选翻译）。
 * 改为走 subtitle:batch 入队，任务面板实时显示进度并支持取消/继续/重试。
 * 只生成新字幕文件（默认 xxx.zh.srt），不覆盖原视频/原字幕。
 */
async function ctxSubtitle(): Promise<void> {
  const videoPath = String((props.video as any)?.Path || '');
  const myDataId = dataId.value;
  if (!videoPath) { ElMessage.warning('该视频没有本地路径，无法生成字幕'); return; }
  if (!(hasApi && (api as any)?.subtitle?.batch)) {
    ElMessage.info('当前环境不支持字幕生成');
    return;
  }
  try {
    const r: any = await (api as any).subtitle.batch({ videoPaths: [videoPath] });
    if (r?.ok && r.count > 0) {
      ElMessage.success(`已加入字幕生成任务，进度见任务面板`);
    } else {
      ElMessage.info('该影片已有字幕生成任务，未重复添加');
    }
  } catch (e: any) {
    ElMessage.error('字幕生成入队失败：' + (e?.message || String(e)));
  }
}

/**
 * 右键「同步信息」：走完整刮削链路（抓取 → 入库 → 下载海报/缩略图/演员头像）
 * 【修复】此前只调 crawler.fetch（仅抓取、不入库、不下载图片），
 *        同步成功也只弹个 toast，数据库和界面都不会有任何变化。
 */
async function ctxSync(opts?: { downloadPreview?: boolean; force?: boolean }): Promise<void> {
  const vid = dataIdStr.value;
  const myDataId = dataId.value;
  const t0 = Date.now();
  if (!vid) { ElMessage.warning('该视频没有可用的番号/VID，无法同步'); return; }
  if (!(hasApi && api?.scrape?.start)) {
    ElMessage.info('当前环境不支持刮削（缺少 scrape IPC）');
    return;
  }

  const loadingMsg = ElMessage({
    type: 'info',
    message: `正在同步 ${vid} …（含入库与下载图片，详细日志见主进程终端 / 日志文件）`,
    duration: 0,   // 由 finally 手动关闭，避免任务长跑时提示提前消失
  });

  // 监听本次任务的进度/完成事件（按 dataId 过滤）
  let settled = false;
  const offProgress = api.scrape?.onProgress?.((s: any) => {
    if (Number(s?.dataId) !== myDataId) return;
    // ElMessage 的 MessageHandler 不支持就地改文案，进度只写控制台（可展开查看各阶段）
    console.log(`[Sync] ${vid} ${s?.progress ?? 0}% ${s?.message || ''}`);
  });
  const offDone = api.scrape?.onDone?.((s: any) => {
    if (Number(s?.dataId) !== myDataId) return;
    settled = true;
    cleanup();
    loadingMsg.close();
    const dur = Date.now() - t0;
    if (s?.success) {
      ElMessage.success(`同步完成（${(dur / 1000).toFixed(1)}s）`);
      emit('scraped', myDataId);
    } else {
      ElMessage.error(`同步失败：${s?.message || '未知错误'}`);
    }
  });
  function cleanup(): void {
    try { offProgress?.() } catch {}
    try { offDone?.() } catch {}
  }

  try {
    const r = await api.scrape.start({
      dataId: myDataId || undefined,
      vid,
      dbId: undefined,
      downloadPreview: opts?.downloadPreview ?? false,
      force: opts?.force ?? false,
    });
    if (!r?.ok) {
      settled = true;
      cleanup();
      loadingMsg.close();
      ElMessage.error('同步启动失败：' + (r?.error || '未知错误'));
      return;
    }
    // 兜底：60s 后无论是否收到 done 事件都收掉提示，防止事件丢失时卡住
    setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      loadingMsg.close();
      ElMessage.warning(`同步 ${vid} 仍在进行中，请在任务面板查看进度`);
    }, 60000);
  } catch (e: any) {
    settled = true;
    cleanup();
    loadingMsg.close();
    ElMessage.error('同步异常：' + (e?.message || e));
  }
}
function ctxEdit(): void { emit('open-detail', props.video); }
/** 加入清单：弹出输入框 → 持久化到 custom_list（video:addToList） */
async function ctxAddToList(): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt('输入清单名称（如：想看、已下载）', '加入清单', {
      confirmButtonText: '加入', cancelButtonText: '取消',
      inputPattern: /\S+/, inputErrorMessage: '名称不能为空',
    });
    const name = (value || '').trim();
    if (!name) return;
    if (hasApi && api?.video?.addToList) {
      const r: any = await api.video.addToList(String(dataId.value), name);
      if (r?.ok) { ElMessage.success(`已加入清单「${name}」`); return; }
      ElMessage.error('加入清单失败：' + (r?.error || '未知错误'));
      return;
    }
    ElMessage.info(`加入清单「${name}」（演示）`);
  } catch { /* 取消 */ }
}
/** 标签管理：逗号分隔 → 全量覆盖 metadata_to_label（video:setLabels） */
async function ctxTagManage(): Promise<void> {
  const current = (props.video.LabelList || []).join('，');
  try {
    const { value } = await ElMessageBox.prompt('输入标签，多个用逗号 / 、分隔', '标签管理', {
      confirmButtonText: '保存', cancelButtonText: '取消', inputValue: current,
    });
    const tags = (value || '')
      .split(/[，,、]/).map(s => s.trim()).filter(Boolean);
    if (hasApi && api?.video?.setLabels) {
      const r: any = await api.video.setLabels(String(dataId.value), tags);
      if (r?.ok) { ElMessage.success('标签已更新'); emit('scraped', dataId.value); return; }
      ElMessage.error('标签保存失败：' + (r?.error || '未知错误'));
      return;
    }
    ElMessage.info(`标签：${tags.join('，') || '（清空）'}（演示）`);
  } catch { /* 取消 */ }
}
async function ctxOpenLocation(type: string): Promise<void> {
  // 注意：openPath 按 DataID 回查路径，必须传 dataId（不能用 VID）
  if (!hasApi || !api?.videoOps) {
    ElMessage.info(`打开${type === 'image' ? '图片' : '视频'}所在位置（演示）`);
    return;
  }
  try {
    let ok = false;
    if (type === 'image') {
      // 图片：解析真实大图文件后打开其所在文件夹
      ok = await api.videoOps.openImageFolder(String(dataId.value));
    } else {
      ok = await api.videoOps.openPath(0, String(dataId.value));
    }
    if (ok) {
      ElMessage.success(type === 'image' ? '已打开图片所在文件夹' : '已在资源管理器中定位视频');
    } else {
      ElMessage.warning('未找到对应文件，可能尚未下载图片或视频已被移动');
    }
  } catch {
    ElMessage.error('打开位置失败');
  }
}
function ctxOpenWeb(): void {
  const url = props.video.raw?.WebUrl || '';
  if (!url) { ElMessage.warning('没有可用的网页地址'); return; }
  if (hasApi && api?.videoOps?.openWeb) { api.videoOps.openWeb(url); return; }
  ElMessage.info(`打开网址：${url}`);
}
/** 复制文件：把文件本身放进剪贴板（可粘贴进资源管理器），同时写入路径文本 */
async function ctxCopyFile(): Promise<void> {
  if (!props.video.Path) { ElMessage.warning('没有文件路径'); return; }
  if (hasApi && api?.videoOps?.copyFile) {
    const ok = await api.videoOps.copyFile(props.video.Path);
    if (ok) { ElMessage.success('已复制文件到剪贴板'); return; }
    ElMessage.error('复制失败');
    return;
  }
  // 非 Electron 环境兜底：复制路径文本
  try { await navigator.clipboard.writeText(props.video.Path); ElMessage.success('已复制路径'); }
  catch { ElMessage.info(`复制文件：${props.video.Path}`); }
}
/** 标记为/取消「不需要同步」：扫描新增会跳过 HideSync=1 的影片 */
function ctxToggleHideSync(): void {
  const myDataId = dataId.value
  const target = props.video.HideSync ? 0 : 1
  if (hasApi && api?.video?.setHideSync) {
    api.video.setHideSync(String(myDataId), !!target)
      .then((r: any) => {
        if (r?.ok) {
          props.video.HideSync = target
          ElMessage.success(target ? '已标记为不需要同步（扫描新增将跳过）' : '已取消「不需要同步」标记')
          // 触发列表刷新，让卡片立即反映最新状态
          emit('scraped', myDataId)
        } else {
          ElMessage.error('标记失败：' + (r?.error || '未知错误'))
        }
      })
      .catch((e: any) => ElMessage.error('标记异常：' + (e?.message || e)))
  } else {
    ElMessage.info(target ? '已标记为不需要同步（演示）' : '已取消标记（演示）')
    props.video.HideSync = target
    emit('scraped', myDataId)
  }
}
function ctxClearInfo(): void {
  ElMessageBox.confirm('确认清空该视频的所有信息？', '清空信息', { type: 'warning' })
    .then(() => {
      if (hasApi && api?.video?.update) {
        api.video.update(String(dataId.value), { Title: '', VID: '', Director: '', Series: '', Studio: '', Publisher: '', Plot: '' });
        ElMessage.success('已清空信息');
      } else {
        ElMessage.info('清空信息（演示）');
      }
      // 【修复】清空后默认刷新视频列表，让卡片立即反映最新状态
      emit('scraped', dataId.value);
    })
    .catch(() => {});
}
async function ctxDeleteInfo(): Promise<void> {
  try {
    await ElMessageBox.confirm('确认删除该视频信息？（仅从库中移除，不删除源文件）', '删除信息', { type: 'warning' });
  } catch { return; }
  if (hasApi && api?.videoOps?.deleteInfo) {
    const ok = await api.videoOps.deleteInfo(String(dataId.value));
    if (ok) {
      ElMessage.success('已删除信息');
      // 【修复】删除后默认刷新视频列表，移除已删条目
      emit('scraped', dataId.value);
      return;
    }
    ElMessage.error('删除失败');
    return;
  }
  ElMessage.info('删除信息（演示）');
  emit('scraped', dataId.value);
}
/** 扩展功能：生成 NFO */
async function ctxExtNfo(): Promise<void> {
  if (hasApi && api?.nfo?.exportByDataId) {
    const r: any = await api.nfo.exportByDataId(String(dataId.value));
    if (r?.ok) { ElMessage.success('NFO 已生成'); return; }
    ElMessage.error('生成 NFO 失败：' + (r?.error || '未知错误'));
    return;
  }
  ElMessage.info('生成 NFO（演示）');
}
/** 扩展功能：复制路径到剪贴板 */
async function ctxExtCopyPath(): Promise<void> {
  const p = props.video.Path || '';
  if (!p) { ElMessage.warning('没有文件路径'); return; }
  if (hasApi && api?.videoOps?.copyPath) {
    const ok = await api.videoOps.copyPath(p);
    if (ok) { ElMessage.success('已复制路径到剪贴板'); return; }
    ElMessage.error('复制失败');
    return;
  }
  try { await navigator.clipboard.writeText(p); ElMessage.success('已复制路径'); }
  catch { ElMessage.info(`路径：${p}`); }
}
/** 扩展功能：在资源管理器打开所在位置 */
async function ctxExtOpenLocation(): Promise<void> {
  if (hasApi && api?.videoOps?.openPath) {
    const ok = await api.videoOps.openPath(0, String(dataId.value));
    if (ok) return;
    ElMessage.error('打开所在位置失败');
    return;
  }
  ElMessage.info('在资源管理器打开（演示）');
}

/**
 * 右键「无损压缩」：本卡片只负责上报，
 * 由 VideoGrid 汇总「当前勾选的多部 / 仅本片」后统一弹窗（那里才有完整列表）。
 */
function ctxExtCompress(): void {
  emit('ctx-compress', props.video);
}

/** FFmpeg 工具：截图 / GIF / 媒体信息，统一上报给 VideoGrid（那里才知道勾了哪些） */
function ctxFfCompress(): void { emit('ctx-compress', props.video); }
/** 右键「截断片头」→ 交给父级（VideoGrid）打开截断对话框 */
function ctxFfTrim(): void { emit('ctx-trim', props.video); }
function ctxFfScreenshot(): void { emit('ctx-ff-screenshot', props.video); }
function ctxFfGif(): void { emit('ctx-ff-gif', props.video); }
function ctxFfMediaInfo(): void { emit('ctx-ff-media-info', props.video); }
async function ctxDeleteFile(): Promise<void> {
  const p = props.video.Path || '';
  if (!p) { ElMessage.warning('没有文件路径'); return; }
  try {
    await ElMessageBox.confirm(
      `确认删除文件？\n${p}\n（直接删除；若文件被占用则尝试移入回收站）`,
      '删除文件',
      { type: 'error', confirmButtonText: '确认删除', cancelButtonText: '取消' }
    );
  } catch { return; }
  if (hasApi && api?.videoOps?.deleteFile) {
    let r: { ok: boolean; error?: string; trashed?: boolean; alreadyGone?: boolean } | undefined;
    try {
      r = await api.videoOps.deleteFile(p, dataId.value);
    } catch (e: any) {
      ElMessage.error('删除文件失败：' + (e?.message || e));
      return;
    }
    if (r?.ok) {
      // 主进程已清空该条的本地路径（Path=''），列表默认隐藏无路径记录，刷新后卡片消失
      ElMessage.success(
        (r.trashed ? '文件已移入回收站' : (r.alreadyGone ? '文件已不存在' : '文件已删除')) + '，库中路径已移除'
      );
      emit('scraped', dataId.value);
      return;
    }
    ElMessage.error('删除文件失败：' + (r?.error || '未知错误'));
    return;
  }
  ElMessage.info('删除文件（演示）');
}
</script>

<style scoped>
/* ============================================================
   影片卡片 —— 全应用最高频视觉单元
   悬停编排：卡片抬升 → 封面缓推近 → 电影感压暗蒙层 → 播放键回弹入场
   所有过渡只走 transform / opacity，避免重排，保证滚动时依然 60fps
   ============================================================ */
.video-card {
  display: flex;
  flex-direction: column;
  width: 100%;
  background: var(--card-bg, #ffffff);
  border: 1px solid var(--divider-color, #eaecef);
  border-radius: var(--card-radius, 12px);
  overflow: hidden;
  cursor: pointer;
  position: relative;
  box-shadow: var(--elev-1);
  transition:
    transform var(--dur-base) var(--ease-smooth),
    box-shadow var(--dur-base) var(--ease-smooth),
    border-color var(--dur-fast) var(--ease-standard);
}
.video-card:hover {
  transform: translateY(-4px);
  box-shadow: var(--elev-3);
  border-color: var(--el-color-primary-light-5, #a0cfff);
  z-index: 2;
}
.video-card:active { transform: translateY(-1px); }
.video-card.is-favorite { border-color: var(--el-color-warning-light-5, #f5dab1); }
.video-card.checked {
  border-color: var(--el-color-primary, #409eff);
  box-shadow: inset 0 0 0 2px var(--el-color-primary, #409eff), var(--elev-2);
}
.video-card.is-edit { cursor: default; }

/* ========== 1. 封面区 ==========
   框的比例由 VideoGrid 的 aspect 单一驱动（默认 16:10，见 props 默认值），
   CSS 里不再写死第二套值，避免两边悄悄跑偏。
   之所以取横构图：库里绝大多数封面是 16:9 / 3:2 的横屏大图，竖海报是少数；
   用竖框装横图会上下空掉近六成，用横框装竖海报只空两侧，再由模糊延展层铺满 ——
   少数派付出一层合成的代价，多数派得到「几乎零留白」的画面。 */
.card-cover-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: var(--cover-aspect, 16 / 10);
  /* 极窄列（把侧栏拖到底）时的兜底：再矮封面就没有识别价值了 */
  min-height: 96px;
  background: linear-gradient(135deg, var(--el-color-info-light-9, #f4f4f5), var(--el-color-primary-light-9, #ecf5ff));
  overflow: hidden;
  /* 点击封面是「打开详情窗口」而不是放大看图，zoom-in 会给出错误的行为暗示 */
  cursor: pointer;
  flex-shrink: 0;
}

/* ---------- 同图模糊延展 ----------
   框是统一的横构图，库里的图却是混合的：多数横屏大图（16:9 / 3:2）基本贴合，
   少数竖海报（约 2:3）两侧会空掉一半。contain 完整展示后，空档用「自身放大 + 大半径
   模糊」铺满 —— 画面完整、不裁切，也不会露出卡片底色（暗色主题下就是一条黑）。
   注意：`object-position` 必须保持居中。曾经为了「让图贴住信息区」写过
   `center bottom`，结果横图被压到下半部、上方露出底色，正是「下半部分才有图、
   上面是黑的」的来源。 */
.cover-backdrop {
  position: absolute;
  /* 外扩一圈再模糊：blur 会在边缘采样到框外，不外扩会露出一圈透明边 */
  inset: -14%;
  /* background-image: var(--cover-src); */
  /* background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  filter: blur(26px) saturate(1.35) brightness(.72);
  transform: scale(1.06);
  pointer-events: none;
  z-index: 0; */
}
/* 延展区与清晰图之间压一层柔和暗化：边界不再生硬，也把角标/文字的对比度托起来 */
.card-cover-wrap.has-backdrop::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background: radial-gradient(115% 85% at 50% 50%, rgba(0, 0, 0, .18), rgba(0, 0, 0, .52));
}

/* 电影感压暗蒙层：仅悬停浮现，为播放键与角标提供对比度 */
.card-cover-wrap::after {
  content: '';
  position: absolute;
  z-index: 3;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(to top, rgba(0, 0, 0, .58) 0%, rgba(0, 0, 0, .12) 38%, transparent 62%);
  opacity: 0;
  transition: opacity var(--dur-base) var(--ease-decelerate);
}
.video-card:hover .card-cover-wrap::after { opacity: 1; }

.card-cover {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 100%;
  object-fit: contain; /* 完整展示海报，不做 cover 裁切（番号/演员信息常压在图上） */
  /* 居中：横构图上下均分留白，由模糊延展层补齐，不再把图压向某一侧 */
  object-position: center;
  display: block;
  /* 背景必须透明：contain 的留白区在 <img> 元素自己的盒子里，若给它底色，
     就会把下面那层模糊延展整片盖住（留白处又变回「一片底色」，白做）。
     留白改由卡片框的渐变底 / 模糊延展层承担。 */
  background: transparent;
  transition: transform var(--dur-slower) var(--ease-smooth);
}
.video-card:hover .card-cover { transform: scale(1.055); }
.card-cover.placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.ph-hint {
  font-size: var(--fs-xs);
  color: var(--window-muted-fg, #909399);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wide);
}
.video-card.is-le .card-cover {
  filter: blur(30px) brightness(0.9);
  transform: scale(1.12);
}

/* 角标按钮（收藏）：常态隐藏，仅「已收藏 / 悬停 / 键盘聚焦」时显现，
   减少视觉噪音的同时形成明确的悬停反馈 */
.corner-btn {
  position: absolute;
  z-index: 5;
  width: 30px;
  height: 30px;
  border: none;
  background: rgba(15, 23, 42, 0.38);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  color: #ffffff;
  border-radius: var(--r-full);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transform: translateY(-4px) scale(.92);
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    transform var(--dur-base) var(--ease-spring),
    background var(--dur-fast) var(--ease-standard);
}
.corner-btn.fav { top: 10px; right: 10px; color: var(--jvedio-star-color, #e6a23c); }
.video-card:hover .corner-btn,
.video-card.checked .corner-btn,
.corner-btn:focus-visible { opacity: 1; transform: none; }
.video-card:hover .corner-btn:hover { background: rgba(15, 23, 42, 0.66); transform: scale(1.12); }
.video-card:hover .corner-btn:active { transform: scale(.94); }
.video-card.is-favorite .corner-btn.fav {
  opacity: 1;
  transform: none;
  background: rgba(230, 162, 60, 0.94);
  color: #fff;
  box-shadow: 0 4px 12px rgba(230, 162, 60, .34);
}
.video-card.is-favorite .corner-btn.fav:hover { transform: scale(1.12); background: rgba(230, 162, 60, 1); }

/* 播放按钮：悬停回弹入场 */
.play-btn {
  position: absolute;
  z-index: 5;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%) scale(.78);
  opacity: 0;
  width: 56px;
  height: 56px;
  border: none;
  background: linear-gradient(135deg, #ff8a3d, #ef6c00);
  color: #fff;
  border-radius: var(--r-full);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 10px 26px rgba(239, 108, 0, .42);
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    transform var(--dur-base) var(--ease-spring),
    filter var(--dur-fast) var(--ease-standard);
}
.video-card:hover .play-btn { opacity: 1; transform: translate(-50%, -50%) scale(1); }
.video-card:hover .play-btn:hover { filter: brightness(1.09); transform: translate(-50%, -50%) scale(1.07); }
.video-card:hover .play-btn:active { transform: translate(-50%, -50%) scale(.95); }

/* 编辑态勾选框 */
.corner-check {
  position: absolute;
  z-index: 5;
  top: 10px;
  right: 10px;
  width: 30px;
  height: 30px;
  background: rgba(255, 255, 255, 0.92);
  border-radius: var(--r-md);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--elev-2);
}

/* 续播进度条：贴在封面底部，提示「上次播到哪儿」（需在压暗蒙层之上）。
   高度从 4px 抬到 5px：4px 在 200px 高的封面上几乎看不见，5px 才够建立"这是一条状态"的认知。 */
.card-resume {
  position: absolute;
  z-index: 4;   /* 在图片与悬停蒙层之上、角标按钮之下 */
  left: 0;
  right: 0;
  bottom: 0;
  height: 5px;
  /* 轨道改成中性灰半透明而非纯黑：亮/暗两种卡片底都能压住，又不会像一道黑边那么抢 */
  background: rgba(127, 127, 127, .5);
  pointer-events: none;
}
.card-resume .resume-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--el-color-primary, #409eff), var(--el-color-success, #67c23a));
  box-shadow: 0 0 8px rgba(64, 158, 255, .55);
  transition: width var(--dur-base) var(--ease-standard);
}
/* 百分比：常态隐藏，悬停时从右侧滑出 —— 精确数值属于「需要时才看」的信息，
   常驻会让封面底部永久多一个跟元数据抢注意力的元素。 */
.resume-pct {
  position: absolute;
  right: 6px;
  bottom: 7px;
  padding: 1px 6px;
  border-radius: var(--r-full);
  background: rgba(15, 23, 42, .72);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  color: #fff;
  font-size: var(--fs-2xs);
  font-weight: var(--fw-semibold);
  line-height: 1.5;
  opacity: 0;
  transform: translateX(6px);
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    transform var(--dur-base) var(--ease-spring);
}
.video-card:hover .resume-pct { opacity: 1; transform: none; }

.card-stamps {
  position: absolute;
  z-index: 4;
  left: 10px;
  top: 10px;
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  max-width: calc(100% - 56px); /* 避让右上角收藏按钮，防止重叠 */
}
.stamp {
  font-size: var(--fs-2xs);
  padding: 2px 7px;
  border-radius: var(--r-xs);
  font-weight: var(--fw-bold);
  color: #fff;
  letter-spacing: var(--ls-wide);
  line-height: 1.5;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid rgba(255, 255, 255, .22);
  box-shadow: 0 1px 4px rgba(0, 0, 0, .18);
}
.stamp.unwatched { background: rgba(64, 158, 255, 0.92); }
.stamp.watched   { background: rgba(103, 194, 58, 0.92); }
.stamp.subtitle  { background: rgba(245, 108, 108, 0.92); }
.stamp.nosync    { background: rgba(144, 147, 153, 0.94); }

/* ========== 信息区（VID+评分 / 日期+时长 / 名称 / 标签） ========== */
.card-meta {
  padding: var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
  min-width: 0;
}
/* 通用信息行：左右分布，单行不溢出 */
.meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.meta-row + .meta-row { margin-top: 2px; }
.meta-rate-row { min-height: 20px; justify-content: end; }
.meta-rate-empty { font-size: var(--fs-xs); color: var(--window-muted-fg, #909399); }
.mini-rate { flex-shrink: 0; height: 18px; line-height: 1; }
.mini-rate :deep(.el-rate__icon) { font-size: 13px; margin-right: 2px; }

/* 番号胶囊：卡片内最强的识别锚点 */
.code-chip {
  display: inline-block;
  padding: 2px 9px;
  border-radius: var(--r-full);
  background: var(--chip-primary-bg, #ddeeff);
  color: var(--chip-primary-fg, #3076bf);
  border: 1px solid var(--chip-primary-border, #96caff);
  font-weight: var(--fw-bold);
  letter-spacing: var(--ls-wide);
  font-size: var(--fs-xs);
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-rating {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--jvedio-star-color, #e6a23c);
  font-size: var(--fs-xs);
  font-weight: var(--fw-semibold);
  flex-shrink: 0;
}
/* 发行日期 + 时长 */
.meta-date {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--window-muted-fg, #909399);
  font-size: var(--fs-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-duration {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--window-muted-fg, #909399);
  font-size: var(--fs-xs);
  flex-shrink: 0;
}
/* 影片名称：卡片内的标题层级 */
.meta-title {
  margin-top: 2px;
  font-weight: var(--fw-semibold);
  color: var(--window-fg, #1f2937);
  font-size: var(--fs-base);
  line-height: var(--lh-snug);
  letter-spacing: var(--ls-snug);
}
.meta-labels {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}
.meta-label {
  font-size: var(--fs-2xs);
  line-height: 1.6;
  padding: 0 6px;
  border-radius: var(--r-xs);
  background: var(--chip-warning-bg, #fbeedc);
  color: var(--chip-warning-fg, #ad7a2d);
  border: 1px solid var(--chip-warning-border, #f1cc94);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-label.is-more {
  background: var(--chip-default-bg, #f1f2f4);
  color: var(--chip-default-fg, #5a5f66);
  border-color: var(--chip-default-border, #d4d7dd);
}
.text-ellipsis-line2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

/* ========== 暗色主题适配 ========== */
html.dark .video-card {
  background: var(--card-bg);
  border-color: var(--divider-color);
  box-shadow: var(--elev-1);
}
html.dark .video-card:hover {
  box-shadow: var(--elev-3);
  border-color: var(--el-color-primary-light-5, #409eff);
}
/* 封面留白区：亮色下的浅蓝渐变在暗色里会发灰发白，换成深灰渐变 */
html.dark .card-cover-wrap {
  background: linear-gradient(135deg, #2A2A2E, #212127);
}
/* 封面图本身保持透明底（留白交给框底/延展层），暗色下不再单独给一层卡片色 */
/* 编辑态勾选框容器：亮色用的白色底在暗色里太突兀 */
html.dark .corner-check { background: rgba(45, 45, 48, 0.95); }
/* 番号胶囊：暗色下用半透明蓝底 + 亮蓝字，保证可读 */
html.dark .code-chip {
  background: rgba(64, 158, 255, 0.18);
  color: var(--el-color-primary-light-3, #79bbff);
}
/* 自定义标签：暗色下用半透明橙底 + 亮橙字，保证可读 */
html.dark .meta-label {
  background: rgba(230, 162, 60, 0.16);
  color: var(--el-color-warning-light-3, #f3d19e);
  border-color: rgba(230, 162, 60, 0.32);
}
html.dark .meta-label.is-more {
  background: rgba(255, 255, 255, 0.06);
  color: var(--window-muted-fg, #909399);
  border-color: var(--el-border-color-lighter, #3a3a3d);
}
</style>
