<!--
  状态芯片 StatusChip：图标+角标+label；hover 加粗；可点击
-->
<template>
  <div class="chip" :class="'theme-' + (color || 'default')" @click="$emit('click')">
    <el-icon :size="13"><component :is="iconComp" /></el-icon>
    <span class="chip-label">{{ label }}</span>
    <span v-if="count > 0" class="chip-badge ds-num" :class="'badge-' + (color || 'default')">{{ count > 99 ? '99+' : count }}</span>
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
  padding: 3px 9px;
  border-radius: var(--r-full);
  background: transparent;
  color: var(--window-sub-fg);
  cursor: pointer;
  white-space: nowrap;
  position: relative;
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
/* 悬停只切换配色，不改字重：
   改 font-weight 会让文字宽度变化，chip 整体左右抖动，在状态栏这种密集排布里尤其明显 */
.chip:hover {
  background: var(--sidebar-hover-bg);
  color: var(--window-fg);
}
/* 标签/角标统一走语义 chip token：浅色模式「加深文字 + 实底 + 描边」，
   避免原来的 light-8/9 近白色底压在白卡片上完全看不见 */
.chip.theme-primary:hover  { color: var(--chip-primary-fg); background: var(--chip-primary-bg); }
.chip.theme-success:hover  { color: var(--chip-success-fg); background: var(--chip-success-bg); }
.chip.theme-warning:hover  { color: var(--chip-warning-fg); background: var(--chip-warning-bg); }
.chip.theme-info:hover     { color: var(--chip-info-fg);    background: var(--chip-info-bg); }
.chip.theme-danger:hover   { color: var(--chip-danger-fg);  background: var(--chip-danger-bg); }

.chip-label { font-size: 12px; }
.chip-badge {
  min-width: 18px;
  padding: 0 5px;
  height: 16px;
  line-height: 14px;
  text-align: center;
  font-size: 10.5px;
  font-weight: 700;
  background: var(--chip-default-bg);
  color: var(--chip-default-fg);
  border: 1px solid var(--chip-default-border);
  border-radius: 999px;
}
.badge-default { background: var(--chip-default-bg); color: var(--chip-default-fg); border-color: var(--chip-default-border); }
.badge-primary { background: var(--chip-primary-bg); color: var(--chip-primary-fg); border-color: var(--chip-primary-border); }
.badge-success { background: var(--chip-success-bg); color: var(--chip-success-fg); border-color: var(--chip-success-border); }
.badge-warning { background: var(--chip-warning-bg); color: var(--chip-warning-fg); border-color: var(--chip-warning-border); }
.badge-info    { background: var(--chip-info-bg);    color: var(--chip-info-fg);    border-color: var(--chip-info-border); }
.badge-danger  { background: var(--chip-danger-bg);  color: var(--chip-danger-fg);  border-color: var(--chip-danger-border); }
</style>