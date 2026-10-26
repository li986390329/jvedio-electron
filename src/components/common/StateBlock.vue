<template>
  <!-- 错误独占：一条数据都没有，给个明确交代 -->
  <div v-if="state === 'error'" class="ds-error">
    <el-icon><WarningFilled /></el-icon>
    <div class="sb-err-text">
      <p>{{ error }}</p>
      <slot name="error-action" />
    </div>
  </div>

  <template v-else>
    <!-- 有旧数据可看时，错误降级为提示条 -->
    <div v-if="note" class="ds-note">
      <el-icon><InfoFilled /></el-icon>
      <span>{{ error }}</span>
    </div>

    <slot v-if="state === 'loading'" name="skeleton" />

    <div v-else-if="state === 'empty'" class="ds-empty" :class="{ 'is-fill': fill }">
      <slot name="empty-icon"><el-icon :size="34"><Box /></el-icon></slot>
      <p>{{ emptyText }}</p>
      <slot name="empty-action" />
    </div>

    <slot v-else />
  </template>
</template>

<script setup lang="ts">
/**
 * 三态块：加载骨架 / 空态 / 错误态 的统一容器。
 *
 * 状态判定不在这里写 —— 走 `src/utils/view-state.ts` 的 resolveViewState()，
 * 那边是纯函数、有回归断言，这里只负责按状态选插槽。
 *
 * 插槽：
 *   #skeleton      加载中（无数据时）
 *   #empty-icon    空态图标，缺省一个中性盒形图标
 *   #empty-action  空态文案下方的操作（如「刷新」）
 *   #error-action  错误块文案下方的操作（如「改为浏览器打开」）
 *   #default       有数据时的正文
 *
 * 注意：骨架的**几何**（头像圆 / 封面 147:200 之类）各面板不同，留在调用方自己的
 * CSS 里；这里只统一「骨架不该有 hover 反馈」这类共性（.ds-skeleton-card）。
 */
import { computed } from 'vue';
import { Box, InfoFilled, WarningFilled } from '@element-plus/icons-vue';
import { resolveViewState, showStateNote } from '@/utils/view-state';

const props = withDefaults(
  defineProps<{
    loading?: boolean;
    error?: string;
    hasData?: boolean;
    /** 错误且无数据时是否独占视图；false = 降级为提示条 */
    blocking?: boolean;
    /** 空态文案 */
    emptyText?: string;
    /** 父容器是 flex 列且已占满高度时，空态自己撑开（榜单面板用） */
    fill?: boolean;
  }>(),
  { blocking: true, emptyText: '暂无数据' },
);

const state = computed(() => resolveViewState(props));
const note = computed(() => showStateNote(props));
</script>

<style scoped>
.sb-err-text { min-width: 0; }
</style>
