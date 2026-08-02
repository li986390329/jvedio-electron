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
  padding: 8px 10px;
  gap: 10px;
  margin-bottom: 2px;
  border-radius: 8px;
  cursor: pointer;
  color: var(--window-sub-fg);
  transition: background .12s, color .12s;
  position: relative;
}
.side-nav-item.hover {
  background: var(--sidebar-hover-bg);
  color: var(--window-fg);
}
.side-nav-item.active {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg);
  font-weight: 600;
}
.side-nav-item.active::before {
  content: '';
  position: absolute;
  left: -6px; top: 8px; bottom: 8px;
  width: 3px; border-radius: 999px;
  background: var(--sidebar-active-fg);
}
.icon {
  width: 26px; height: 26px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border-radius: 6px;
}
.side-nav-item.active .icon { background: rgba(64,158,255,0.12); }
.label { flex: 1; min-width: 0; font-size: 13px; }
.badge {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--el-color-primary-light-8);
  color: var(--el-color-primary);
  font-weight: 600;
}
.side-nav-item.active .badge {
  background: var(--el-color-primary);
  color: #fff;
}
</style>