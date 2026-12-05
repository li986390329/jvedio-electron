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
          :accent="accentOf(it.tag)"
          @click="onNavClick(it)" />
      </div>

      <!-- 自动分类组：四项元数据维度 + 用户自建清单（清单挂在组内，不另起一组） -->
      <div class="nav-group">
        <div class="nav-group-title">自动分类</div>
        <SideNavItem
          v-for="it in classifyItems" :key="it.tag"
          :item="it" :count="getCountFor(it.tag)" :active="activeTag===it.tag"
          :accent="accentOf(it.tag)"
          @click="onNavClick(it)" />

        <!-- 我的清单：动态增删。标题与「新建」常驻，仅列表项在无清单时不渲染
             （原 v-if 包裹整块 → 空清单时「新建清单」入口不可达，无法创建第一个清单） -->
        <div class="nav-sub-title">
          <span>我的清单</span>
          <button class="group-act" title="新建清单" @click="onCreateList">
            <el-icon :size="12"><Plus /></el-icon>
          </button>
        </div>
        <template v-if="listItems.length">
          <SideNavItem
            v-for="it in listItems" :key="it.tag"
            :item="it" :count="listCountOf(it.tag)" :active="activeTag===it.tag"
            :accent="accentOf('CustomList')"
            removable
            @click="onNavClick(it)"
            @remove="onDeleteList(it)" />
        </template>
      </div>

      <!-- 发现组（在线榜单：演员排行榜 / 高评价 / 新发行） -->
      <div class="nav-group">
        <div class="nav-group-title">发现</div>
        <SideNavItem
          v-for="it in discoverItems" :key="it.tag"
          :item="it" :count="0" :active="activeTag===it.tag"
          :accent="accentOf(it.tag)"
          @click="onNavClick(it)" />
      </div>

      <!-- Netflav 组（与发现同级） -->
      <div class="nav-group">
        <div class="nav-group-title">Netflav</div>
        <SideNavItem
          v-for="it in netflavItems" :key="it.tag"
          :item="it" :count="0" :active="activeTag===it.tag"
          :accent="accentOf(it.tag)"
          @click="onNavClick(it)" />
      </div>
    </el-scrollbar>

    <!-- Row2：Logo + 设置（与状态栏同处窗口底部一行，需居中对齐、图标够大） -->
    <div class="sidebar-bottom">
      <span class="mini-logo" title="Jvedio">
        <!-- 品牌 logo（public/logo.svg，由 scripts/gen-icons.py 生成） -->
        <img class="logo-img" src="/logo.svg" alt="Jvedio" draggable="false" />
        <span class="logo-text">Jvedio</span>
      </span>
      <el-dropdown trigger="click" @command="onSettingsMenu">
        <button class="icon-btn" title="设置与工具">
          <el-icon :size="20"><Setting /></el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="settings">设置</el-dropdown-item>
            <el-dropdown-item divided command="scan-id">扫描新增（ID）</el-dropdown-item>
            <el-dropdown-item command="scan-multi">多目录扫描</el-dropdown-item>
            <!-- NAS 扫描：填入 UNC 网络路径（\\NAS\share），与普通目录扫描走同一条链路 -->
            <el-dropdown-item command="scan-nas">NAS 扫描（网络路径）</el-dropdown-item>
            <el-dropdown-item divided command="manage">影片管理</el-dropdown-item>
            <el-dropdown-item command="find-duplicates">查找重复影片</el-dropdown-item>
            <el-dropdown-item command="clear-temp">清理临时文件</el-dropdown-item>
            <el-dropdown-item divided command="about">关于</el-dropdown-item>
            <el-dropdown-item command="help">帮助文档</el-dropdown-item>
            <el-dropdown-item command="open-log">打开日志目录</el-dropdown-item>
            <el-dropdown-item command="check-update">检查更新</el-dropdown-item>
            <el-dropdown-item divided command="toggle-theme">{{ appStore.themeDark ? '亮色主题' : '暗色主题' }}</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>

    <!-- 多目录扫描对话框 -->
    <MultiScanDialog ref="multiScanRef" @start="onMultiScanStart" />
    <!-- 扫描新增（同步）对话框 -->
    <ScanDialog ref="scanDialogRef" @start="onScanNewStart" />
    <!-- 关于 / 检查更新 -->
    <AboutDialog ref="aboutRef" v-model="aboutVisible" />
    <!-- 重复影片 -->
    <DuplicatesDialog v-model="dupVisible" />
  </aside>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ArrowLeft, FolderOpened, Plus, Setting } from '@element-plus/icons-vue';
import type { SideNavItem as SNItem } from '@/types';
import { useAppStore } from '@/stores/app.store';
import { useDatabaseStore } from '@/stores/database.store';
import { useVideoStore } from '@/stores/video.store';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { useScanLaunch } from '@/composables/use-scan-launch';
import SideNavItem from './SideNavItem.vue';
import MultiScanDialog from '@/components/dialog/MultiScanDialog.vue';
import ScanDialog from '@/components/dialog/ScanDialog.vue';
import AboutDialog from '@/components/dialog/AboutDialog.vue';
import DuplicatesDialog from '@/components/dialog/DuplicatesDialog.vue';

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
/** 【tab ↔ 侧栏联动】当前选中 tab 的 payload 反推侧栏高亮项：
 *  页面内分段控件切换（发现/Netflav 面板 emit change → MainView 写回 tab.payload）
 *  时，左侧对应项同步点亮；切到其它类型 tab（视频/任务等）时清空。 */
watch(() => {
  const t = appStore.tabItems.find(x => x.selected);
  if (!t) return '';
  if (t.type === 'GeoDiscover') {
    const kind = String(t.payload?.kind || '');
    return ({ actorRanking: 'ActorRank', bestRated: 'BestRated', newRelease: 'NewRelease', wishlist: 'Wishlist', javdb: 'JavDb', javbus: 'JavBus', onlineViewed: 'OnlineViewed' } as Record<string, string>)[kind] || '';
  }
  if (t.type === 'GeoNetflav') {
    const kind = String(t.payload?.kind || 'recommended');
    return ({ recommended: 'NfRecommended', actress: 'NfActress', year: 'NfYear', others: 'NfOthers' } as Record<string, string>)[kind] || '';
  }
  if (t.type === 'GeoJavDbList') return 'JavDbList';
  if (t.type === 'GeoDiskAnalyze') return 'DiskAnalyze';
  if (t.type === 'GeoDiskArchive') return 'DiskArchive';
  if (t.type === 'GeoRecommend') return 'Recommend';
  return '';
}, tag => { activeTag.value = (tag as SNItem['tag']) || ''; }, { immediate: true });
/** 多目录扫描对话框 */
const multiScanRef = ref<InstanceType<typeof MultiScanDialog> | null>(null);
/** 扫描新增（同步）对话框 */
const scanDialogRef = ref<InstanceType<typeof ScanDialog> | null>(null);
const { guardScan, invokeScanNew, startScanTask } = useScanLaunch();
/** 「关于 / 检查更新」对话框 */
const aboutVisible = ref(false);
const aboutRef = ref<InstanceType<typeof AboutDialog> | null>(null);
/** 重复影片对话框 */
const dupVisible = ref(false);

// 同步 appStore 的 currentDbId
watch(() => appStore.currentDbId, v => localDbId.value = v, { immediate: true });

/* ---------- 菜单（对齐 VideoSideMenu.xaml:22-129）---------- */
const defaultItems: SNItem[] = [
  // 【问题 F】补齐 tabPayload.scope，MainView 的 applyTabPayloadToFilters 读取该字段后真实应用筛选
  { tag: 'All',         label: '全部视频', icon: 'VideoCamera', countKey: 'AllVideoCount',      group: 'default',  openTab: 'GeoVideo',      tabPayload: { scope: 'AllVideos' } },
  // 猜你喜欢紧随「全部视频」：它是本机推荐，不属于在线发现组
  { tag: 'Recommend',   label: '猜你喜欢', icon: 'MagicStick',                                   group: 'default',  openTab: 'GeoRecommend' },
  { tag: 'Favorite',    label: '我的收藏', icon: 'Star',        countKey: 'FavoriteVideoCount',  group: 'default',  openTab: 'GeoStar',       tabPayload: { scope: 'Favorite', favoriteOnly: true } },
  { tag: 'RecentWatch', label: '最近观看', icon: 'Clock',       countKey: 'RecentWatchCount',    group: 'default',  openTab: 'GeoRecentPlay', tabPayload: { scope: 'RecentPlay' } },
  { tag: 'Actor',       label: '演员列表', icon: 'User',        countKey: 'AllActorCount',       group: 'default',  openTab: 'GeoActor' },
  { tag: 'Label',       label: '我的标签', icon: 'CollectionTag',countKey: 'AllLabelCount',      group: 'default',  openTab: 'GeoLabel', tabPayload: { classify: 'Label' } },
  // 紧随「我的标签」：本机影片占用分析，和在线发现无关
  { tag: 'DiskAnalyze', label: '磁盘分析', icon: 'PieChart',                                   group: 'default',  openTab: 'GeoDiskAnalyze' },
  // 磁盘归档：影片集中搬运（分析之后、顺理成章的整理动作）
  { tag: 'DiskArchive', label: '磁盘归档', icon: 'Box',                                        group: 'default',  openTab: 'GeoDiskArchive' },
];
const classifyItems: SNItem[] = [
  { tag: 'Genre',    label: '类型',   icon: 'Tickets', countKey: 'AllGenreCount',    group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Genre' } },
  { tag: 'Series',   label: '系列',   icon: 'Link',    countKey: 'AllSeriesCount',   group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Series' } },
  { tag: 'Studio',   label: '工作室', icon: 'OfficeBuilding', countKey: 'AllStudioCount', group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Studio' } },
  { tag: 'Director', label: '导演',   icon: 'EditPen', countKey: 'AllDirectorCount',  group: 'classify', openTab: 'GeoLabel', tabPayload: { classify: 'Director' } },
];

/**
 * 各导航项的强调色。
 * 侧栏原本清一色中性灰，十三个条目只能靠读文字区分 —— 扫视成本高。
 * 现在给每项的图标底衬一个语义色：靠色彩而不是靠阅读来建立位置记忆。
 * 分寸：同一族（自动分类四项）共用同一个中性色，发展的一组共用暖色，
 * 避免 13 种颜色糊成一根彩虹；主决策项（全部/收藏/最近/演员/标签）才给独立色相。
 */
const ACCENTS: Record<string, string> = {
  All: 'var(--el-color-primary)',
  Recommend: '#8B5CF6',
  Favorite: 'var(--el-color-warning)',
  RecentWatch: 'var(--el-color-success)',
  Actor: '#8B5CF6',
  Label: '#0EA5A5',
  DiskAnalyze: '#0EA5A5',
  DiskArchive: '#0EA5A5',
  // 自动分类：四项同属「元数据维度」，统一用中性 info 灰蓝
  Genre: 'var(--el-color-info)',
  Series: 'var(--el-color-info)',
  Studio: 'var(--el-color-info)',
  Director: 'var(--el-color-info)',
  // 我的清单：用户自建的一组，给一个不属于任何预设语义的独立色（青）
  CustomList: '#14B8A6',
  // 发现：在线数据源，统一暖橙
  ActorRank: '#F4803C',
  BestRated: '#F4803C',
  NewRelease: '#F4803C',
  JavDb: '#F4803C',
  JavBus: '#F4803C',
  // DB 列表（javdb580 解析浏览）：品牌蓝，与内嵌浏览的 JavDB 区分
  JavDbList: '#2F80ED',
  // 在线查看是「我自己看过的」，用中性蓝灰与来源站点区分
  OnlineViewed: '#64748B',
  // 意向收藏是「我自己留下的」，不是外部数据源 → 用收藏语义色
  Wishlist: 'var(--el-color-warning)',
  // Netflav 组：独立品牌色（Teal 青绿系，与发现组暖橙区分）
  NfRecommended: '#14B8A6',
  NfActress: '#EC4899',
  NfYear: '#F59E0B',
  NfOthers: '#8B5CF6',
};
/** 取强调色；未登记的项回落到中性灰（而不是主色，避免默认项被误读为「推荐」） */
function accentOf(tag: string): string {
  return ACCENTS[tag] || 'var(--el-color-info)';
}

/* ---------- 我的清单（用户自建，动态增删） ---------- */
/**
 * 【背景】此前「加入清单」只有一条写库通路，没有任何读取入口 ——
 * 加入之后侧栏没有清单项、列表也没有按清单筛选的条件，
 * 用户根本不知道加进了哪个清单、也看不回来。
 * 这里把清单做成一组动态导航项：点进去就是按该清单筛选的视频列表。
 */
const customLists = ref<{ name: string; count: number }[]>([]);

const listItems = computed<SNItem[]>(() => customLists.value.map(l => ({
  tag: `List:${l.name}`,
  label: l.name,
  icon: 'Collection',
  group: 'list' as const,
  openTab: 'GeoVideo' as const,
  tabPayload: { listName: l.name },
})));

function listCountOf(tag: string): number {
  const name = String(tag || '').replace(/^List:/, '');
  const hit = customLists.value.find(l => l.name === name);
  return Number(hit?.count || 0);
}

async function loadCustomLists(): Promise<void> {
  const dbId = dbStore.currentDbId;
  if (!dbId || !hasApi || !(api as any)?.video?.listLists) { customLists.value = []; return; }
  try {
    const r: any = await (api as any).video.listLists({ dbId });
    customLists.value = Array.isArray(r?.data) ? r.data : [];
  } catch {
    customLists.value = [];   // 读取失败就当没有清单，不打断侧栏
  }
}

/** 删除清单：只解除清单与影片的关联，影片本身不动 */
async function onDeleteList(it: SNItem): Promise<void> {
  const name = String(it.tag || '').replace(/^List:/, '');
  if (!name) return;
  try {
    await ElMessageBox.confirm(
      `删除清单「${name}」？\n只移除清单归属，清单里的影片不会被删除。`,
      '删除清单', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch { return; }
  if (!hasApi || !(api as any)?.video?.deleteList) { ElMessage.info('当前环境不支持'); return; }
  const r = await runAction(() => (api as any).video.deleteList(name), {
    label: '删除', success: `已删除清单「${name}」`,
  });
  if (!r.ok) return;
  customLists.value = customLists.value.filter(l => l.name !== name);
  if (activeTag.value === it.tag) activeTag.value = '';
  videoStore.bumpStats();
}

/** 新建清单：清单是「先有名再装片」的，允许从侧栏空手建一个 */
async function onCreateList(): Promise<void> {
  let value = '';
  try {
    ({ value } = await ElMessageBox.prompt('新清单名称（影片右键「加入清单」可随时加入）', '新建清单', {
      confirmButtonText: '创建', cancelButtonText: '取消',
      inputPlaceholder: '如：想看',
      inputPattern: /\S+/, inputErrorMessage: '名称不能为空',
    }));
  } catch { return; }
  const name = String(value || '').trim();
  if (!name) return;
  if (customLists.value.some(l => l.name === name)) { ElMessage.info('已有同名清单'); return; }
  if (!hasApi || !(api as any)?.video?.createList) {
    ElMessage.info('当前环境不支持清单');
    return;
  }
  const r = await runAction(() => (api as any).video.createList(name), {
    label: '创建', success: `已创建清单「${name}」`,
  });
  if (!r.ok) return;
  customLists.value = [...customLists.value, { name, count: 0 }];
  videoStore.bumpStats();
}

/** 发现组：JavLibrary 在线榜单（数据由主进程 discovery-service 抓取） */
const discoverItems: SNItem[] = [
  { tag: 'ActorRank',  label: '演员排行榜', icon: 'Trophy',     group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'actorRanking' } },
  { tag: 'BestRated',  label: '高评价',     icon: 'StarFilled', group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'bestRated' } },
  { tag: 'NewRelease', label: '新发行',     icon: 'Promotion',  group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'newRelease' } },
  { tag: 'Wishlist',   label: '意向收藏',   icon: 'Star',       group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'wishlist' } },
  // { tag: 'JavDb',      label: 'JavDB',      icon: 'ChromeFilled', group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'javdb' } },
  { tag: 'JavBus',     label: 'JavBus',     icon: 'Camera',       group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'javbus' } },
  { tag: 'JavDbList',  label: '新片速递',   icon: 'DataAnalysis', group: 'discover', openTab: 'GeoJavDbList', tabPayload: { tab: 'all' } },
  { tag: 'OnlineViewed', label: '在线查看', icon: 'Clock',       group: 'discover', openTab: 'GeoDiscover', tabPayload: { kind: 'onlineViewed' } },
];

/** Netflav 组：netflav5.com 浏览（热门女优/推荐/年度精选/分类影片） */
const netflavItems: SNItem[] = [
  { tag: 'NfRecommended', label: '推荐给你', icon: 'VideoPlay', group: 'netflav', openTab: 'GeoNetflav', tabPayload: { kind: 'recommended' } },
  { tag: 'NfActress',     label: '热门女优', icon: 'User',      group: 'netflav', openTab: 'GeoNetflav', tabPayload: { kind: 'actress' } },
  { tag: 'NfYear',        label: '年度精选', icon: 'Trophy',    group: 'netflav', openTab: 'GeoNetflav', tabPayload: { kind: 'year' } },
  { tag: 'NfOthers',      label: '其他影片', icon: 'Film',      group: 'netflav', openTab: 'GeoNetflav', tabPayload: { kind: 'others' } },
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
  const dbId = dbStore.currentDbId;
  if (!dbId) { sideStats.value = {}; return; }
  if (!hasApi || !api?.stats?.side) return;   // 非 Electron 环境（纯浏览器调试）保持 0
  // 静默读取：侧栏计数取不到就各显示 0，不该为此弹一条错误打断正在浏览的人
  const d = await runActionData(() => api.stats.side({ dbId }), { silent: true });
  if (d) sideStats.value = d;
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
watch(() => [appStore.currentDbId, dbStore.currentDbId], () => {
  void loadSideStats();
  void loadCustomLists();
}, { immediate: true });
watch(() => videoStore.totalCount, () => void loadSideStats());
/**
 * 收藏 / 打标签 / 加清单这类操作只改单条记录，totalCount 一动不动，
 * 上面的 watch 全都落空 —— 侧栏数字因此停在旧值，只有切到「我的收藏」
 * 触发一次 loadList 才顺带刷新（用户反馈的「点了收藏，左侧数量不变」）。
 * 写库方统一 bumpStats()，这里监听版本号去重取。
 */
watch(() => videoStore.statsVersion, () => {
  void loadSideStats();
  void loadCustomLists();
});

/* ---------- 交互 ---------- */
function onDbChange(newId: number): void {
  dbStore.selectDatabase(newId);
  appStore.currentDbId = newId;   // 转发到 dbStore，见 app.store 里 currentDbId 的注释
  // 切库后重新加载视频列表
  void videoStore.loadList();
  ElMessage.success(`已切换到：${dbStore.currentDatabase?.Name || '未知库'}`);
}

function onNavClick(item: SNItem): void {
  const sameNav = activeTag.value === item.tag;
  activeTag.value = item.tag;
  // 【修复】先清空上一栏目残留的筛选（搜索词/评分/类型/年份/演员…），
  // 再按 payload 应用本栏目自己的条件，否则会串味：
  // 例如搜过番号后点「我的收藏」，会变成「收藏 ∩ 该番号」而几乎为空。
  // 视频列表型栏目才需要；分类/发现栏目有自己的页面，不复用视频筛选。
  if (['GeoVideo', 'GeoStar', 'GeoRecentPlay'].includes(item.openTab)) {
    videoStore.applyTabFilters(item.tabPayload || {});
  }
  const idx = appStore.addTab(item.openTab, item.label, item.tabPayload || {});
  if (idx >= 0 && (item.openTab === 'GeoVideo' || item.openTab === 'GeoStar' || item.openTab === 'GeoRecentPlay')) {
    // 重复点击已选中的导航项时 tabItems 不变、watch 不触发，这里补一次刷新
    if (sameNav) void videoStore.loadList();
  }
}

function goStartUp(): void {
  router.push('/startup');
}

/* ---------- 多目录扫描（左下角设置菜单「多目录扫描」） ---------- */
/**
   * 打开多目录扫描对话框。
   * 【修复】此前会把库的 ScanPath 作为默认目录预填进去，导致每次打开都带出
   * 历史目录、需要手动清空（见 Issue 2）。改为每次都打开空列表，由用户现选。
   * 仅保留数据库名用于提示。
   */
  function openMultiScan(): void {
    multiScanRef.value?.open({
      dbName: dbStore.currentDatabase?.Name || '',
    });
  }

/** 对话框确认后：发起多目录扫描 */
async function onMultiScanStart(cfg: {
  paths: string[]; autoSync: boolean; autoSyncOptions: any;
}): Promise<void> {
  await startScan('multiPath', cfg.paths, cfg.autoSync, cfg.autoSyncOptions);
}

/** 扫描新增（同步）对话框确认后：调 scan:new（仅查库内未同步影片 → 自动同步） */
async function onScanNewStart(cfg: {
  site: string; overrideInfo: boolean; downloadPreview: boolean; retryAbandoned: boolean; limit: number;
}): Promise<void> {
  if (!guardScan('new')) return;
  const d = await invokeScanNew(cfg);
  if (!d) return;

  const q = Number(d.syncedQueued ?? 0);
  if (q > 0) {
    ElMessage.success(`扫描新增完成，已自动加入 ${q} 条同步任务，进度见任务面板`);
    // 自动跳转到任务面板的「补全」标签，让自动同步结果立刻可见
    appStore.addTab('GeoTask', '补全任务', { filterKind: 'scrape' });
  } else {
    ElMessage.info('没有需要同步的影片（库内影片均已同步）');
  }
}

/** 统一发起扫描任务 */
async function startScan(
  scanType: 'byId' | 'multiPath',
  paths: string[],
  autoSync = false,
  autoSyncOptions?: any,
): Promise<void> {
  if (!guardScan('start')) return;
  await startScanTask(scanType, paths, autoSync, autoSyncOptions);
}

async function onSettingsMenu(cmd: string): Promise<void> {
  const dbId = dbStore.currentDbId;
  switch (cmd) {
    case 'settings':
      router.push('/settings');
      break;
    case 'toggle-theme':
      appStore.toggleTheme();
      break;

    // 问题 1：扫描新增（ID）/ 多目录扫描 真实打通 scan IPC
    case 'scan-id': {
      if (!guardScan('start')) return;
      // 【修复】此前直接 startScan('byId', []) 发起任务并弹 toast，导致「扫描新增(ID)」
      // 永远只提示「任务已启动」而不弹窗。现改为打开扫描新增对话框（与工具栏「扫描新增」一致），
      // 由用户选数据源/选项后确认再发起，默认数据源也会按设置预选。
      scanDialogRef.value?.open({ dbName: dbStore.currentDatabase?.Name || '' });
      break;
    }
    case 'scan-multi': {
      if (!guardScan('start')) return;
      openMultiScan();
      break;
    }

    // NAS 扫描：让用户输入 UNC 网络路径（\\NAS\share 或已映射的网络盘符），
    // 校验可达后走与普通扫描相同的 multiPath 链路
    case 'scan-nas': {
      if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
      let value = '';
      try {
        ({ value } = await ElMessageBox.prompt(
          '输入 NAS / 网络共享路径，例如：\\\\NAS\\video 或 Z:\\Movies',
          'NAS 扫描',
          {
            inputPlaceholder: '\\\\NAS\\video',
            confirmButtonText: '开始扫描',
            cancelButtonText: '取消',
          },
        ));
      } catch { return; }
      const p = String(value || '').trim();
      if (!p) return;
      // 当前没有「路径可访问性」预校验通道（契约无 path.exists），交由扫描任务自身报错，
      // 故此处直接提交，避免一段永远走不到的死分支（原 `(api as any)?.path?.exists` 恒 undefined）
      await startScan('multiPath', [p]);
      break;
    }

    // 影片管理：跳到数据库/库管理视图（/database）
    case 'manage': {
      if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
      router.push('/database');
      break;
    }

    // 查找重复影片：按番号 / Hash 分组，可保留一条移除其余
    case 'find-duplicates': {
      if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
      dupVisible.value = true;
      break;
    }

    // 清理临时文件：压缩/截断失败残留的 .jvtmp/.jvpart/.jvold/.ready.json
    case 'clear-temp': {
      try {
        await ElMessageBox.confirm(
          '清理压缩/截断过程中残留的临时文件（.jvtmp/.jvpart/.jvold/.ready.json），不会删除影片与备份。',
          '清理临时文件', { type: 'warning' },
        );
      } catch { return; }
      if (!hasApi || !(api as any)?.app?.clearTemp) { ElMessage.info('当前环境不支持'); return; }
      await runAction(() => (api as any).app.clearTemp(), {
        error: (m) => `清理失败：${m}`,
        success: (d: any) => `已清理 ${d?.removed || 0} 个临时文件${d?.failed ? `（${d.failed} 个删除失败）` : ''}`,
      });
      break;
    }

    case 'about':
      aboutVisible.value = true;
      break;

    case 'help': {
      if (!hasApi || !api?.app?.openExternal) { ElMessage.info('当前环境不支持'); return; }
      await api.app.openExternal('https://github.com/hitchao/Jvedio/wiki/02_Beginning').catch(() => {});
      break;
    }

    case 'open-log': {
      if (!hasApi || !api?.app?.openLogDir) { ElMessage.info('当前环境不支持'); return; }
      const r: any = await api.app.openLogDir().catch(() => null);
      if (r && r.ok === false) ElMessage.error(r.error || '打开日志目录失败');
      break;
    }

    case 'check-update':
      // 打开「关于」对话框并自动发起一次更新检查
      aboutVisible.value = true;
      setTimeout(() => aboutRef.value?.checkUpdate?.(), 120);
      break;

    default:
      break;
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
  padding: var(--sp-3);
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  border-bottom: 1px solid var(--divider-color);
  min-height: 52px;
}
.back-btn {
  width: 32px; height: 32px;
  border: 1px solid var(--divider-color);
  background: var(--window-bg);
  color: var(--window-sub-fg);
  border-radius: var(--r-md);
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  flex-shrink: 0;
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    transform var(--dur-fast) var(--ease-spring);
}
.back-btn:hover {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg);
  border-color: var(--el-color-primary-light-5);
  transform: translateY(-1px);
}
.back-btn:active { transform: translateY(0); }
.db-select { flex: 1; min-width: 0; }
.db-select :deep(.el-input__wrapper) { box-shadow: 0 0 0 1px var(--divider-color) inset; }

.sidebar-nav {
  flex: 1 1 auto;
  min-height: 0;
  padding: var(--sp-2);
}
.nav-group { margin-bottom: var(--sp-4); }
/* 分组标签：此前套用了 text-transform:uppercase + 0.14em 字距，
   那是给拉丁全大写小标题用的语言 —— 对中文两者都失效（没有大小写之分，
   0.14em 只会把「默认」拉成一盘散沙）。改为：小字号 + 一条向右延伸的分组细线，
   让标题成为该组真正的起跑线，而不是浮在条目上方的一行孤立文字。 */
.nav-group-title {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-2xs);
  color: var(--sidebar-group-title-fg);
  padding: var(--sp-2) var(--sp-2) var(--sp-1);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wide);
}
.nav-group-title::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--divider-color);
}
/* 组内次级标题（「我的清单」）：比分组标题更低一档 —— 它从属于「自动分类」，
   不是与它平级的第五个分组。用更浅的字色 + 不加延伸线来表达从属关系。 */
.nav-sub-title {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: var(--sp-2) 0 var(--sp-1);
  padding: 0 var(--sp-2);
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}
.nav-sub-title .group-act { opacity: .35; }

/* 分组内动作（如「新建清单」）：贴在分组线右端，常态半透明、悬停才实，
   不与下方条目争夺注意力 */
.group-act {
  order: 3;
  width: 18px; height: 18px;
  flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: var(--r-full);
  background: transparent;
  color: inherit;
  cursor: pointer;
  opacity: .45;
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    background var(--dur-fast) var(--ease-standard);
}
.group-act:hover { opacity: 1; background: var(--sidebar-hover-bg); }

/* 底部行：与右侧状态栏同高同基线，内容水平撑满 + 垂直居中 */
.sidebar-bottom {
  padding: 0 var(--sp-3);
  border-top: 1px solid var(--divider-color);
  height: 44px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}
.mini-logo {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
}
.logo-img {
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm);
  flex-shrink: 0;
  user-select: none;
}
.logo-text {
  font-weight: var(--fw-bold);
  font-size: var(--fs-md);
  letter-spacing: var(--ls-wide);
  color: var(--window-fg);
}
/* 设置按钮：更大的点击区 + 图标尺寸，与左侧 Logo 垂直居中对齐 */
.icon-btn {
  width: 34px; height: 34px;
  flex-shrink: 0;
  border: 1px solid var(--divider-color);
  background: var(--window-bg);
  color: var(--window-sub-fg);
  border-radius: var(--r-md);
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    transform var(--dur-fast) var(--ease-spring);
}
.icon-btn:hover {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg);
  border-color: var(--el-color-primary-light-5);
  transform: translateY(-1px);
}
.icon-btn:active { transform: translateY(0); }
</style>