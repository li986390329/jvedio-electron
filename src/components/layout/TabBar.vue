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
import { computed, reactive, ref } from 'vue';
import * as ICONS from '@element-plus/icons-vue';
import { Loading, Close, Lock, Refresh } from '@element-plus/icons-vue';
import { useAppStore } from '@/stores/app.store';
import { useVideoStore } from '@/stores/video.store';
import type { TabItem, TabType } from '@/types';

const tabHeight = 30;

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
    GeoDiscover: ICONS.Compass,
  };
  return m[tab.type] || ICONS.Grid;
}

/* ---------- 操作 ---------- */
function selectTab(i: number): void { appStore.selectTab(i); }
function closeTab(i: number): void { appStore.closeTab(i); }
function pinTab(i: number): void { appStore.pinTab(i); }
function isPinned(i: number): boolean { return !!appStore.tabItems[i]?.pinned; }

function refreshAt(i: number): void { if (i < 0) return; void videoStore.loadList(); }
function closeAt(i: number): void { appStore.closeTab(i); }
function closeOthers(i: number): void { appStore.closeOtherTabs(i); }
function closeLeft(i: number): void { appStore.closeLeftTabs(i); }
function closeRight(i: number): void { appStore.closeRightTabs(i); }
function moveFirst(i: number): void { appStore.moveTabToFirst(i); }
function moveLast(i: number): void { appStore.moveTabToLast(i); }
function pinAt(i: number): void { appStore.pinTab(i); hideMenu(); }

/* ---------- 右键菜单 ---------- */
const menu = reactive<{ visible: boolean; x: number; y: number; idx: number }>({ visible: false, x: 0, y: 0, idx: -1 });
function onContextMenu(e: MouseEvent, idx: number): void {
  menu.x = e.clientX; menu.y = e.clientY; menu.idx = idx; menu.visible = true;
  document.addEventListener('mousedown', hideMenuOnce, { once: true });
}
function hideMenu(): void { menu.visible = false; menu.idx = -1; }
function hideMenuOnce(): void { setTimeout(hideMenu, 50); }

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
  align-items: flex-end;
  height: 100%;
  padding: 0 6px;
  gap: 2px;
  white-space: nowrap;
  min-width: 100%;
}

.tab {
  display: inline-flex;
  align-items: center;
  height: 100%;
  padding: 0 6px 0 10px;
  gap: 6px;
  min-width: 150px;
  max-width: 260px;
  border-radius: 5px 5px 0 0;
  cursor: pointer;
  color: var(--window-sub-fg);
  background: transparent;
  border: 1px solid transparent;
  border-bottom: none;
  position: relative;
  transition: background .12s, color .12s, border-color .12s;
  user-select: none;
}

.tab:hover {
  background: var(--sidebar-hover-bg);
  color: var(--window-fg);
}

.tab.active {
  background: var(--window-bg);
  color: var(--sidebar-active-fg);
  border-color: var(--divider-color);
  box-shadow: 0 -2px 0 var(--el-color-primary) inset;
  font-weight: 600;
}

.tab-icon {
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.tab-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
}

.action-btn {
  font-size: 13px;
  padding: 3px;
  border-radius: 4px;
  opacity: 0.6;
  transition: all .12s;
  color: inherit;
}

.tab:hover .action-btn,
.tab.active .action-btn {
  opacity: 1;
}

.action-btn.close:hover {
  background: var(--el-color-danger);
  color: #fff;
}

.action-btn.pin:hover {
  background: var(--el-color-warning-light-8);
  color: var(--el-color-warning);
}

.loading-anim {
  animation: spin 0.8s linear infinite;
  display: inline-block;
  color: var(--el-color-primary);
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* 拖拽效果 */
.tab.dragging {
  opacity: 0.3;
}

.tab.drop-before {
  box-shadow: -2px 0 0 var(--el-color-primary) inset;
}

.tab.drop-after {
  box-shadow: 2px 0 0 var(--el-color-primary) inset;
}

.empty-tabs {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.context-menu {
  position: fixed;
  z-index: 9999;
  min-width: 160px;
  padding: 4px 0;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 4px;
  box-shadow: var(--el-box-shadow-light);
}
.context-menu-item {
  display: flex;
  align-items: center;
  padding: 6px 16px;
  font-size: 13px;
  cursor: pointer;
  color: var(--el-text-color-regular);
  transition: background .12s;
}
.context-menu-item:hover:not(.disabled) {
  background: var(--el-fill-color-light);
}
.context-menu-item.disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.context-menu-divider {
  height: 1px;
  margin: 4px 8px;
  background: var(--el-border-color-lighter);
}
</style>