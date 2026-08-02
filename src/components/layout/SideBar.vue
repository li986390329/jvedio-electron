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
              <el-dropdown-item command="scan-nas">NAS 扫描</el-dropdown-item>
              <el-dropdown-item divided command="manage">影片管理</el-dropdown-item>
              <el-dropdown-item command="clear-cache">清空缓存</el-dropdown-item>
              <el-dropdown-item divided command="about">关于</el-dropdown-item>
              <el-dropdown-item command="help">帮助文档</el-dropdown-item>
              <el-dropdown-item command="open-log">打开日志目录</el-dropdown-item>
              <el-dropdown-item divided command="check-update">检查更新</el-dropdown-item>
              <el-dropdown-item command="toggle-theme">{{ appStore.themeDark ? '亮色主题' : '暗色主题' }}</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { ArrowLeft, FolderOpened, VideoPlay, Setting } from '@element-plus/icons-vue';
import type { SideNavItem as SNItem, TabType } from '@/types';
import { useAppStore } from '@/stores/app.store';
import { useDatabaseStore } from '@/stores/database.store';
import { useVideoStore } from '@/stores/video.store';
import SideNavItem from './SideNavItem.vue';

const router = useRouter();
const appStore = useAppStore();
const dbStore = useDatabaseStore();
const videoStore = useVideoStore();

const sideWidth = computed(() => appStore.sideGridWidth);
const localDbId = ref(appStore.currentDbId);
const activeTag = ref<SNItem['tag'] | ''>('');

// 同步 appStore 的 currentDbId
watch(() => appStore.currentDbId, v => localDbId.value = v, { immediate: true });

/* ---------- 菜单（对齐 VideoSideMenu.xaml:22-129）---------- */
const defaultItems: SNItem[] = [
  { tag: 'All',         label: '全部视频', icon: 'VideoCamera', countKey: 'AllVideoCount',      group: 'default',  openTab: 'GeoVideo' },
  { tag: 'Favorite',    label: '我的收藏', icon: 'Star',        countKey: 'FavoriteVideoCount',  group: 'default',  openTab: 'GeoStar' },
  { tag: 'RecentWatch', label: '最近观看', icon: 'Clock',       countKey: 'RecentWatchCount',    group: 'default',  openTab: 'GeoRecentPlay' },
  { tag: 'Actor',       label: '演员列表', icon: 'User',        countKey: 'AllActorCount',       group: 'default',  openTab: 'GeoActor' },
  { tag: 'Label',       label: '我的标签', icon: 'CollectionTag',countKey: 'AllLabelCount',      group: 'default',  openTab: 'GeoLabel', tabPayload: { classify: 'Label' } },
];
const classifyItems: SNItem[] = [
  { tag: 'Genre',    label: '类型',   icon: 'Tickets', countKey: 'AllGenreCount',    group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Genre' } },
  { tag: 'Series',   label: '系列',   icon: 'Link',    countKey: 'AllSeriesCount',   group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Series' } },
  { tag: 'Studio',   label: '工作室', icon: 'OfficeBuilding', countKey: 'AllStudioCount', group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Studio' } },
  { tag: 'Director', label: '导演',   icon: 'EditPen', countKey: 'AllDirectorCount',  group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Director' } },
];

function getCountFor(tag: string): number {
  // 简化：根据 tag 计算总数占位（实际应从 metadata 聚合）
  const base = dbStore.currentDatabase?.Count || 0;
  switch (tag) {
    case 'All':         return base;
    case 'Favorite':    return Math.floor(base * 0.15);
    case 'RecentWatch': return Math.min(base, 20);
    case 'Actor':       return Math.floor(base * 1.2);
    case 'Label':       return Math.max(8, Math.floor(base * 0.5));
    case 'Genre':       return Math.max(5, Math.floor(base * 0.2));
    case 'Series':      return Math.max(3, Math.floor(base * 0.08));
    case 'Studio':      return Math.max(2, Math.floor(base * 0.1));
    case 'Director':    return Math.max(2, Math.floor(base * 0.07));
    default:            return 0;
  }
}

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
    // 视频类Tab：应用附加筛选
    if (item.tag === 'Favorite')  { videoStore.favoriteOnly = true; }
    else { videoStore.favoriteOnly = false; }
    void videoStore.loadList();
  }
}

function goStartUp(): void {
  router.push('/startup');
}

function onSettingsMenu(cmd: string): void {
  switch (cmd) {
    case 'settings':     router.push('/settings'); break;
    case 'toggle-theme': appStore.toggleTheme(); break;
    default:             ElMessage.info(`${cmd}：功能开发中`);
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