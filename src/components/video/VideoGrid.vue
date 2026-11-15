<!--
  视频网格/列表视图容器 VideoGrid.vue
  02-主界面重构.md §B7
  支持：网格/紧凑网格/列表/时间线 四种视图；编辑态多选；空状态；响应式列数
-->
<template>
  <div class="video-grid-container" :class="['view-' + viewMode]">
    <!-- 加载骨架：首个结果回来之前先给出版位，避免「白闪一下 → 整片弹出」的割裂感。
         骨架沿用真实网格的列宽与封面比例，数据到达时不会有版式位移。 -->
    <div v-if="loading && !list.length" class="grid-inner skeleton-grid" aria-busy="true"
      :class="viewMode === 'compact-grid' ? 'compact' : 'view-grid'"
      :style="{ '--card-width': videoStore.globalImageWidth + 'px' }">
      <div v-for="n in SKELETON_COUNT" :key="'sk' + n" class="sk-card">
        <div class="sk-cover ds-skeleton" />
        <div class="sk-line ds-skeleton" style="width:52%" />
        <div class="sk-line ds-skeleton sm" />
        <div class="sk-line ds-skeleton" style="width:78%" />
      </div>
    </div>

    <!-- 主体：网格/紧凑/列表 -->
    <div v-else-if="list.length"
      ref="gridInnerRef"
      class="grid-inner"
      :style="{ '--card-width': videoStore.globalImageWidth + 'px' }"
      :class="{
        'view-grid': viewMode==='grid',
        'compact':    viewMode==='compact-grid',
        'list-mode':  viewMode==='list',
        'view-timeline': viewMode==='timeline'
      }">

      <!-- 网格 / 紧凑网格
           【性能】大库（数千条）一次性挂载全部卡片会拖垮渲染与图片解码，
           这里改为「增量挂载」：先渲染 CHUNK 条，滚到底部哨兵时再追加一批。
           卡片本身结构不变，因此选中 / 右键菜单 / 编辑态勾选都不受影响。 -->
      <template v-if="viewMode === 'grid' || viewMode === 'compact-grid'">
        <VideoCard
          v-for="(it, idx) in renderedList"
          :key="it.Id"
          :video="it"
          :radius="cardRadius"
          :aspect="aspect"
          :blur-nude="blurNude"
          :is-edit="isEdit"
          :checked="selection.isSelected(it.Id)"
          :index="idx"
          @click="onCardClick(it)"
          @open-detail="$emit('open-detail', $event)"
          @play="$emit('play', $event)"
          @favorite="(vid:number, isFav:boolean) => $emit('favorite', vid, isFav)"
          @toggle-edit="onToggleEdit"
          @ctx-compress="onCtxCompress"
          @ctx-trim="onCtxTrim"
          @ctx-ff-screenshot="onCtxFfScreenshot"
          @ctx-ff-gif="onCtxFfGif"
          @ctx-ff-media-info="onCtxFfMediaInfo"
          @ctx-add-to-list="onCtxAddToList"
          @ctx-tag-manage="onCtxTagManage"
          @ctx-edit-info="(v:VideoItemDetail) => $emit('ctx-edit-info', v)"
          @scraped="(id:number) => $emit('scraped', id)" />
        <!-- 哨兵：滚动到它时再挂载下一批 -->
        <div v-if="hasMore" ref="sentinelRef" class="vg-sentinel" />
      </template>

      <!-- 列表视图 -->
      <div v-if="viewMode==='list'" class="list-table">
        <div class="list-header">
          <span class="col-check">
            <el-checkbox v-if="isEdit" v-model="allChecked" size="small" :indeterminate="partChecked" @change="checkAll" />
          </span>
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
          <div v-for="(it, idx) in renderedList" :key="it.Id"
            class="list-row"
            :class="{ checked: selection.isSelected(it.Id) }"
            tabindex="0"
            :aria-label="`${it.Code} ${titleOf(it)}`"
            @keydown.enter.prevent="$emit('open-detail', it)"
            @click="onCardClick(it)"
            @dblclick="$emit('open-detail', it)">
            <!-- col-check 上的 @click.stop 用于阻止原生 click 冒泡到 .list-row（避免同时触发行选中）；
                 el-checkbox 的 @change 是组件事件、载荷为布尔值，绝不能加 .stop，
                 否则会对布尔值调用 stopPropagation() 抛错，导致勾选完全失效。 -->
            <span class="col-check" @click.stop="() => {}">
              <el-checkbox
                v-if="isEdit"
                :model-value="selection.isSelected(it.Id)"
                size="small"
                @change="onToggleEdit(it.Id, !selection.isSelected(it.Id), { index: idx })" />
            </span>
            <span class="col-cover">
              <img v-if="it.SmallPicUrl" :src="it.SmallPicUrl" loading="lazy" class="mini-cover" />
              <el-icon v-else color="var(--window-muted-fg)"><VideoCamera /></el-icon>
            </span>
            <span class="col-code vid-cell">{{ it.Code }}</span>
            <span class="col-title text-ellipsis" :title="titleOf(it)">{{ titleOf(it) }}</span>
            <span class="col-star text-ellipsis">{{ it.ActorList.join(', ') }}</span>
            <span class="col-rate">
              <el-rate v-model="it.Rating" disabled size="small" :max="5" />
            </span>
            <span class="col-release">{{ dateText(it.ReleaseDate) }}</span>
            <span class="col-fav">
              <el-icon v-if="it.IsFavorite" :color="'var(--jvedio-star-color)'"><Star /></el-icon>
            </span>
            <span class="col-watched">
              <el-icon v-if="videoStore.watchedOf(it)" color="var(--el-color-success)"><Select /></el-icon>
            </span>
          </div>
        </el-scrollbar>
      </div>

      <!-- 时间线视图 -->
      <div v-if="viewMode==='timeline'" class="timeline">
        <el-timeline>
          <el-timeline-item
            v-for="it in renderedList"
            :key="it.Id"
            :timestamp="dateText(it.ReleaseDate)"
            placement="top"
            :color="it.IsFavorite ? 'var(--el-color-warning)' : 'var(--el-color-primary)'">
            <div class="tl-row">
              <img v-if="it.SmallPicUrl" :src="it.SmallPicUrl" class="mini-cover tl" />
              <div class="tl-meta">
                <div class="tl-title">
                  <span class="vid-cell" style="margin-right:8px">{{ it.Code }}</span>
                  <span class="text-ellipsis">{{ titleOf(it) }}</span>
                </div>
                <div class="tl-sub">{{ it.ActorList.join(', ') }} · {{ it.GenreList.join('/') }}</div>
              </div>
            </div>
          </el-timeline-item>
        </el-timeline>
      </div>
    </div>

    <!-- 空状态（按钮全部真实接通，不再出现"点了没反应"） -->
    <!-- 空状态：带分类/清单作用域时不能再说「数据库是空的」——
         那是「筛选没有命中」，说成库空会让用户以为数据丢了。 -->
    <EmptyState v-else
      :mode="error ? 'error' : (isSearching ? 'search' : (classifyKey ? 'classify' : 'empty'))"
      :keyword="keyword"
      :classify-key="classifyKey"
      :error="error"
      :hint="filterHint"
      @retry="emit('refresh')"
      @scan-new="emit('scan-new')"
      @goto-startup="emit('goto-startup')"
      @clear-search="emit('clear-search')" />

    <!-- 右键「加入清单」/「标签管理」的对话框：整个网格只有一份。
         【为什么放这里而不是卡片里】卡片有上千张，且 .video-card:hover 带
         transform —— 弹窗若挂在卡片内，fixed 定位会以卡片为包含块，鼠标在弹窗
         边缘时反复触发卡片 hover → 弹窗跟着位移 → 无限闪屏（且被 overflow:hidden
         裁到卡片内，按钮点不到）。放在容器这一层 + append-to-body 即根除。 -->
    <CustomListDialog ref="listDlgRef" @done="onListDone" />
    <LabelManageDialog ref="labelDlgRef" @saved="onLabelsSaved" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { EditPen, VideoCamera, Star, Select, MagicStick, Refresh, PriceTag, Delete, Camera } from '@element-plus/icons-vue';
import VideoCard from './VideoCard.vue';
import EmptyState from './EmptyState.vue';
import type { VideoItemDetail, VideoViewMode } from '@/types';
import { VideoUtils } from '@/utils/video.utils';
import { formatDate, formatElapsed } from '@/utils/format';
import { useSelectionStore } from '@/stores/selection.store';
import { useMarquee } from '@/composables/use-marquee';
import { useCompressDialog } from '@/composables/use-compress-dialog';
import { useTrimDialog } from '@/composables/use-trim-dialog';
import CustomListDialog from '@/components/dialog/CustomListDialog.vue';
import LabelManageDialog from '@/components/dialog/LabelManageDialog.vue';
import { useVideoStore } from '@/stores/video.store';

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
  /** 首屏/换筛选时列表正在取数：数据未到且当前无内容，渲染骨架而不是空状态 */
  loading?: boolean;
  /** 列表接口失败原因。失败 ≠ 库是空的，必须让用户看到真实报错而不是「空页面」 */
  error?: string;
}>(), {
  viewMode: 'grid',
  isEdit: false,
  blurNude: false,
  cardRadius: 10,
  /* 卡片封面宽高比（宽/高）：单一来源，VideoCard 直接用它，CSS 里不再写第二套值。
     取 16/10（横构图）：库里绝大多数封面是 16:9 / 3:2 的横屏大图，竖海报是少数 ——
     让多数派贴合、少数派靠模糊延展层补两侧，比让多数派挤在竖框里合理。 */
  aspect: '16 / 10',
  isSearching: false,
  keyword: '',
  classifyKey: '',
  loading: false,
  error: '',
});

const emit = defineEmits<{
  select: [v: VideoItemDetail];
  'open-detail': [v: VideoItemDetail];
  play: [v: VideoItemDetail];
  favorite: [vid: number, isFav: boolean];
  'toggle-edit': [id: number, checked: boolean, mods?: { index?: number; shift?: boolean; ctrl?: boolean }];
  /** 某条刮削完成并已写库 */
  scraped: [dataId: number];
  /** 未同步条数变化（供工具栏徽标） */
  'unsynced-count': [n: number];
  /* ---- 空状态里的四个出口，此前声明了却没有向上转发，点了没反应 ---- */
  'scan-new': [];
  'goto-startup': [];
  'clear-search': [];
  /** 列表接口失败后在错误态里点「重试」 */
  refresh: [];
  /**
   * 右键「修改信息」：卡片要求详情窗口打开即进入编辑态。
   * 这里只做转发 —— 「怎么开窗口」是 MainView 的职责（它才持有窗口 API 与当前列表上下文）。
   */
  'ctx-edit-info': [v: VideoItemDetail];
}>();

/** 骨架占位数量：够铺满一屏又不至于在切换时刷出一堆无用的 DOM */
const SKELETON_COUNT = 12;

/* ---------- 增量挂载（大库性能） ----------
 * 一次挂载上千张卡片会让首屏卡死、图片并发解码把内存吃满。
 * 改为先挂载 CHUNK 条，滚动到末尾哨兵时再追加一批（CHUNK）。
 * 不做高度估算/占位，卡片结构保持原样，因此不会出现行高抖动或布局错位。
 */
const CHUNK = 80;
const renderLimit = ref(CHUNK);
const sentinelRef = ref<HTMLElement | null>(null);
const gridInnerRef = ref<HTMLElement | null>(null);
let io: IntersectionObserver | null = null;

const renderedList = computed(() =>
  props.list.length > renderLimit.value ? props.list.slice(0, renderLimit.value) : props.list
);
const hasMore = computed(() => props.list.length > renderLimit.value);

function grow(): void {
  if (!hasMore.value) return;
  renderLimit.value = Math.min(props.list.length, renderLimit.value + CHUNK);
}

/** 哨兵出现在视野附近就再追加一批（root 用滚动容器） */
function setupObserver(): void {
  try { io?.disconnect(); } catch { /* ignore */ }
  io = null;
  if (typeof IntersectionObserver === 'undefined') return;
  const el = sentinelRef.value;
  if (!el) return;
  const root = (el.closest('.grid-inner') as HTMLElement) || null;
  io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) grow();
  }, { root, rootMargin: '400px 0px' });
  io.observe(el);
}

/**
 * 把滚动位置归位。
 * 网格模式的滚动容器就是 .grid-inner；列表模式的滚动发生在 el-scrollbar 的
 * 内部 .el-scrollbar__wrap 上（scroll 不冒泡），必须单独归零 —— 否则翻页后
 * 视口仍停在上页的偏移处，新一页的前十几条被挡在可视区外。
 */
function resetScroll(): void {
  const root = gridInnerRef.value;
  if (!root) return;
  if (root.scrollTop > 0) root.scrollTop = 0;
  root.querySelectorAll<HTMLElement>('.el-scrollbar__wrap').forEach(el => {
    if (el.scrollTop > 0) el.scrollTop = 0;
  });
}

/**
 * 列表「身份签名」：只有真的换了一批数据（换页 / 换筛选 / 换 Tab / 切库）才重置
 * 滚动与增量挂载。
 *
 * 【坑】此前直接 watch props.list 的引用变化。而 props.list 是
 * videoStore.list 这个 computed —— 收藏、打标签这类**就地改某条字段**的操作
 * 也会让它重算并返回一个新数组，于是「点一下收藏 = 换了一批数据」：
 * 滚动位置被归零、已挂载的卡片数被打回 80，页面当场弹回顶部（用户反馈的
 * 「点击收藏后会重置滚动条，页面跳动」，添加标签同理）。
 * 用 DataID 序列做签名后，就地改字段签名不变，只有真的换页/换筛选才归位。
 */
const listSig = computed(() => {
  const l = props.list;
  if (!l.length) return 'ø';
  let s = String(l.length);
  for (const it of l) s += '#' + it.Id;
  return s;
});

watch(listSig, () => {
  renderLimit.value = CHUNK;
  // 归位要在新内容渲染出来之后：内容为空时 scrollTop 会被浏览器夹回 0，
  // 等列表填上后浏览器又会按滚动锚定把它拉回旧位置。
  void nextTick(resetScroll);
  // 等哨兵渲染出来再观察
  void Promise.resolve().then(setupObserver);
}, { immediate: true });

// 哨兵因 v-if 切换而重新出现时，也要挂上观察
watch(hasMore, () => { void Promise.resolve().then(setupObserver); });
watch(() => props.viewMode, () => { void Promise.resolve().then(setupObserver); });

/** 通用兜底：任意模式滚到底部附近都追加一批。
 *  列表模式的滚动发生在 el-scrollbar 内部元素上，scroll 不冒泡，
 *  因此在容器上用捕获监听仍能收到（捕获阶段是自顶向下传递的）。 */
function onScrollCapture(e: Event): void {
  const t = e.target as HTMLElement | null;
  if (!t) return;
  const remain = t.scrollHeight - t.scrollTop - t.clientHeight;
  if (remain < 600) grow();
}

onMounted(() => {
  const el = gridInnerRef.value;
  if (el) el.addEventListener('scroll', onScrollCapture, true);
});

onBeforeUnmount(() => {
  const el = gridInnerRef.value;
  if (el) el.removeEventListener('scroll', onScrollCapture, true);
  try { io?.disconnect(); } catch { /* ignore */ }
  io = null;
});

/* ---------- 多选（全局 SelectionStore，跨页/跨 Tab 保持） ---------- */
const selection = useSelectionStore();
const unsyncedCount = ref(0);

/** 「未同步」判定：标题 / 网页地址 / 图片地址任一为空（与后端 filterUnsyncedDataIds 同口径） */
function isUnsynced(it: VideoItemDetail): boolean {
  const raw: any = it.raw || {};
  const title = String(it.Title || '').trim();
  const webUrl = String(raw.WebUrl ?? '').trim();
  const imageUrls = String(raw.ImageUrls ?? '').trim();
  return !title || !webUrl || !imageUrls;
}

/** 列表/时间线视图的标题：无标题时回退到原文件名（Path 的 basename），与 VideoCard 一致 */
function titleOf(it: VideoItemDetail): string {
  const t = it.Title || it.Title2 || it.Code
  if (t) return t
  const p = (it as any).Path || ''
  if (!p) return '未命名视频'
  const base = p.split(/[\\/]/).pop() || ''
  return base.replace(/\.[^.]+$/, '') || '未命名视频'
}

const unsyncedIds = computed(() => props.list.filter(isUnsynced).map(it => it.Id));

watch(unsyncedIds, ids => {
  unsyncedCount.value = ids.length;
  emit('unsynced-count', ids.length);
}, { immediate: true });

const partChecked = computed(() => {
  const total = props.list.length;
  if (!total) return false;
  const c = props.list.filter(it => selection.isSelected(it.Id)).length;
  return c > 0 && c < total;
});
const allChecked = computed({
  get: () => props.list.length > 0 && props.list.every(it => selection.isSelected(it.Id)),
  set: _v => { /* 通过 checkAll 方法设置 */ },
});
function checkAll(val: boolean): void {
  if (val) selection.selectAll(props.list.map(it => it.Id));
  else selection.deselectAll(props.list.map(it => it.Id));
}
function onSelectAll(): void { selection.selectAll(props.list.map(it => it.Id)); }
function onInvert(): void { selection.invert(props.list.map(it => it.Id)); }
function onSelectUnsynced(): void {
  const ids = unsyncedIds.value;
  if (!ids.length) return;
  selection.selectAll(ids);
}
function onClearSel(): void { selection.deselectAll(props.list.map(it => it.Id)); }

/* ---------- 框选：编辑态下按住拖一片即可批量勾选 ----------
 * 与演员页共用 useMarquee，行为完全一致（Ctrl 追加 / Alt 排除 / Esc 取消）。
 * 只对网格 / 紧凑网格生效：列表视图里行本身就有明确的点击语义，
 * 再叠一层框选会让人分不清「拖」和「选」。
 * 【已知边界】增量挂载意味着未挂载的卡片不在 DOM 里，框不到；
 * 但框选到容器下边缘会自动滚动、滚动随即触发追加挂载，实际能一直往下框。
 */
useMarquee({
  containerRef: gridInnerRef,
  itemSelector: '.video-card',
  enabled: () => !!props.isEdit && (props.viewMode === 'grid' || props.viewMode === 'compact-grid'),
  getKey: el => Number(el.dataset.id || 0) || null,
  snapshot: () => selection.ids(),
  onSelect: ids => selection.setIds(ids.map(Number)),
});

const { api, hasApi } = useApi();
const videoStore = useVideoStore();

/* 两种网格共用同一个设置值（globalImageWidth）作为「卡片宽度基准」，
   各自在 CSS 里按不同比例换算成 minmax() 的列宽下限：
     网格 75%（默认 300 → 225）／紧凑 50%（默认 300 → 150）。
   换算放在 CSS 而非这里，是因为加载骨架也带 .view-grid 类，
   骨架与真实网格会自动用同一套列宽，数据到达时不会跳版。
   详见下方 .grid-inner.view-grid / .grid-inner.compact 的规则注释。 */

/** 首页默认带「有刮削」筛选：结果为空时点明是筛选没命中，而不是「数据库是空的」 */
const filterHint = computed(() => {
  const s = videoStore.filters.scraped;
  if (!s || s === 'all') return '';
  return s === 'scraped'
    ? '当前启用了默认筛选「有刮削」：只显示信息完整的影片。若库里影片尚未刮削，请在工具栏「筛选」中把刮削改为「全部」。'
    : '当前筛选为「无刮削」：只显示信息残缺的影片，切换回「全部」可查看所有影片。';
});

/* ---------- 右键「加入清单」/「标签管理」：整个网格共用一份对话框 ---------- */
const listDlgRef = ref<InstanceType<typeof CustomListDialog> | null>(null);
const labelDlgRef = ref<InstanceType<typeof LabelManageDialog> | null>(null);

function onCtxAddToList(p: { dataId: number; title: string }): void {
  listDlgRef.value?.open({ dataId: p.dataId, title: p.title });
}
function onCtxTagManage(p: { dataId: number; title: string; labels: string[] }): void {
  labelDlgRef.value?.open({ dataId: p.dataId, title: p.title, labels: p.labels });
}
/** 清单面板保存后：刷新侧栏「我的清单」分组与计数 */
function onListDone(): void {
  videoStore.bumpStats();
}
/** 标签保存后：就地更新列表里那一条的标签，并刷新侧栏标签计数（不整表重取） */
function onLabelsSaved(p: { dataId: number; labels: string[] }): void {
  const it = props.list.find(x => Number(x.DataID ?? x.Id) === Number(p.dataId));
  if (it) (it as any).LabelList = [...p.labels];
  videoStore.bumpStats();
}

/**
 * 右键「无损压缩」：
 * - 若处于批量选择模式且该片已被勾选 → 压缩所有勾选的影片
 * - 否则只压缩这一部
 */
const compressDlg = useCompressDialog();
function onCtxCompress(v: VideoItemDetail): void {
  const picked = selection.active && selection.isSelected(v.Id)
    ? props.list.filter(it => selection.isSelected(it.Id))
    : [v];
  const list = picked.map(it => ({
    DataID: Number(it.DataID ?? it.Id),
    VID: it.Code || '',
    Title: it.Title || '',
    Path: String((it as any).Path || ''),
    Size: Number((it as any).Size || 0),
  })).filter(x => !!x.Path);
  // Path 为空（未扫描到本地文件）时 dialog.open 会静默丢弃，这里给出明确提示
  if (!list.length) {
    ElMessage.warning('所选影片没有本地文件路径，无法压缩（请先扫描入库或重新关联文件）');
    return;
  }
  if (list.length < picked.length) {
    ElMessage.warning(`已跳过 ${picked.length - list.length} 部没有本地文件路径的影片`);
  }
  compressDlg.open(list);
}

/**
 * 右键「截断片头（去广告）」：
 * - 若处于批量选择模式且该片已被勾选 → 截断所有勾选的影片
 * - 否则只截断这一部
 */
const trimDlg = useTrimDialog();
function onCtxTrim(v: VideoItemDetail): void {
  const picked = selection.active && selection.isSelected(v.Id)
    ? props.list.filter(it => selection.isSelected(it.Id))
    : [v];
  const list = picked.map(it => ({
    DataID: Number(it.DataID ?? it.Id),
    VID: it.Code || '',
    Title: it.Title || '',
    Path: String((it as any).Path || ''),
    Size: Number((it as any).Size || 0),
  })).filter(x => !!x.Path);
  if (!list.length) {
    ElMessage.warning('所选影片没有本地文件路径，无法截断（请先扫描入库或重新关联文件）');
    return;
  }
  if (list.length < picked.length) {
    ElMessage.warning(`已跳过 ${picked.length - list.length} 部没有本地文件路径的影片`);
  }
  trimDlg.open(list);
}

/* ---------- FFmpeg 工具：截图 / GIF / 媒体信息 ---------- */

/** 右键时取「勾选的多部」还是「仅这一部」，与压缩保持一致 */
function targetsOf(v: VideoItemDetail): VideoItemDetail[] {
  return selection.active && selection.isSelected(v.Id)
    ? props.list.filter(it => selection.isSelected(it.Id))
    : [v];
}

/** 过滤掉没有本地路径的，并给出提示（ffmpeg 吃不到文件就没法干活） */
function withPaths(picked: VideoItemDetail[], action: string): VideoItemDetail[] {
  const ok = picked.filter(it => !!(it as any).Path);
  if (!ok.length) {
    ElMessage.warning(`所选影片没有本地文件路径，无法${action}（请先扫描入库或重新关联文件）`);
    return [];
  }
  if (ok.length < picked.length) {
    ElMessage.warning(`已跳过 ${picked.length - ok.length} 部没有本地文件路径的影片`);
  }
  return ok;
}

/**
 * 逐个提交 ffmpeg 后台任务并统计成功数。
 * 批量提交不能因为某一部失败就整批停 —— 每部单独提示原因，成功的照常入队。
 */
async function submitEach(
  list: VideoItemDetail[],
  submit: (it: VideoItemDetail) => Promise<any>,
): Promise<number> {
  let okCount = 0;
  for (const it of list) {
    const name = it.Code || it.Title || '影片';
    const r = await runAction(() => submit(it), { error: (m) => `${name}：${m}` });
    if (r.ok) okCount++;
  }
  return okCount;
}

/** 批量提交截图任务（edit-banner 批量截图 / 右键多选截图复用） */
async function submitScreenshotTasks(items: VideoItemDetail[], actionName = '生成截图'): Promise<number> {
  if (!hasApi) { ElMessage.info('当前环境不支持'); return 0; }
  const list = withPaths(items, actionName);
  if (!list.length) return 0;
  return submitEach(list, (it) => api.ffmpeg.screenshotTask({
    dataId: Number(it.DataID ?? it.Id),
    videoPath: String((it as any).Path || ''),
  }));
}

/** 生成截图：走后台任务（screenshotManager），不阻塞界面 */
async function onCtxFfScreenshot(v: VideoItemDetail): Promise<void> {
  const okCount = await submitScreenshotTasks(targetsOf(v), '生成截图');
  if (okCount) ElMessage.success(`已提交 ${okCount} 个截图任务，可在任务面板查看进度`);
}

/** 编辑态工具栏：批量截图 */
async function onBatchScreenshot(): Promise<void> {
  const ids = selection.ids();
  const items = props.list.filter(it => ids.includes(it.Id));
  const okCount = await submitScreenshotTasks(items, '批量截图');
  if (okCount) ElMessage.success(`已提交 ${okCount} 个批量截图任务，可在任务面板查看进度`);
}

/** 生成 GIF 预览：同样走后台任务 */
async function onCtxFfGif(v: VideoItemDetail): Promise<void> {
  if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
  const list = withPaths(targetsOf(v), '生成 GIF');
  if (!list.length) return;
  const okCount = await submitEach(list, (it) => api.ffmpeg.gifTask({
    dataId: Number(it.DataID ?? it.Id),
    videoPath: String((it as any).Path || ''),
  }));
  if (okCount) ElMessage.success(`已提交 ${okCount} 个 GIF 任务，可在任务面板查看进度`);
}

/** 查看媒体信息：读一次 ffprobe，弹窗展示（单部，多了没意义） */
async function onCtxFfMediaInfo(v: VideoItemDetail): Promise<void> {
  if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
  const p = String((v as any).Path || '');
  if (!p) { ElMessage.warning('没有本地文件路径，无法读取媒体信息'); return; }
  const d = await runActionData(() => api.ffmpeg.info(p), { label: '读取媒体信息' });
  if (d) {
    const rows: [string, string][] = [
      ['文件', d.fileName || ''],
      ['时长', d.duration ? formatElapsed(d.duration, { hours: false }) : '—'],
      ['分辨率', d.resolution || '—'],
      ['帧率', d.fps ? `${d.fps} fps` : '—'],
      ['视频编码', d.codec || '—'],
      ['音频编码', d.audioCodec || '—'],
      ['封装格式', d.format || '—'],
      ['码率', d.bitrate ? `${Math.round(d.bitrate / 1000)} kbps` : '—'],
      ['体积', d.size ? (d.size / 1024 / 1024).toFixed(1) + ' MB' : '—'],
    ];
    ElMessageBox.alert(
      rows.map(([k, val]) => `<div style="display:flex;gap:12px;line-height:1.9"><span style="width:76px;color:#909399">${k}</span><span>${val}</span></div>`).join(''),
      `媒体信息 · ${v.Code || v.Title || ''}`,
      { dangerouslyUseHTMLString: true, confirmButtonText: '关闭' }
    );
  }
}
function clearSelection(): void { selection.clear(); }

/**
 * 勾选变化
 * - Shift：以锚点为起点的区间多选
 * - 普通：单条取反，并把该位置设为新锚点
 */
function onToggleEdit(id: number, val: boolean, mods?: { index?: number; shift?: boolean; ctrl?: boolean }): void {
  if (mods?.shift && typeof mods.index === 'number') {
    selection.selectRange(props.list.map(it => it.Id), mods.index);
  } else {
    selection.toggle(id, val);
  }
  if (typeof mods?.index === 'number') selection.setAnchor(mods.index);
  emit('toggle-edit', id, val);
}

/* 供父级（MainView 批量操作）读取/控制选中集 */
defineExpose({
  getSelectedIds: () => selection.ids(),
  getUnsyncedIds: () => unsyncedIds.value,
  selectAll: () => onSelectAll(),
  invert: () => onInvert(),
  selectUnsynced: () => onSelectUnsynced(),
  clearSelection,
  batchScreenshot: () => onBatchScreenshot(),
});

function onCardClick(it: VideoItemDetail): void {
  emit('select', it);
}

/* ---------- 列表辅助 ---------- */
function rateRef(it: VideoItemDetail) { return { value: it.Rating || 0 }; }
/** 空值要显示成占位符，和详情/卡片的「空字符串」语义不同 */
function dateText(d?: number | string): string {
  return formatDate(d) || '—';
}
</script>

<style scoped>
.video-grid-container {
  width: 100%; height: 100%;
  display: flex; flex-direction: column;
  padding: var(--sp-4);
  min-width: 0; min-height: 0;
}
.grid-inner {
  flex: 1; min-height: 0; min-width: 0;
  overflow: auto;
  padding: 2px;
  /* 滚动条：细窄圆角、常态低调、悬停才加深，不抢视觉焦点 */
  scrollbar-width: thin;
  scrollbar-color: var(--divider-color) transparent;
}
.grid-inner::-webkit-scrollbar { width: 10px; height: 10px; }
.grid-inner::-webkit-scrollbar-track { background: transparent; }
.grid-inner::-webkit-scrollbar-thumb {
  background: var(--divider-color);
  border-radius: var(--r-full);
  border: 3px solid transparent;
  background-clip: content-box;
  transition: background var(--dur-fast) var(--ease-standard);
}
.grid-inner::-webkit-scrollbar-thumb:hover {
  background: var(--window-muted-fg);
  background-clip: content-box;
}
/* 列数由 repeat(auto-fill, minmax(列宽下限, 1fr)) 按容器实际宽度算，
   列宽下限 = 设置值（--card-width，默认 300） × 视图系数：
     网格 0.75 → 225px，紧凑 0.50 → 150px。
   1280×760 默认窗口去掉侧栏/内边距后内容区约 1040px：
     网格 = 4 列（5 列需 1173px），紧凑 = 6 列（7 列需 1098px）。
   此前两种视图共用 300 / 210 的下限，算出来是 3 列 vs 4 列，只差一列，
   肉眼几乎分不出「网格」与「紧凑网格」—— 这就是本次要修的点。
   max() 是滑块拉到最左时的保底，避免列宽塌到几十像素（保底刻意取小，
   否则滑块低段会被 clamp 吃掉、拖了没反应）；
   滑块拉到最右（360）则是 270 / 180，仍是「紧凑明显更多列」。
   注意 minmax 的第一个参数只是下限，卡片实际宽度由 1fr 均分剩余空间，
   所以设置值从来不等于像素宽度，两个系数只是把它换算成不同视图的密度。 */
.grid-inner.view-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(max(140px, calc(var(--card-width, 300px) * .75)), 1fr));
  /* 关键修复：auto 轨道在容器高度不足时会停在 min-content，导致卡片被压缩成"长条"；
     显式用 max-content 让行高按卡片完整内容（封面+信息区）撑开，溢出交给滚动 */
  grid-auto-rows: max-content;
  gap: var(--sp-4) var(--sp-3);
}
.grid-inner.compact {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(max(96px, calc(var(--card-width, 300px) * .5)), 1fr));
  grid-auto-rows: max-content;
  gap: var(--sp-3) var(--sp-2);
}
/* 紧凑网格不只是「更窄」：信息区也收敛成「番号 + 标题」两行，
   封面比例与网格视图保持一致（缩略图形状不变，只是更小更密）。
   借助 :deep() 穿透子组件作用域，无需给 VideoCard 再加一个 mode prop。 */
/* 窄列时封面按 16:10 只有 60~90px 高，会被 VideoCard 的 min-height:96px
   撑成近方形、反而比网格视图更高 —— 紧凑模式把这个兜底放低。 */
.grid-inner.compact :deep(.card-cover-wrap) { min-height: 72px; }
.grid-inner.compact :deep(.card-meta) { padding: var(--sp-2); gap: var(--sp-1); }
.grid-inner.compact :deep(.meta-row + .meta-row) { display: none; }
.grid-inner.compact :deep(.code-chip) { padding: 1px 6px; font-size: var(--fs-2xs); }
.grid-inner.compact :deep(.meta-title) {
  -webkit-line-clamp: 1;
  line-clamp: 1;
  font-size: var(--fs-sm);
}
.grid-inner.compact :deep(.meta-labels) { display: none; }
/* 卡片入场：交给卡片自身的 .ds-enter（按 index 错峰，见 VideoCard）。
   这里不再统一声明 animation —— 同选择器优先级更高会整条覆盖 .ds-enter，
   且原先的 both 填充会长期锁定终值，悄悄吃掉卡片的 hover 抬升。
   一个元素的入场动画只在它自己身上定义一次。 */

/* 列表视图 */
/* 增量挂载哨兵：滚动到它附近时再挂载下一批卡片 */
.vg-sentinel {
  width: 100%;
  height: 1px;
  grid-column: 1 / -1;
}

.list-table {
  height: 100%;
  display: flex; flex-direction: column;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  background: var(--window-bg);
  overflow: hidden;
}
.list-header, .list-row {
  display: grid;
  grid-template-columns: 40px 72px 104px 1fr 1.2fr 132px 108px 48px 48px;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-sm);
}
.list-header {
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--window-sub-fg);
  background: var(--tabbar-bg);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
}
.list-body { flex: 1; min-height: 0; }
.list-row {
  border-bottom: 1px solid var(--divider-color);
  cursor: pointer;
  position: relative;
  transition: background var(--dur-fast) var(--ease-standard);
}
/* 悬停/选中强调：左侧 2px 锚点比单纯换背景色更容易在密集表格里定位当前行，
   且与侧栏导航、TabBar 用的是同一种「左锚点」语言。 */
.list-row::before {
  content: '';
  position: absolute;
  left: 0; top: 0; bottom: 0;
  width: 2px;
  background: var(--el-color-primary);
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-decelerate);
}
.list-row:hover { background: var(--sidebar-hover-bg); }
.list-row:hover::before,
.list-row.checked::before { opacity: 1; }
.list-row.checked { background: var(--el-color-primary-light-8); }
.mini-cover {
  width: 52px; height: 70px; object-fit: cover;
  border-radius: var(--r-xs);
}
.mini-cover.tl { width: 80px; height: 110px; }
.vid-cell {
  display: inline-block;
  background: var(--chip-primary-bg);
  color: var(--chip-primary-fg);
  font-weight: var(--fw-bold);
  padding: 2px var(--sp-2);
  border-radius: var(--r-xs);
  font-size: var(--fs-xs);
  letter-spacing: var(--ls-wide);
}

/* ---------- 首屏骨架 ----------
   结构与真实卡片对齐：封面 + 三行文本，用同一套列宽 ratio，
   数据到达时用真实卡片替换，不会发生版式位移。 */
.skeleton-grid { pointer-events: none; }
.sk-card {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  padding: var(--sp-3);
  border: 1px solid var(--divider-color);
  border-radius: var(--card-radius, 12px);
  background: var(--card-bg);
}
.sk-cover {
  /* 与真实封面同比例（默认 16/10），数据到达时零位移 */
  aspect-ratio: 16 / 10;
  border-radius: var(--r-sm);
}
.sk-line { height: 11px; border-radius: var(--r-xs); }
.sk-line.sm { height: 9px; width: 40%; }

/* 时间线 */
.timeline { padding: var(--sp-3) var(--sp-2); }
.tl-row {
  display: flex; align-items: flex-start;
  gap: var(--sp-3);
}
.tl-meta { flex: 1; min-width: 0; }
.tl-title {
  font-weight: var(--fw-semibold);
  color: var(--window-fg);
  font-size: var(--fs-base);
  letter-spacing: var(--ls-snug);
  display: flex; align-items: center;
  margin-bottom: var(--sp-1);
}
.tl-sub {
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
  line-height: var(--lh-normal);
}
</style>