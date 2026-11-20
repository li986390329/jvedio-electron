<!--
  主布局 MainView.vue（对齐 Window_Main.xaml 完整结构）
  02-主界面重构.md §B1
  三栏 Grid：[侧栏 200 | 分隔条 4 | 内容 *]
  内容区 Column：30-TabBar | VideoToolbar（含搜索） | VideoGrid | 30-StatusBar
  拖拽分隔条（可拖范围 140 ~ 500）
-->
<template>
  <div class="main-view ds-view-root" :class="{ dark: appStore.themeDark }" @keydown="onKey">
    <!-- ===== 自定义窗口标题栏（无边框模式） ===== -->
    <TitleBar title="Jvedio">
      <template #extra>
        <span class="tb-extra" style="display:inline-flex; align-items:center; gap:8px;">
          <el-dropdown trigger="click" size="small">
            <el-button text size="small" :icon="Switch" :title="dbStore.currentDatabase?.Name || '未选择库'">
              {{ dbStore.currentDatabase?.Name || '未选择库' }}
            </el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item :icon="Switch" @click="router.push('/startup')">切换数据库</el-dropdown-item>
                <el-dropdown-item :icon="Setting" @click="router.push('/settings')">设置</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </span>
      </template>
    </TitleBar>
    <div class="root-horiz">
      <!-- 侧栏 -->
      <SideBar />

      <!-- 分隔条 -->
      <div
        class="grid-splitter"
        :class="{ dragging: isSplitting }"
        @mousedown="onSplitterDown"
        @dblclick="resetSplitter"
        title="拖拽调节侧栏宽度，双击复位" />

      <!-- 主内容 -->
      <div class="content flex-col min-w-0 min-h-0 flex-1">
        <!-- 未选库/无Tab空状态 -->
        <template v-if="!appStore.currentDbId">
          <EmptyDbHint
            @go-startup="router.push('/startup')"
            @scan-new="onEmptyScanNew"
            @create-database="onEmptyCreateDatabase" />
        </template>

        <!-- 已选库但是空库（Count=0）：也显示引导卡片，让用户从扫描新增/建库开始 -->
        <template v-else-if="dbStore.currentDatabase && (Number(dbStore.currentDatabase.Count||0)===0) && videoStore.totalCount===0">
          <EmptyDbHint
            @go-startup="router.push('/startup')"
            @scan-new="onScanNew"
            @create-database="onEmptyCreateDatabase" />
        </template>

        <template v-else>
          <TabBar />

          <!--
            单行工具栏：搜索（字段+关键词）+ 视图模式 + 排序 + 筛选面板 + 操作
            【重构】原 MainView 依次渲染 SearchBar 与 VideoToolbar 两个组件，
            两者都 flex-wrap:wrap，窗口稍窄就折成四行，且"高级搜索"与"更多筛选"重复。
            现合并进 VideoToolbar 一处。
          -->
          <VideoToolbar
            v-model:viewMode="viewMode"
            v-model:sort="videoStore.filters.sort"
            v-model:asc="videoStore.filters.asc"
            v-model:keyword="videoStore.filters.keyword"
            v-model:searchField="videoStore.filters.searchField"
            v-show="showVideoToolbar"
            :is-edit="isEdit"
            :watched-filter="videoStore.filters.watched"
            :fav-filter="videoStore.filters.fav"
            :rating-filter="videoStore.filters.rating"
            :scraped-filter="videoStore.filters.scraped || 'scraped'"
            :video-type="videoStore.filters.videoType"
            :year-from="videoStore.filters.yearFrom"
            :year-to="videoStore.filters.yearTo"
            :month-from="videoStore.filters.monthFrom"
            :month-to="videoStore.filters.monthTo"
            :duration-from="videoStore.filters.durationFrom"
            :duration-to="videoStore.filters.durationTo"
            :size-from="videoStore.filters.sizeFrom"
            :size-to="videoStore.filters.sizeTo"
            :selected-count="selection.count"
            :unsynced-count="unsyncedCount"
            :history="searchHistory"
            :suggestions="searchSug"
            @toggle-edit="isEdit = !isEdit"
            @sort-change="onSortChange"
            @filter-change="onFilterChange"
            @filter-cmd="onFilterCmd"
            @refresh="refresh"
            @scan-new="onScanNew"
            @edit-action="onEditAction"
            @selection-cmd="onSelectionCmd"
            @search="onSearch" />

          <!-- 内容主区域：根据 Tab.type 渲染 -->
          <div class="work-area flex-1 min-w-0 min-h-0">
            <!--
              这里**刻意不使用** <Transition mode="out-in">。
              【为什么】out-in 先播旧视图离场、离场结束后才挂载新视图 —— 这段时间
              内容区里没有任何视图，实测切换瞬间 .work-area 只剩一个 leaving 元素，
              即「点一下分类 → 整片空白」。一旦 leave 的 transitionend 因故未触发
              （系统开了减少动画、GPU 合成卡顿、窗口失焦被节流），这个空白就是永久的，
              表现为「点系列/工作室/导演立马白屏，之后切任何 Tab 都白」。
              视图切换必须是即时的：过渡感交给各视图自己的入场动画
              （LabelBrowser 的 .ds-enter 错峰入场 / VideoGrid 的骨架屏与卡片淡入），
              它们不会让内容区出现空窗。
            -->
            <!-- 视频/收藏/最近 -->
          <VideoGrid
            v-if="isVideoListTab"
            ref="videoGridRef"
            :list="currentTabVideoList"
            :view-mode="viewMode"
            :is-edit="isEdit"
            :blur-nude="appStore.setting.blurThumbnail"
            :is-searching="!!videoStore.filters.keyword"
            :keyword="videoStore.filters.keyword"
            :classify-key="activeScopeLabel"
            :loading="videoStore.loading"
            :error="videoStore.error || ''"
            @refresh="refresh"
            @select="onCardSelect"
            @open-detail="onOpenDetail"
            @play="onPlayVideo"
            @favorite="onFavChange"
            @scan-new="onScanNew"
            @goto-startup="router.push('/startup')"
            @clear-search="onClearSearch"
            @unsynced-count="unsyncedCount = $event"
            @ctx-edit-info="onEditInfo"
            @scraped="onScraped" />

            <!-- 演员 -->
            <ActorView
              v-else-if="currentTab?.type === 'GeoActor'"
              :key="currentTab?.id"
              :focus-actor-id="Number(currentTab?.payload?.actorId) || 0" />

            <!-- 标签/类型/系列/工作室/导演 -->
            <LabelBrowser
              v-else-if="currentTab?.type === 'GeoLabel'"
              :key="currentTab?.id"
              :classify="(currentTab?.payload?.classify as any) || 'Label'"
              :db-id="appStore.currentDbId"
              @select="onSelectClassify" />

            <!-- 发现（在线榜单：演员排行榜 / 高评价 / 新发行） -->
            <DiscoverView
              v-else-if="currentTab?.type === 'GeoDiscover'"
              :key="currentTab?.id"
              :kind="discoverKind"
              @search-actor="onDiscoverSearchActor"
              @search-vid="onDiscoverSearchVid"
              @goto-actor="onDiscoverGotoActor"
              @change="onDiscoverKindChange" />

            <!-- Netflav 浏览（发现栏同级：热门女优/推荐/年度精选/分类影片） -->
            <NetflavPanel v-else-if="currentTab?.type === 'GeoNetflav'"
              :kind="(currentTab?.payload?.kind as any) || 'recommended'"
              @change="onNetflavKindChange"
              @search-vid="onDiscoverSearchVid"
              @goto-actor="onDiscoverGotoActor" />

            <!-- DB 列表浏览（javdb580 固定 tab：全部/有码/欧美） -->
            <JavDbListPanel v-else-if="currentTab?.type === 'GeoJavDbList'"
              :tab="(currentTab?.payload?.tab as any) || 'all'"
              @search-vid="onDiscoverSearchVid" />

            <!-- 任务 -->
            <TaskPanelPlaceholder
              v-else-if="currentTab?.type === 'GeoTask'"
              :key="currentTab?.id"
              :filter-kind="(currentTab?.payload?.filterKind as string) || ''" />

            <!-- 无Tab空状态（四个引导入口此前只 emit、这里没接，点了没反应） -->
            <EmptyTabHint
              v-else
              @open-all="onEmptyTabOpen('all')"
              @open-fav="onEmptyTabOpen('fav')"
              @open-actor="onEmptyTabOpen('actor')"
              @open-label="onEmptyTabOpen('label')" />
          </div>

          <!-- 分页 -->
          <VideoPagination
            v-if="isVideoListTab && videoStore.totalCount > 0"
            v-model:page="videoStore.filters.page"
            v-model:page-size="videoStore.filters.pageSize"
            :total="videoStore.totalCount"
            @change="() => void videoStore.loadList()" />

          <StatusBar
            :total-count="videoStore.totalCount"
            :filtered-count="videoStore.list.length"
            :scrape-count="taskStore.activeCountByKind.scrape || 0"
            :compress-count="taskStore.activeCountByKind.compress || 0"
            :trim-count="taskStore.activeCountByKind.trim || 0"
            :subtitle-count="taskStore.activeCountByKind.subtitle || 0"
            :offline-disks="offlineDisks"
            :drive-auto-hide="driveAutoHide"
            @open-task="onOpenTask"
            @refresh-drive="onRefreshDrive" />

          <!-- 扫描新增 / 扫描进度 / 批量同步 对话框 -->
          <ScanDialog ref="scanDialogRef" @start="onScanNewStart" />
          <ScanProgressDialog ref="scanProgressRef" @open-task="onOpenTask('scrape')" @close="cleanupScanSubs" />
          <BatchSyncDialog ref="batchSyncRef" @confirm="onBatchSyncConfirm" />
          <!-- 【移除】高级搜索对话框：条件与工具栏「筛选」面板完全重合，
               同一个功能两个入口只会让人不知道该点哪个（详见 VideoToolbar 注释） -->
          <!-- 注：视频压缩对话框挂在 App.vue（设置页唤起时 MainView 已卸载，不能挂这里） -->
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, shallowRef, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useAppStore } from '@/stores/app.store';
import { useDatabaseStore } from '@/stores/database.store';
import { useVideoStore } from '@/stores/video.store';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { Switch, Setting } from '@element-plus/icons-vue';

import TitleBar from '@/components/layout/TitleBar.vue';
import SideBar from '@/components/layout/SideBar.vue';
import TabBar from '@/components/layout/TabBar.vue';
import StatusBar from '@/components/layout/StatusBar.vue';
// SearchBar 已合并进 VideoToolbar（单行工具栏），此处不再单独引入
import VideoToolbar from '@/components/video/VideoToolbar.vue';
import VideoGrid from '@/components/video/VideoGrid.vue';
import VideoPagination from '@/components/video/VideoPagination.vue';
import EmptyDbHint from '@/components/hints/EmptyDbHint.vue';
import EmptyTabHint from '@/components/hints/EmptyTabHint.vue';
import ActorView from '@/views/ActorView.vue';
import DiscoverView from '@/views/DiscoverView.vue';
import NetflavPanel from '@/components/discover/NetflavPanel.vue';
import JavDbListPanel from '@/components/discover/JavDbListPanel.vue';
import LabelBrowser from '@/components/hints/LabelBrowser.vue';
import TaskPanelPlaceholder from '@/components/hints/TaskPanelPlaceholder.vue';
// 扫描新增 / 扫描进度 / 批量同步 三个对话框
import ScanDialog from '@/components/dialog/ScanDialog.vue';
import ScanProgressDialog from '@/components/dialog/ScanProgressDialog.vue';
import BatchSyncDialog from '@/components/dialog/BatchSyncDialog.vue';
// 高级搜索窗口

import { useTaskStore } from '@/stores/task.store';
import { useSelectionStore } from '@/stores/selection.store';
// 统一播放入口（内置/外部自动选择 + 降级）
import { usePlayer } from '@/composables/use-player';
import type { VideoViewMode, VideoItemDetail, ShowImageMode, DiscoverKind, TabType } from '@/types';
import type { BatchSyncScope } from '@/components/dialog/BatchSyncDialog.vue';
const router = useRouter();
const appStore = useAppStore();
const dbStore = useDatabaseStore();
const videoStore = useVideoStore();
const { api, hasApi } = useApi();
const player = usePlayer();

/**
 * 问题 C：showImageMode (1/2/3/4) ↔ viewMode ('grid'/'compact-grid'/'list'/'timeline') 双向映射
 * 这样 VideoToolbar 切换视图按钮（绑定 viewMode）才能同步到全局 videoStore.showImageMode
 */
const IMAGE_MODE_TO_VIEW: Record<ShowImageMode, VideoViewMode> = {
  1: 'grid', 2: 'compact-grid', 3: 'list', 4: 'timeline',
} as const;
const VIEW_TO_IMAGE_MODE: Record<string, ShowImageMode> = {
  'grid': 1, 'compact-grid': 2, 'list': 3, 'timeline': 4,
} as const;
const viewMode = ref<VideoViewMode>(IMAGE_MODE_TO_VIEW[videoStore.showImageMode] || 'grid');
watch(viewMode, vm => {
  const im = VIEW_TO_IMAGE_MODE[vm] ?? 1;
  if (videoStore.showImageMode !== im) videoStore.setViewMode(im);
});
watch(() => videoStore.showImageMode, im => {
  const want = IMAGE_MODE_TO_VIEW[im as ShowImageMode] || 'grid';
  if (viewMode.value !== want) viewMode.value = want;
}, { immediate: true });
const isEdit = ref(false);
const videoGridRef = ref<InstanceType<typeof VideoGrid> | null>(null);
const scanDialogRef = ref<InstanceType<typeof ScanDialog> | null>(null);
const scanProgressRef = ref<InstanceType<typeof ScanProgressDialog> | null>(null);
const batchSyncRef = ref<InstanceType<typeof BatchSyncDialog> | null>(null);
// 全局任务中心（状态栏计数 + 任务面板数据源，事件驱动实时刷新）
const taskStore = useTaskStore();
// 全局批量选择中心（跨页/跨 Tab 保持选中集）
const selection = useSelectionStore();
// 当前页「未同步」条数（供工具栏批量同步下拉显示）
const unsyncedCount = ref(0);
// 外接磁盘在线状态（供状态栏「离线磁盘」提示）
const driveStatuses = ref<{ root: string; online: boolean; count: number }[]>([]);
const driveAutoHide = ref(true);
/** 离线（不可达）的磁盘清单 */
const offlineDisks = computed(() => driveStatuses.value.filter(d => !d.online));
// 扫描进度订阅的卸载函数（避免内存泄漏）
const scanUnsubs = ref<{ p?: () => void; c?: () => void }>({});
// 任务中心订阅的停止函数（onMounted 时启动，onBeforeUnmount 时停止）
let stopTaskStore: (() => void) | null = null;

// Tab 切换状态保留：仅当 Tab 列表（id 集合/顺序）变化时才重新应用 payload，
// 单纯切换已存在 Tab 的选中态时保持用户当前的筛选/排序/分页不变。
const prevTabIds = ref('');
const prevSelected = ref('');

// 退出编辑模式时清空选中集，避免下次进入残留旧勾选
watch(isEdit, v => { selection.setActive(v); });
const searchHistory = ref<string[]>([]);
const searchSug = ref<{ value: string; field?: string; type?: 'hist' | 'suggest' }[]>([]);
const actorList = ref<{ id: number; name: string; count?: number }[]>([]);

/* ---------- 分隔条拖拽 ---------- */
const isSplitting = ref(false);
const splitStartX = ref(0);
const splitStartW = ref(appStore.sideGridWidth);
const MIN_W = 140;
const MAX_W = 500;
function onSplitterDown(e: MouseEvent): void {
  isSplitting.value = true;
  splitStartX.value = e.clientX;
  splitStartW.value = appStore.sideGridWidth;
  document.body.style.cursor = 'col-resize';
  window.addEventListener('mousemove', onSplitterMove);
  window.addEventListener('mouseup', onSplitterUp);
}
function onSplitterMove(e: MouseEvent): void {
  if (!isSplitting.value) return;
  const delta = e.clientX - splitStartX.value;
  const w = Math.max(MIN_W, Math.min(MAX_W, splitStartW.value + delta));
  appStore.setSideWidth(w);
}
function onSplitterUp(): void {
  isSplitting.value = false;
  document.body.style.cursor = '';
  window.removeEventListener('mousemove', onSplitterMove);
  window.removeEventListener('mouseup', onSplitterUp);
}
function resetSplitter(): void {
  appStore.setSideWidth(200);
}

/* ---------- 当前Tab ---------- */
const currentTab = computed(() => appStore.tabItems.find(t => t.selected) || null);
/** 当前Tab 是否属于视频列表型（GeoVideo/GeoStar/GeoRecentPlay） */
const isVideoListTab = computed(() =>
  !!currentTab.value && ['GeoVideo', 'GeoStar', 'GeoRecentPlay'].includes(currentTab.value.type));

const currentTabVideoList = computed<VideoItemDetail[]>(() =>
  isVideoListTab.value ? videoStore.list : []);

/** 分类键中文名（Tab 标题、空状态文案共用一处，不会各写一套） */
const CLS_CN: Record<string, string> = {
  Label: '我的标签', Genre: '类型', Series: '系列',
  Studio: '工作室', Director: '导演', Publisher: '发行商',
};

/**
 * 当前生效的「作用域」文案（分类 / 清单 / 演员），传给 VideoGrid 的空状态。
 * 【为什么】筛选没命中时 EmptyState 默认说「数据库是空的 / 从扫描新增开始」，
 *          那会被读成数据丢了；实际只是这个作用域下没有条目，必须说清楚。
 */
const activeScopeLabel = computed(() => {
  const f = videoStore.filters;
  if (f.classify && f.classifyValue) return `${CLS_CN[f.classify] || f.classify}：${f.classifyValue}`;
  if (f.listName) return `清单：${f.listName}`;
  return '';
});

/** 发现栏目当前子栏目（存在 Tab.payload.kind） */
const discoverKind = computed<DiscoverKind>(
  () => (currentTab.value?.payload?.kind as DiscoverKind) || 'actorRanking');

/** 视频工具栏只服务视频列表型 Tab（演员/任务/发现/Netflav 都有自己的头部） */
const showVideoToolbar = computed(() =>
  !!currentTab.value && !['GeoActor', 'GeoDiscover', 'GeoTask', 'GeoNetflav', 'GeoJavDbList'].includes(currentTab.value.type));

const DISCOVER_TITLES: Record<DiscoverKind, string> = {
  actorRanking: '演员排行榜',
  bestRated: '高评价',
  newRelease: '新发行',
  wishlist: '意向收藏',
  javdb: 'JavDB',
};

/** 发现栏目内切换子栏目：同步回当前 Tab 的 payload 与标题，保持 Tab 名与内容一致 */
function onDiscoverKindChange(kind: DiscoverKind): void {
  const t = appStore.tabItems.find(x => x.selected);
  if (!t) return;
  t.payload = { ...(t.payload || {}), kind };
  t.name = DISCOVER_TITLES[kind] || t.name;
}

/** Netflav 面板内切换栏目：同样同步回 Tab 的 payload 与标题 */
const NETFLAV_TITLES: Record<string, string> = {
  recommended: '推荐给你', actress: '热门女优', year: '年度精选', others: '其他影片',
};
function onNetflavKindChange(kind: string): void {
  const t = appStore.tabItems.find(x => x.selected);
  if (!t) return;
  t.payload = { ...(t.payload || {}), kind };
  t.name = NETFLAV_TITLES[kind] || t.name;
}

/** 点击排行榜演员卡片 → 切到视频列表并按演员名搜索其本地作品 */
function onDiscoverSearchActor(name: string): void {
  if (!name) return;
  videoStore.filters.actorId = null;
  appStore.addTab('GeoVideo', `演员：${name}`, { scope: 'AllVideos' });
  void nextTick(() => onSearch('actor', name));
}

/** 点击榜单影片卡片（本地已收录）→ 切到视频列表并按番号搜索 */
function onDiscoverSearchVid(vid: string): void {
  if (!vid) return;
  videoStore.filters.actorId = null;
  appStore.addTab('GeoVideo', `番号：${vid}`, { scope: 'AllVideos' });
  void nextTick(() => onSearch('code', vid));
}

/**
 * 发现类目（详情 / 演员作品）点「已收录演员」→ 打开演员列表页并选中。
 * payload 里带 actorId 是为了让 addTab 的去重键落在具体演员上：
 * 再点同一个演员会复用同一个 Tab（而不是又开一个空的演员列表），
 * ActorView 则靠这个 actorId 定位到列表里的那一位并展开档案。
 */
function onDiscoverGotoActor(actorId: number, name: string): void {
  if (!actorId) return;
  appStore.addTab('GeoActor', '演员列表', { actorId, name });
}

/* ---------- 数据加载 ---------- */
/** 单条刮削完成（已写库）：静默重载列表，让卡片显示新标题/封面，不打扰用户 */
async function onScraped(_dataId: number): Promise<void> {
  try {
    await videoStore.loadList();
  } catch (e: any) {
    console.warn('[MainView] 刮削后刷新列表失败：', e?.message || e);
  }
}

async function refresh(): Promise<void> {
  try {
    await dbStore.loadDatabases();
    await videoStore.loadList();
    ElMessage.success('刷新完成');
  } catch (e: any) {
    ElMessage.error('刷新失败：' + (e?.message || e));
  }
}

watch(() => appStore.tabItems.map(t => t.id + '_' + t.selected).join('|'),
  async () => {
    try {
      // 【问题 B】有数据库但 Tab 列表为空 → 自动创建默认「全部视频」Tab，解决「进入主页默认空」
      if (appStore.currentDbId && appStore.tabItems.length === 0) {
        appStore.addTab('GeoVideo', '全部视频', { scope: 'AllVideos' }, { select: true, pin: true });
        return;
      }

      // 区分「Tab 列表结构变化」（新增/删除/排序）与「仅选中态变化」：
      // 只有前者才重新应用 payload，后者保留用户当前的筛选/排序/分页状态。
      const ids = appStore.tabItems.map(t => t.id).join(',');
      const selected = appStore.tabItems.map(t => (t.selected ? '1' : '0')).join('');
      const idsChanged = ids !== prevTabIds.value;
      const selectedTabId = currentTab.value?.id || '';
      const isNewTab = idsChanged && selectedTabId && !prevTabIds.value.split(',').includes(selectedTabId);
      prevTabIds.value = ids;
      prevSelected.value = selected;

      /**
       * 何时按 Tab.payload 重设筛选：
       *  ① 本次新增 / 重建的 Tab（原逻辑）；
       *  ② Tab 自带「作用域」（scope / classify / actorId / listName / favoriteOnly）。
       *
       * 【为什么补 ②】只看 ① 时，点过一次「标签：黑丝」后再点顶部已经存在的
       * 「全部视频」Tab，Tab 结构没变 → isNewTab=false → 不重设筛选 →
       * 仍带着 classify=黑丝 去查全部视频，于是「每个 Tab 都是空的」。
       * 带作用域的 Tab 天然代表一种确定的取数口径，点它就该回到那个口径；
       * 反之 payload 为空的动态 Tab（搜索结果等）继续保留用户当前筛选。
       */
      const payload = currentTab.value?.payload || {};
      const hasScope = !!(payload.scope || payload.classify || payload.actorId
        || payload.listName || payload.favoriteOnly);
      if (isVideoListTab.value && (isNewTab || hasScope)) {
        videoStore.applyTabFilters(payload);
      }
      /**
       * 【坑】此前这里还加了 `&& !videoStore.loading`：若切 Tab 时上一次取数还在飞，
       * 就整段跳过 —— 于是筛选已经换了、列表却还是旧的（甚至停在空结果上不再刷新）。
       * 现在 loadList 内部有并发令牌（先发后到的旧响应整包丢弃），重复请求是安全的，
       * 所以这里无条件重载：只要 Tab 换了，看到的就必须是这个 Tab 口径下的数据。
       */
      if (isVideoListTab.value) {
        await nextTick();
        await videoStore.loadList();
      }
    } catch (e: any) {
      // 切 Tab 的取数/筛选绝不能把 watcher 打死 —— 挂了之后所有 Tab 都不再刷新，
      // 表现为「怎么切都是上一页 / 全空」。这里兜住并暴露真实原因。
      console.error('[MainView] 切换 Tab 处理失败：', e);
      try { ElMessage.error('切换页面失败：' + (e?.message || String(e))); } catch { /* ignore */ }
    }
  }, { immediate: true });

/**
 * 无 Tab 时的引导入口（EmptyTabHint 的四个按钮）。
 * 入口定义与侧栏保持一致：视频列表型要先 applyTabFilters 清掉残留筛选，
 * 否则会把「我的收藏」变成「收藏 ∩ 上一次关键字」而几乎为空。
 */
function onEmptyTabOpen(kind: 'all' | 'fav' | 'actor' | 'label'): void {
  const map = {
    all:   { type: 'GeoVideo', label: '全部视频', payload: { scope: 'AllVideos' } },
    fav:   { type: 'GeoStar',  label: '我的收藏', payload: { scope: 'Favorite', favoriteOnly: true } },
    actor: { type: 'GeoActor', label: '演员列表', payload: {} },
    label: { type: 'GeoLabel', label: '我的标签', payload: { classify: 'Label' } },
  } as const;
  const t = map[kind];
  if (!t) return;
  if (t.type === 'GeoVideo' || t.type === 'GeoStar') videoStore.applyTabFilters(t.payload);
  appStore.addTab(t.type as TabType, t.label, t.payload);
}

/**
 * 【问题 F】把 Tab.payload 的筛选条件同步到 videoStore.filters
 * 支持的 payload 字段：scope='Favorite/RecentPlay/AllVideos' / actorId / classify / value
 *
 * 实现已下沉到 videoStore.applyTabFilters（先清空旧筛选再应用），
 * 侧栏导航与顶部 TabBar 切换共用同一套逻辑，避免两处行为不一致。
 */
function applyTabPayloadToFilters(payload: Record<string, any>): void {
  videoStore.applyTabFilters(payload);
}

watch(() => appStore.currentDbId, id => {
  if (id && dbStore.databases.length === 0) void dbStore.loadDatabases();
  if (id) {
    // 切库时顺带保证有一个默认 Tab
    if (appStore.tabItems.length === 0) {
      appStore.addTab('GeoVideo', '全部视频', { scope: 'AllVideos' }, { select: true, pin: true });
    }
    void videoStore.loadList();
  }
}, { immediate: true });

/* ---------- Search 与筛选 ---------- */
function onSearch(field: string, kw: string): void {
  videoStore.filters.keyword = kw;
  videoStore.filters.searchField = field as any;
  videoStore.filters.page = 1;
  if (kw && !searchHistory.value.includes(kw)) {
    searchHistory.value = [kw, ...searchHistory.value].slice(0, 12);
  }
  void videoStore.loadList();
}
/** 空状态「清除搜索条件」：清掉关键词回到全集并重取第一页 */
function onClearSearch(): void {
  videoStore.filters.keyword = '';
  videoStore.filters.page = 1;
  void videoStore.loadList();
}
function onSortChange(key: string, asc: boolean): void {
  videoStore.filters.sort = key as any;
  videoStore.filters.asc = asc;
  videoStore.filters.page = 1;
  void videoStore.loadList();
}
function onFilterChange(key: string, value: any): void {
  const f = videoStore.filters as any;
  switch (key) {
    case 'watched':      f.watched = value; break;
    case 'fav':          f.fav = value;     break;
    case 'rating':       f.rating = value;  break;
    case 'scraped':      f.scraped = value || 'all'; break;
    case 'videoType':    f.videoType = (value === '' || value == null) ? null : Number(value); break;
    case 'yearFrom':     f.yearFrom = value;     break;
    case 'yearTo':       f.yearTo = value;       break;
    case 'monthFrom':    f.monthFrom = value;    break;
    case 'monthTo':      f.monthTo = value;      break;
    case 'durationFrom': f.durationFrom = value; break;
    case 'durationTo':   f.durationTo = value;   break;
    case 'sizeFrom':     f.sizeFrom = value;     break;
    case 'sizeTo':       f.sizeTo = value;       break;
  }
  videoStore.filters.page = 1;
  void videoStore.loadList();
}
function onFilterCmd(cmd: string): void {
  // 目前工具栏只发 'clear'；其余命令不再弹「开发中」——未实现的命令静默忽略，
  // 避免给用户无意义的提示（新增命令时在此显式处理）。
  if (cmd === 'clear') {
    // 重置为默认筛选（保留默认「有刮削」；排序/每页条数作为浏览偏好保留）
    videoStore.resetFilters();
    void videoStore.loadList();
  }
}

/* ---------- 卡片交互 ---------- */
const _sel = shallowRef<VideoItemDetail | null>(null);
function onCardSelect(v: VideoItemDetail): void {
  _sel.value = v;
  videoStore.currentId = v.Id;
}
async function onOpenDetail(v: VideoItemDetail): Promise<void> {
  await openDetailWindow(v, false);
}
/**
 * 右键「修改信息」：与「打开详情」的唯一区别是要求详情窗口**打开即进入编辑态**。
 * 以前两者走同一条路径，用户点了「修改信息」还得再点一次「编辑」才改得动。
 */
async function onEditInfo(v: VideoItemDetail): Promise<void> {
  await openDetailWindow(v, true);
}
async function openDetailWindow(v: VideoItemDetail, edit: boolean): Promise<void> {
  // 按需求：单击图片 → 详情单开独立 BrowserWindow
  // 先走 IPC：api.window.openDetails(videoId) 打开独立窗口；
  // 非 Electron 环境(无 API) 兜底用路由跳转，保证纯浏览器预览可运行
  if (hasApi) {
    // 带上网格当前的排序/筛选条件：详情窗口的翻页序列据此复现，
    // 于是「下一部」就是网格里的下一个，而不是按入库顺序跳到无关的片子
    let listQuery: any = undefined;
    try { listQuery = videoStore.buildQuery(); } catch { listQuery = undefined; }
    // 独立窗口打开失败也不该退回路由（否则会变成「主页里又叠一个详情页」），
    // 所以这里只提示、不跳路由。
    await runAction(() => api.window.openDetails(v.Id, { listQuery, edit }), { label: '打开详情窗口' });
    return;
  }
  // Fallback：纯浏览器环境 → 路由跳转（保持演示可用）
  router.push({ name: 'Details', params: { id: v.Id }, query: edit ? { edit: '1' } : {} });
}
async function onPlayVideo(v: VideoItemDetail): Promise<void> {
  if (!v.Path) { ElMessage.warning('该条目没有本地播放路径'); return; }
  // 统一入口：按设置决定内置播放器 / 外部播放器，内置不可用会自动回退外部
  const ok = await player.play(v.Path, v.Id as any);
  if (!ok && hasApi) ElMessage.error('播放失败，请检查文件是否可访问');
}
/**
 * 【问题 E】收藏/取消收藏：不再只是 ElMessage 提示，而是
 *   1) 通过 api.video.update 持久化到 DB 的 metadata 表
 *   2) 同步写回 videoStore.videoList[i].IsFavorite → UI 卡片的星标实时响应式更新
 */
async function onFavChange(id: number, isFav: boolean): Promise<void> {
  const dbId = dbStore.currentDbId;
  // 优先写回当前 store 中的 videoList 对应项，让 UI 立刻刷新（乐观更新）
  const idx = videoStore.videoList.findIndex((v: any) => Number(v.DataID ?? v.Id) === Number(id));
  const applyLocal = (fav: boolean): void => {
    if (idx < 0) return;
    const item: any = videoStore.videoList[idx];
    item.IsFavorite = fav ? 1 : 0;
    // Grade 字段对齐旧版本：收藏常和 Grade 绑定（旧系统 FavoriteCount+Grade 并用）
    // 收藏：无评分则补默认 Grade=4；取消：若此前为了收藏补的 Grade 则清零（避免假收藏残留计数）
    if (fav) {
      item.FavoriteCount = 1;
      if (!item.Grade) item.Grade = 4;
    } else {
      item.FavoriteCount = 0;
      // 若此前 Grade 正是收藏默认的 4，则取消收藏后清零，避免侧栏计数仍然算收藏
      if (item.Grade === 4) item.Grade = 0;
    }
  };
  applyLocal(isFav);

  // 真实持久化到 IPC（dataID → DB 表的主键）。
  // 乐观更新是纯内存赋值、不会抛，所以这里不需要 try/catch —— 唯一会失败的就是 IPC，
  // 交给 runAction 统一处理，失败时回滚刚刚那次本地改动。
  if (hasApi && api?.video?.update && dbId) {
    const payload: any = {
      IsFavorite: isFav ? 1 : 0,
      FavoriteCount: isFav ? 1 : 0,
      // 存在 Grade 字段为 0 且设置收藏时补个默认 Grade；取消时同步为 0，保持 UI/DB 计数一致
      Grade: isFav ? 4 : 0,
    };
    const r = await runAction(() => api.video.update(String(id), payload), {
      error: (m) => `收藏持久化失败：${m}`,
      onError: () => applyLocal(!isFav),   // 回滚乐观更新
    });
    if (!r.ok) return;
  }
  ElMessage.success(isFav ? '已添加收藏' : '已取消收藏');
  // 收藏数变了 → 侧栏「我的收藏」要跟着变，否则只有切到收藏页才刷新
  // （用户反馈：点了收藏，左侧数量不动）。这里只失效统计，不重取列表 ——
  // 重取会产出一个新的列表数组，网格当成「换了一批数据」把滚动弹回顶部。
  videoStore.bumpStats();
}

/* ---------- 批量/扫描 ---------- */
/**
 * 问题 1：EmptyDbHint「扫描新增」按钮（未选库场景）—— 真实有响应：
 *  - 若已有数据库列表 → 让用户先选一个（切第一个）再开始扫描
 *  - 若完全无数据库 → 提示去启动页新建，并提供直接跳转 + 弹新建对话框入口
 */
async function onEmptyScanNew(): Promise<void> {
  try {
    if (dbStore.databases.length === 0) await dbStore.loadDatabases();
  } catch {}
  if (dbStore.databases.length === 0) {
    try {
      await ElMessageBox.confirm(
        '当前还没有任何数据库，是否前往启动页创建一个数据库？',
        '需要先创建数据库',
        { confirmButtonText: '去启动页新建', cancelButtonText: '取消', type: 'info' }
      );
    } catch { return; }
    // 跳转启动页，后续可在 StartUpView 根据参数（可选）直接打开新建对话框
    router.push('/startup');
    return;
  }
  // 有数据库 → 自动选择第一个并发起扫描
  const first = dbStore.databases[0];
  appStore.currentDbId = first.DBId;
  dbStore.selectDatabase(first.DBId);
  ElMessage.success(`已自动选择库「${first.Name}」，即将启动扫描...`);
  await nextTick();
  await onScanNew();
}

/**
 * 问题 1：EmptyDbHint「新建数据库」按钮 —— 真实有响应：
 *  跳到启动页并自动打开「新建数据库」对话框（通过 appStore.startupAutoOpenCreate 标记，由 StartUpView onMounted 读取）
 */
async function onEmptyCreateDatabase(): Promise<void> {
  appStore.startupAutoOpenCreate = true;
  router.push('/startup');
}

/**
 * 点击「扫描新增」：打开配置对话框（只配同步项参数，无需选择目录）。
 * 用户确认后触发 onScanNewStart → 调 scan:new（仅查库内未同步影片 → 自动同步）。
 */
function onScanNew(): void {
  const dbId = dbStore.currentDbId;
  if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
  scanDialogRef.value?.open({ dbName: dbStore.currentDatabase?.Name || '' });
}

/**
 * 扫描新增确认后：先订阅进度事件，再调 scan:new。
 * scan:new 在后端是「同步查询 + 入队」，scan:progress / scan:complete 会在 IPC 返回前就发出，
 * 因此必须先 open 进度框并订阅，否则首帧进度会丢。
 * scan:new 只查库内未同步影片并立即投进刮削队列（自动同步），真实同步进度见任务面板。
 */
async function onScanNewStart(cfg: {
  site: string; overrideInfo: boolean; downloadPreview: boolean; retryAbandoned: boolean; limit: number;
}): Promise<void> {
  const dbId = dbStore.currentDbId;
  if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
  if (!hasApi || !api?.scan?.new) { ElMessage.warning('当前环境不支持扫描'); return; }
  cleanupScanSubs();
  // ① 先开进度框并订阅（事件可能在 invoke 返回前发出）
  scanProgressRef.value?.open();
  if (api.scan.onProgress) {
    scanUnsubs.value.p = api.scan.onProgress((p: any) => scanProgressRef.value?.pushProgress(p));
  }
  if (api.scan.onComplete) {
    scanUnsubs.value.c = api.scan.onComplete((res: any) => {
      scanProgressRef.value?.finish(res);
      if (res?.ok) {
        void videoStore.loadList();
        const q = res.result?.syncedQueued;
        if (q > 0) {
          ElMessage.success(`扫描新增完成，已自动加入 ${q} 条同步任务，进度见任务面板`);
          // 自动跳转到任务面板的「补全」标签，让自动同步结果立刻可见
          onOpenTask('scrape');
        } else {
          ElMessage.info('没有需要同步的影片（库内影片均已同步）');
        }
      }
      cleanupScanSubs();
    });
  }
  // ② 再发起扫描新增（无需目录，只同步库内未同步影片）
  const r = await runAction(() => api.scan.new({
    dbId,
    site: cfg.site,
    overrideInfo: cfg.overrideInfo,
    downloadPreview: cfg.downloadPreview,
    retryAbandoned: cfg.retryAbandoned,
    limit: cfg.limit,
  }), { label: '扫描新增启动' });
  // 入队失败就没有后续进度事件了，订阅必须撤掉；成功时由 scan:complete 那边清理
  if (!r.ok) cleanupScanSubs();
}

/** 清理扫描进度事件订阅，避免内存泄漏 */
function cleanupScanSubs(): void {
  try { scanUnsubs.value.p?.(); } catch {}
  try { scanUnsubs.value.c?.(); } catch {}
  scanUnsubs.value = {};
}
/* ---------- 批量操作（编辑模式下，基于全局选择中心 selection） ---------- */
function getSelectedIds(): number[] {
  return selection.ids();
}

/**
 * 批量同步入口：打开批量同步对话框（可选范围：选中 / 本页未同步 / 全库未同步），
 * 由用户确认选项后通过 onBatchSyncConfirm 真正入队（问题 1）。
 */
function onBatchSync(scope: BatchSyncScope = 'selected'): void {
  if (!hasApi || !api?.scrape?.batch) { ElMessage.info('当前环境不支持刮削（缺少 scrape IPC）'); return; }
  let count = 0;
  if (scope === 'selected') count = selection.count;
  else if (scope === 'pageUnsynced') count = (videoGridRef.value?.getUnsyncedIds?.() || []).length;
  batchSyncRef.value?.open({ scope, count });
}

/** 批量同步对话框确认：把所选影片交给刮削调度器（抓取 → 入库 → 下载图片），进度见任务面板 */
async function onBatchSyncConfirm(payload: {
  scope: BatchSyncScope; site: string; overrideInfo: boolean; downloadPreview: boolean; limit: number;
}): Promise<void> {
  const dbId = dbStore.currentDbId;
  const params: any = {
    dbId,
    site: payload.site,
    overrideInfo: payload.overrideInfo,
    downloadPreview: payload.downloadPreview,
    limit: payload.limit,
  };
  if (payload.scope === 'selected') {
    const ids = selection.ids();
    if (!ids.length) { ElMessage.warning('请先勾选要同步的影片'); return; }
    params.dataIds = ids;
  } else if (payload.scope === 'pageUnsynced') {
    const ids = videoGridRef.value?.getUnsyncedIds?.() || [];
    if (!ids.length) { ElMessage.warning('本页没有未同步的影片'); return; }
    params.dataIds = ids;
  } else {
    params.onlyMissing = true;
  }
  const d = await runActionData(() => api.scrape.batch(params), { label: '批量同步启动' });
  if (!d) return;
  const cnt = d.count ?? (params.dataIds?.length || 0);
  ElMessage.success(cnt > 0
    ? `已加入 ${cnt} 条同步任务，信息写库后列表会自动刷新`
    : '没有需要刮削的影片');
  selection.clear();
}

/** 批量收藏：逐条写 FavoriteCount/Grade（对齐单条收藏 onFavChange 的落库口径） */
async function onBatchFav(): Promise<void> {
  const ids = getSelectedIds();
  if (!ids.length) { ElMessage.warning('请先勾选要收藏的影片'); return; }
  if (!hasApi || !api?.video?.update) { ElMessage.info('当前环境不支持该操作'); return; }
  let ok = 0;
  for (const id of ids) {
    try {
      // 仅当当前无评分时才补默认 Grade=4，避免覆盖影片已有评分（H3）
      const cur = videoStore.videoList.find((v: any) => Number(v.DataID ?? v.Id) === Number(id));
      const payload: any = { IsFavorite: 1, FavoriteCount: 1 };
      if (!cur?.Grade) payload.Grade = 4;
      const r: any = await api.video.update(String(id), payload);
      if (r?.ok) ok++;
    } catch { /* 单条失败继续 */ }
  }
  ElMessage[ok === ids.length ? 'success' : 'warning'](`已收藏 ${ok}/${ids.length}`);
  await videoStore.loadList();
}

/** 批量打标：输入标签后追加合并到每条影片的现有标签（不覆盖） */
async function onBatchTag(): Promise<void> {
  const ids = getSelectedIds();
  if (!ids.length) { ElMessage.warning('请先勾选要打标的影片'); return; }
  let value = '';
  try {
    ({ value } = await ElMessageBox.prompt('输入标签，多个用逗号 / 、分隔（将追加到所选影片）', '批量打标', {
      confirmButtonText: '保存', cancelButtonText: '取消',
      inputPattern: /\S+/, inputErrorMessage: '标签不能为空',
    }));
  } catch { return; }
  const tags = (value || '').split(/[，,、]/).map(s => s.trim()).filter(Boolean);
  if (!tags.length) return;
  if (!hasApi || !api?.video?.setLabels) { ElMessage.info('当前环境不支持该操作'); return; }
  let ok = 0;
  for (const id of ids) {
    const item = videoStore.list.find((v: any) => Number(v.DataID ?? v.Id) === Number(id));
    const merged = Array.from(new Set([...((item as any)?.LabelList || []) as string[], ...tags]));
    try {
      const r: any = await api.video.setLabels(String(id), merged);
      if (r?.ok) ok++;
    } catch { /* 单条失败继续 */ }
  }
  ElMessage[ok === ids.length ? 'success' : 'warning'](`已为 ${ok}/${ids.length} 条影片打标`);
  await videoStore.loadList();
}

async function onBatchDelete(): Promise<void> {
  const ids = getSelectedIds();
  if (!ids.length) { ElMessage.warning('请先勾选要删除的影片'); return; }
  try {
    await ElMessageBox.confirm(
      `确认删除所选 ${ids.length} 条？（仅从库中移除，不删除源文件）`,
      '批量删除', { type: 'warning' });
  } catch { return; }
  if (hasApi && api?.video?.delete) {
    const r = await runAction(() => api.video.delete(ids.map(String)), { label: '批量删除' });
    if (!r.ok) return;
  }
  ElMessage.success(`已删除 ${ids.length} 条`);
  videoGridRef.value?.clearSelection?.();
  await dbStore.loadDatabases();
  await videoStore.loadList();
}

/**
 * 批量移动：把所选影片的**文件**移动到目标目录，并同步更新库内 Path。
 * 同盘走 rename（瞬间完成），跨盘由主进程复制后删除源文件；单条失败不影响其余。
 */
async function onBatchMove(): Promise<void> {
  const ids = getSelectedIds();
  if (!ids.length) { ElMessage.warning('请先勾选要移动的影片'); return; }
  if (!hasApi || !api?.dialog?.openDirectory || !api?.videoOps?.moveFiles) {
    ElMessage.info('当前环境不支持该操作');
    return;
  }
  // 只处理有本地文件路径的条目
  const items: { dataId: number; from: string }[] = [];
  let noPath = 0;
  for (const id of ids) {
    const item: any = videoStore.list.find((v: any) => Number(v.DataID ?? v.Id) === Number(id));
    const p = String(item?.Path || '');
    if (!p) { noPath++; continue; }
    items.push({ dataId: id, from: p });
  }
  if (!items.length) { ElMessage.warning('所选影片都没有本地文件路径，无法移动'); return; }

  const d: any = await api.dialog.openDirectory({ title: `选择目标目录（将移动 ${items.length} 个文件）` });
  if (!d?.ok || !d.data) return;

  try {
    await ElMessageBox.confirm(
      `确认将 ${items.length} 个影片文件移动到：\n${String(d.data)}\n\n移动后库内路径会自动更新。`,
      '批量移动', { type: 'warning' });
  } catch { return; }

  const r: any = await api.videoOps.moveFiles(items, String(d.data));
  // 契约：moveFiles 返回 {ok, data}；整体失败时 r.data 为空，需先判 ok，
  // 否则会误报「已移动 0 个文件」成功（M4）
  if (!r?.ok) {
    ElMessage.error('批量移动失败：' + (r?.error || '未知错误'));
    return;
  }
  const data = r.data || {};
  const moved = (data.moved || []).length;
  const failed = data.failed || [];
  if (failed.length) {
    ElMessage.warning(`已移动 ${moved} 个，失败 ${failed.length} 个${failed[0]?.error ? `：${failed[0].error}` : ''}`);
  } else {
    ElMessage.success(`已移动 ${moved} 个文件${noPath ? `（${noPath} 条无本地路径已跳过）` : ''}`);
  }
  videoGridRef.value?.clearSelection?.();
  await videoStore.loadList();
}

/** 选中汇总条（工具栏选择操作条）的按钮分发 */
function onEditAction(action: string): void {
  switch (action) {
    case 'sync':   void onBatchSync('selected'); break;
    case 'tag':    void onBatchTag(); break;
    case 'delete': void onBatchDelete(); break;
    case 'fav':    void onBatchFav(); break;
    case 'screenshot': videoGridRef.value?.batchScreenshot?.(); break;
    case 'move':   void onBatchMove(); break;
  }
}

/** 选择操作条的选择范围指令（全选/反选/选未同步/清空） */
function onSelectionCmd(cmd: string): void {
  const g = videoGridRef.value;
  if (!g) return;
  if (cmd === 'select-all') g.selectAll();
  else if (cmd === 'invert') g.invert();
  else if (cmd === 'select-unsynced') g.selectUnsynced();
  else if (cmd === 'clear') g.clearSelection();
}
function onChooseActor(actorId: number): void {
  // 【修复】此前往只设 actorId，但 keyword/fav/watched 等筛选仍可能残留，
  //         与 actorId 叠加后把该演员的影片过滤成 0 → 显示「数据库是空的」。
  //         这里先清空会相互冲突的筛选条件，只保留 actorId。
  videoStore.filters.keyword = '';
  videoStore.filters.searchField = 'code';
  videoStore.filters.fav = null;
  videoStore.filters.watched = null;
  videoStore.filters.favoriteOnly = false;
  videoStore.filters.classify = null;
  videoStore.filters.classifyValue = null;
  videoStore.filters.listName = null;
  videoStore.filters.actorId = actorId;
  videoStore.filters.page = 1;   // 与 onSelectClassify 对齐：换筛选条件回到第 1 页，否则停在旧页结果仅一页时显示空白
  // 打开"全部视频"Tab并筛选
  const idx = appStore.addTab('GeoVideo', `演员 #${actorId} 的作品`, { actorId });
  if (idx >= 0) void videoStore.loadList();
}
/**
 * 【问题 3 收尾】详情窗口点击演员后，主进程通过 nav:actor 把
 * { actorId, name } 推回来，这里聚焦主窗口并按该演员筛选其作品 Tab。
 *  - 能解析到 ActorID → 复用 onChooseActor（按 actorId 精确筛选）
 *  - 解析不到（演员库中无此名）→ 退化为按名字搜索
 */
function onNavActor(payload: { actorId: number | null; name: string }): void {
  const actorId = payload?.actorId;
  if (typeof actorId === 'number' && actorId > 0) {
    onChooseActor(actorId);
  } else if (payload?.name) {
    onSearch('actor', payload.name);
  }
}
/** 详情窗口点击导演/系列/工作室/发行商/类型/标签 → 主窗口按该值筛选 */
function onNavFilter(payload: { kind: string; value: string }): void {
  const kind = String(payload?.kind || '');
  const value = String(payload?.value || '');
  if (!kind || !value) return;
  if (kind === 'Actor') { onNavActor({ actorId: null, name: value }); return; }
  // 后端 classify 白名单（metadata.repo.list）：命中则走精确筛选
  if (['Genre', 'Label', 'Series', 'Studio', 'Director', 'Publisher'].includes(kind)) {
    onSelectClassify(kind, value);
    return;
  }
  // 兜底：按字段模糊搜索（与 video.store 的 SUPPORTED_SEARCH_FIELDS 对齐）
  const field = String(kind).toLowerCase();
  if (['code', 'title', 'path', 'director', 'studio', 'publisher', 'series', 'plot', 'label'].includes(field)) {
    onSearch(field, value);
  }
}
// nav:actor / nav:filter 订阅的卸载函数（避免重复订阅 / 内存泄漏）
let navActorUnsub: (() => void) | null = null;
let navFilterUnsub: (() => void) | null = null;
/** 刮削写库后的列表刷新订阅（防抖重载），必须持有句柄以便卸载，否则组件重挂载会重复订阅 */
let infoSavedUnsub: (() => void) | null = null;
/** 播放器续播进度订阅的卸载函数 */
let progressUnsub: (() => void) | null = null;
/** 已观看状态广播（video:watched）订阅的卸载函数 */
let watchedUnsub: (() => void) | null = null;
/** 外接磁盘上下线订阅的卸载函数 */
let driveUnsub: (() => void) | null = null;
function onSelectClassify(classify: string, value: string): void {
  // 清空会与之冲突的其它筛选，只保留 classify 精确筛选
  // （同步设置，保证下方立即 loadList 时筛选已生效，不再依赖 tab watch 的时序）
  videoStore.filters.keyword = '';
  videoStore.filters.searchField = 'code';
  videoStore.filters.actorId = null;
  videoStore.filters.fav = null;
  videoStore.filters.watched = null;
  videoStore.filters.favoriteOnly = false;
  videoStore.filters.classify = classify;
  videoStore.filters.classifyValue = value;
  videoStore.filters.listName = null;
  videoStore.filters.page = 1;
  const idx = appStore.addTab('GeoVideo', `${CLS_CN[classify] || classify}：${value}`, { classify, value });
  if (idx >= 0) void videoStore.loadList();
}
/**
 * 问题 6：底部状态栏「截图/扫描/下载/导入/补全/导出/任务面板」7 个入口全部打通：
 *  - screenshot: 调 ffmpeg 批量截图 / 或打开任务面板过滤截图
 *  - scan/download/import/scrape: 显示当前计数并跳任务面板 Tab
 *  - export: 调 nfo 批量导出
 *  - all: 直接打开任务面板 Tab
 */
function onOpenTask(kind: string): void {
  const mapTitle: Record<string, string> = {
    screenshot: '截图任务', scan: '扫描任务', download: '下载任务',
    scrape: '补全任务', compress: '压缩任务', trim: '截断任务', subtitle: '字幕任务',
  };
  // 「进行中」只统计等待/运行中的任务（countByKind 含已结束的，会让提示失真）
  const counts: Record<string, number> = {
    screenshot: taskStore.activeCountByKind.screenshot || 0,
    scan:       taskStore.activeCountByKind.scan || 0,
    download:   taskStore.activeCountByKind.download || 0,
    scrape:     taskStore.activeCountByKind.scrape || 0,
    compress:   taskStore.activeCountByKind.compress || 0,
    trim:       taskStore.activeCountByKind.trim || 0,
    subtitle:   taskStore.activeCountByKind.subtitle || 0,
  };

  switch (kind) {
    case 'scan':
    case 'download':
    case 'scrape':
    case 'screenshot':
    case 'compress':
    case 'trim':
    case 'subtitle': {
      // 若主视图没有该类任务，则提示并打开任务面板
      const title = mapTitle[kind] || '任务面板';
      const cnt = counts[kind] || 0;
      // 打开通用任务面板 + 附加筛选 payload
      appStore.addTab('GeoTask', title, { filterKind: kind });
      if (cnt === 0) {
        ElMessage.info(`${title}：当前无进行中的任务`);
      } else {
        ElMessage.success(`${title}：共 ${cnt} 个进行中的任务`);
      }
      break;
    }
    case 'all':
    default:
      appStore.addTab('GeoTask', '任务面板', {});
      break;
    }
}

/* ---------- 快捷键 ---------- */
function onKey(e: KeyboardEvent): void {
  // Ctrl/Cmd + F 搜索框聚焦
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    const el = document.querySelector('.kw-input .el-input__inner') as HTMLInputElement | null;
    if (el) { el.focus(); el.select(); }
  }
  // Ctrl+E 切换编辑
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    isEdit.value = !isEdit.value;
  }
  // F5 刷新
  if (e.key === 'F5') { e.preventDefault(); void refresh(); }
  // Esc 退出编辑 / 关闭当前 Tab
  if (e.key === 'Escape') {
    if (isEdit.value) { isEdit.value = false; return; }
    appStore.closeTab(appStore.tabItems.findIndex(t => t.selected));
  }
}

onMounted(async () => {
  // 进入主界面：确保窗口尺寸是主界面规格（1280×760）
  // 【性能修复】改为后台执行不阻塞首屏；正常流程下 StartUpView 切换时已并行发起过一次调整。
  //
  // 【必须兜住】这行挂在 onMounted 的最前面，一旦同步抛出（api.window 缺失、
  // resizeMain 不是函数、返回值不是 Promise —— 实测就命中过
  // "api.window.resizeMain(...).catch is not a function"），后面的初始化
  // （选库、任务中心、详情窗口跳转订阅、磁盘订阅）会被整段跳过，
  // 表现为「主界面看着在，但什么都不刷新」。窗口尺寸是锦上添花，
  // 绝不能因为它把 mounted 打断。
  if (hasApi) {
    try { void Promise.resolve(api?.window?.resizeMain?.()).catch(() => {}); }
    catch { /* 忽略：窗口尺寸失败不影响主界面功能 */ }
  }
  if (!appStore.currentDbId) {
    // 未选库：提示跳转
    try {
      await dbStore.loadDatabases();
      if (dbStore.visibleDatabases.length) {
        appStore.currentDbId = dbStore.visibleDatabases[0].DBId;
        dbStore.selectDatabase(appStore.currentDbId);
      }
    } catch (_) { /* 忽略 */ }
  } else {
    dbStore.selectDatabase(appStore.currentDbId);
  }

  /* ========== 任务中心：事件驱动实时刷新状态栏计数 + 任务面板 ========== */
  stopTaskStore = taskStore.start();
  if (hasApi) {
    try {
      // 【问题 3 收尾】订阅详情窗口发起的「按演员筛选」跳转
      if (api.window?.onNavActor && typeof api.window.onNavActor === 'function') {
        navActorUnsub = api.window.onNavActor(onNavActor);
      }
      // 详情窗口按「导演/系列/工作室/发行商/类型/标签」筛选
      if (api.window?.onNavFilter && typeof api.window.onNavFilter === 'function') {
        navFilterUnsub = api.window.onNavFilter(onNavFilter);
      }
      // 批量同步：刮削信息写库后防抖刷新列表，卡片自动显示新标题/封面
      if (api.scrape?.onInfoSaved && typeof api.scrape.onInfoSaved === 'function') {
        let reloadTimer: ReturnType<typeof setTimeout> | null = null;
        infoSavedUnsub = api.scrape.onInfoSaved(() => {
          if (reloadTimer) clearTimeout(reloadTimer);
          reloadTimer = setTimeout(() => { void videoStore.loadList(); }, 800);
        });
      }
      // 【播放进度实时回传】播放器窗口每写一次续播进度就推过来，
      // 直接更新卡片上的进度条 —— 不用关掉播放器再刷新页面才看得到。
      if (api.window?.onPlayerProgress && typeof api.window.onPlayerProgress === 'function') {
        progressUnsub = api.window.onPlayerProgress((p: {
          Path: string; PositionSec: number; DurationSec: number; Finished: number;
        }) => {
          try { videoStore.applyProgressUpdate(p); } catch { /* ignore */ }
        });
      }
      // 【已看状态实时回传】任何窗口播放/打开详情写库成功后，主进程会广播
      // DataID + 新的 ViewCount/ViewDate；这里就地更新当前页缓存，卡片角标立刻变「已看」。
      // 刻意不 loadList()：默认排序是 random，重取会洗牌，刚点过的卡片会跳到别处。
      if (api.window?.onVideoWatched && typeof api.window.onVideoWatched === 'function') {
        watchedUnsub = api.window.onVideoWatched((p) => {
          try { videoStore.applyWatchedUpdate(p); } catch { /* ignore */ }
        });
      }
      // 【外接磁盘】U 盘/移动硬盘拔出 → 自动隐藏其影片；插回 → 自动恢复
      if (api.drive?.onDriveChanged && typeof api.drive.onDriveChanged === 'function') {
        driveUnsub = api.drive.onDriveChanged((e: { root: string; online: boolean; count: number; allRestored?: boolean }) => {
          void onDriveChanged(e);
        });
      }
      // 初始拉取一次磁盘在线状态 + 自动隐藏开关，喂给状态栏指示器
      try {
        const st = await api.drive.status();
        if (st?.ok && Array.isArray(st.data)) driveStatuses.value = st.data as any;
      } catch { /* ignore */ }
      try {
        // config:get 返回 { ok, data } 信封，需取 .data
        const ahResp: any = await api.config.get('DriveConfig.AutoHide');
        const ah = ahResp?.ok ? ahResp.data : ahResp;
        if (typeof ah === 'boolean') driveAutoHide.value = ah;
      } catch { /* ignore */ }
    } catch (_) { /* 绑定失败静默忽略 */ }
  }
});

/** 盘符上下线：刷新列表（后端已改 DriveOffline，VALID_VIDEO_SQL 会自动过滤）+ 提示 */
async function onDriveChanged(e: { root: string; online: boolean; count: number; allRestored?: boolean }): Promise<void> {
  // 关闭自动隐藏时一次性下发：此前被隐藏的影片已全部恢复可见
  if (e.allRestored) {
    driveAutoHide.value = false;
    ElMessage.info(`已关闭「外接磁盘自动隐藏」，恢复 ${e.count} 部此前被隐藏的影片`);
    videoStore.filters.page = 1;
    await videoStore.loadList();
    await refreshDriveStatus();
    return;
  }
  const label = driveLabel(e.root);
  if (e.online) {
    ElMessage.success(`检测到磁盘 ${label} 已连接，恢复 ${e.count} 部影片`);
  } else {
    ElMessage.warning(`磁盘 ${label} 已断开，已暂时隐藏其 ${e.count} 部影片（插回后自动恢复）`);
  }
  videoStore.filters.page = 1;
  await videoStore.loadList();
  // 侧栏计数（全部/收藏/最近）也要跟着变
  try { await videoStore.loadPlaybackProgress(); } catch { /* ignore */ }
  await refreshDriveStatus();
}

/** 重新拉取磁盘在线状态，更新状态栏指示器（不弹提示） */
async function refreshDriveStatus(): Promise<void> {
  if (!hasApi || !api?.drive?.status) return;
  try {
    const st = await api.drive.status();
    if (st?.ok && Array.isArray(st.data)) driveStatuses.value = st.data as any;
  } catch { /* ignore */ }
}

/** 状态栏点击离线磁盘提示：立即重测一次（刚插回盘时不想等轮询间隔） */
async function onRefreshDrive(): Promise<void> {
  if (!hasApi || !api?.drive?.refresh) return;
  try {
    const st = await api.drive.refresh();
    if (st?.ok && Array.isArray(st.data)) driveStatuses.value = st.data as any;
  } catch { /* ignore */ }
}

/** 盘符显示名：E:\ → E:；\\NAS\share → \\share；/Volumes/USB → USB */
function driveLabel(root: string): string {
  const r = String(root || '');
  if (/^[a-zA-Z]:\\$/.test(r)) return r.slice(0, 2);
  if (r.startsWith('\\\\')) {
    const parts = r.split('\\').filter(Boolean);
    return `\\\\${parts[parts.length - 1] || ''}`;
  }
  const seg = r.split('/').filter(Boolean);
  return seg[seg.length - 1] || r;
}
onBeforeUnmount(() => {
  // 停止任务中心轮询 + 事件订阅
  if (typeof stopTaskStore === 'function') { try { stopTaskStore(); } catch {} stopTaskStore = null; }
  // 清理扫描进度订阅
  cleanupScanSubs();
  // 清理播放器进度订阅
  if (typeof progressUnsub === 'function') {
    try { progressUnsub(); } catch {}
    progressUnsub = null;
  }
  // 清理已看状态广播订阅
  if (typeof watchedUnsub === 'function') {
    try { watchedUnsub(); } catch {}
    watchedUnsub = null;
  }
  // 清理外接磁盘订阅
  if (typeof driveUnsub === 'function') {
    try { driveUnsub(); } catch {}
    driveUnsub = null;
  }
  // 清理 nav:actor / nav:filter 订阅（详情窗口跳转）
  if (typeof navActorUnsub === 'function') {
    try { navActorUnsub(); } catch {}
    navActorUnsub = null;
  }
  if (typeof navFilterUnsub === 'function') {
    try { navFilterUnsub(); } catch {}
    navFilterUnsub = null;
  }
  // 清理刮削写库刷新订阅
  if (typeof infoSavedUnsub === 'function') {
    try { infoSavedUnsub(); } catch {}
    infoSavedUnsub = null;
  }
});
</script>

<style scoped>
/* 根容器十件套下沉到 .ds-view-root（src/styles/design-system.css）
   关键：使用 100% 链路，避免 vw/vh 与标题栏叠加的缩放偏差 */
.root-horiz {
  flex: 1;
  min-width: 0;
  min-height: 0;
  width: 100%;
  display: flex;
  align-items: stretch;
  position: relative;
  overflow: hidden;
}
.content {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--window-bg);
}
.work-area {
  /* 显式声明 flex，不再只依赖全局原子类 .flex-1：
     内容区必须拿到确定高度，否则子视图的 height:100% / flex:1 高度链会塌缩为 0，
     表现为「切换到该 Tab 后整页空白」。 */
  flex: 1 1 0%;
  /* 高度兜底：即使 flex 高度链异常，内容区也至少保留 180px 可见高度，
     避免出现「整片空白」却无法察觉内部到底渲染了什么。 */
  min-height: 180px;
  display: flex;
  min-width: 0;
  overflow: hidden;
  /* 极淡的顶部下沉渐变：让内容画布与上方工具栏/标签栏拉开层次，
     中性灰 5.5% 在浅色与暗色主题下都成立，不会改变内容对比度 */
  background:
    linear-gradient(180deg, rgba(127, 127, 127, .055), transparent 140px),
    var(--window-bg);
}

/* 注：此处原有 .view-fade-* 的 Tab 切换过渡已整体移除（原因见模板注释）。
   out-in 会在「旧视图离场 → 新视图挂载」之间留下一段没有任何视图的空窗，
   正是「点分类后整片空白」的直接来源。各视图用自己的入场动画提供过渡感。 */
</style>
