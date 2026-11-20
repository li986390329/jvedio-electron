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
import type { TabItem, TabType } from '@/types';

/* 30px 对「13px 文字 + 图标 + 关闭钮」过于局促，抬到 34px 换取呼吸感 */
const tabHeight = 34;

const appStore = useAppStore();
const videoStore = useVideoStore();

/* ---------- TabType -> 图标 ---------- */
function iconFor(tab: TabItem): any {
  const m: Record<TabType, any> = {
    GeoVideo: ICONS.VideoCamera,
    GeoStar: ICONS.Star,
    GeoRecentPlay: ICONS.Clock,
    GeoAsso: ICONS.Link,
    GeoActor: ICONS.User,
    GeoLabel: ICONS.CollectionTag,
    GeoTask: ICONS.List,
    GeoNetflav: ICONS.Compass, GeoDiscover: ICONS.Compass,
    GeoJavDbList: ICONS.DataAnalysis,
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
  if (appStore.tabItems[i]?.type === 'GeoVideo') void videoStore.loadList();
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
  /* 居中而非贴底：页签现在是条内的胶囊，上下各留等量呼吸；
     原来的 align-items:flex-end + 只圆上方两角是在模仿"文件夹页签"，
     但页签条与内容区之间还隔着工具栏，"页签与内容连成一体"这个隐喻
     在结构上根本不成立 —— 不如做成诚实的胶囊。 */
  align-items: center;
  height: 100%;
  padding: 0 var(--sp-2);
  gap: var(--sp-1);
  white-space: nowrap;
  min-width: 100%;
}

.tab {
  display: inline-flex;
  align-items: center;
  height: 27px;
  padding: 0 var(--sp-2) 0 var(--sp-3);
  gap: 6px;
  min-width: 132px;
  max-width: 248px;
  border-radius: var(--r-md);
  cursor: pointer;
  color: var(--window-sub-fg);
  background: transparent;
  border: 1px solid transparent;
  position: relative;
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    box-shadow var(--dur-fast) var(--ease-standard);
  user-select: none;
}
.tab:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }
/* 页签条的宿主底色（--tabbar-bg #EDF0F3）比侧栏还深一点，
   通用 hover 色压在它上面只有 1.075 —— 一排页签里划过时界线太软。
   【用户复测仍反馈不明显】灰托盘方案（#DBE1E9 = 1.14）还是太含蓄，
   亮色下直接换成主色着色：划过哪一页签立刻读得出来。
   暗色沿用 --sidebar-hover-bg（#3E3E42 压 #252526 = 1.44，本来就够）。 */
html:not(.dark) .tab:hover {
  background: var(--el-color-primary-light-8);
  color: var(--el-color-primary);
}
.tab.active {
  background: var(--window-bg);
  color: var(--el-color-primary);
  font-weight: var(--fw-semibold);
  /* 抬起 + 极细描边：在沉一档的页签条上，"当前"靠体积差而不是靠一条色线 */
  box-shadow: var(--elev-1), inset 0 0 0 1px var(--el-border-color-lighter);
}
/* 亮色下 elev-1 太轻（4%~6% 的冷灰投影几乎全落在纯白内容区里看不见），
   选中页签就只剩「比邻居白一点」—— 而这层白差距又只有 1.14:1。
   【用户复测仍反馈不明显】白底方案升级为主色浅底 + 主色描边，
   「当前页签」由明度差升级为色相差，一眼可辨。
   暗色不动（那条 rgba(255,255,255,.07) 白纱 + 发丝描边本来就对）。 */
html:not(.dark) .tab.active {
  background: var(--el-color-primary-light-9);
  box-shadow: var(--elev-2), inset 0 0 0 1.5px var(--el-color-primary-light-5);
}
.tab.pinned { min-width: 118px; }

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
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-sm);
  opacity: 0;
  transform: scale(.85);
  color: inherit;
  flex-shrink: 0;
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    transform var(--dur-base) var(--ease-spring),
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.tab:hover .action-btn,
.tab.active .action-btn { opacity: .72; transform: none; }
.action-btn:hover { opacity: 1; }
.action-btn.close:hover { background: var(--el-color-danger); color: #fff; }
/* 已固定的页签常驻显示锁图标 */
.action-btn.pin {
  opacity: .85;
  transform: none;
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

/* 暗色下"抬起"不能用变白来表达（内容区本来就更深），改用一层白纱 + 发丝描边：
   亮色靠明度差、暗色靠覆盖差，两种主题都让当前页签从条里被托起来。 */
html.dark .tab.active {
  background: rgba(255, 255, 255, .07);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .10);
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