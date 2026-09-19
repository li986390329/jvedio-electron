<!--
  高级搜索对话框 AdvancedSearchDialog.vue
  把 VideoToolbar 上的零散筛选集中到一个窗口里组合后一次性应用：
    关键词 + 搜索字段 / 发行年份 / 时长 / 文件大小 / 类型 / 评分 / 观看 / 收藏 / 刮削
  确认后 emit('apply', patch)，由调用方写入 videoStore.filters 并重新加载列表。
-->
<template>
  <el-dialog
    v-model="visible"
    title="高级搜索"
    width="640px"
    append-to-body
    :close-on-click-modal="false">
    <el-form :model="f" label-width="96px" class="adv-form">
      <el-form-item label="关键词">
        <el-input v-model="f.keyword" placeholder="留空则不限" clearable />
      </el-form-item>
      <el-form-item label="搜索字段">
        <el-select v-model="f.searchField" style="width:220px">
          <el-option v-for="o in SEARCH_FIELDS" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </el-form-item>

      <el-divider content-position="left">范围</el-divider>
      <el-form-item label="发行年份">
        <el-input-number v-model="f.yearFrom" :min="1900" :max="2100" :controls="false" placeholder="起" />
        <span class="sep">—</span>
        <el-input-number v-model="f.yearTo" :min="1900" :max="2100" :controls="false" placeholder="止" />
      </el-form-item>
      <el-form-item label="时长(分钟)">
        <el-input-number v-model="f.durationFrom" :min="0" :max="9999" :controls="false" placeholder="最短" />
        <span class="sep">—</span>
        <el-input-number v-model="f.durationTo" :min="0" :max="9999" :controls="false" placeholder="最长" />
      </el-form-item>
      <el-form-item label="大小(MB)">
        <el-input-number v-model="f.sizeFrom" :min="0" :max="999999" :controls="false" placeholder="最小" />
        <span class="sep">—</span>
        <el-input-number v-model="f.sizeTo" :min="0" :max="999999" :controls="false" placeholder="最大" />
      </el-form-item>

      <el-divider content-position="left">属性</el-divider>
      <el-form-item label="影片类型">
        <el-select v-model="f.videoType" style="width:220px" clearable placeholder="全部类型">
          <el-option label="全部类型" :value="null" />
          <el-option label="常规" :value="0" />
          <el-option label="无码" :value="1" />
          <el-option label="有码" :value="2" />
          <el-option label="欧美" :value="3" />
        </el-select>
      </el-form-item>
      <el-form-item label="用户评分">
        <el-select v-model="f.rating" style="width:220px" clearable placeholder="不限">
          <el-option label="不限" :value="null" />
          <el-option label="未评分" value="0" />
          <el-option label="= 1 分" value="1" />
          <el-option label="= 2 分" value="2" />
          <el-option label="= 3 分" value="3" />
          <el-option label="= 4 分" value="4" />
          <el-option label="= 5 分" value="5" />
          <el-option label="≥ 3 分" value="3-5" />
          <el-option label="≥ 4 分" value="4-5" />
        </el-select>
      </el-form-item>
      <el-form-item label="观看状态">
        <el-radio-group v-model="f.watched">
          <el-radio-button value="all">不限</el-radio-button>
          <el-radio-button value="watched">已看</el-radio-button>
          <el-radio-button value="unwatched">未看</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="收藏状态">
        <el-radio-group v-model="f.fav">
          <el-radio-button value="all">不限</el-radio-button>
          <el-radio-button value="only">已收藏</el-radio-button>
          <el-radio-button value="not">未收藏</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="刮削状态">
        <el-radio-group v-model="f.scraped">
          <el-radio-button value="all">不限</el-radio-button>
          <el-radio-button value="scraped">有刮削</el-radio-button>
          <el-radio-button value="unscraped">无刮削</el-radio-button>
        </el-radio-group>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="onReset">清空条件</el-button>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" @click="onApply">搜索</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue';

const props = defineProps<{
  modelValue: boolean;
  /** 当前生效的筛选条件，用于打开时回填 */
  initial?: Record<string, any>;
}>();
const emit = defineEmits<{
  'update:modelValue': [boolean];
  apply: [patch: Record<string, any>];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

/** 与 video.store 的 SUPPORTED_SEARCH_FIELDS 对齐 */
const SEARCH_FIELDS = [
  { value: 'code', label: '番号 VID' },
  { value: 'title', label: '标题' },
  { value: 'actor', label: '演员' },
  { value: 'path', label: '文件路径' },
  { value: 'director', label: '导演' },
  { value: 'studio', label: '制作商' },
  { value: 'publisher', label: '发行商' },
  { value: 'series', label: '系列' },
  { value: 'plot', label: '简介' },
  { value: 'label', label: '标签' },
];

function emptyForm() {
  return {
    keyword: '', searchField: 'code',
    yearFrom: null as number | null, yearTo: null as number | null,
    durationFrom: null as number | null, durationTo: null as number | null,
    sizeFrom: null as number | null, sizeTo: null as number | null,
    videoType: null as number | null,
    rating: null as string | null,
    watched: 'all', fav: 'all', scraped: 'all',
  };
}

const f = reactive(emptyForm());

// 打开时用当前筛选条件回填，避免每次打开都丢掉已有条件
watch(visible, (open) => {
  if (!open) return;
  const s = (props.initial || {}) as Record<string, any>;
  Object.assign(f, emptyForm());
  f.keyword = String(s.keyword ?? '');
  f.searchField = String(s.searchField || 'code');
  f.yearFrom = s.yearFrom ?? null;
  f.yearTo = s.yearTo ?? null;
  f.durationFrom = s.durationFrom ?? null;
  f.durationTo = s.durationTo ?? null;
  f.sizeFrom = s.sizeFrom ?? null;
  f.sizeTo = s.sizeTo ?? null;
  f.videoType = s.videoType ?? null;
  // rating 在 store 里是字符串（'4-5'）或数字
  f.rating = (s.rating === null || s.rating === undefined || s.rating === 'all') ? null : String(s.rating);
  f.watched = s.watched || 'all';
  f.fav = s.fav || 'all';
  f.scraped = s.scraped || 'all';
});

function onReset(): void {
  Object.assign(f, emptyForm());
}

function onApply(): void {
  emit('apply', {
    keyword: f.keyword.trim(),
    searchField: f.searchField,
    yearFrom: f.yearFrom,
    yearTo: f.yearTo,
    durationFrom: f.durationFrom,
    durationTo: f.durationTo,
    sizeFrom: f.sizeFrom,
    sizeTo: f.sizeTo,
    videoType: f.videoType,
    rating: f.rating,
    watched: f.watched === 'all' ? null : f.watched,
    fav: f.fav === 'all' ? null : f.fav,
    scraped: f.scraped || 'all',
  });
  visible.value = false;
}
</script>

<style scoped>
.adv-form :deep(.el-input-number) { width: 150px; }
.sep { margin: 0 8px; color: var(--window-muted-fg); }
</style>
