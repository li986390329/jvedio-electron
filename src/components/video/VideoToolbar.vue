<!--
  视频工具栏 VideoToolbar.vue（对齐 Window_Main:780-930 与 VieModel_VideoList 字段）
  02-主界面重构.md §B4
  - 视图模式：4 种（网格/紧凑/列表/时间线）
  - 排序：10 种（默认/发行日期倒序/ID/评分/热度/时长/大小/演员数/标题/随机）
  - 编辑开关
  - 筛选下拉（观看状态/评级/分级/时长/大小/收藏/带播放路径/有中字/发行日期）
  - 演员切换下拉
-->
<template>
  <div class="toolbar">
    <!-- 左：视图模式 + 筛选 -->
    <div class="group">
      <el-radio-group v-model="localViewMode" size="small" @change="onViewModeChange">
        <el-tooltip content="网格视图">
          <el-radio-button value="grid">
            <el-icon :size="16"><Grid /></el-icon>
          </el-radio-button>
        </el-tooltip>
        <el-tooltip content="紧凑网格">
          <el-radio-button value="compact-grid">
            <el-icon :size="16"><Menu /></el-icon>
          </el-radio-button>
        </el-tooltip>
        <el-tooltip content="列表视图">
          <el-radio-button value="list">
            <el-icon :size="16"><Tickets /></el-icon>
          </el-radio-button>
        </el-tooltip>
        <el-tooltip content="时间线">
          <el-radio-button value="timeline">
            <el-icon :size="16"><Clock /></el-icon>
          </el-radio-button>
        </el-tooltip>
      </el-radio-group>

      <el-divider direction="vertical" style="margin: 0 10px" />

      <!-- 编辑开关 -->
      <el-tooltip :content="isEdit ? '退出编辑模式' : '进入编辑模式（批量选择）'">
        <el-button :type="isEdit ? 'primary' : 'default'" :plain="isEdit" size="small" @click="$emit('toggle-edit')">
          <el-icon style="margin-right:4px"><EditPen /></el-icon>{{ isEdit ? '编辑中' : '编辑' }}
        </el-button>
      </el-tooltip>

      <el-divider direction="vertical" style="margin: 0 10px" />

      <!-- 排序 -->
      <span class="lbl">排序</span>
      <el-select v-model="localSort" size="small" class="w-140" @change="onSortChange">
        <el-option v-for="s in sortFields" :key="s.key" :label="s.label" :value="s.key" />
      </el-select>
      <el-button size="small" circle text :icon="localAsc ? Top : Bottom" @click="toggleAsc" :title="localAsc ? '升序' : '降序'" />

      <el-divider direction="vertical" style="margin: 0 10px" />

      <!-- 筛选：观看状态 -->
      <el-dropdown trigger="click" @command="onFilterCmd('watched', $event)">
        <el-button size="small" :type="watchedFilter != null ? 'success' : 'default'" plain>
          <el-icon style="margin-right:4px"><View /></el-icon>
          {{ watchedLbl }}
        </el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="all">全部（观看）</el-dropdown-item>
            <el-dropdown-item command="watched">已看</el-dropdown-item>
            <el-dropdown-item command="unwatched">未看</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>

      <!-- 筛选：收藏 -->
      <el-dropdown trigger="click" @command="onFilterCmd('fav', $event)">
        <el-button size="small" :type="favFilter ? 'warning' : 'default'" plain>
          <el-icon style="margin-right:4px"><Star /></el-icon>
          {{ favFilter ? '仅收藏' : '收藏：全部' }}
        </el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="all">全部</el-dropdown-item>
            <el-dropdown-item command="only">仅收藏</el-dropdown-item>
            <el-dropdown-item command="not">仅未收藏</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>

      <!-- 评分区间（5分制） -->
      <el-dropdown trigger="click" @command="onFilterCmd('rating', $event)">
        <el-button size="small" :type="ratingFilter != null ? 'primary' : 'default'" plain>
          <el-icon style="margin-right:4px"><Star /></el-icon>
          {{ ratingLbl }}
        </el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="all">全部评分</el-dropdown-item>
            <el-dropdown-item command="0-2">0 ~ 2</el-dropdown-item>
            <el-dropdown-item command="2-3">2 ~ 3</el-dropdown-item>
            <el-dropdown-item command="3-4">3 ~ 4</el-dropdown-item>
            <el-dropdown-item command="4-5">4 ~ 5</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>

      <!-- 更多筛选 -->
      <el-dropdown trigger="click">
        <el-button size="small" plain>
          <el-icon style="margin-right:4px"><Filter /></el-icon>更多
        </el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item @click="$emit('filter-cmd', 'path')"><el-icon style="margin-right:6px"><FolderOpened /></el-icon>有本地播放路径</el-dropdown-item>
            <el-dropdown-item @click="$emit('filter-cmd', 'subtitle')"><el-icon style="margin-right:6px"><ChatDotRound /></el-icon>带中文字幕</el-dropdown-item>
            <el-dropdown-item @click="$emit('filter-cmd', 'duration')"><el-icon style="margin-right:6px"><Timer /></el-icon>按时长筛选</el-dropdown-item>
            <el-dropdown-item @click="$emit('filter-cmd', 'size')"><el-icon style="margin-right:6px"><Coin /></el-icon>按文件大小筛选</el-dropdown-item>
            <el-dropdown-item divided @click="$emit('filter-cmd', 'clear')"><el-icon style="margin-right:6px"><RefreshRight /></el-icon>清空全部筛选</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>

      <el-divider direction="vertical" style="margin: 0 10px" />

      <!-- 演员切换 -->
      <el-tooltip content="演员切换：随机浏览某演员作品">
        <el-select
          v-model="localActorId"
          placeholder="演员切换"
          size="small"
          filterable
          clearable
          class="w-180"
          @change="(v: any) => $emit('actor-change', v as number | null)">
          <el-option v-for="a in actorList" :key="a.id" :label="`${a.name}  ${a.count ? '('+a.count+')' : ''}`" :value="a.id" />
        </el-select>
      </el-tooltip>
    </div>

    <!-- 右：批量操作（编辑态可用） -->
    <div class="group">
      <template v-if="isEdit">
        <el-button size="small" type="primary" plain @click="$emit('batch-fav')"><el-icon style="margin-right:4px"><Star /></el-icon>批量收藏</el-button>
        <el-button size="small" type="warning" plain @click="$emit('batch-tag')"><el-icon style="margin-right:4px"><PriceTag /></el-icon>批量打标</el-button>
        <el-button size="small" type="danger" plain @click="$emit('batch-delete')"><el-icon style="margin-right:4px"><Delete /></el-icon>批量删除</el-button>
      </template>
      <template v-else>
        <el-button size="small" plain @click="$emit('refresh')"><el-icon style="margin-right:4px"><RefreshRight /></el-icon>刷新</el-button>
        <el-button size="small" type="primary" plain @click="$emit('scan-new')"><el-icon style="margin-right:4px"><Upload /></el-icon>扫描新增</el-button>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Grid, Menu, Tickets, Clock, EditPen, Top, Bottom, View, Star, Filter, FolderOpened, ChatDotRound, Timer, Coin, RefreshRight, PriceTag, Delete, Upload } from '@element-plus/icons-vue';
import type { SortField, VideoViewMode } from '@/types';

const props = withDefaults(defineProps<{
  viewMode?: VideoViewMode;
  sort?: string;
  asc?: boolean;
  isEdit?: boolean;
  watchedFilter?: 'all' | 'watched' | 'unwatched' | null;
  favFilter?: 'all' | 'only' | 'not' | null;
  ratingFilter?: string | null;
  actorList?: Array<{ id: number; name: string; count?: number }>;
  actorId?: number | null;
  sortFields?: SortField[];
}>(), {
  viewMode: 'grid',
  sort: 'default',
  asc: false,
  isEdit: false,
  watchedFilter: null,
  favFilter: null,
  ratingFilter: null,
  actorId: null,
  sortFields: () => ([
    { key: 'default',     label: '默认排序' },
    { key: 'release',     label: '发行日期' },
    { key: 'id',          label: '录入 ID' },
    { key: 'rating',      label: '评分' },
    { key: 'hits',        label: '热度（点击量）' },
    { key: 'duration',    label: '时长' },
    { key: 'filesize',    label: '文件大小' },
    { key: 'actorCount',  label: '演员数量' },
    { key: 'title',       label: '标题（拼音）' },
    { key: 'random',      label: '随机排序' },
  ]) as SortField[],
});

const emit = defineEmits<{
  'update:viewMode': [v: VideoViewMode];
  'update:sort': [v: string];
  'update:asc':  [v: boolean];
  'toggle-edit': [];
  'sort-change': [key: string, asc: boolean];
  'filter-change': [key: string, value: string | null];
  'filter-cmd': [cmd: string];
  'actor-change': [id: number | null];
  'refresh': [];
  'scan-new': [];
  'batch-fav': [];
  'batch-tag': [];
  'batch-delete': [];
}>();

const localViewMode = ref<VideoViewMode>(props.viewMode);
const localSort = ref(props.sort);
const localAsc = ref(props.asc);
const watchedFilter = computed(() => props.watchedFilter);
const favFilter = computed(() => props.favFilter);
const ratingFilter = computed(() => props.ratingFilter);
const localActorId = ref<number | null>(props.actorId);

watch(() => props.viewMode, v => localViewMode.value = v);
watch(() => props.sort,     v => localSort.value = v);
watch(() => props.asc,      v => localAsc.value = v);
watch(() => props.actorId,  v => localActorId.value = v);

function onViewModeChange(v: any): void {
  localViewMode.value = v;
  emit('update:viewMode', v as VideoViewMode);
}

const watchedLbl = computed(() => ({ all: '全部（观看）', watched: '仅已看', unwatched: '仅未看' } as const)[watchedFilter.value || 'all']);
const ratingLbl = computed(() => !ratingFilter.value || ratingFilter.value === 'all' ? '评分：全部' : `评分 ${ratingFilter.value}`);

function toggleAsc(): void { localAsc.value = !localAsc.value; emit('update:asc', localAsc.value); emit('sort-change', localSort.value, localAsc.value); }
function onSortChange(v: string): void { emit('update:sort', v); emit('sort-change', v, localAsc.value); }

function onFilterCmd(key: string, val: string): void {
  const mapped = val === 'all' ? null : val;
  emit('filter-change', key, mapped);
}
</script>

<style scoped>
.toolbar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 8px 12px;
  background: var(--toolbar-bg);
  border-bottom: 1px solid var(--divider-color);
  flex-wrap: wrap;
  gap: 8px;
  min-height: 48px;
}
.group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.lbl { font-size: 12px; color: var(--window-muted-fg); }
.w-140 { width: 140px; }
.w-180 { width: 180px; }
</style>