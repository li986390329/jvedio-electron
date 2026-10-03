<!--
  侧边栏菜单项 SideNavItem
  图标 + 文本 + 计数角标 + 选中态
-->
<template>
  <div
    class="side-nav-item"
    :class="{ active, hover: isHover }"
    @mouseenter="isHover = true"
    @mouseleave="isHover = false"
    @click="$emit('click')">
    <div class="icon">
      <el-icon :size="17"><component :is="iconComp" /></el-icon>
    </div>
    <div class="label text-ellipsis">{{ item.label }}</div>
    <div v-if="(count ?? 0) > 0" class="badge">{{ (count ?? 0) > 9999 ? ((count ?? 0)/10000).toFixed(1) + '万' : (count ?? 0) }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import * as ICONS from '@element-plus/icons-vue';
import type { SideNavItem as SNItem } from '@/types';

const props = defineProps<{
  item: SNItem;
  count?: number;
  active?: boolean;
}>();
defineEmits<{ click: [] }>();

const isHover = ref(false);

const iconComp = computed<any>(() => {
  const name = props.item.icon as keyof typeof ICONS;
  return ICONS[name] || ICONS.Grid;
});
</script>

<style scoped>
.side-nav-item {
  display: flex; align-items: center;
  padding: 8px var(--sp-3);
  gap: var(--sp-3);
  margin-bottom: 2px;
  border-radius: var(--r-md);
  cursor: pointer;
  color: var(--window-sub-fg);
  position: relative;
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.side-nav-item.hover {
  background: var(--sidebar-hover-bg);
  color: var(--window-fg);
}
.side-nav-item.active {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg);
  font-weight: var(--fw-semibold);
}
/* 左侧强调条：选中项与侧栏边界之间建立锚点，比单纯背景色更好定位 */
.side-nav-item.active::before {
  content: '';
  position: absolute;
  left: -6px; top: 8px; bottom: 8px;
  width: 3px; border-radius: var(--r-full);
  background: var(--sidebar-active-fg);
}
.icon {
  width: 26px; height: 26px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border-radius: var(--r-sm);
  transition:
    background var(--dur-fast) var(--ease-standard),
    transform var(--dur-base) var(--ease-spring);
}
.side-nav-item.hover .icon { transform: scale(1.06); }
.side-nav-item.active .icon { background: rgba(64,158,255,0.12); }
.label { flex: 1; min-width: 0; font-size: var(--fs-base); letter-spacing: var(--ls-snug); }
.badge {
  font-size: var(--fs-2xs);
  padding: 1px 7px;
  border-radius: var(--r-full);
  background: var(--chip-primary-bg);
  color: var(--chip-primary-fg);
  font-weight: var(--fw-semibold);
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.side-nav-item.active .badge {
  background: var(--el-color-primary);
  color: #fff;
}
</style>