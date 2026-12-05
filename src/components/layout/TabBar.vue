<!--
  Tab 页签栏 TabBar.vue（对齐 TabItemManager + Window_Main:599-729）
  02-主界面重构.md §B3
  高度30，圆角顶部5 5 0 0，Pinned/关闭钮、右键菜单、拖拽排序
-->
<template>
  <div class="tabbar" :style="{ height: tabHeight + 'px' }">
    <el-scrollbar v-if="appStore.tabItems.length">
      <div class="tabs-wrap">
        <div v-for="(tab, idx) in appStore.tabItems" :key="tab.id" class="tab"
          :class="{ active: tab.selected, pinned: tab.pinned, dragging: dragIdx === idx, 'drop-before': dropHint === 'before' && dragOverIdx === idx, 'drop-after': dropHint === 'after' && dragOverIdx === idx }"
          draggable="true" @mousedown="beginDrag($event, idx)" @click="selectTab(idx)"
          @contextmenu.prevent="onContextMenu($event, idx)" @dragstart="onDragStart(idx)"
          @dragover.prevent="onDragOver($event, idx)" @dragleave="onDragLeave" @drop="onDrop(idx)" @dragend="onDragEnd">
          <span class="tab-icon">
            <el-icon v-if="tab.loading" class="loading-anim">
              <Loading />
            </el-icon>
            <el-icon v-else :size="15">
              <component :is="iconFor(tab)" />
            </el-icon>
          </span>
          <span class="tab-name text-ellipsis" :title="tab.name">{{ tab.name }}</span>
          <el-icon v-if="tab.pinned" class="action-btn pin" @click.stop="pinTab(idx)" title="已固定，点击取消">
            <Lock />
          </el-icon>
          <el-icon v-else class="action-btn close" @click.stop="closeTab(idx)" title="关闭">
            <Close />
          </el-icon>
        </div>
      </div>
    </el-scrollbar>

    <div v-else class="empty-tabs">
      <span style="color:var(--window-muted-fg);font-size:12px;">从侧边栏选择分类打开</span>
    </div>

    <!-- 右键菜单（浮层） -->
    <teleport to="body">
      <div v-show="menu.visible" class="context-menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }">
        <div class="context-menu-item" :class="{ disabled: menu.idx < 0 }" @click="refreshAt(menu.idx)">
          <el-icon style="margin-right:6px">
            <Refresh />
          </el-icon>刷新
        </div>
        <div class="context-menu-item" :class="{ disabled: menu.idx < 0 || isPinned(menu.idx) }"
          @click="closeAt(menu.idx)">
          <el-icon style="margin-right:6px">
            <Close />
          </el-icon>关闭
        </div>
        <div class="context-menu-divider"></div>
        <div class="context-menu-item" :class="{ disabled: menu.idx < 0 }" @click="closeOthers(menu.idx)">关闭其他</div>
        <div class="context-menu-item" :class="{ disabled: menu.idx < 0 }" @click="closeLeft(menu.idx)">关闭左侧</div>
        <div class="context-menu-item" :class="{ disabled: menu.idx < 0 }" @click="closeRight(menu.idx)">关闭右侧</div>
        <div class="context-menu-item" :class="{ disabled: menu.idx < 0 }" @click="appStore.closeAllTabs()">关闭全部</div>
        <div class="context-menu-divider"></div>
        <div class="context-menu-item" :class="{ disabled: menu.idx < 0 }" @click="moveFirst(menu.idx)">移到最前</div>
        <div class="context-menu-item" :class="{ disabled: menu.idx < 0 }" @click="moveLast(menu.idx)">移到最后</div>
        <div class="context-menu-divider"></div>
        <div class="context-menu-item" :class="{ disabled: menu.idx < 0 }" @click="pinAt(menu.idx)">
          <el-icon style="margin-right:6px">
            <Lock />
          </el-icon>
          {{ isPinned(menu.idx) ? '取消固定' : '固定此标签页' }}
        </div>
      </div>
    </teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, onBeforeUnmount } from 'vue';
import * as ICONS from '@element-plus/icons-vue';
import { Loading, Close, Lock, Refresh } from '@element-plus/icons-vue';
import { useAppStore } from '@/stores/app.store';
import { useVideoStore } from '@/stores/video.store';
import { useRecommendStore } from '@/stores/recommend.store';
import { useDiskAnalyzeStore } from '@/stores/disk-analyze.store';
import type { TabItem, TabType } from '@/types';

/* 与 --tabbar-height 保持一致（38px） */
const tabHeight = 38;

const appStore = useAppStore();
const videoStore = useVideoStore();

/* ---------- TabType -> 图标 ----------
   发现组栏目共用一个 TabType（GeoDiscover / GeoNetflav），靠 payload.kind 区分。
   若都给同一个指南针，一排 tab 就无从分辨——这里按 kind 映射到侧栏同款图标，
   与 SideBar.vue 的 discoverItems/netflavItems 保持一致。 */
const DISCOVER_ICONS: Record<string, any> = {
  actorRanking: ICONS.Trophy,
  bestRated: ICONS.StarFilled,
  newRelease: ICONS.Promotion,
  wishlist: ICONS.Star,
  javdb: ICONS.ChromeFilled,
  javbus: ICONS.Camera,
  onlineViewed: ICONS.Clock,
};
const NETFLAV_ICONS: Record<string, any> = {
  recommended: ICONS.VideoPlay,
  actress: ICONS.User,
  year: ICONS.Calendar,
  others: ICONS.Film,
};
function iconFor(tab: TabItem): any {
  if (tab.type === 'GeoDiscover') {
    return DISCOVER_ICONS[String(tab.payload?.kind || '')] || ICONS.Compass;
  }
  if (tab.type === 'GeoNetflav') {
    return NETFLAV_ICONS[String(tab.payload?.kind || 'recommended')] || ICONS.Compass;
  }
  const m: Record<TabType, any> = {
    GeoVideo: ICONS.VideoCamera,
    GeoRecommend: ICONS.MagicStick,
    GeoStar: ICONS.Star,
    GeoRecentPlay: ICONS.Clock,
    GeoAsso: ICONS.Link,
    GeoActor: ICONS.User,
    GeoLabel: ICONS.CollectionTag,
    GeoTask: ICONS.List,
    GeoNetflav: ICONS.Compass, GeoDiscover: ICONS.Compass,
    GeoJavDbList: ICONS.DataAnalysis,
    GeoDiskAnalyze: ICONS.PieChart,
    GeoDiskArchive: ICONS.Box,
  };
  return m[tab.type] || ICONS.Grid;
}

/* ---------- 操作 ---------- */
function selectTab(i: number): void { appStore.selectTab(i); }
function closeTab(i: number): void { appStore.closeTab(i); }
function pinTab(i: number): void { appStore.pinTab(i); }
function isPinned(i: number): boolean { return !!appStore.tabItems[i]?.pinned; }

function refreshAt(i: number): void {
  if (i < 0) return;
  // 仅视频类 Tab 的数据源是 videoStore；演员/标签/发现/任务 Tab 走各自逻辑，
  // 不应触发无关的视频列表刷新（也避免多一次无意义 IPC）
  const type = appStore.tabItems[i]?.type;
  if (type === 'GeoVideo') void videoStore.loadList();
  if (type === 'GeoRecommend') void useRecommendStore().load(appStore.currentDbId, { refresh: true });
  if (type === 'GeoDiskAnalyze') void useDiskAnalyzeStore().load(appStore.currentDbId);
}
function closeAt(i: number): void { appStore.closeTab(i); }
function closeOthers(i: number): void { appStore.closeOtherTabs(i); }
function closeLeft(i: number): void { appStore.closeLeftTabs(i); }
function closeRight(i: number): void { appStore.closeRightTabs(i); }
function moveFirst(i: number): void { appStore.moveTabToFirst(i); }
function moveLast(i: number): void { appStore.moveTabToLast(i); }
function pinAt(i: number): void { appStore.pinTab(i); hideMenu(); }

/* ---------- 右键菜单 ---------- */
const menu = reactive<{ visible: boolean; x: number; y: number; idx: number }>({ visible: false, x: 0, y: 0, idx: -1 });
/** 关闭菜单的全局 mousedown 监听（保存引用便于移除，避免二次右键时旧监听把刚打开的菜单关掉） */
let menuCloseHandler: ((e: MouseEvent) => void) | null = null;
function onContextMenu(e: MouseEvent, idx: number): void {
  menu.x = e.clientX; menu.y = e.clientY; menu.idx = idx; menu.visible = true;
  // 先移除上一次可能残留的监听；否则二次右键的右键 mousedown 会触发旧监听、把刚打开的菜单关掉
  if (menuCloseHandler) {
    document.removeEventListener('mousedown', menuCloseHandler);
    menuCloseHandler = null;
  }
  menuCloseHandler = (ev: MouseEvent) => {
    if (ev.button === 2) return; // 右键用于重新打开菜单，不应关闭
    hideMenu();
  };
  document.addEventListener('mousedown', menuCloseHandler);
}
function hideMenu(): void {
  menu.visible = false; menu.idx = -1;
  if (menuCloseHandler) {
    document.removeEventListener('mousedown', menuCloseHandler);
    menuCloseHandler = null;
  }
}
onBeforeUnmount(() => {
  if (menuCloseHandler) {
    document.removeEventListener('mousedown', menuCloseHandler);
    menuCloseHandler = null;
  }
});

/* ---------- 拖拽排序 ---------- */
const dragIdx = ref(-1);
const dragOverIdx = ref(-1);
const dropHint = ref<'before' | 'after' | null>(null);

function beginDrag(_e: MouseEvent, _idx: number): void { /* mousedown 仅用于选中，拖拽走 HTML5 DnD */ }
function onDragStart(idx: number): void {
  if (isPinned(idx)) { dragIdx.value = -1; return; }
  dragIdx.value = idx;
}
function onDragOver(e: DragEvent, idx: number): void {
  if (dragIdx.value < 0) return;
  dragOverIdx.value = idx;
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const midX = rect.left + rect.width / 2;
  dropHint.value = e.clientX < midX ? 'before' : 'after';
}
function onDragLeave(): void { /* 保持，在下一次 dragover 更新 */ }
function onDrop(toIdx: number): void {
  if (dragIdx.value < 0 || dragIdx.value === toIdx) { onDragEnd(); return; }
  // 简单交换；dropHint 决定顺序
  const from = dragIdx.value;
  let to = toIdx;
  if (dropHint.value === 'after' && from < toIdx) to = toIdx;
  if (dropHint.value === 'before' && from < toIdx) to = toIdx - 1;
  if (dropHint.value === 'after' && from > toIdx) to = toIdx + 1;
  appStore.swapTabs(from, Math.max(0, to));
  onDragEnd();
}
function onDragEnd(): void { dragIdx.value = -1; dragOverIdx.value = -1; dropHint.value = null; }
</script>

<style scoped>
.tabbar {
  width: 100%;
  background: var(--tabbar-bg);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
  position: relative;
}

.tabs-wrap {
  display: flex;
  align-items: center;
  height: 100%;
  padding: 0 var(--sp-2);
  gap: 3px;
  white-space: nowrap;
  min-width: 100%;
}

/* 页签宽度由内容决定（flex:0 0 auto + 不设 min-width），标题完整可读。
   上一版固定 min-width:148px 有两个副作用：短标题两侧留白显得臃肿，
   开多了页签又只能横向滚动、标题被挤出视口。这里只对超长标题限幅 220px，
   超出才省略（title 属性仍有全文）。 */
.tab {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 var(--sp-2);
  gap: 6px;
  max-width: 220px;
  border-radius: var(--r-md);
  cursor: pointer;
  color: var(--window-sub-fg);
  background: transparent;
  position: relative;
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
  user-select: none;
}
.tab:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }
/* 亮色页签条底 #EDF0F3 压通用 hover 色几乎看不出，用主色淡底让划过可辨。 */
html:not(.dark) .tab:hover:not(.active) {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}
/* 激活语言与侧栏 SideNavItem 同源：主题感知淡底 + 主色文字 + 一条强调线。
   强调线把侧栏的「左侧竖条」转 90° 成「底部横线」，方向随布局而变、语言不变。
   刻意不叠加描边 / 图标色块 / 弹簧动效 —— 那套三重信号让页签显得又大又蠢。 */
.tab.active {
  background: var(--tabbar-active-bg);
  color: var(--el-color-primary);
  font-weight: var(--fw-semibold);
}
.tab.active::after {
  content: '';
  position: absolute;
  left: var(--sp-3);
  right: var(--sp-3);
  bottom: 0;
  height: 2px;
  border-radius: var(--r-full) var(--r-full) 0 0;
  background: var(--el-color-primary);
}

.tab-icon {
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--window-muted-fg);
  transition: color var(--dur-fast) var(--ease-standard);
}
.tab.active .tab-icon { color: var(--el-color-primary); }

.tab-name {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-base);
  letter-spacing: var(--ls-snug);
}

/* 关闭 / 固定：常态隐藏，悬停或激活时显现，减少常态噪音 */
.action-btn {
  font-size: 13px;
  width: 18px;
  height: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-sm);
  opacity: 0;
  color: inherit;
  flex-shrink: 0;
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.tab:hover .action-btn,
.tab.active .action-btn { opacity: .72; }
.action-btn:hover { opacity: 1; }
.action-btn.close:hover { background: var(--el-color-danger); color: #fff; }
/* 已固定的页签常驻显示锁图标 */
.action-btn.pin {
  opacity: .85;
  color: var(--jvedio-star-color);
}
.tab:hover .action-btn.pin,
.tab.active .action-btn.pin { opacity: 1; }
.action-btn.pin:hover { background: var(--chip-warning-bg); color: var(--chip-warning-fg); }

.loading-anim {
  animation: ds-spin .8s linear infinite;
  display: inline-block;
  color: var(--el-color-primary);
}

/* 拖拽反馈：3px 内描边比 2px 更易感知 */
.tab.dragging { opacity: .35; }
.tab.drop-before { box-shadow: inset 3px 0 0 var(--el-color-primary); }
.tab.drop-after { box-shadow: inset -3px 0 0 var(--el-color-primary); }

/* 暗色：激活底沿用主题感知的 --tabbar-active-bg（theme.css 已为每套主题调过），
   补一层白纱微调即可；底部强调线沿用主色，无需重复描边。 */
html.dark .tab.active {
  background: color-mix(in srgb, var(--tabbar-active-bg) 60%, rgba(255, 255, 255, .06));
}

.empty-tabs {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.empty-tabs span { font-size: var(--fs-sm); color: var(--window-muted-fg); }

/* 右键菜单：与全局浮层语言一致（圆角/高程/过渡） */
.context-menu {
  position: fixed;
  z-index: 9999;
  min-width: 168px;
  padding: var(--sp-1) 0;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--r-lg);
  box-shadow: var(--elev-3);
  overflow: hidden;
}
.context-menu-item {
  display: flex;
  align-items: center;
  padding: 7px var(--sp-4);
  font-size: var(--fs-base);
  cursor: pointer;
  color: var(--el-text-color-regular);
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.context-menu-item:hover:not(.disabled) {
  background: var(--el-fill-color-light);
  color: var(--el-color-primary);
}
.context-menu-item.disabled { opacity: .4; cursor: not-allowed; }
.context-menu-divider {
  height: 1px;
  margin: var(--sp-1) var(--sp-2);
  background: var(--el-border-color-lighter);
}
</style>