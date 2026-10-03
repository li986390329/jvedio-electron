<!--
  详情页通用信息分区 DetailsSection.vue
  ------------------------------------------------------------------
  此前详情页每个信息块都自己拼一遍「小标题 + 内容」，标题字距、留白、
  折叠行为各不相同，导致整列信息读起来层级混乱。这里统一为一个分区组件：

   · 标题行：全大写小字 + 字距（设计系统 --ls-caps）
   · 右侧 extra 插槽：放计数、管理按钮等次要操作（点击不触发折叠）
   · 可选折叠：内容区用 grid-template-rows 1fr → 0fr 做高度过渡，
     比 max-height 硬编码更可靠（不依赖内容高度），且不脱离文档流

  用法：
    <DetailsSection title="演员" :count="3">
      <template #extra><el-button …>管理</el-button></template>
      …
    </DetailsSection>
-->
<template>
  <section class="ds-sec" :class="{ 'is-flat': flat }">
    <header
      class="ds-sec-head"
      :class="{ 'is-clickable': collapsible }"
      :title="collapsible ? (open ? '点击收起' : '点击展开') : ''"
      @click="onHeadClick">
      <span class="ds-sec-title">
        <slot name="title">{{ title }}</slot>
        <span v-if="count != null" class="ds-sec-count">{{ count }}</span>
      </span>

      <span class="ds-sec-extra" @click.stop>
        <slot name="extra" />
      </span>

      <button
        v-if="collapsible"
        class="ds-sec-toggle"
        :class="{ 'is-closed': !open }"
        type="button"
        :aria-expanded="open"
        :aria-label="open ? '收起' : '展开'"
        @click.stop="toggle">
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path
            d="M2.5 4.4 L6 8 L9.5 4.4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round" />
        </svg>
      </button>
    </header>

    <div class="ds-sec-wrap" :class="{ 'is-collapsed': collapsible && !open }">
      <div class="ds-sec-body">
        <slot />
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  title?: string;
  /** 标题后的小计数（如演员数、截图数）；不需要就别传 */
  count?: number | string | null;
  /** 是否可折叠 */
  collapsible?: boolean;
  /** 初始展开状态（collapsible 时有效） */
  defaultOpen?: boolean;
  /** flat：去掉内容区的左右内缩进（用于需要贴边的内容，如路径输入框） */
  flat?: boolean;
}>(), {
  title: '',
  count: null,
  collapsible: false,
  defaultOpen: true,
  flat: false,
});

const open = ref(props.defaultOpen);
function toggle(): void { open.value = !open.value; }
function onHeadClick(): void { if (props.collapsible) toggle(); }
// 换影片时回到默认状态，避免上一部的折叠习惯莫名其妙地带到下一部
watch(() => props.defaultOpen, (v) => { open.value = v; });
</script>

<style scoped>
.ds-sec {
  border-bottom: 1px solid var(--divider-color);
}
.ds-sec:last-child { border-bottom: none; }

.ds-sec-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-height: 34px;
  padding: var(--sp-3) var(--sp-5) var(--sp-2);
}
.ds-sec-head.is-clickable {
  cursor: pointer;
  user-select: none;
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.ds-sec-head.is-clickable:hover .ds-sec-title { color: var(--window-sub-fg); }

.ds-sec-title {
  display: inline-flex;
  align-items: baseline;
  gap: var(--sp-2);
  min-width: 0;
  font-size: var(--fs-2xs);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-caps);
  text-transform: uppercase;
  color: var(--window-muted-fg);
  transition: color var(--dur-fast) var(--ease-standard);
}
.ds-sec-count {
  font-size: var(--fs-2xs);
  font-weight: var(--fw-bold);
  letter-spacing: 0;
  color: var(--window-muted-fg);
  background: var(--el-fill-color-light, rgba(127, 127, 127, .12));
  border-radius: var(--r-full);
  padding: 0 6px;
  line-height: 16px;
}

.ds-sec-extra {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  flex-shrink: 0;
}

.ds-sec-toggle {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--window-muted-fg);
  cursor: pointer;
  transition:
    transform var(--dur-base) var(--ease-smooth),
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.ds-sec-toggle:hover {
  background: var(--el-fill-color-light, rgba(127, 127, 127, .12));
  color: var(--window-fg);
}

/* 折叠：1fr → 0fr，浏览器按内容实际高度做插值，无需硬编码 max-height */
.ds-sec-wrap {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows var(--dur-base) var(--ease-standard);
}
.ds-sec-wrap.is-collapsed { grid-template-rows: 0fr; }
.ds-sec-wrap.is-collapsed .ds-sec-body { opacity: 0; }
.ds-sec-body {
  min-height: 0;
  overflow: hidden;
  opacity: 1;
  padding: 0 var(--sp-5) var(--sp-4);
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.is-flat .ds-sec-body { padding-left: 0; padding-right: 0; }

/* 折叠态把箭头转上去（箭头在 wrap 之前，只能靠状态类驱动） */
.ds-sec-toggle.is-closed { transform: rotate(-90deg); }
</style>
