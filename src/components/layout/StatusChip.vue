<!--
  状态芯片 StatusChip：图标+角标+label；hover 加粗；可点击
-->
<template>
  <div class="chip" :class="'theme-' + (color || 'default')" @click="$emit('click')">
    <el-icon :size="13"><component :is="iconComp" /></el-icon>
    <span class="chip-label">{{ label }}</span>
    <span v-if="count > 0" class="chip-badge" :class="'badge-' + (color || 'default')">{{ count > 99 ? '99+' : count }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import * as ICONS from '@element-plus/icons-vue';
import type { StatusChipColor } from '@/types';

const props = withDefaults(defineProps<{
  icon: string;
  label: string;
  count?: number;
  color?: StatusChipColor;
}>(), { count: 0, color: 'default' });

defineEmits<{ click: [] }>();

const iconComp = computed(() => (ICONS as any)[props.icon] || ICONS.Grid);
</script>

<style scoped>
.chip {
  display: inline-flex; align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 999px;
  background: transparent;
  color: var(--window-sub-fg);
  cursor: pointer;
  transition: all .12s;
  position: relative;
}
.chip:hover {
  background: var(--sidebar-hover-bg);
  color: var(--window-fg);
  font-weight: 600;
}
.chip.theme-primary:hover  { color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.chip.theme-success:hover  { color: var(--el-color-success); background: var(--el-color-success-light-9); }
.chip.theme-warning:hover  { color: var(--el-color-warning); background: var(--el-color-warning-light-9); }
.chip.theme-info:hover     { color: var(--el-color-info);    background: var(--el-color-info-light-9); }
.chip.theme-danger:hover   { color: var(--el-color-danger);  background: var(--el-color-danger-light-9); }

.chip-label { font-size: 12px; }
.chip-badge {
  min-width: 18px;
  padding: 0 5px;
  height: 16px;
  line-height: 16px;
  text-align: center;
  font-size: 10.5px;
  font-weight: 700;
  background: var(--el-color-info-light-8);
  color: var(--el-color-info);
  border-radius: 999px;
}
.badge-default { background: var(--el-color-info-light-8); color: var(--el-color-info); }
.badge-primary { background: var(--el-color-primary-light-8); color: var(--el-color-primary); }
.badge-success { background: var(--el-color-success-light-8); color: var(--el-color-success); }
.badge-warning { background: var(--el-color-warning-light-8); color: var(--el-color-warning); }
.badge-info    { background: var(--el-color-info-light-8);    color: var(--el-color-info); }
.badge-danger  { background: var(--el-color-danger-light-8);  color: var(--el-color-danger); }
</style>