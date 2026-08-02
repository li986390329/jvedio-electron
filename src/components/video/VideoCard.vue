<!--
  视频卡片 VideoCard.vue（对齐 VideoDetail.xaml + 原版 GridCard 样式）
  02-主界面重构.md §B7
  卡片宽200，圆角10，模糊背景，右上角收藏/播放，下方信息，底部VID+标题
-->
<template>
  <div
    class="video-card"
    :class="{ 'is-le': blurNude, 'is-favorite': video.IsFavorite, 'is-edit': isEdit, 'checked': _checked }"
    :style="{ '--aspect': aspect, '--card-radius': radius + 'px' }"
    @click="$emit('click', video)"
    @dblclick="$emit('open-detail', video)"
    @contextmenu.prevent="onCtxMenu($event)">
    <div class="card-thumb-wrap">
      <!-- 占位图/缩略图 -->
      <img v-if="video.BigPicUrl" :src="video.BigPicUrl" alt="" class="card-thumb" loading="lazy"
        @error="imgSrc = placeholder" />
      <div v-else class="card-thumb placeholder">
        <el-icon :size="48" color="var(--window-muted-fg)"><VideoCamera /></el-icon>
      </div>

      <!-- 收藏 -->
      <button
        v-if="!isEdit"
        class="corner-btn fav"
        :title="video.IsFavorite ? '取消收藏' : '收藏'"
        @click.stop="toggleFav">
        <el-icon :size="16"><Star :fill="video.IsFavorite ? 'var(--jvedio-star-color)' : 'none'" /></el-icon>
      </button>

      <!-- 播放按钮 -->
      <button v-if="!isEdit && video.Path" class="play-btn" @click.stop="playVideo" title="播放">
        <el-icon :size="22"><VideoPlay /></el-icon>
      </button>

      <!-- 编辑态 勾选框 -->
      <label v-if="isEdit" class="corner-check">
        <el-checkbox v-model="_checked" size="large" @change.stop="onCheckedChange" />
      </label>

      <!-- 标签戳：未看/已看/带磁链/中字 -->
      <div class="card-stamps">
        <span v-if="video.Watched" class="stamp watched">已看</span>
        <span v-else class="stamp unwatched">未看</span>
        <span v-if="hasSubtitle" class="stamp subtitle">中字</span>
      </div>

      <!-- 评级：星级 -->
      <div class="card-rate" v-if="showRating && (video.Rating ?? 0) > 0">
        <el-rate v-model="rateReadonly" disabled size="small" :max="10" />
      </div>
    </div>

    <!-- 文本信息：VID + 标题 -->
    <div class="card-info">
      <div class="vid-row">
        <span class="vid-chip">{{ video.Code || 'UNKNOWN' }}</span>
        <span v-if="video.ReleaseDate" class="release">{{ formatDate(video.ReleaseDate) }}</span>
      </div>
      <div class="card-title text-ellipsis-line2" :title="video.Title || video.Title2">
        {{ video.Title || video.Title2 || '(无标题)' }}
      </div>
    </div>

    <!-- 进度条/已看条 -->
    <div v-if="video.Progress && video.Progress > 0" class="progress-bar">
      <div class="progress-fill" :style="{ width: Math.min(100, video.Progress) + '%' }" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Star, VideoPlay, VideoCamera } from '@element-plus/icons-vue';
import type { VideoItemDetail } from '@/types';
import { VideoUtils } from '@/utils/video.utils';

const props = withDefaults(defineProps<{
  video: VideoItemDetail;
  blurNude?: boolean;
  radius?: number;
  showRating?: boolean;
  aspect?: string;
  isEdit?: boolean;
  checked?: boolean;
}>(), {
  blurNude: false,
  radius: 10,
  showRating: true,
  aspect: '3 / 4',
  isEdit: false,
  checked: false,
});

const emit = defineEmits<{
  click: [v: VideoItemDetail];
  'open-detail': [v: VideoItemDetail];
  play: [v: VideoItemDetail];
  favorite: [vid: number, isFav: boolean];
  'toggle-edit': [id: number, checked: boolean];
}>();

const imgSrc = ref<string | undefined>(props.video.BigPicUrl);
const placeholder = '';
const _checked = ref(props.checked);

watch(() => props.checked, v => _checked.value = v);
watch(() => props.video.BigPicUrl, v => imgSrc.value = v);

const rateReadonly = computed({
  get: () => (props.video.Rating ?? 0),
  set: () => { /* 只读，编辑去详情页 */ },
});

const hasSubtitle = computed(() => VideoUtils.hasCnSubtitle(props.video));

function formatDate(d?: number | string): string {
  if (!d) return '';
  const s = String(d);
  if (s.length === 8) return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
  const dt = new Date(Number(d));
  if (isNaN(dt.getTime())) return s.slice(0, 10);
  return dt.toISOString().slice(0, 10);
}

async function toggleFav(): Promise<void> {
  props.video.IsFavorite = !props.video.IsFavorite;
  emit('favorite', props.video.Id, props.video.IsFavorite);
}
function playVideo(): void { emit('play', props.video); }
function onCtxMenu(_e: MouseEvent): void { /* TODO: 右键菜单：打开文件位置/添加到任务/导出/删除等 */ }
function onCheckedChange(): void { emit('toggle-edit', props.video.Id, _checked.value); }
</script>

<style scoped>
.video-card {
  width: 200px;
  flex-shrink: 0;
  display: flex; flex-direction: column;
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  border-radius: var(--card-radius, 10px);
  overflow: hidden;
  cursor: pointer;
  position: relative;
  transition: transform .18s, box-shadow .18s, border-color .18s;
  box-shadow: 0 1px 2px rgba(0,0,0,0.04);
}
.video-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 6px 18px rgba(0,0,0,0.1);
  border-color: var(--el-color-primary-light-5);
  z-index: 2;
}
.video-card.checked {
  border-color: var(--el-color-primary);
  box-shadow: 0 0 0 2px var(--el-color-primary-light-6) inset;
}
.card-thumb-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: var(--aspect);
  background: var(--el-color-info-light-9);
  overflow: hidden;
  border-bottom: 1px solid var(--divider-color);
}
.card-thumb {
  width: 100%; height: 100%; object-fit: cover;
  display: block;
}
.card-thumb.placeholder {
  display: flex; align-items: center; justify-content: center;
  background: linear-gradient(135deg, var(--el-color-info-light-8), var(--el-color-primary-light-9));
}
.video-card.is-le .card-thumb {
  filter: blur(30px) brightness(0.9);
  transform: scale(1.1);
}

.corner-btn {
  position: absolute;
  width: 32px; height: 32px;
  border: none;
  background: rgba(0,0,0,0.35);
  backdrop-filter: blur(6px);
  color: #fff;
  border-radius: 999px;
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all .15s;
}
.corner-btn.fav { top: 8px; right: 8px; color: var(--jvedio-star-color); }
.corner-btn:hover { background: rgba(0,0,0,0.55); transform: scale(1.1); }
.video-card.is-favorite .corner-btn.fav { background: rgba(255,193,7,0.85); color: #fff; }

.play-btn {
  position: absolute; left: 50%; top: 50%;
  transform: translate(-50%, -50%) scale(0.92);
  opacity: 0;
  width: 54px; height: 54px;
  border: none;
  background: var(--jvedio-play-btn);
  color: #fff;
  border-radius: 999px;
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 6px 20px rgba(224,124,74,0.45);
  transition: all .18s;
}
.video-card:hover .play-btn { opacity: 1; transform: translate(-50%, -50%) scale(1); }
.play-btn:hover { filter: brightness(1.08); }

.corner-check {
  position: absolute; top: 8px; right: 8px;
  width: 28px; height: 28px;
  background: rgba(255,255,255,0.9);
  border-radius: 6px;
  display: flex; align-items: center; justify-content: center;
}

.card-stamps {
  position: absolute; left: 8px; top: 8px;
  display: flex; flex-direction: column; gap: 4px;
}
.stamp {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 4px;
  font-weight: 600;
  color: #fff;
  backdrop-filter: blur(6px);
}
.stamp.unwatched { background: rgba(64,158,255,0.88); }
.stamp.watched   { background: rgba(103,194,58,0.88); }
.stamp.subtitle  { background: rgba(245,108,108,0.88); }

.card-rate {
  position: absolute; bottom: 6px; left: 8px;
  background: rgba(0,0,0,0.4);
  backdrop-filter: blur(4px);
  border-radius: 4px;
  padding: 2px 4px;
}

.card-info {
  padding: 8px 10px 10px;
  display: flex; flex-direction: column;
  gap: 6px;
  flex: 1;
}
.vid-row {
  display: flex; align-items: center; justify-content: space-between;
  gap: 6px;
}
.vid-chip {
  display: inline-block;
  background: var(--el-color-primary-light-8);
  color: var(--el-color-primary);
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  letter-spacing: 0.5px;
}
.release {
  font-size: 11px; color: var(--window-muted-fg);
}
.card-title {
  font-size: 12.5px;
  color: var(--window-fg);
  line-height: 1.4;
  height: 2.8em;
}
.progress-bar {
  height: 3px; background: var(--divider-color);
}
.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--el-color-primary), var(--el-color-success));
  transition: width .3s;
}
</style>