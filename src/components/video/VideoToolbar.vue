<!--
  视频工具栏 VideoToolbar.vue（对齐 Window_Main:780-930 与 VieModel_VideoList 字段）
  02-主界面重构.md §B4

  【重构】原先 MainView 依次渲染 SearchBar + VideoToolbar 两个组件，
  两者都带 flex-wrap:wrap，窗口稍窄就折成 4 行（下拉筛选 / 搜索框 / 搜索+高级搜索 / 各类筛选），
  重复入口也多（"高级搜索"与"更多筛选"并存、独立的三个筛选下拉）。
  现合并为**单行工具栏**：
    ① 搜索（字段下拉 + 关键词，Enter 即搜，去掉冗余的"搜索"按钮）
    ② 视图模式  ③ 排序  ④ 筛选面板（观看/收藏/评分/演员 聚合一处，带激活计数）
    ⑤ 右侧操作（编辑 / 刷新 / 扫描新增）
  窗口过窄时最多折成两行，不再出现四行堆叠。
-->
<template>
  <div class="toolbar-wrap">
    <div class="toolbar">
    <!-- 常规工具栏（始终显示；进入选择模式时，批量操作在其下方新增一行） -->
    <!-- ===== ① 搜索：字段下拉 + 关键词 ===== -->
    <div class="search-group">
      <el-select v-model="localField" size="small" class="field-sel" @change="doSearch">
        <el-option v-for="f in fields" :key="f.key" :label="f.label" :value="f.key">
          <div class="fld-opt">
            <el-icon :size="13" style="margin-right:6px;color:var(--el-color-primary)"><component :is="f.icon" /></el-icon>
            <span>{{ f.label }}</span>
          </div>
        </el-option>
      </el-select>

      <el-autocomplete
        v-model="localKeyword"
        class="kw-input"
        size="small"
        :fetch-suggestions="fetchSug"
        :placeholder="`搜索${currentFieldLabel}…（输入即搜）`"
        clearable
        :debounce="180"
        @input="onKeywordInput"
        @select="onSelectSug"
        @keyup.enter="doSearch"
        @clear="doSearch">
        <template #prefix>
          <el-icon color="var(--window-muted-fg)"><Search /></el-icon>
        </template>
        <template #default="{ item }">
          <div class="sug-row">
            <el-icon v-if="item.type==='hist'" :size="13" style="margin-right:6px;color:var(--fg-info)"><Clock /></el-icon>
            <el-icon v-else :size="13" style="margin-right:6px;color:var(--el-color-primary)"><Promotion /></el-icon>
            <span class="text-ellipsis">{{ item.value }}</span>
          </div>
        </template>
      </el-autocomplete>
    </div>

    <!-- ===== ②③④ 视图/排序/筛选：同属「看的方式」，收进一个托盘读成一簇 ===== -->
    <div class="ctl-group">
      <el-radio-group v-model="localViewMode" size="small" class="view-modes" @change="onViewModeChange">
        <el-tooltip content="网格视图"  ><el-radio-button value="grid">        <el-icon :size="15"><Grid /></el-icon>    </el-radio-button></el-tooltip>
        <el-tooltip content="紧凑网格"  ><el-radio-button value="compact-grid"><el-icon :size="15"><Menu /></el-icon>    </el-radio-button></el-tooltip>
        <el-tooltip content="列表视图"  ><el-radio-button value="list">        <el-icon :size="15"><Tickets /></el-icon> </el-radio-button></el-tooltip>
        <el-tooltip content="时间线"    ><el-radio-button value="timeline">    <el-icon :size="15"><Clock /></el-icon>   </el-radio-button></el-tooltip>
      </el-radio-group>

      <el-select v-model="localSort" size="small" class="sort-sel" @change="onSortChange">
        <el-option v-for="s in sortFields" :key="s.key" :label="s.label" :value="s.key" />
      </el-select>
      <el-tooltip :content="isRandomSort ? '随机排序无需升降序' : (localAsc ? '当前升序，点击切降序' : '当前降序，点击切升序')">
        <el-button size="small" circle text class="asc-btn" :icon="localAsc ? Top : Bottom"
          :disabled="isRandomSort" @click="toggleAsc" />
      </el-tooltip>

      <el-dropdown trigger="click" :hide-on-click="false" placement="bottom-start">
      <el-button size="small" plain :type="activeFilterCount ? 'primary' : 'default'">
        <el-icon style="margin-right:4px"><Filter /></el-icon>
        筛选<template v-if="activeFilterCount"> · {{ activeFilterCount }}</template>
      </el-button>
      <template #dropdown>
        <div class="filter-panel" @click.stop>
          <div class="fp-row">
            <span class="fp-lbl">观看</span>
            <el-radio-group v-model="watchedVal" size="small">
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="watched">已看</el-radio-button>
              <el-radio-button value="unwatched">未看</el-radio-button>
            </el-radio-group>
          </div>

          <div class="fp-row">
            <span class="fp-lbl">收藏</span>
            <el-radio-group v-model="favVal" size="small">
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="only">仅收藏</el-radio-button>
              <el-radio-button value="not">未收藏</el-radio-button>
            </el-radio-group>
          </div>

          <div class="fp-row">
            <span class="fp-lbl">评分</span>
            <el-select v-model="ratingVal" size="small" class="fp-sel">
              <el-option label="全部评分" value="all" />
              <el-option label="未评分" value="0" />
              <el-option label="0 ~ 1 星" value="0-1" />
              <el-option label="1 ~ 2 星" value="1-2" />
              <el-option label="2 ~ 3 星" value="2-3" />
              <el-option label="3 ~ 4 星" value="3-4" />
              <el-option label="4 ~ 5 星" value="4-5" />
            </el-select>
          </div>

          <div class="fp-row">
            <span class="fp-lbl">类型</span>
            <el-select v-model="videoTypeVal" size="small" class="fp-sel" placeholder="全部类型">
              <el-option label="全部类型" :value="''" />
              <el-option label="无码" :value="1" />
              <el-option label="有码" :value="2" />
              <el-option label="欧美" :value="3" />
            </el-select>
          </div>

          <div class="fp-row">
            <span class="fp-lbl">刮削</span>
            <el-radio-group v-model="scrapedVal" size="small">
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="scraped">有刮削</el-radio-button>
              <el-radio-button value="unscraped">无刮削</el-radio-button>
            </el-radio-group>
          </div>

          <!-- 年份 + 月份：此前只有年份，想筛「2024 年 3 月以后」表达不出来。
               月份留空 = 整年（下界按 1 月、上界按 12 月参与比较），
               所以只填年份的用法与以前完全一致，不产生行为变化。 -->
          <div class="fp-row">
            <span class="fp-lbl">发行时间</span>
            <div class="fp-range">
              <el-select v-model="yearFromVal" size="small" class="fp-year" clearable placeholder="起始年">
                <el-option v-for="y in YEAR_OPTIONS" :key="y" :label="`${y}`" :value="y" />
              </el-select>
              <el-select v-model="monthFromVal" size="small" class="fp-month" clearable placeholder="全年"
                :disabled="yearFromVal == null">
                <el-option v-for="m in 12" :key="m" :label="`${m} 月`" :value="m" />
              </el-select>
              <span class="fp-sep">—</span>
              <el-select v-model="yearToVal" size="small" class="fp-year" clearable placeholder="截止年">
                <el-option v-for="y in YEAR_OPTIONS" :key="y" :label="`${y}`" :value="y" />
              </el-select>
              <el-select v-model="monthToVal" size="small" class="fp-month" clearable placeholder="全年"
                :disabled="yearToVal == null">
                <el-option v-for="m in 12" :key="m" :label="`${m} 月`" :value="m" />
              </el-select>
            </div>
          </div>

          <div class="fp-row">
            <span class="fp-lbl">时长</span>
            <div class="fp-range">
              <el-input-number
                v-model="durFromVal" size="small" class="fp-num"
                :min="0" :max="9999" :controls="false" placeholder="最短" />
              <span class="fp-sep">—</span>
              <el-input-number
                v-model="durToVal" size="small" class="fp-num"
                :min="0" :max="9999" :controls="false" placeholder="最长" />
              <span class="fp-unit">分钟</span>
            </div>
          </div>

          <div class="fp-row">
            <span class="fp-lbl">大小</span>
            <div class="fp-range">
              <el-input-number
                v-model="sizeFromVal" size="small" class="fp-num"
                :min="0" :max="999999" :controls="false" placeholder="最小" />
              <span class="fp-sep">—</span>
              <el-input-number
                v-model="sizeToVal" size="small" class="fp-num"
                :min="0" :max="999999" :controls="false" placeholder="最大" />
              <span class="fp-unit">MB</span>
            </div>
          </div>

          <!-- 【移除】演员筛选：与搜索框的「演员」字段、演员页、详情窗口的演员入口
               三处重复，且下拉里几百个演员既难找又用不上（真要按演员看就该进演员页）。
               【移除】高级搜索：与这里的筛选面板条件完全重合，等于同一个功能两个入口。 -->

          <div class="fp-foot">
            <el-button link size="small" type="danger" title="恢复默认筛选（有刮削）；要看全部请把上方「刮削」切到「全部」" @click="clearFilters">
              <el-icon style="margin-right:4px"><RefreshRight /></el-icon>重置筛选
            </el-button>
          </div>
        </div>
      </template>
    </el-dropdown>
    </div>

    <div class="spacer" />

    <!-- ===== ⑤ 右侧操作（primary 动作永远最右，形成稳定的视线终点） ===== -->
    <!--
      【修复】批量操作（同步/收藏/打标/删除）统一下沉到 VideoGrid 的 edit-banner，
      工具栏只保留「批量选择」入口，避免进入选择模式后出现上下两排重复按钮。
    -->
    <div class="act-group">
    <el-tooltip :content="isEdit ? '退出批量选择模式' : '进入批量选择（Ctrl+E；Ctrl/Shift+点击卡片可快捷多选）'">
      <el-badge
        :value="selectedCount"
        :max="999"
        :hidden="!isEdit || !selectedCount"
        type="primary"
        class="sel-badge">
        <el-button :type="isEdit ? 'primary' : 'default'" :plain="isEdit" size="small" @click="$emit('toggle-edit')">
          <el-icon style="margin-right:4px"><EditPen /></el-icon>{{ isEdit ? '选择中' : '批量选择' }}
        </el-button>
      </el-badge>
    </el-tooltip>

    <el-tooltip content="刷新列表">
      <el-button size="small" circle plain @click="$emit('refresh')">
        <el-icon :size="15"><RefreshRight /></el-icon>
      </el-button>
    </el-tooltip>

    <el-button size="small" type="primary" plain @click="$emit('scan-new')">
      <el-icon style="margin-right:4px"><Upload /></el-icon>扫描新增
    </el-button>
    </div>
    </div>

    <!-- 编辑态：搜索栏下方新增一行的批量选择操作条（常规工具栏保留，避免上下两排重复） -->
    <div v-if="isEdit" class="sel-bar">
        <span class="sel-count ds-num">已选 <b>{{ selectedCount }}</b> 项</span>
        <!-- 选择类操作：用「描边按钮 + 分组容器」替代 text 按钮，避免看不出是可点的 -->
        <div class="sel-group">
          <el-button size="small" plain @click="$emit('selection-cmd','select-all')">
            <el-icon style="margin-right:3px"><Grid /></el-icon>全选
          </el-button>
          <el-button size="small" plain @click="$emit('selection-cmd','invert')">
            <el-icon style="margin-right:3px"><Refresh /></el-icon>反选
          </el-button>
          <el-button size="small" plain @click="$emit('selection-cmd','select-unsynced')">
            <el-icon style="margin-right:3px"><Top /></el-icon>选未同步<template v-if="unsyncedCount"> · {{ unsyncedCount }}</template>
          </el-button>
          <el-button size="small" plain @click="$emit('selection-cmd','clear')">
            <el-icon style="margin-right:3px"><Close /></el-icon>清空
          </el-button>
        </div>
        <span class="sel-spacer" />
        <el-button size="small" type="success" plain :disabled="!selectedCount" @click="$emit('edit-action','sync')">
          <el-icon style="margin-right:3px"><Refresh /></el-icon>同步
        </el-button>
        <el-button size="small" type="primary" plain :disabled="!selectedCount" @click="$emit('edit-action','screenshot')">
          <el-icon style="margin-right:3px"><Camera /></el-icon>截图
        </el-button>
        <el-button size="small" type="warning" plain :disabled="!selectedCount" @click="$emit('edit-action','tag')">
          <el-icon style="margin-right:3px"><PriceTag /></el-icon>打标
        </el-button>
        <el-button size="small" plain :disabled="!selectedCount" @click="$emit('edit-action','fav')">
          <el-icon style="margin-right:3px"><Star /></el-icon>收藏
        </el-button>
        <el-button size="small" type="warning" plain :disabled="!selectedCount" @click="$emit('edit-action','move')">移动</el-button>
        <el-button size="small" type="danger" plain :disabled="!selectedCount" @click="$emit('edit-action','delete')">
          <el-icon style="margin-right:3px"><Delete /></el-icon>删除
        </el-button>
      </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  Grid, Menu, Tickets, Clock, EditPen, Top, Bottom, Filter,
  RefreshRight, Upload, Search, Promotion,
  Refresh, Camera, PriceTag, Star, Delete, Close,
} from '@element-plus/icons-vue';
import type { SortField, VideoViewMode, SearchField } from '@/types';
import { SEARCH_FIELDS, SORT_FIELDS } from '@/types';
import { useVideoStore } from '@/stores/video.store';

const props = withDefaults(defineProps<{
  viewMode?: VideoViewMode;
  isEdit?: boolean;
  /* ---- 批量选择（SelectionStore 透传，供按钮禁用/徽标）---- */
  selectedCount?: number;
  /** 当前页「信息未同步」条数 */
  unsyncedCount?: number;
  /* ---- 搜索（由原独立 SearchBar 合并而来；历史/建议属主窗口状态，经事件回传）---- */
  history?: string[];
  suggestions?: Array<{ value: string; field?: string; type?: 'hist' | 'suggest' }>;
  fields?: SearchField[];
  sortFields?: SortField[];
}>(), {
  viewMode: 'grid',
  isEdit: false,
  selectedCount: 0,
  unsyncedCount: 0,
  // 选项表不再内联：与 video.store 的搜索字段白名单同一份（@/types）。
  // 内联过一版，结果 store 放行 path、下拉里却没有这一项 —— 用户根本选不到。
  sortFields: () => SORT_FIELDS as SortField[],
  fields: () => SEARCH_FIELDS as SearchField[],
});

const emit = defineEmits<{
  'update:viewMode': [v: VideoViewMode];
  'toggle-edit': [];
  'refresh': [];
  'scan-new': [];
  'edit-action': [action: string];
  'selection-cmd': [cmd: 'select-all' | 'invert' | 'select-unsynced' | 'clear'];
  /** 关键词搜索（store 写入已在本组件直连完成，主窗口只负责维护搜索历史） */
  'search': [field: string, kw: string];
}>();

/** 年份候选项：从当前年倒推到 1970（库里最早也就这个量级），新年份动态生成不必手维护 */
const YEAR_OPTIONS: number[] = (() => {
  const end = new Date().getFullYear() + 1;
  const out: number[] = [];
  for (let y = end; y >= 1970; y--) out.push(y);
  return out;
})();

/* ---------- 状态：排序/筛选直连 videoStore（P1-1 拆透传链） ----------
   以前 17 个 props 经 MainView 的 13-case switch 折回 store；现在工具栏直接
   读写 store 并自行触发 loadList —— 新增筛选项只改本文件一处。
   仍留在 props/emit 的只有真正属于主窗口的状态：
   viewMode（与 VideoGrid 共享）、isEdit、选择计数、搜索历史/建议。 */
const videoStore = useVideoStore();

/** 筛选变更统一出口：与原 MainView.onFilterChange 尾部一致（回第 1 页 + 重查） */
function applyFilter(): void {
  videoStore.filters.page = 1;
  void videoStore.loadList();
}

const localViewMode = ref<VideoViewMode>(props.viewMode);
watch(() => props.viewMode, v => localViewMode.value = v);

/** RANDOM() 每次查询重新洗牌，升/降序没有意义 —— 按钮置灰，避免给出无效的交互暗示 */
const isRandomSort = computed(() => videoStore.filters.sort === 'random');

/* 排序：直接读写 store（原先 update:sort/update:asc + sort-change 三条事件合一） */
const localSort = computed<string>({
  get: () => videoStore.filters.sort as string,
  set: (v) => { videoStore.filters.sort = v as any; },
});
const localAsc = computed<boolean>({
  get: () => !!videoStore.filters.asc,
  set: (v) => { videoStore.filters.asc = v; },
});

/* ---------- 搜索框本地缓冲（输入即搜的防抖载体） ----------
   store 是真源：外部清空（清空搜索按钮/重置筛选）时输入框跟随回显。 */
const localKeyword = ref(videoStore.filters.keyword || '');
const localField = ref(videoStore.filters.searchField as string);
watch(() => videoStore.filters.keyword, v => { localKeyword.value = v || ''; });
watch(() => videoStore.filters.searchField, v => { localField.value = v || 'code'; });

/** 「全部」在 UI 用 'all'，在 store 用 null —— 读写各做一次口径转换 */
function optFilter(key: 'watched' | 'fav' | 'rating') {
  return computed<string>({
    get: () => (videoStore.filters[key] as string) ?? 'all',
    set: (v) => { (videoStore.filters as any)[key] = v === 'all' ? null : v; applyFilter(); },
  });
}
const watchedVal = optFilter('watched');
const favVal = optFilter('fav');
const ratingVal = optFilter('rating');
const scrapedVal = computed<string>({
  // store 的默认态就是 'scraped'，'all'/'scraped'/'unscraped' 三态直存
  get: () => videoStore.filters.scraped ?? 'scraped',
  set: (v) => { videoStore.filters.scraped = (v as any) || 'scraped'; applyFilter(); },
});
const videoTypeVal = computed<number | ''>({
  get: () => videoStore.filters.videoType ?? '',
  set: (v) => { videoStore.filters.videoType = (v === '' || v == null) ? null : Number(v); applyFilter(); },
});
/** 数值区间类筛选：store 默认 null，控件空值也是 null，直接读写 */
function rangeFilter(key: 'yearFrom' | 'yearTo' | 'monthFrom' | 'monthTo' | 'durationFrom' | 'durationTo' | 'sizeFrom' | 'sizeTo') {
  return computed<number | null>({
    get: () => (videoStore.filters as any)[key] ?? null,
    set: (v) => { (videoStore.filters as any)[key] = v ?? null; applyFilter(); },
  });
}
const yearFromVal = rangeFilter('yearFrom');
const yearToVal = rangeFilter('yearTo');
const monthFromVal = rangeFilter('monthFrom');
const monthToVal = rangeFilter('monthTo');
const durFromVal = rangeFilter('durationFrom');
const durToVal = rangeFilter('durationTo');
const sizeFromVal = rangeFilter('sizeFrom');
const sizeToVal = rangeFilter('sizeTo');

/* 【坑】年份被清空时月份必须跟着清空：只留月份而年份为空，
   上层拼不出 'YYYY-MM'，界面上却还显示着一个「3 月」——看着像生效了实际没生效。 */
watch(yearFromVal, v => {
  if (v != null || monthFromVal.value == null) return;
  monthFromVal.value = null;
});
watch(yearToVal, v => {
  if (v != null || monthToVal.value == null) return;
  monthToVal.value = null;
});

/* ---------- 视图 / 排序 ---------- */
function onViewModeChange(v: any): void {
  localViewMode.value = v;
  emit('update:viewMode', v as VideoViewMode);
}
function toggleAsc(): void {
  localAsc.value = !localAsc.value;
  applyFilter();
}
function onSortChange(v: string): void {
  localSort.value = v;
  applyFilter();
}

/* ---------- 筛选 ---------- */
const activeFilterCount = computed(() => {
  const f = videoStore.filters;
  let n = 0;
  if (f.watched) n++;
  if (f.fav) n++;
  if (f.rating) n++;
  if (f.scraped && f.scraped !== 'all') n++;
  if (f.videoType != null) n++;
  if (f.yearFrom != null || f.yearTo != null) n++;
  if (f.durationFrom != null || f.durationTo != null) n++;
  if (f.sizeFrom != null || f.sizeTo != null) n++;
  return n;
});

function clearFilters(): void {
  // 重置为默认筛选（保留默认「有刮削」；排序/每页条数作为浏览偏好保留）。
  // 原先经 MainView.onFilterCmd('clear') → videoStore.resetFilters()，行为等价；
  // 注意 resetFilters 也会清空关键词（DEFAULT_FILTERS.keyword=''），与旧行为一致。
  videoStore.resetFilters();
  applyFilter();
}

/* ---------- 搜索 ---------- */
const currentFieldLabel = computed(
  () => props.fields?.find(f => f.key === localField.value)?.label ?? '关键词'
);
/**
 * 输入即搜：键盘停止 320ms 后自动检索，避免每敲一个字都查库（大库会卡）。
 * 回车 / 选建议 / 清空 / 换字段仍走 doSearch 立即触发，并取消待执行的防抖。
 * 与 ActorView.onSearch 同一套防抖模式，保持交互一致。
 */
let searchTimer: ReturnType<typeof setTimeout> | null = null;
function cancelSearchTimer(): void {
  if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
}
function onKeywordInput(): void {
  cancelSearchTimer();
  searchTimer = setTimeout(() => { searchTimer = null; doSearch(); }, 320);
}
onBeforeUnmount(cancelSearchTimer);
function doSearch(): void {
  cancelSearchTimer();
  // store 直连写入（原先经 update:keyword/update:searchField 两条 v-model 事件绕回）；
  // 搜索历史属主窗口状态，仍经 'search' 事件回传维护。loadList 在这里统一触发，
  // 主窗口的 onSearch 不再重复调用，避免双查。
  videoStore.filters.keyword = localKeyword.value || '';
  videoStore.filters.searchField = localField.value as any;
  emit('search', localField.value, (localKeyword.value || '').trim());
  applyFilter();
}
function onSelectSug(item: any): void {
  localKeyword.value = item.value;
  doSearch();
}
function fetchSug(q: string, cb: (items: any[]) => void): void {
  const k = q.trim().toLowerCase();
  const arr: any[] = [];
  for (const h of props.history || []) {
    if (arr.length >= 5) break;
    if (!k || h.toLowerCase().includes(k)) arr.push({ value: h, type: 'hist' as const });
  }
  for (const s of props.suggestions || []) {
    if (arr.length >= 10) break;
    if (!k || s.value.toLowerCase().includes(k)) arr.push({ ...s, type: s.type || 'suggest' });
  }
  cb(arr);
}
</script>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  background: var(--toolbar-bg);
  border-bottom: 1px solid var(--divider-color);
  min-height: 48px;
  /* 允许在最窄窗口下折行，但元素更紧凑后通常只占一行 */
  flex-wrap: wrap;
}

/* ① 搜索：占据弹性宽度，把右侧按钮推到末尾 */
.search-group {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex: 1 1 260px;
  min-width: 220px;
  max-width: 420px;
}
.field-sel { width: 116px; flex-shrink: 0; }
.kw-input  { flex: 1; min-width: 120px; }

/* ②③④ 固定宽度，不参与伸缩，避免挤压换行 */
/* 按钮内部居中由 design-system.css 全局统一处理（.el-radio-button__inner），此处不重复声明 */
.view-modes { flex-shrink: 0; }
.sort-sel   { width: 116px; flex-shrink: 0; }

.spacer { flex: 1 1 auto; min-width: 0; }

/* 工具栏外层：第一行常规工具栏，第二行（选择模式）批量操作条。
   同时是 itoolbar 容器：内部 @container 反映**内容区真实可用宽度**，
   侧栏拖宽导致内容区变窄时也能正确降级（详见 design-system.css）。 */
.toolbar-wrap {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  min-width: 0;
  container: itoolbar / inline-size;
}

/* 分组托盘：把「看的方式」（视图/排序/筛选）与「做的事」（选择/刷新/扫描）
   各自收进一个浅托盘，让工具栏从「一串等距控件」变成「三个语义区块」。
   托盘底色用中性灰而非阴影：桌面工具栏不该有 Web 卡片式的投影堆叠感。 */
.ctl-group,
.act-group {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  flex-shrink: 0;
  padding: 3px;
  border-radius: var(--r-lg);
  background: rgba(127, 127, 127, .06);
  border: 1px solid transparent;
  transition: border-color var(--dur-fast) var(--ease-standard);
}
/* 控件本身已自带背景（--window-bg），托盘与控件之间的中性灰留白就是分组边界；
   描边只在 hover/聚焦时暗示可交互，常态保持无边框以免噪音 */
.ctl-group:hover,
.act-group:hover { border-color: var(--divider-color); }
.ctl-group :deep(.el-button),
.act-group :deep(.el-button) {
  --el-button-bg-color: var(--window-bg);
  font-weight: var(--fw-medium);
}
/* 升/降序按钮：紧贴排序下拉，形成"排序"这一个语义单元 */
.asc-btn { margin-left: -2px; }

/* 极挤时的降级顺序（内容区真实宽度）：
   ① 900px 收紧字号控件宽度；② 720px 让搜索独占一行，控件整排落到第二行
   —— 刻意做成"可预测的两行"，而不是让 flex-wrap 随机折出三行四行。 */
@container itoolbar (max-width: 900px) {
  .toolbar { gap: var(--sp-1); padding: var(--sp-2); }
  .field-sel { width: 100px; }
  .sort-sel  { width: 96px; }
  .search-group { max-width: none; }
}
@container itoolbar (max-width: 720px) {
  .toolbar { row-gap: var(--sp-2); }
  .search-group { flex: 1 1 100%; min-width: 0; }
  .spacer { display: none; }
  .toolbar > .ctl-group { flex: 1 1 auto; justify-content: flex-start; }
}

/* 批量选择徽标：作为「选择中」按钮右上角的标准角标（不再用空 span 占位） */
.sel-badge { display: inline-flex; align-items: center; }
.sel-badge :deep(.el-badge__content) { height: 16px; line-height: 16px; padding: 0 5px; border: none; }

/* 编辑态批量选择操作条：工具栏下方独立一行，风格与工具栏统一 */
.sel-bar {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: nowrap;
  overflow-x: auto;
  min-width: 0;
  margin-top: var(--sp-2);
  padding: var(--sp-2);
  border: 1px solid var(--divider-color, #ebeef5);
  border-radius: var(--r-lg);
  background: var(--tabbar-bg, rgba(127, 127, 127, 0.06));
}
.sel-count {
  display: inline-flex;
  align-items: center;
  font-size: var(--fs-base);
  font-weight: var(--fw-semibold);
  color: var(--window-fg);
  white-space: nowrap;
  flex-shrink: 0;
  padding: 3px var(--sp-3);
  border-radius: var(--r-sm);
  background: var(--el-color-primary-light-9, rgba(64, 158, 255, 0.1));
  border: 1px solid var(--el-color-primary-light-7, rgba(64, 158, 255, 0.25));
}
.sel-count b { color: var(--el-color-primary); margin: 0 3px; font-size: var(--fs-lg); }

/* 选择类操作（全选/反选/…）分组：描边容器让这组按钮明显可点 */
.sel-group {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  flex-shrink: 0;
  padding: 3px 5px;
  border: 1px solid var(--divider-color, #ebeef5);
  border-radius: var(--r-md);
  background: var(--window-bg, transparent);
}
.sel-group :deep(.el-button) {
  --el-button-bg-color: var(--window-bg, transparent);
  font-weight: var(--fw-medium);
}
.sel-spacer { flex: 1 1 auto; min-width: 8px; }

.fld-opt { display: flex; align-items: center; width: 100%; }
.sug-row { display: flex; align-items: center; font-size: var(--fs-base); padding: 2px 0; }

/* 筛选面板 */
.filter-panel {
  padding: var(--sp-3) var(--sp-3) var(--sp-2);
  min-width: 280px;
}
.fp-row {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  margin-bottom: var(--sp-3);
}
.fp-lbl {
  width: 34px;
  flex-shrink: 0;
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
}
.fp-sel { flex: 1; min-width: 0; }
/* 区间型筛选：两个紧凑数字框 + 分隔线 + 单位 */
.fp-range { display: flex; align-items: center; gap: var(--sp-2); flex: 1; min-width: 0; }
.fp-num { flex: 1; min-width: 0; }
.fp-num :deep(.el-input__inner) { text-align: center; }
.fp-sep { color: var(--window-muted-fg); font-size: var(--fs-sm); flex-shrink: 0; }
.fp-unit { color: var(--window-muted-fg); font-size: var(--fs-sm); flex-shrink: 0; }
/* 年月：年占大头、月收窄（月份只有 12 个选项，不需要和年份一样的宽度）。
   月份禁用态（未选年份）保留边框但压淡，让「先选年」这个先后关系看得出来。 */
.fp-year  { flex: 1 1 auto; min-width: 0; }
.fp-month { flex: 0 1 84px; min-width: 0; }
.fp-month:deep(.el-select__wrapper.is-disabled) { opacity: .5; }
.fp-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: var(--sp-1);
  padding-top: var(--sp-2);
  border-top: 1px solid var(--divider-color);
}
</style>
