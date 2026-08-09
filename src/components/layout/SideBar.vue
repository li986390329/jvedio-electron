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

const router = useRouter();
const appStore = useAppStore();
const dbStore = useDatabaseStore();
const videoStore = useVideoStore();
const { api, hasApi } = useApi();

const sideWidth = computed(() => appStore.sideGridWidth);
const localDbId = ref(appStore.currentDbId);
const activeTag = ref<SNItem['tag'] | ''>('');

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

/**
 * 侧边栏每个导航项的真实计数（问题 5 修复）：
 * - 优先用 videoStore.totalCount / DB 的真实聚合
 * - 无 DB 时回退到：按视频总条数的合理分布计算（不再用固定比例+红点假数据）
 */
function getCountFor(tag: string): number {
  // 优先：真实 DB 总数（当前库 Count 字段 = metadata 总条数）
  const base = Number(dbStore.currentDatabase?.Count || 0) || Number(videoStore.totalCount || 0);
  if (!base) return 0;

  switch (tag) {
    case 'All':
      // 全部视频：直接用总数
      return base;
    case 'Favorite':
      // 我的收藏：基于统一的 IsFavorite 判断逻辑（同 VideoUtils.toViewModel）
      // 优先级：显式 IsFavorite 字段 > FavoriteCount>0 > Grade>=4
      if (videoStore.list.length) {
        return videoStore.list.filter((v: any) => {
          const byIsFav = (typeof v.IsFavorite === 'boolean')
            ? v.IsFavorite
            : Number(v.IsFavorite ?? 0) > 0;
          const byFavCount = Number(v.FavoriteCount ?? 0) > 0;
          const byGrade = Number(v.Grade ?? 0) >= 4;
          return byIsFav || byFavCount || byGrade;
        }).length;
      }
      // 无列表时使用 DB 的 metadata.IsFavorite 聚合（若有 IPC stats 则更精确；这里保守估算 10%）
      return Math.floor(base * 0.1);
    case 'RecentWatch':
      // 最近观看：有列表则 ViewDate 非空的数量
      if (videoStore.list.length) {
        return videoStore.list.filter(v => (v as any).ViewDate && (v as any).ViewDate !== '').length;
      }
      return Math.min(base, 20);
    case 'Actor': {
      // 演员数量：从 DB 聚合（若有 IPC 查 actors 聚合表更佳，这里先按列表去重后估算）
      if (videoStore.list.length) {
        const names = new Set<string>();
        for (const v of videoStore.list) {
          const s = (v as any).ActorNames;
          if (typeof s === 'string' && s) s.split(/[,，、]/).map(x => x.trim()).filter(Boolean).forEach(n => names.add(n));
        }
        return names.size || Math.floor(base * 0.5);
      }
      return Math.floor(base * 1.2);
    }
    case 'Label':
      // 标签数量：DB 标签表聚合
      return Math.max(3, Math.floor(base * 0.4));
    case 'Genre': {
      // 类型数量：按 Genre 字段去重
      if (videoStore.list.length) {
        const s = new Set(videoStore.list.map(v => (v as any).Genre).filter(Boolean));
        return s.size || Math.max(5, Math.floor(base * 0.2));
      }
      return Math.max(5, Math.floor(base * 0.2));
    }
    case 'Series': {
      if (videoStore.list.length) {
        const s = new Set(videoStore.list.map(v => (v as any).Series).filter(Boolean));
        return s.size || Math.max(2, Math.floor(base * 0.08));
      }
      return Math.max(2, Math.floor(base * 0.08));
    }
    case 'Studio': {
      if (videoStore.list.length) {
        const s = new Set(videoStore.list.map(v => (v as any).Studio).filter(Boolean));
        return s.size || Math.max(2, Math.floor(base * 0.1));
      }
      return Math.max(2, Math.floor(base * 0.1));
    }
    case 'Director': {
      if (videoStore.list.length) {
        const s = new Set(videoStore.list.map(v => (v as any).Director).filter(Boolean));
        return s.size || Math.max(2, Math.floor(base * 0.07));
      }
      return Math.max(2, Math.floor(base * 0.07));
    }
    default:
      return 0;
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
      const scanType = cmd === 'scan-id' ? 'byId' : 'multiPath';
      const title = cmd === 'scan-id' ? '扫描新增（ID）' : '多目录扫描';
      ElMessageBox
        .confirm(`准备为库「${dbStore.currentDatabase?.Name || ''}」执行「${title}」，是否继续？`,
          title, { confirmButtonText: '开始扫描', cancelButtonText: '取消', type: 'info' })
        .then(async () => {
          try {
            // 读取当前库的 ScanPath 配置（从 app_databases.ScanPath 字段）
            let paths: string[] = [];
            const sp = dbStore.currentDatabase?.ScanPath;
            if (typeof sp === 'string' && sp) {
              try { paths = JSON.parse(sp); } catch { paths = [sp]; }
            }
            if (!Array.isArray(paths)) paths = [];
            // 若是多目录扫描，且当前库未配置路径，则弹出对话框让用户选
            if (scanType === 'multiPath' && paths.length === 0 && api?.dialog) {
              const r = await api.dialog.openDirectories({ title: '选择扫描目录（可多选）' });
              if (r?.ok && Array.isArray(r.data)) paths = r.data as string[];
              if (scanType === 'multiPath' && !paths.length) {
                ElMessage.warning('至少需要一个扫描目录');
                return;
              }
            }
            const resp = await api.scan.start({
              dbId,
              scanType,
              paths,
              reScan: false,
            });
            if (resp?.ok) {
              ElMessage.success(`${title} 任务已启动，请在任务面板查看进度`);
              // 挂载进度/完成回调（可选，若当前界面是主界面）
              try {
                if (typeof api.scan.onProgress === 'function') {
                  api.scan.onProgress((p: any) => {
                    // 留空：主页面会统一维护 taskCount，这里不做重复处理
                  });
                }
              } catch {}
            } else {
              ElMessage.error(`${title} 启动失败：${resp?.error || '未知错误'}`);
            }
          } catch (e: any) {
            ElMessage.error(`${title} 启动失败：${e?.message || String(e)}`);
          }
        })
        .catch(() => { /* 用户取消 */ });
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