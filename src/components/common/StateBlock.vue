<template>
  <!-- 【获取中横幅】置顶：刷新已有数据时骨架不出现（state 还是 content），必须独立于三态提示 -->
  <div v-if="loading" class="ds-fetching">
    <el-icon class="is-loading"><Loading /></el-icon>
    <span>{{ loadingText || '正在获取数据…' }}</span>
  </div>

  <!-- 错误独占：一条数据都没有，给个明确交代 -->
  <div v-if="state === 'error'" class="ds-error">
    <el-icon><WarningFilled /></el-icon>
    <div class="sb-err-text">
      <p>{{ error }}</p>
      <slot name="error-action" />
    </div>
    <button v-if="dismissible" type="button" class="ds-dismiss" aria-label="关闭提示" @click="dismiss">
      <el-icon><Close /></el-icon>
    </button>
  </div>

  <template v-else>
    <!-- 有旧数据可看时，错误降级为提示条 -->
    <div v-if="note" class="ds-note">
      <el-icon><InfoFilled /></el-icon>
      <span>{{ error }}</span>
      <button v-if="dismissible" type="button" class="ds-dismiss" aria-label="关闭提示" @click="dismiss">
        <el-icon><Close /></el-icon>
      </button>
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
import { Box, Close, InfoFilled, Loading, WarningFilled } from '@element-plus/icons-vue';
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
    /** 获取中横幅文案（默认「正在获取数据…」） */
    loadingText?: string;
    /** 错误提示条/错误块是否显示关闭按钮（点击触发 dismiss 事件，由父组件清 error） */
    dismissible?: boolean;
  }>(),
  { blocking: true, emptyText: '暂无数据' },
);

/** dismiss 声明即 emit —— 满足 check:vuecontract「声明的 emit 必须真被调用」 */
const emit = defineEmits<{ dismiss: [] }>();
function dismiss(): void { emit('dismiss'); }

const state = computed(() => resolveViewState(props));
const note = computed(() => showStateNote(props));
</script>

<style scoped>
.sb-err-text { min-width: 0; }

/* 错误提示条/错误块的关闭按钮：尺寸跟随图标，hover 用语义色，不改变提示条布局 */
.ds-dismiss {
  flex-shrink: 0; margin-left: auto;
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; padding: 0;
  border: none; border-radius: var(--r-sm, 4px);
  background: transparent; color: inherit; cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard);
}
.ds-dismiss:hover {
  background: color-mix(in srgb, var(--el-color-warning) 22%, transparent);
}

/* 【获取中横幅】骨架屏不显眼时容易被忽略——显式提示条置顶，主色描边 + 旋转图标 */
.ds-fetching {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  margin-bottom: 10px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 40%, transparent);
  border-radius: var(--r-md, 8px);
  background: color-mix(in srgb, var(--el-color-primary) 8%, transparent);
  color: var(--el-color-primary);
  font-size: var(--fs-sm, 13px);
  font-weight: 600;
}
.ds-fetching .is-loading { animation: ds-fetch-spin 1s linear infinite; }
@keyframes ds-fetch-spin { to { transform: rotate(360deg); } }
</style>
