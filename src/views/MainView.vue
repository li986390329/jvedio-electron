<!--
  主布局 MainView.vue（对齐 Window_Main.xaml 完整结构）
  02-主界面重构.md §B1
  三栏 Grid：[侧栏 200 | 分隔条 4 | 内容 *]
  内容区 Column：30-TabBar | SearchBar | VideoToolbar | VideoGrid | 30-StatusBar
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
          <EmptyDbHint @go-startup="router.push('/startup')" />
        </template>

        <template v-else>
          <TabBar />

          <SearchBar
            v-model="videoStore.filters.keyword"
            :field="videoStore.filters.searchField"
            :history="searchHistory"
            :suggestions="searchSug"
            @search="onSearch"
            @advanced="onAdvancedSearch"
            @update:field="(v: any) => videoStore.filters.searchField = v" />

          <VideoToolbar
            v-model:viewMode="viewMode"
            v-model:sort="videoStore.filters.sort"
            v-model:asc="videoStore.filters.asc"
            :is-edit="isEdit"
            :watched-filter="videoStore.filters.watched"
            :fav-filter="videoStore.filters.fav"
            :rating-filter="videoStore.filters.rating"
            :actor-list="actorList"
            :actor-id="videoStore.filters.actorId"
            @toggle-edit="isEdit = !isEdit"
            @sort-change="onSortChange"
            @filter-change="onFilterChange"
            @filter-cmd="onFilterCmd"
            @actor-change="onActorChange"
            @refresh="refresh"
            @scan-new="onScanNew"
            @batch-fav="onBatchFav"
            @batch-tag="onBatchTag"
            @batch-delete="onBatchDelete" />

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
              @favorite="onFavChange" />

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
            :screenshot-count="0"
            :scan-count="taskCount.scan"
            :download-count="taskCount.download"
            :import-count="taskCount.import"
            :scrape-count="taskCount.scrape"
            :export-count="0"
            :jvedio-status="'Jvedio 未启动（可启动 WPF 实例）'"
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
import SearchBar from '@/components/video/SearchBar.vue';
import VideoToolbar from '@/components/video/VideoToolbar.vue';
import VideoGrid from '@/components/video/VideoGrid.vue';
import VideoPagination from '@/components/video/VideoPagination.vue';
import EmptyDbHint from '@/components/hints/EmptyDbHint.vue';
import EmptyTabHint from '@/components/hints/EmptyTabHint.vue';
import ActorListPlaceholder from '@/components/hints/ActorListPlaceholder.vue';
import LabelBrowser from '@/components/hints/LabelBrowser.vue';
import TaskPanelPlaceholder from '@/components/hints/TaskPanelPlaceholder.vue';

import type { VideoViewMode, VideoItemDetail } from '@/types';

const router = useRouter();
const appStore = useAppStore();
const dbStore = useDatabaseStore();
const videoStore = useVideoStore();
const { api, hasApi } = useApi();

const viewMode = ref<VideoViewMode>('grid');
const isEdit = ref(false);
const searchHistory = ref<string[]>([]);
const searchSug = ref<{ value: string; field?: string; type?: 'hist' | 'suggest' }[]>([]);
const actorList = ref<{ id: number; name: string; count?: number }[]>([]);
const taskCount = ref({ scan: 0, download: 0, import: 0, scrape: 0 });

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
    if (isVideoListTab.value && !videoStore.loading && videoStore.list.length === 0) {
      await nextTick();
      await videoStore.loadList();
    }
  }, { immediate: true });

watch(() => appStore.currentDbId, id => {
  if (id && dbStore.databases.length === 0) void dbStore.loadDatabases();
  if (id) void videoStore.loadList();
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
function onOpenDetail(v: VideoItemDetail): void {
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
async function onFavChange(id: number, isFav: boolean): Promise<void> {
  try {
    // TODO: 持久化（调用IPC：metadata 更新 Grade 或 IsFavorite）
    ElMessage.success(isFav ? '已添加收藏' : '已取消收藏');
  } catch (e) {
    ElMessage.error('操作失败');
  }
}

/* ---------- 批量/扫描 ---------- */
function onScanNew(): void {
  ElMessageBox
    .confirm(`准备为库「${dbStore.currentDatabase?.Name || ''}」执行「扫描新增（ID）」，是否继续？`,
      '扫描新增', { confirmButtonText: '开始扫描', cancelButtonText: '取消', type: 'info' })
    .then(() => { taskCount.value.scan += 3; ElMessage.success('扫描任务已入队（演示）'); })
    .catch(() => { /* 取消 */ });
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
  videoStore.filters.actorId = actorId;
  // 打开"全部视频"Tab并筛选
  const idx = appStore.addTab('GeoVideo', `演员 #${actorId} 的作品`, { actorId });
  if (idx >= 0) void videoStore.loadList();
}
function onSelectClassify(classify: string, value: string): void {
  const idx = appStore.addTab('GeoVideo', `${classify}: ${value}`, { classify, value });
  if (idx >= 0) { videoStore.filters.page = 1; void videoStore.loadList(); }
}
function onOpenTask(kind: string): void {
  if (kind === 'all') appStore.addTab('GeoTask', '任务面板', {});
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
});
onBeforeUnmount(() => { /* 清理：所有 listener 用 window.removeEventListener 已在 up 中处理 */ });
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
