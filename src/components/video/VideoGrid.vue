<!--
  视频网格/列表视图容器 VideoGrid.vue
  02-主界面重构.md §B7
  支持：网格/紧凑网格/列表/时间线 四种视图；编辑态多选；空状态；响应式列数
-->
<template>
  <div class="video-grid-container" :class="['view-' + viewMode]">
    <!-- 工具栏内的编辑态汇总条 -->
    <div v-if="isEdit && selectedIds.size" class="edit-banner">
      <el-icon :size="16"><EditPen /></el-icon>
      <span>已选 {{ selectedIds.size }} 项</span>
      <el-button size="small" type="primary" plain @click="$emit('edit-action', 'tag')">批量打标</el-button>
      <el-button size="small" type="warning" plain @click="$emit('edit-action', 'move')">移动到</el-button>
      <el-button size="small" type="danger" plain @click="$emit('edit-action', 'delete')">删除</el-button>
      <el-button size="small" text @click="clearSelection">清空选择</el-button>
    </div>

    <!-- 主体：网格/紧凑/列表 -->
    <div v-if="list.length"
      class="grid-inner"
      :class="{
        'view-grid': viewMode==='grid',
        'compact':    viewMode==='compact-grid',
        'list-mode':  viewMode==='list',
        'view-timeline': viewMode==='timeline'
      }">

      <!-- 网格 / 紧凑网格 -->
      <VideoCard
        v-if="viewMode === 'grid' || viewMode === 'compact-grid'"
        v-for="it in list"
        :key="it.Id"
        :video="it"
        :radius="cardRadius"
        :aspect="aspect"
        :blur-nude="blurNude"
        :is-edit="isEdit"
        :checked="selectedIds.has(it.Id)"
        @click="onCardClick(it)"
        @open-detail="$emit('open-detail', $event)"
        @play="$emit('play', $event)"
        @favorite="(vid:number, isFav:boolean) => $emit('favorite', vid, isFav)"
        @toggle-edit="onToggleEdit"
        @scraped="(id:number) => $emit('scraped', id)" />

      <!-- 列表视图 -->
      <div v-if="viewMode==='list'" class="list-table">
        <div class="list-header">
          <span class="col-check"><el-checkbox v-model="allChecked" size="small" :indeterminate="partChecked" @change="checkAll" /></span>
          <span class="col-cover">封面</span>
          <span class="col-code">编号</span>
          <span class="col-title">标题</span>
          <span class="col-star">演员</span>
          <span class="col-rate">评分</span>
          <span class="col-release">发行日期</span>
          <span class="col-fav">收藏</span>
          <span class="col-watched">已看</span>
        </div>
        <el-scrollbar class="list-body">
          <div v-for="it in list" :key="it.Id"
            class="list-row"
            :class="{ checked: selectedIds.has(it.Id) }"
            @click="onCardClick(it)"
            @dblclick="$emit('open-detail', it)">
            <span class="col-check"><el-checkbox v-model="checkedMap[it.Id]" size="small" @change.stop="onToggleEdit(it.Id, checkedMap[it.Id])" /></span>
            <span class="col-cover">
              <img v-if="it.SmallPicUrl" :src="it.SmallPicUrl" loading="lazy" class="mini-cover" />
              <el-icon v-else color="var(--window-muted-fg)"><VideoCamera /></el-icon>
            </span>
            <span class="col-code vid-cell">{{ it.Code }}</span>
            <span class="col-title text-ellipsis" :title="it.Title">{{ it.Title || it.Title2 }}</span>
            <span class="col-star text-ellipsis">{{ it.ActorList.join(', ') }}</span>
            <span class="col-rate">
              <el-rate v-model="it.Rating" disabled size="small" :max="5" />
            </span>
            <span class="col-release">{{ formatDate(it.ReleaseDate) }}</span>
            <span class="col-fav">
              <el-icon v-if="it.IsFavorite" :color="'var(--jvedio-star-color)'"><Star /></el-icon>
            </span>
            <span class="col-watched">
              <el-icon v-if="it.Watched" color="var(--el-color-success)"><Select /></el-icon>
            </span>
          </div>
        </el-scrollbar>
      </div>

      <!-- 时间线视图 -->
      <div v-if="viewMode==='timeline'" class="timeline">
        <el-timeline>
          <el-timeline-item
            v-for="it in list"
            :key="it.Id"
            :timestamp="formatDate(it.ReleaseDate)"
            placement="top"
            :color="it.IsFavorite ? 'var(--el-color-warning)' : 'var(--el-color-primary)'">
            <div class="tl-row">
              <img v-if="it.SmallPicUrl" :src="it.SmallPicUrl" class="mini-cover tl" />
              <div class="tl-meta">
                <div class="tl-title">
                  <span class="vid-cell" style="margin-right:8px">{{ it.Code }}</span>
                  <span class="text-ellipsis">{{ it.Title || it.Title2 }}</span>
                </div>
                <div class="tl-sub">{{ it.ActorList.join(', ') }} · {{ it.GenreList.join('/') }}</div>
              </div>
            </div>
          </el-timeline-item>
        </el-timeline>
      </div>
    </div>

    <!-- 空状态 -->
    <EmptyState v-else
      :mode="isSearching ? 'search' : 'empty'"
      :keyword="keyword"
      :classify-key="classifyKey" />
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { EditPen, VideoCamera, Star, Select } from '@element-plus/icons-vue';
import VideoCard from './VideoCard.vue';
import EmptyState from './EmptyState.vue';
import type { VideoItemDetail, VideoViewMode } from '@/types';
import { VideoUtils } from '@/utils/video.utils';

const props = withDefaults(defineProps<{
  list: VideoItemDetail[];
  viewMode?: VideoViewMode;
  isEdit?: boolean;
  blurNude?: boolean;
  cardRadius?: number;
  aspect?: string;
  isSearching?: boolean;
  keyword?: string;
  classifyKey?: string;
}>(), {
  viewMode: 'grid',
  isEdit: false,
  blurNude: false,
  cardRadius: 10,
  aspect: '3 / 4',
  isSearching: false,
  keyword: '',
  classifyKey: '',
});

const emit = defineEmits<{
  select: [v: VideoItemDetail];
  'open-detail': [v: VideoItemDetail];
  play: [v: VideoItemDetail];
  favorite: [vid: number, isFav: boolean];
  'toggle-edit': [id: number, checked: boolean];
  'edit-action': [action: string];
  /** 某条刮削完成并已写库 */
  scraped: [dataId: number];
}>();

/* ---------- 多选 ---------- */
const selectedIds = reactive<Set<number>>(new Set());
const checkedMap = reactive<Record<number, boolean>>({});

watch(() => props.list, l => {
  // 重新同步 checkedMap
  l.forEach(it => { if (!(it.Id in checkedMap)) checkedMap[it.Id] = false; });
});

const partChecked = computed(() => {
  const total = props.list.length;
  if (!total) return false;
  const c = props.list.filter(it => selectedIds.has(it.Id)).length;
  return c > 0 && c < total;
});
const allChecked = computed({
  get: () => props.list.length > 0 && props.list.every(it => selectedIds.has(it.Id)),
  set: _v => { /* 通过 checkAll 方法设置 */ },
});
function checkAll(val: boolean): void {
  props.list.forEach(it => onToggleEdit(it.Id, val));
}
function clearSelection(): void {
  props.list.forEach(it => { checkedMap[it.Id] = false; });
  selectedIds.clear();
}
function onToggleEdit(id: number, val: boolean): void {
  checkedMap[id] = val;
  if (val) selectedIds.add(id); else selectedIds.delete(id);
  emit('toggle-edit', id, val);
}

function onCardClick(it: VideoItemDetail): void { emit('select', it); }

/* ---------- 列表辅助 ---------- */
function rateRef(it: VideoItemDetail) { return { value: it.Rating || 0 }; }
function formatDate(d?: number | string): string {
  if (!d) return '—';
  const s = String(d);
  if (s.length === 8) return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
  const dt = new Date(Number(d));
  if (isNaN(dt.getTime())) return s.slice(0, 10);
  return dt.toISOString().slice(0, 10);
}
</script>

<style scoped>
.video-grid-container {
  width: 100%; height: 100%;
  display: flex; flex-direction: column;
  padding: 10px;
  min-width: 0; min-height: 0;
}
.edit-banner {
  flex-shrink: 0;
  display: flex; align-items: center; gap: 10px;
  padding: 8px 14px;
  background: var(--el-color-primary-light-8);
  border: 1px solid var(--el-color-primary-light-6);
  color: var(--el-color-primary);
  border-radius: 8px;
  margin-bottom: 10px;
  font-size: 13px;
  font-weight: 600;
}

.grid-inner {
  flex: 1; min-height: 0; min-width: 0;
  overflow: auto;
  padding: 4px;
}
.grid-inner.view-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  /* 关键修复：auto 轨道在容器高度不足时会停在 min-content，导致卡片被压缩成"长条"；
     显式用 max-content 让行高按卡片完整内容（封面+信息区）撑开，溢出交给滚动 */
  grid-auto-rows: max-content;
  gap: 14px 10px;
}
.grid-inner.compact {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  grid-auto-rows: max-content;
  gap: 10px 8px;
}

/* 列表视图 */
.list-table {
  height: 100%;
  display: flex; flex-direction: column;
  border: 1px solid var(--divider-color);
  border-radius: 8px;
  background: var(--window-bg);
}
.list-header, .list-row {
  display: grid;
  grid-template-columns: 40px 72px 100px 1fr 1.2fr 130px 110px 50px 50px;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 12.5px;
}
.list-header {
  font-weight: 600;
  color: var(--window-sub-fg);
  background: var(--tabbar-bg);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
}
.list-body { flex: 1; min-height: 0; }
.list-row {
  border-bottom: 1px solid var(--divider-color);
  cursor: pointer;
  transition: background .12s;
}
.list-row:hover { background: var(--sidebar-hover-bg); }
.list-row.checked { background: var(--el-color-primary-light-8); }
.mini-cover {
  width: 52px; height: 70px; object-fit: cover;
  border-radius: 4px;
}
.mini-cover.tl { width: 80px; height: 110px; }
.vid-cell {
  display: inline-block;
  background: var(--el-color-primary-light-8);
  color: var(--el-color-primary);
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
}

/* 时间线 */
.timeline { padding: 10px 6px; }
.tl-row {
  display: flex; align-items: flex-start;
  gap: 14px;
}
.tl-meta { flex: 1; min-width: 0; }
.tl-title {
  font-weight: 600;
  color: var(--window-fg);
  display: flex; align-items: center;
  margin-bottom: 4px;
}
.tl-sub {
  font-size: 12px;
  color: var(--window-muted-fg);
}
</style>