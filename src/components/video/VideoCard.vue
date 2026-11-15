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
    :data-id="video.Id"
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
      title="单击打开视频详情"
      @click.stop="onCoverClick">
      <img
        v-if="coverUrl"
        :src="coverUrl"
        alt="cover"
        class="card-cover"
        loading="lazy"
        decoding="async"
        @error="onCoverError" />
      <div v-else class="card-cover placeholder">
        <el-icon :size="56" color="var(--window-muted-fg)"><VideoCamera /></el-icon>
        <div class="ph-hint">{{ video.Code || '无封面' }}</div>
      </div>

      <!-- 悬停蒙层：整块画面统一压暗。纯色 + 只过渡 opacity，不留任何局部明暗差。 -->
      <div class="cover-scrim" aria-hidden="true" />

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
      <label v-if="isEdit" class="corner-check" @click.stop="() => {}" @mousedown="lastCheckboxShift = $event.shiftKey">
        <el-checkbox v-model="_checked" size="large" @change="onCheckedChange" />
      </label>      <!-- 标签戳：未看/已看/中字/不同步 -->
      <div class="card-stamps">
        <span v-if="video.HideSync" class="stamp nosync">不同步</span>
        <span v-if="isWatched" class="stamp watched">已看</span>
        <span v-else class="stamp unwatched">未看</span>
        <span v-if="hasSubtitle" class="stamp subtitle">中字</span>
      </div>

      <!-- 续播进度：贴在封面底部的一条内缩短轨。
           刻意不新增信息行 —— 若把进度单独放成卡片底部一行，
           有进度的卡片会比没进度的卡片高出一截，网格会参差不齐。
           常态与悬停是同一套渲染（悬停只额外浮出百分比），
           因此不存在「出现 → 消失」的闪烁。 -->
      <div
        v-if="shownResume !== null"
        class="resume-rail"
        :title="resumeTip">
        <div class="resume-fill" :style="{ width: resumePct + '%' }" />
      </div>
      <span v-if="shownResume !== null" class="resume-pct ds-num">{{ resumePct }}%</span>
    </div>

    <!-- ====== 信息区（星级 / VID+评分 / 日期+时长 / 名称 / 自定义标签） ======
         整块可点击 = 打开详情（用户反馈：番号名称等也应该能跳转，不能只有封面）。
         编辑态下退化为勾选；Ctrl/Cmd 单击仍走快捷多选 —— 与卡片主体的语义一致。 -->
    <div class="card-meta" @click.stop="onMetaClick">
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

    <!-- 播放进度已并入封面底部那条 resume-rail（含悬停浮出的百分比），此处不再重复渲染一条：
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
import { fileStem, formatClock, formatDate } from '@/utils/format';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { useImageFallback } from '@/composables/use-image-fallback';
import { usePlayer } from '@/composables/use-player';
import { useVideoStore } from '@/stores/video.store';
import { useSelectionStore } from '@/stores/selection.store';
import {
  coverUrl as bigCoverUrl, thumbUrl, toFileUrl, parseImageUrls,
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
  /**
   * 右键「加入清单」/「标签管理」：本卡片**不自己持有**这两个对话框。
   * 【为什么】此前它们挂在卡片里：
   *   1) 卡片有上千张，每张预建一套弹窗遮罩会拖垮渲染（原实现只能靠 v-if 延迟挂载打补丁）；
   *   2) 更要命的是 .video-card:hover 带 transform —— 带 transform 的祖先会让
   *      后代的 position:fixed 以该祖先为包含块，弹窗于是跟着卡片一起位移。
   *      鼠标停在弹窗边缘时会反复进出卡片触发 hover/unhover，弹窗随之来回跳，
   *      形成「无限闪屏」；移出窗口后 hover 消失、闪屏停止，但弹窗已被
   *      overflow:hidden 裁到卡片范围内，按钮点不到也关不掉。
   * 统一上抛给 VideoGrid，那里只有一份实例、挂在容器外、append-to-body。
   */
  'ctx-add-to-list': [payload: { dataId: number; title: string }];
  'ctx-tag-manage': [payload: { dataId: number; title: string; labels: string[] }];
  /** 右键「修改信息」：要求详情窗口打开即进入编辑态 */
  'ctx-edit-info': [v: VideoItemDetail];
  /** 刮削完成且已写库，父级可据此刷新列表 */
  scraped: [dataId: number];
}>();

const router = useRouter();
const { api, hasApi } = useApi();
// 统一播放入口（内置/外部自动选择 + 随时可降级到外部）
const player = usePlayer();
const videoStore = useVideoStore();

/**
 * 已看角标：不读 video.Watched（那是 DB 的 ViewCount/ViewDate 快照，
 * 含历史误标数据、且外部播放不写进度），统一按 store 里的真实播放进度判定。
 * 播放进度 >0 才显示「已看」，否则一律「未看」。
 */
const isWatched = computed<boolean>(() => videoStore.watchedOf(props.video));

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
  // playbackProgress 现在保留已看完 / 不足 5s 的记录（供已看角标判定），
  // 但这些记录不画续播条，tooltip 也必须跟着过滤。
  if (!rec || rec.Finished || rec.PositionSec < 5 || rec.DurationSec <= 0) return '';
  return `上次播到 ${formatClock(rec.PositionSec, 'never')} / ${formatClock(rec.DurationSec, 'never')}，点击播放可续播`;
});
const selection = useSelectionStore();
const ctxMenuRef = ref<InstanceType<typeof VideoContextMenu> | null>(null);

/* ---------- 封面 URL（本地大图 → 本地缩略图 → 远程大图/小图兜底） ---------- */
function computeCover(v: any): string | undefined {
  const o = parseImageUrls(v?.ImageUrls)
  // 大图优先：封面现在会按真实比例裁切填充（cover），小缩略图放大后细节不够，
  // 而缩略图只是尺寸小、解码开销省得有限 —— 画质优先。
  // 本地优先保证不退化成远程请求（仅当本地两者都缺失才回退远程）。
  if (o.bigimage_local) return toFileUrl(o.bigimage_local)
  if (o.smallimage_local) return toFileUrl(o.smallimage_local)
  const thumb = thumbUrl(o)
  if (thumb) return thumb
  const cover = bigCoverUrl(o)
  if (cover) return cover
  return v?.BigPicUrl || v?.SmallPicUrl ||undefined
}
/**
 * 封面降级：大图 → 小图 → 占位块。
 * 以前是一个 ref + 手写 if/else 换地址，`computeCover` 已经返回小图时会
 * 再赋一次同样的地址（等于白加载一次）。候选链天然去重，且字段变化会自动回到第 0 级。
 */
const { src: coverUrl, onError: onCoverError } = useImageFallback(() => {
  const big = computeCover(props.video);
  const small = props.video.SmallPicUrl;
  const out: string[] = [];
  if (big) out.push(big);
  if (small && small !== big) out.push(small);
  return out;
});

/* ---------- 封面构图 ----------
 * 一律 cover 满铺：图片等比放大到「短边贴合框」后居中，多出来的部分由框的
 * overflow:hidden 裁掉 —— 视觉上只有圆角把四个角挡掉一点，四边不会被压出黑边。
 * 之前走 contain + 同图模糊延展的版本是错的：留白靠一层糊图补，整屏看下来
 * 每张两边/上下都挂着两块不同质感的底色，比裁掉 10% 的画面难看得多。
 * object-position 必须保持居中：曾经写过 `center bottom`，横图被压到下半部、
 * 上方露出框底，就是「下半才有图、上面是黑的」的来源。 */
/* 图源字段变化 → 候选链自动回到第 0 级（useImageFallback 内部 watch），
   不需要再手写 watch 把地址改回去。 */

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
// el-checkbox 的 @change 载荷是布尔值而非鼠标事件，无法直接读到 shiftKey；
// 这里在 mousedown 时记录 shift 状态，供 onCheckedChange 做区间多选（M1 修复）
const lastCheckboxShift = ref(false);

const rateReadonly = computed({
  get: () => props.video.Rating ?? 0,
  set: () => { /* 只读 */ },
});
const hasSubtitle = computed(() => VideoUtils.hasCnSubtitle(props.video));
/** 原文件名（从 Path 还原 basename，去掉扩展名）：未刮削/未命名的影片用它兜底展示 */
const fileBase = computed(() => fileStem((props.video as any).Path));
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
/** 信息区（番号/名称/日期等）单击：与封面同语义 —— 打开详情。
 *  此前这块只能靠双击卡片主体才能进详情，用户反馈「点击区域太小」。 */
function onMetaClick(e: MouseEvent): void {
  // 编辑态：点信息区也是勾选（与卡片主体一致）
  if (props.isEdit) { toggleChecked({ shift: e.shiftKey }); return; }
  // Ctrl/Cmd + 单击 = 快捷勾选，与主体一致
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    selection.toggle(props.video.Id);
    selection.setAnchor(props.index ?? -1);
    return;
  }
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
function onCheckedChange(): void {
  emit('toggle-edit', props.video.Id, _checked.value, {
    index: props.index,
    shift: lastCheckboxShift.value,   // 见 lastCheckboxShift：@change 拿不到 shiftKey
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
  if (!hasApi) { ElMessage.info('用外部播放器打开（演示）'); return; }
  const ok = await player.playExternal(props.video.Path, dataId.value || undefined);
  if (!ok) ElMessage.error('无法用外部播放器打开：文件不存在或播放器未配置');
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
  // 原实现把「入队失败」和「已有任务（count=0）」都提示成「未重复添加」——
  // 前者是真的没提交成功，用户却被告知「已经有了」，不会再试第二次。这里分开。
  const d = await runActionData(
    () => (api as any).subtitle.batch({ videoPaths: [videoPath] }),
    { label: '字幕生成入队' },
  );
  if (!d) return;
  if (d.count > 0) ElMessage.success(`已加入字幕生成任务，进度见任务面板`);
  else ElMessage.info('该影片已有字幕生成任务，未重复添加');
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

  const r = await runAction(() => api.scrape.start({
    dataId: myDataId || undefined,
    vid,
    dbId: undefined,
    downloadPreview: opts?.downloadPreview ?? false,
    // 主进程的参数名是 overrideInfo（覆盖已刮削的信息）；
    // 这里以前传的是 force —— scrape:start 根本不认这个名字，等于「强制重刮」从来没生效过
    overrideInfo: opts?.force ?? false,
  }), { label: '同步' });
  if (!r.ok) {
    settled = true;
    cleanup();
    loadingMsg.close();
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
}
/**
 * 右键「修改信息」：以前只是把详情窗口打开，用户还得再点一次「编辑」。
 * 这里改成带 edit 标记打开 —— 详情窗口首帧就是编辑态。
 */
function ctxEdit(): void { emit('ctx-edit-info', props.video); }
/** 右键「加入清单」：交给 VideoGrid 上唯一那份清单面板 */
function ctxAddToList(): void {
  emit('ctx-add-to-list', { dataId: dataId.value, title: fullTitle.value });
}
/** 右键「标签管理」：与影片信息页共用同一个弹窗（可点选已有标签 / 新建 / 移除） */
function ctxTagManage(): void {
  emit('ctx-tag-manage', {
    dataId: dataId.value,
    title: fullTitle.value,
    labels: [...(props.video.LabelList || [])],
  });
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
      // 分开说清楚「缺的是哪一样」：一句含糊的「未找到对应文件」既不能
      // 告诉用户该去补刮削还是该重新关联文件，也让人怀疑是程序坏了
      ElMessage({
        type: 'warning',
        duration: 3200,
        message: type === 'image'
          ? '没有找到这部影片的本地图片（可能尚未下载封面，或图片存到了别的目录）'
          : '没有找到视频文件（可能已被移动/删除，可在「影片管理」里重新扫描关联）',
      });
    }
  } catch {
    ElMessage.error('打开位置失败');
  }
}
async function ctxOpenWeb(): Promise<void> {
  const url = props.video.raw?.WebUrl || '';
  if (!url) { ElMessage.warning('没有可用的网页地址'); return; }
  if (hasApi && api?.videoOps?.openWeb) {
    const ok: any = await api.videoOps.openWeb(url);
    if (ok) ElMessage.success('已在浏览器打开');
    else ElMessage.error('无法打开网页：URL 无效或系统未关联浏览器');
    return;
  }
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
          // 就地更新即可：HideSync 不影响当前列表的排序与筛选，
          // 整表重取会把滚动位置弹回顶部（用户明确反馈过这个问题）
          videoStore.bumpStats()
        } else {
          ElMessage.error('标记失败：' + (r?.error || '未知错误'))
        }
      })
      .catch((e: any) => ElMessage.error('标记异常：' + (e?.message || e)))
  } else {
    ElMessage.info(target ? '已标记为不需要同步（演示）' : '已取消标记（演示）')
    props.video.HideSync = target
    videoStore.bumpStats()
  }
}
async function ctxClearInfo(): Promise<void> {
  try {
    await ElMessageBox.confirm('确认清空该视频的所有信息？', '清空信息', { type: 'warning' });
  } catch { return; }
  if (hasApi && api?.video?.update) {
    // 契约：video.update 走 {ok,data} 信封，必须判 r.ok；失败不再假成功
    const r: any = await api.video.update(String(dataId.value), { Title: '', VID: '', Director: '', Series: '', Studio: '', Publisher: '', Plot: '' });
    if (r?.ok) {
      ElMessage.success('已清空信息');
      emit('scraped', dataId.value);   // 清空成功 → 刷新列表让卡片立即反映
      return;
    }
    ElMessage.error('清空信息失败');
    return;
  }
  ElMessage.info('清空信息（演示）');
  emit('scraped', dataId.value);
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
    // 契约(api-contract.ts:789)：exportByDataId 返回裸 boolean，非 {ok,data} 信封，直接判真值
    const ok: boolean = await api.nfo.exportByDataId(String(dataId.value));
    if (ok) { ElMessage.success('NFO 已生成'); return; }
    ElMessage.error('生成 NFO 失败');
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
 * FFmpeg 工具：截图 / GIF / 媒体信息，统一上报给 VideoGrid（那里才知道勾了哪些）
 *
 * 压缩这条路上原本还有一份 ctxExtCompress（外部压缩），但它和 ctxFfCompress  emit
 * 的是同一个 'ctx-compress'，而右键菜单里早已没有对应入口 —— 同一件事两个名字，
 * 于是把死的那条删掉了。
 */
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
    // ⚠ 扁平信封通道（契约声明 { ok, error?, trashed?, alreadyGone? }，没有 data 层），
    // 不能套 runAction —— 它只认 data，会把 trashed / alreadyGone 整个丢掉。
    let r: { ok: boolean; error?: string; trashed?: boolean; alreadyGone?: boolean } | undefined;
    try {
      r = await api.videoOps.deleteFile(p, dataId.value);
    } catch (e: any) {
      r = { ok: false, error: e?.message || String(e) };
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
   之所以取横构图：库里绝大多数封面是 16:9 / 3:2 的横屏大图，竖海报是少数。
   图片一律 cover 满铺（见 .card-cover）：框内永远没有留白，也就永远不需要
   再垫一层模糊延展去补底色。 */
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

/* ---------- 悬停蒙层 ----------
   一整块纯色、只有 opacity 在动。
   之前用 ::after 画了一条「下重上轻」的渐变（底部 58% 黑）：底部恰好是进度条所在处，
   而进度条比蒙层高一层、压不到它 —— 于是周围被压暗、唯独那条没被压，就成了
   「亮色的一条」；渐变本身在悬停进出时明暗幅度最大的位置也在底部，看着就是在闪。
   改成单一纯色层之后，画面与画面上的一切同步明暗，不存在任何一处单独变亮。 */
.cover-scrim {
  position: absolute;
  z-index: 3;
  inset: 0;
  pointer-events: none;
  background: rgba(12, 15, 20, .32);
  opacity: 0;
  transition: opacity var(--dur-base) var(--ease-standard);
}
.video-card:hover .cover-scrim,
.video-card:focus-visible .cover-scrim { opacity: 1; }

.card-cover {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 100%;
  /* 一律 cover：等比放大到短边贴合框、居中，多出的部分由 overflow:hidden 吃掉。
     正常比例（16:9 左右）的图几乎满铺，视觉上只有圆角挡住四个角。
     object-position 恒为 center —— 一旦偏移（曾经的 center bottom），
     画面就会被推到一边、另一侧露出框底，暗色下就是一条黑边。 */
  object-fit: cover;
  object-position: center;
  display: block;
  background: transparent;
  transition: transform var(--dur-slower) var(--ease-smooth);
}
/* 刻意不做悬停缩放：cover 之后图本来就≥框，再 scale 会额外裁掉一圈，
   悬停时偷偷裁图是自找麻烦；且大图在 transform 过渡期间会被重新栅格化，
   Chromium 常先画一帧低清纹理再补清晰，看着就是「闪一下」。
   悬停反馈改由蒙层 + 播放键 + 角标承担。 */
.card-cover.placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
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
  /* 不用 backdrop-filter：它会在悬停出现时强制重建 backdrop root，
     Chromium 有概率先合成一帧高亮再收敛 —— 就是「闪一下」的来源。
     实心半透明底在视觉上没有损失（底下本来就是被压暗的画面）。 */
  background: rgba(15, 23, 42, 0.58);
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

/* 续播进度：封面底部一条内缩的短轨。
   ① 轨道用深色半透明：无论底下的画面是亮是暗，它都只会比周围更暗一点，
      绝不会像早前的中性灰 rgba(127,127,127,.5) 那样，在压暗的画面上反弹出一条亮线。
   ② 内缩 10px、两端收圆：读起来像设计元素，而不是贴在边框上的一条贴纸。
   ③ 悬停与否是同一套渲染（悬停只额外浮出百分比），所以不存在出现/消失的闪烁。 */
.resume-rail {
  position: absolute;
  z-index: 4;
  left: 10px;
  right: 10px;
  bottom: 8px;
  height: 4px;
  border-radius: var(--r-full);
  background: rgba(0, 0, 0, .45);
  /* 不能加 pointer-events: none —— 这条轨带着 title（上次播到 mm:ss / mm:ss），
     设了就没有悬停事件，原生提示永远不会弹出来。点击落在它上面会冒泡到封面，
     行为与点封面一致（打开详情），没有副作用。 */
}
.resume-rail .resume-fill {
  position: relative;
  height: 100%;
  border-radius: var(--r-full);
  background: var(--el-color-primary, #409eff);
  transition: width var(--dur-base) var(--ease-standard);
}
/* 端点小圆头：把「播到这儿」说成一个位置，而不只是一段长度 */
.resume-rail .resume-fill::after {
  content: '';
  position: absolute;
  right: -3px;
  top: 50%;
  width: 7px;
  height: 7px;
  transform: translateY(-50%);
  border-radius: var(--r-full);
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, .55);
}
/* 百分比：常态隐藏，悬停时淡出 —— 精确数值属于「需要时才看」的信息。
   只过渡 opacity（不再同时动 transform / backdrop-filter）：
   多属性同步过渡时 Chromium 有概率先画一帧高亮再收敛，看着就是「闪一下」。 */
.resume-pct {
  position: absolute;
  z-index: 5;
  right: 10px;
  bottom: 16px;
  padding: 1px var(--sp-2);
  border-radius: var(--r-full);
  background: rgba(12, 15, 20, .82);
  color: #fff;
  font-size: var(--fs-2xs);
  font-weight: var(--fw-semibold);
  line-height: 1.6;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--dur-fast) var(--ease-decelerate);
}
.video-card:hover .resume-pct,
.video-card:focus-visible .resume-pct { opacity: 1; }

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
  /* 底色已经接近不透明，backdrop-filter 既没有视觉效果，又会强制重建 backdrop root
     （悬停合成时是已知的闪烁源），去掉。 */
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
  gap: var(--sp-2);
  flex: 1;
  min-width: 0;
  /* 信息区整块可点击（= 打开详情），给一手型与悬停反馈 */
  cursor: pointer;
}
/* 通用信息行：左右分布，单行不溢出 */
.meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  min-width: 0;
}
.meta-row + .meta-row { margin-top: 2px; }
.meta-rate-row { min-height: 20px; justify-content: end; }
.meta-rate-empty { font-size: var(--fs-xs); color: var(--window-muted-fg, #909399); }
.mini-rate { flex-shrink: 0; height: 18px; line-height: 1; }
.mini-rate :deep(.el-rate__icon) { font-size: var(--fs-base); margin-right: 2px; }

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
  gap: var(--sp-1);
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
  transition: color var(--dur-fast) var(--ease-standard);
}
.card-meta:hover .meta-title { color: var(--el-color-primary); }
.meta-labels {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-1);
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
