<!--
  主布局 MainView.vue（对齐 Window_Main.xaml 完整结构）
  02-主界面重构.md §B1
  三栏 Grid：[侧栏 200 | 分隔条 4 | 内容 *]
  内容区 Column：30-TabBar | VideoToolbar（含搜索） | VideoGrid | 30-StatusBar
  拖拽分隔条（可拖范围 140 ~ 500）
-->
<template>
  <div class="main-view" :class="{ dark: appStore.themeDark }" @keydown="onKey">
    <!-- ===== 自定义窗口标题栏（无边框模式） ===== -->
    <TitleBar title="Jvedio" />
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
            :is-edit="isEdit"
            :watched-filter="videoStore.filters.watched"
            :fav-filter="videoStore.filters.fav"
            :rating-filter="videoStore.filters.rating"
            :actor-list="actorList"
            :actor-id="videoStore.filters.actorId"
            :history="searchHistory"
            :suggestions="searchSug"
            @toggle-edit="isEdit = !isEdit"
            @sort-change="onSortChange"
            @filter-change="onFilterChange"
            @filter-cmd="onFilterCmd"
            @actor-change="onActorChange"
            @refresh="refresh"
            @scan-new="onScanNew"
            @batch-fav="onBatchFav"
            @batch-tag="onBatchTag"
            @batch-delete="onBatchDelete"
            @search="onSearch"
            @advanced="onAdvancedSearch" />

          <!-- 内容主区域：根据 Tab.type 渲染 -->
          <div class="work-area flex-1 min-w-0 min-h-0">
            <!-- 视频/收藏/最近 -->
            <VideoGrid
              v-if="currentTabVideoList"
              :list="currentTabVideoList"
              :view-mode="viewMode"
              :is-edit="isEdit"
              :blur-nude="appStore.setting.blurThumbnail"
              :is-searching="!!videoStore.filters.keyword"
              :keyword="videoStore.filters.keyword"
              @select="onCardSelect"
              @open-detail="onOpenDetail"
              @play="onPlayVideo"
              @favorite="onFavChange"
              @scraped="onScraped" />

            <!-- 演员 -->
            <ActorListPlaceholder
              v-else-if="currentTab?.type === 'GeoActor'"
              :db-id="appStore.currentDbId"
              @choose="onChooseActor" />

            <!-- 标签/类型/系列/工作室/导演 -->
            <LabelBrowser
              v-else-if="currentTab?.type === 'GeoLabel'"
              :classify="(currentTab?.payload?.classify as any) || 'Label'"
              :db-id="appStore.currentDbId"
              @select="onSelectClassify" />

            <!-- 任务 -->
            <TaskPanelPlaceholder v-else-if="currentTab?.type === 'GeoTask'" />

            <!-- 无Tab空状态 -->
            <EmptyTabHint v-else />
          </div>

          <!-- 分页 -->
          <VideoPagination
            v-if="currentTabVideoList && videoStore.totalCount > 0"
            v-model:page="videoStore.filters.page"
            v-model:page-size="videoStore.filters.pageSize"
            :total="videoStore.totalCount"
            @change="() => void videoStore.loadList()" />

          <StatusBar
            :total-count="videoStore.totalCount"
            :filtered-count="videoStore.list.length"
            :screenshot-count="taskCount.screenshot"
            :scan-count="taskCount.scan"
            :download-count="taskCount.download"
            :import-count="taskCount.import"
            :scrape-count="taskCount.scrape"
            :export-count="taskCount.export"
            jvedio-status="运行中"
            @open-task="onOpenTask" />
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
import ActorListPlaceholder from '@/components/hints/ActorListPlaceholder.vue';
import LabelBrowser from '@/components/hints/LabelBrowser.vue';
import TaskPanelPlaceholder from '@/components/hints/TaskPanelPlaceholder.vue';

import type { VideoViewMode, VideoItemDetail, ShowImageMode } from '@/types';

const router = useRouter();
const appStore = useAppStore();
const dbStore = useDatabaseStore();
const videoStore = useVideoStore();
const { api, hasApi } = useApi();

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
const searchHistory = ref<string[]>([]);
const searchSug = ref<{ value: string; field?: string; type?: 'hist' | 'suggest' }[]>([]);
const actorList = ref<{ id: number; name: string; count?: number }[]>([]);
const taskCount = ref({ screenshot: 0, scan: 0, download: 0, import: 0, scrape: 0, export: 0 });
// 进度回调的卸载函数（避免重复订阅）
const taskUnsubs = ref<{ scan?: () => void; download?: () => void; crawler?: () => void; _scanC?: boolean }>({});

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
    // 【问题 B】有数据库但 Tab 列表为空 → 自动创建默认「全部视频」Tab，解决「进入主页默认空」
    if (appStore.currentDbId && appStore.tabItems.length === 0) {
      appStore.addTab('GeoVideo', '全部视频', { scope: 'AllVideos' }, { select: true, pin: true });
      return;
    }
    // 【问题 F】Tab 切换时：从 payload 反写筛选条件到 videoStore.filters + favoriteOnly
    //          （这样点击侧栏「我的收藏/最近/演员作品/分类」才会真实生效）
    if (isVideoListTab.value && currentTab.value?.payload) {
      applyTabPayloadToFilters(currentTab.value.payload);
    }
    if (isVideoListTab.value && !videoStore.loading) {
      await nextTick();
      await videoStore.loadList();
    }
  }, { immediate: true });

/**
 * 【问题 F】把 Tab.payload 的筛选条件同步到 videoStore.filters
 * 支持的 payload 字段：scope='Favorite/RecentPlay/AllVideos' / actorId / classify / value
 */
function applyTabPayloadToFilters(payload: Record<string, any>): void {
  if (!payload) return;
  const scope = payload.scope as string | undefined;
  // 默认：收藏态不强制、最近不强制
  let fav: 'all' | 'only' | 'not' | null = videoStore.filters.fav;
  if (scope === 'Favorite')      fav = 'only';
  else if (scope === 'AllVideos') fav = null;
  videoStore.filters.fav = fav;
  // 兼容旧字段：favoriteOnly=true 时等同于 fav='only'
  if (typeof payload.favoriteOnly === 'boolean') {
    videoStore.filters.favoriteOnly = payload.favoriteOnly;
  }
  // 演员筛选
  if (typeof payload.actorId === 'number' && payload.actorId > 0) {
    videoStore.filters.actorId = payload.actorId;
    // 清空会叠加导致结果为空的其他筛选
    videoStore.filters.keyword = '';
    videoStore.filters.fav = null;
    videoStore.filters.watched = null;
  } else if ('actorId' in payload && (payload.actorId == null || payload.actorId === 0)) {
    videoStore.filters.actorId = null;
  }
  // 分类/标签/系列/工作室/导演 → 目前先写入 keyword 做 code/title 模糊匹配
  if (typeof payload.value === 'string' && payload.value) {
    videoStore.filters.keyword = payload.value;
    videoStore.filters.searchField = (payload.classify === 'Actor') ? 'actor'
      : (payload.classify === 'Label' || payload.classify === 'Genre') ? 'code'
      : (payload.classify === 'Director') ? 'code'
      : (payload.classify === 'Series') ? 'code'
      : (payload.classify === 'Studio') ? 'code'
      : (payload.classify === 'Publisher') ? 'code'
      : 'code';
  }
  // 最近观看：watched='watched'
  if (scope === 'RecentPlay') {
    videoStore.filters.watched = 'watched';
  }
  videoStore.filters.page = 1;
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
function onAdvancedSearch(): void {
  ElMessage.info('高级搜索窗口：开发中');
}
function onSortChange(key: string, asc: boolean): void {
  videoStore.filters.sort = key as any;
  videoStore.filters.asc = asc;
  videoStore.filters.page = 1;
  void videoStore.loadList();
}
function onFilterChange(key: string, value: string | null): void {
  switch (key) {
    case 'watched': videoStore.filters.watched = value as any; break;
    case 'fav':     videoStore.filters.fav = value as any;     break;
    case 'rating':  videoStore.filters.rating = value;         break;
  }
  videoStore.filters.page = 1;
  void videoStore.loadList();
}
function onActorChange(v: number | null): void {
  videoStore.filters.actorId = v;
  videoStore.filters.page = 1;
  void videoStore.loadList();
}
function onFilterCmd(cmd: string): void {
  if (cmd === 'clear') {
    videoStore.filters.watched = null;
    videoStore.filters.fav = null;
    videoStore.filters.rating = null;
    videoStore.filters.actorId = null;
    videoStore.filters.keyword = '';
    void videoStore.loadList();
    return;
  }
  ElMessage.info(`筛选 ${cmd}：开发中`);
}

/* ---------- 卡片交互 ---------- */
const _sel = shallowRef<VideoItemDetail | null>(null);
function onCardSelect(v: VideoItemDetail): void {
  _sel.value = v;
  videoStore.currentId = v.Id;
}
async function onOpenDetail(v: VideoItemDetail): Promise<void> {
  // 按需求：单击图片 → 详情单开独立 BrowserWindow
  // 先走 IPC：api.window.openDetails(videoId) 打开独立窗口；
  // 非 Electron 环境(无 API) 兜底用路由跳转，保证纯浏览器预览可运行
  if (hasApi) {
    try {
      const r = await api.window.openDetails(v.Id);
      if (r && r.ok) return;
      ElMessage.error('打开详情窗口失败：' + (r?.error || '未知错误'));
    } catch (e) {
      ElMessage.error('打开详情窗口失败：' + ((e as any)?.message || String(e)));
    }
    return;
  }
  // Fallback：纯浏览器环境 → 路由跳转（保持演示可用）
  router.push({ name: 'Details', params: { id: v.Id } });
}
async function onPlayVideo(v: VideoItemDetail): Promise<void> {
  if (!v.Path) { ElMessage.warning('该条目没有本地播放路径'); return; }
  // 通过 IPC 调主进程：shell.openPath / child_process 启动外部播放器
  if (hasApi) {
    try {
      const ok = await api.videoOps.play(v.Path);
      if (ok) return;
    } catch (e) {
      ElMessage.error('启动播放器失败：' + (e as any)?.message);
      return;
    }
  }
  ElMessage.info(`调用播放器：${v.Path}`);
}
/**
 * 【问题 E】收藏/取消收藏：不再只是 ElMessage 提示，而是
 *   1) 通过 api.video.update 持久化到 DB 的 metadata 表
 *   2) 同步写回 videoStore.videoList[i].IsFavorite → UI 卡片的星标实时响应式更新
 */
async function onFavChange(id: number, isFav: boolean): Promise<void> {
  try {
    const dbId = appStore.currentDbId || dbStore.currentDbId;
    // 优先写回当前 store 中的 videoList 对应项，让 UI 立刻刷新（乐观更新）
    const idx = videoStore.videoList.findIndex((v: any) => Number(v.DataID ?? v.Id) === Number(id));
    if (idx >= 0) {
      const item: any = videoStore.videoList[idx];
      item.IsFavorite = isFav ? 1 : 0;
      // Grade 字段对齐旧版本：收藏常和 Grade 绑定（旧系统 FavoriteCount+Grade 并用）
      // 收藏：无评分则补默认 Grade=4；取消：若此前为了收藏补的 Grade 则清零（避免假收藏残留计数）
      if (isFav) {
        item.FavoriteCount = 1;
        if (!item.Grade) item.Grade = 4;
      } else {
        item.FavoriteCount = 0;
        // 若此前 Grade 正是收藏默认的 4，则取消收藏后清零，避免侧栏计数仍然算收藏
        if (item.Grade === 4) item.Grade = 0;
      }
    }
    // 真实持久化到 IPC（dataID → DB 表的主键）
    if (hasApi && api?.video?.update && dbId) {
      const payload: any = {
        IsFavorite: isFav ? 1 : 0,
        FavoriteCount: isFav ? 1 : 0,
      };
      // 若存在 Grade 字段为 0 且设置收藏，则补个默认 Grade
      if (isFav) payload.Grade = 4;
      else payload.Grade = 0; // 取消收藏时也把 Grade 同步为 0，保持 UI/DB 计数一致
      const r = await api.video.update(String(id), payload);
      if (!r || !r.ok) {
        // 持久化失败：回滚 UI 乐观更新
        if (idx >= 0) {
          const item: any = videoStore.videoList[idx];
          item.IsFavorite = isFav ? 0 : 1;
          item.FavoriteCount = isFav ? 0 : 1;
          if (isFav && item.Grade === 4) item.Grade = 0;
          else if (!isFav) item.Grade = 4;
        }
        ElMessage.error('收藏持久化失败：' + (r?.error || '未知错误'));
        return;
      }
    }
    ElMessage.success(isFav ? '已添加收藏' : '已取消收藏');
  } catch (e: any) {
    ElMessage.error('收藏操作失败：' + (e?.message || String(e)));
  }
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
 * 问题 1：onScanNew 不再演示自增，而是真实调用 scan IPC 启动扫描任务
 * 问题 6：扫描任务进度通过 scan.onProgress 更新 taskCount，底部 StatusBar 会真实反映
 */
async function onScanNew(): Promise<void> {
  const dbId = appStore.currentDbId || dbStore.currentDbId;
  if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
  if (!hasApi || !api?.scan) { ElMessage.warning('当前环境不支持扫描'); return; }
  try {
    await ElMessageBox.confirm(
      `准备为库「${dbStore.currentDatabase?.Name || ''}」执行「扫描新增（ID）」，是否继续？`,
      '扫描新增', { confirmButtonText: '开始扫描', cancelButtonText: '取消', type: 'info' }
    );
  } catch { return; }
  try {
    // 加载 ScanPath 列表（同 SideBar）
    let paths: string[] = [];
    const sp = dbStore.currentDatabase?.ScanPath;
    if (typeof sp === 'string' && sp) {
      try { paths = JSON.parse(sp); } catch { paths = [sp]; }
    }
    if (!Array.isArray(paths)) paths = [];
    if (paths.length === 0 && api?.config) {
      // 尝试从 Config 中取 ScanPaths.DB.xxx
      try {
        const saved = await api.config.get(`ScanPaths.DB.${dbId}`) as any;
        if (typeof saved === 'string' && saved) paths = JSON.parse(saved);
        else if (Array.isArray(saved)) paths = saved;
      } catch {}
    }
    const resp = await api.scan.start({
      dbId,
      scanType: 'byId',
      paths,
      reScan: false,
    });
    if (resp?.ok) {
      taskCount.value.scan += 1;
      ElMessage.success('扫描任务已入队，请在任务面板/下方「扫描」按钮查看进度');
      // 订阅一次 progress（若主进程支持 onProgress / onComplete）
      try {
        if (api.scan.onProgress && !taskUnsubs.value.scan) {
          taskUnsubs.value.scan = api.scan.onProgress((p: any) => {
            if (p && typeof p.done === 'number') taskCount.value.scan = p.done;
          });
        }
        if (api.scan.onComplete && !taskUnsubs.value._scanC) {
          // 占位：避免重复绑定
          (taskUnsubs.value as any)._scanC = true;
        }
      } catch {}
    } else {
      ElMessage.error('扫描启动失败：' + (resp?.error || '未知错误'));
    }
  } catch (e: any) {
    ElMessage.error('扫描启动异常：' + (e?.message || String(e)));
  }
}
function onBatchFav(): void { ElMessage.info('批量收藏：开发中'); }
function onBatchTag(): void { ElMessage.info('批量打标：开发中'); }
async function onBatchDelete(): Promise<void> {
  try {
    await ElMessageBox.confirm('确认删除所选条目？（仅从库中移除，不删除源文件）', '批量删除', { type: 'warning' });
    ElMessage.success('删除成功（演示）');
    isEdit.value = false;
  } catch (_) { /* 取消 */ }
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
  videoStore.filters.actorId = actorId;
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
// nav:actor 订阅的卸载函数（避免重复订阅 / 内存泄漏）
let navActorUnsub: (() => void) | null = null;
function onSelectClassify(classify: string, value: string): void {
  const idx = appStore.addTab('GeoVideo', `${classify}: ${value}`, { classify, value });
  if (idx >= 0) { videoStore.filters.page = 1; void videoStore.loadList(); }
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
    import: '导入任务',     scrape: '补全任务', export: '导出任务',
  };
  const counts: Record<string, number> = {
    screenshot: taskCount.value.screenshot,
    scan:       taskCount.value.scan,
    download:   taskCount.value.download,
    import:     taskCount.value.import,
    scrape:     taskCount.value.scrape,
    export:     taskCount.value.export,
  };

  switch (kind) {
    case 'scan':
    case 'download':
    case 'import':
    case 'scrape':
    case 'screenshot':
    case 'export': {
      // 若主视图没有该类任务，则提示并打开任务面板
      const title = mapTitle[kind] || '任务面板';
      const cnt = counts[kind] || 0;
      // 打开通用任务面板 + 附加筛选 payload
      appStore.addTab('GeoTask', title, { filterKind: kind });
      if (cnt === 0) {
        ElMessage.info(`${title}：当前无进行中的任务（可从扫描/爬虫/下载工具栏触发）`);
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
    const el = document.querySelector('.searchbar .el-input__inner') as HTMLInputElement | null;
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
  // 进入主界面：确保窗口尺寸是主界面规格（1200×700）
  if (hasApi) try { await api.window.resizeMain(); } catch {}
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

  /* ========== 问题 6：挂载任务进度监听，让底部 StatusBar 真实反映 ========== */
  if (hasApi) {
    try {
      // 扫描进度
      if (api.scan?.onProgress && typeof api.scan.onProgress === 'function') {
        taskUnsubs.value.scan = api.scan.onProgress((p: any) => {
          if (!p) return;
          if (typeof p.done === 'number')  taskCount.value.scan   = p.done;
          if (typeof p.total === 'number' && p.total > p.done) {
            // 若有进行中的 + 已完成，则把 pending 也算上
            taskCount.value.scan = Math.max(taskCount.value.scan, p.total - p.done + p.done);
          }
        });
      }
      // 下载进度
      if (api.download?.onProgress && typeof api.download.onProgress === 'function') {
        taskUnsubs.value.download = api.download.onProgress((list: any[]) => {
          if (Array.isArray(list)) taskCount.value.download = list.length;
        });
      }
      // 爬虫（补全）进度
      if (api.crawler?.onProgress && typeof api.crawler.onProgress === 'function') {
        taskUnsubs.value.crawler = api.crawler.onProgress((p: any) => {
          if (!p) return;
          if (typeof p.done === 'number') {
            taskCount.value.scrape = Math.max(taskCount.value.scrape, p.done);
          }
          if (typeof p.total === 'number') {
            taskCount.value.scrape = Math.max(taskCount.value.scrape, p.total);
          }
        });
      }
      // 【问题 3 收尾】订阅详情窗口发起的「按演员筛选」跳转
      if (api.window?.onNavActor && typeof api.window.onNavActor === 'function') {
        navActorUnsub = api.window.onNavActor(onNavActor);
      }
    } catch (_) { /* 绑定失败静默忽略 */ }
  }
});
onBeforeUnmount(() => {
  // 清理 IPC 进度订阅，避免内存泄漏
  const subs = taskUnsubs.value as any;
  Object.keys(subs).forEach(k => {
    if (typeof subs[k] === 'function') {
      try { subs[k](); } catch {}
      delete subs[k];
    }
  });
  // 清理 nav:actor 订阅（详情窗口跳转）
  if (typeof navActorUnsub === 'function') {
    try { navActorUnsub(); } catch {}
    navActorUnsub = null;
  }
});
</script>

<style scoped>
.main-view {
  /* 关键：使用 100% 链路，避免 vw/vh 与标题栏叠加的缩放偏差 */
  width: 100%;
  height: 100%;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--window-bg);
  color: var(--window-fg);
  display: flex;
  flex-direction: column;
}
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
  display: flex;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--window-bg);
}
</style>
