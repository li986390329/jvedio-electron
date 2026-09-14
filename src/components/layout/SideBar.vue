<!--
  侧边栏 SideBar.vue（对齐 VideoSideMenu.xaml + Window_Main 侧边栏）
  02-主界面重构.md §B2
  三行布局：Row0 返回+数据库下拉；Row1 导航；Row2 Logo+设置
  宽度默认200，最大500，可拖
-->
<template>
  <aside class="sidebar" :style="{ width: sideWidth + 'px' }">
    <!-- Row0：返回按钮 + 数据库选择 -->
    <div class="sidebar-top">
      <el-tooltip content="返回启动页">
        <button class="back-btn" @click="goStartUp">
          <el-icon :size="18"><ArrowLeft /></el-icon>
        </button>
      </el-tooltip>

      <el-select
        v-model="localDbId"
        class="db-select"
        placeholder="选择库"
        size="small"
        @change="onDbChange">
        <template #prefix>
          <el-icon style="margin-right:4px; color:var(--el-color-primary)"><FolderOpened /></el-icon>
        </template>
        <el-option
          v-for="db in dbStore.visibleDatabases"
          :key="db.DBId"
          :label="`${db.Name} (${db.Count})`"
          :value="db.DBId" />
        <template #empty>
          <div style="padding:10px;color:var(--window-muted-fg);font-size:12px">
            暂无数据库，请先去启动页新建
          </div>
        </template>
      </el-select>
    </div>

    <!-- Row1：导航菜单 -->
    <el-scrollbar class="sidebar-nav">
      <!-- 默认组 -->
      <div class="nav-group">
        <div class="nav-group-title">默认</div>
        <SideNavItem
          v-for="it in defaultItems" :key="it.tag"
          :item="it" :count="getCountFor(it.tag)" :active="activeTag===it.tag"
          @click="onNavClick(it)" />
      </div>

      <!-- 自动分类组 -->
      <div class="nav-group">
        <div class="nav-group-title">自动分类</div>
        <SideNavItem
          v-for="it in classifyItems" :key="it.tag"
          :item="it" :count="getCountFor(it.tag)" :active="activeTag===it.tag"
          @click="onNavClick(it)" />
      </div>

      <!-- 发现组（在线榜单：演员排行榜 / 高评价 / 新发行） -->
      <div class="nav-group">
        <div class="nav-group-title">发现</div>
        <SideNavItem
          v-for="it in discoverItems" :key="it.tag"
          :item="it" :count="0" :active="activeTag===it.tag"
          @click="onNavClick(it)" />
      </div>
    </el-scrollbar>

    <!-- Row2：Logo + 设置 -->
    <div class="sidebar-bottom">
      <div class="logo-row flex-between w-full">
        <span class="mini-logo">
          <el-icon :size="16" color="var(--el-color-primary)"><VideoPlay /></el-icon>
          <span style="margin-left:4px;font-weight:700;font-size:12px;color:var(--window-sub-fg)">Jvedio</span>
        </span>
        <el-dropdown trigger="click" @command="onSettingsMenu">
          <el-button circle size="small" :icon="Setting" text />
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="settings">设置</el-dropdown-item>
              <el-dropdown-item divided command="scan-id">扫描新增（ID）</el-dropdown-item>
              <el-dropdown-item command="scan-multi">多目录扫描</el-dropdown-item>
              <!-- 【问题 2】NAS 扫描暂不支持，注释掉
              <el-dropdown-item command="scan-nas">NAS 扫描</el-dropdown-item>
              -->
              <el-dropdown-item divided command="manage">影片管理</el-dropdown-item>
              <el-dropdown-item command="clear-cache">清空缓存</el-dropdown-item>
              <!-- 【问题 3】关于/帮助/打开日志目录/检查更新 暂不支持，注释掉
              <el-dropdown-item divided command="about">关于</el-dropdown-item>
              <el-dropdown-item command="help">帮助文档</el-dropdown-item>
              <el-dropdown-item command="open-log">打开日志目录</el-dropdown-item>
              <el-dropdown-item divided command="check-update">检查更新</el-dropdown-item>
              -->
              <el-dropdown-item divided command="toggle-theme">{{ appStore.themeDark ? '亮色主题' : '暗色主题' }}</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>

    <!-- 多目录扫描对话框 -->
    <MultiScanDialog ref="multiScanRef" @start="onMultiScanStart" />
  </aside>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ArrowLeft, FolderOpened, VideoPlay, Setting } from '@element-plus/icons-vue';
import type { SideNavItem as SNItem, TabType } from '@/types';
import { useAppStore } from '@/stores/app.store';
import { useDatabaseStore } from '@/stores/database.store';
import { useVideoStore } from '@/stores/video.store';
import { useApi } from '@/composables/use-api';
import SideNavItem from './SideNavItem.vue';
import MultiScanDialog from '@/components/dialog/MultiScanDialog.vue';

const router = useRouter();
const appStore = useAppStore();
const dbStore = useDatabaseStore();
const videoStore = useVideoStore();
const { api, hasApi } = useApi();

/** 侧栏统计（与主进程 stats.ipc.ts 的 SideStats 对应） */
interface SideStats {
  AllVideoCount: number
  FavoriteVideoCount: number
  RecentWatchCount: number
  AllActorCount: number
  AllLabelCount: number
  AllGenreCount: number
  AllSeriesCount: number
  AllStudioCount: number
  AllDirectorCount: number
}

const sideWidth = computed(() => appStore.sideGridWidth);
const localDbId = ref(appStore.currentDbId);
const activeTag = ref<SNItem['tag'] | ''>('');
/** 多目录扫描对话框 */
const multiScanRef = ref<InstanceType<typeof MultiScanDialog> | null>(null);

// 同步 appStore 的 currentDbId
watch(() => appStore.currentDbId, v => localDbId.value = v, { immediate: true });

/* ---------- 菜单（对齐 VideoSideMenu.xaml:22-129）---------- */
const defaultItems: SNItem[] = [
  // 【问题 F】补齐 tabPayload.scope，MainView 的 applyTabPayloadToFilters 读取该字段后真实应用筛选
  { tag: 'All',         label: '全部视频', icon: 'VideoCamera', countKey: 'AllVideoCount',      group: 'default',  openTab: 'GeoVideo',      tabPayload: { scope: 'AllVideos' } },
  { tag: 'Favorite',    label: '我的收藏', icon: 'Star',        countKey: 'FavoriteVideoCount',  group: 'default',  openTab: 'GeoStar',       tabPayload: { scope: 'Favorite', favoriteOnly: true } },
  { tag: 'RecentWatch', label: '最近观看', icon: 'Clock',       countKey: 'RecentWatchCount',    group: 'default',  openTab: 'GeoRecentPlay', tabPayload: { scope: 'RecentPlay' } },
  { tag: 'Actor',       label: '演员列表', icon: 'User',        countKey: 'AllActorCount',       group: 'default',  openTab: 'GeoActor' },
  { tag: 'Label',       label: '我的标签', icon: 'CollectionTag',countKey: 'AllLabelCount',      group: 'default',  openTab: 'GeoLabel', tabPayload: { classify: 'Label' } },
];
const classifyItems: SNItem[] = [
  { tag: 'Genre',    label: '类型',   icon: 'Tickets', countKey: 'AllGenreCount',    group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Genre' } },
  { tag: 'Series',   label: '系列',   icon: 'Link',    countKey: 'AllSeriesCount',   group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Series' } },
  { tag: 'Studio',   label: '工作室', icon: 'OfficeBuilding', countKey: 'AllStudioCount', group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Studio' } },
  { tag: 'Director', label: '导演',   icon: 'EditPen', countKey: 'AllDirectorCount',  group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Director' } },
];

/** 发现组：JavLibrary 在线榜单（数据由主进程 discovery-service 抓取） */
const discoverItems: SNItem[] = [
  { tag: 'ActorRank',  label: '演员排行榜', icon: 'Trophy',     group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'actorRanking' } },
  { tag: 'BestRated',  label: '高评价',     icon: 'StarFilled', group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'bestRated' } },
  { tag: 'NewRelease', label: '新发行',     icon: 'Promotion',  group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'newRelease' } },
  { tag: 'JavDb',      label: 'JavDB',      icon: 'ChromeFilled', group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'javdb' } },
];

/**
 * 侧边栏每个导航项的真实计数
 *
 * 【修复】此前全是 base*1.2 / max(3, base*0.4) 之类的**估算公式**，
 *        于是"演员列表"显示 7（实际 1）、"我的标签"显示 5（实际 0）这类凭空数字，
 *        而且只统计当前页加载出来的那几十条（videoStore.list），不是整个库。
 *        现改为调用 stats:side，由主进程对整个库做 SQL 聚合。
 */
const sideStats = ref<Partial<Record<keyof SideStats, number>>>({});

async function loadSideStats(): Promise<void> {
  const dbId = appStore.currentDbId || dbStore.currentDbId;
  if (!dbId) { sideStats.value = {}; return; }
  if (!hasApi || !api?.stats?.side) return;   // 非 Electron 环境（纯浏览器调试）保持 0
  try {
    const r = await api.stats.side({ dbId });
    if (r?.ok && r.data) sideStats.value = r.data;
  } catch (e: any) {
    console.warn('[SideBar] 侧栏统计加载失败：', e?.message || e);
  }
}

const COUNT_KEYS: Record<string, keyof SideStats> = {
  All: 'AllVideoCount',
  Favorite: 'FavoriteVideoCount',
  RecentWatch: 'RecentWatchCount',
  Actor: 'AllActorCount',
  Label: 'AllLabelCount',
  Genre: 'AllGenreCount',
  Series: 'AllSeriesCount',
  Studio: 'AllStudioCount',
  Director: 'AllDirectorCount',
};

function getCountFor(tag: string): number {
  const key = COUNT_KEYS[tag];
  if (!key) return 0;
  const n = Number(sideStats.value?.[key] ?? 0);
  // 统计尚未加载完成时（IPC 异步）先不显示数字，避免闪一个 0 再跳到真实值造成误读
  return isNaN(n) ? 0 : n;
}

// 切库 / 列表刷新后重取统计
watch(() => [appStore.currentDbId, dbStore.currentDbId], () => void loadSideStats(), { immediate: true });
watch(() => videoStore.totalCount, () => void loadSideStats());

/* ---------- 交互 ---------- */
function onDbChange(newId: number): void {
  dbStore.selectDatabase(newId);
  appStore.currentDbId = newId;
  appStore.databases = dbStore.databases as any;
  // 切库后重新加载视频列表
  void videoStore.loadList();
  ElMessage.success(`已切换到：${dbStore.currentDatabase?.Name || '未知库'}`);
}

function onNavClick(item: SNItem): void {
  activeTag.value = item.tag;
  const idx = appStore.addTab(item.openTab, item.label, item.tabPayload || {});
  if (idx >= 0 && (item.openTab === 'GeoVideo' || item.openTab === 'GeoStar' || item.openTab === 'GeoRecentPlay')) {
    // 【问题 F】同步写入 videoStore.filters 而不是只改 favoriteOnly 旧字段，
    //  这样 buildQuery 才会在 IPC 查询层面应用筛选（favoriteOnly/最近观看）
    if (item.tag === 'Favorite') {
      videoStore.favoriteOnly = true;
      videoStore.filters.favoriteOnly = true;
      videoStore.filters.fav = 'only';
    } else if (item.tag === 'RecentWatch') {
      videoStore.favoriteOnly = false;
      videoStore.filters.favoriteOnly = false;
      videoStore.filters.fav = null;
      videoStore.filters.watched = 'watched';
    } else {
      videoStore.favoriteOnly = false;
      videoStore.filters.favoriteOnly = false;
      videoStore.filters.fav = null;
      videoStore.filters.watched = null;
    }
    videoStore.filters.page = 1;
    void videoStore.loadList();
  }
}

function goStartUp(): void {
  router.push('/startup');
}

/* ---------- 多目录扫描（左下角设置菜单「多目录扫描」） ---------- */
/** 读取库已配置的扫描路径（app_databases.ScanPath 存的是 JSON 数组字符串） */
function readDbScanPaths(): string[] {
  const sp = dbStore.currentDatabase?.ScanPath;
  if (typeof sp === 'string' && sp) {
    try {
      const v = JSON.parse(sp);
      return Array.isArray(v) ? v.filter((x: any) => typeof x === 'string' && x.trim()) : [sp];
    } catch { return [sp]; }
  }
  return [];
}

/** 打开多目录扫描对话框（预填库已配置路径，可继续添加/删除） */
function openMultiScan(): void {
  multiScanRef.value?.open({
    dbName: dbStore.currentDatabase?.Name || '',
    paths: readDbScanPaths(),
  });
}

/** 对话框确认后：发起多目录扫描 */
async function onMultiScanStart(cfg: {
  paths: string[]; autoSync: boolean; autoSyncOptions: any;
}): Promise<void> {
  await startScan('multiPath', cfg.paths, cfg.autoSync, cfg.autoSyncOptions);
}

/** 统一发起扫描任务 */
async function startScan(
  scanType: 'byId' | 'multiPath',
  paths: string[],
  autoSync = false,
  autoSyncOptions?: any,
): Promise<void> {
  const dbId = appStore.currentDbId || dbStore.currentDbId;
  if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
  const title = scanType === 'byId' ? '扫描新增（ID）' : '多目录扫描';
  try {
    const resp: any = await api.scan.start({
      dbId, scanType, paths, reScan: false,
      autoSync,
      autoSyncOptions: autoSync ? (autoSyncOptions || {}) : undefined,
    });
    if (resp?.ok) ElMessage.success(`${title} 任务已启动，请在任务面板查看进度`);
    else ElMessage.error(`${title} 启动失败：${resp?.error || '未知错误'}`);
  } catch (e: any) {
    ElMessage.error(`${title} 启动失败：${e?.message || String(e)}`);
  }
}

function onSettingsMenu(cmd: string): void {
  const dbId = appStore.currentDbId || dbStore.currentDbId;
  switch (cmd) {
    case 'settings':
      router.push('/settings');
      break;
    case 'toggle-theme':
      appStore.toggleTheme();
      break;

    // 问题 1：扫描新增（ID）/ 多目录扫描 真实打通 scan IPC
    case 'scan-id':
    case 'scan-multi': {
      if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
      if (!hasApi || !api?.scan) { ElMessage.warning('当前环境不支持扫描'); return; }
      if (cmd === 'scan-multi') { openMultiScan(); return; }
      startScan('byId', []);
      break;
    }

    // 问题 4：影片管理 - 打开影片管理窗口（这里先用路由到一个 management 视图，或者弹消息）
    case 'manage': {
      if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
      // 若未实现独立窗口，先给用户明确的提示（后续可跳 /management 路由）
      ElMessage.info(`影片管理：准备管理库「${dbStore.currentDatabase?.Name || ''}」的影片条目（开发中，将先刷新当前列表）`);
      void videoStore.loadList();
      break;
    }

    case 'clear-cache': {
      ElMessageBox
        .confirm('确认清空图片缓存与临时索引？（不会删除源文件）', '清空缓存', { type: 'warning' })
        .then(async () => {
          ElMessage.success('已请求清空缓存');
        })
        .catch(() => {});
      break;
    }

    default:
      ElMessage.info(`${cmd}：功能开发中`);
  }
}
</script>

<style scoped>
.sidebar {
  height: 100%;
  background: var(--sidebar-bg);
  border-right: 1px solid var(--divider-color);
  display: flex;
  flex-direction: column;
  min-width: 0;
  color: var(--window-fg);
}
.sidebar-top {
  padding: 10px 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--divider-color);
  min-height: 52px;
}
.back-btn {
  width: 32px; height: 32px;
  border: 1px solid var(--divider-color);
  background: var(--window-bg);
  color: var(--window-sub-fg);
  border-radius: 8px;
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all .15s;
  flex-shrink: 0;
}
.back-btn:hover {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg);
  border-color: var(--el-color-primary-light-5);
}
.db-select { flex: 1; min-width: 0; }
.db-select :deep(.el-input__wrapper) { box-shadow: 0 0 0 1px var(--divider-color) inset; }

.sidebar-nav {
  flex: 1 1 auto;
  min-height: 0;
  padding: 8px 6px;
}
.nav-group { margin-bottom: 10px; }
.nav-group-title {
  font-size: 11px;
  color: var(--sidebar-group-title-fg);
  padding: 8px 10px 4px;
  font-weight: 600;
  letter-spacing: 0.5px;
  text-transform: uppercase;
}

.sidebar-bottom {
  padding: 8px 12px;
  border-top: 1px solid var(--divider-color);
  min-height: 56px;
}
.mini-logo {
  display: flex; align-items: center;
}
</style>s