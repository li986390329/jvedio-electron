<!--
  侧边栏菜单项 SideNavItem
  图标 + 文本 + 计数角标 + 选中态
-->
<template>
  <div
    class="side-nav-item"
    :class="{ active, hover: isHover }"
    :style="{ '--accent': accent }"
    @mouseenter="isHover = true"
    @mouseleave="isHover = false"
    @click="$emit('click')">
    <div class="icon">
      <el-icon :size="17"><component :is="iconComp" /></el-icon>
    </div>
    <div class="label text-ellipsis">{{ item.label }}</div>
    <!-- 删除：常态藏起来，悬停才浮出。
         破坏性操作不能和条目主体同等显眼，否则一屏清单项全是叉号。 -->
    <button
      v-if="removable"
      class="item-del"
      title="删除这一项"
      @click.stop="$emit('remove')">
      <el-icon :size="12"><Close /></el-icon>
    </button>
    <div v-if="(count ?? 0) > 0" class="badge ds-num">{{ (count ?? 0) > 9999 ? ((count ?? 0)/10000).toFixed(1) + '万' : (count ?? 0) }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { Close } from '@element-plus/icons-vue';
import * as ICONS from '@element-plus/icons-vue';
import type { SideNavItem as SNItem } from '@/types';

const props = withDefaults(defineProps<{
  item: SNItem;
  count?: number;
  active?: boolean;
  /** 该条目的强调色（由侧栏按语义分配），用于图标底衬与选中锚点 */
  accent?: string;
  /** 可删除（用户自建清单用）：悬停时右侧浮出删除按钮 */
  removable?: boolean;
}>(), { removable: false });
defineEmits<{ click: []; remove: [] }>();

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
/* 【亮色下 hover / 选中不够醒目 —— 用户实测反馈】
   上面两条在暗色里工作良好（#3E3E42 压 #2D2D30 = 1.28），但亮色里
   hover 托盘 #E3E8EF 压侧栏 #F0F2F5 只有 1.09、选中底 #E5EFFC 压白
   只有 1.10 —— 都是「几乎看不见的一层」。这里在亮色下改用**该项自己的
   语义色**着色：每项的图标本来就是按语义色铺底的，行背景跟着同色走，
   「哪个被悬停/哪个被选中」直接读颜色就行，不再依赖分辨不出的明度差。
   暗色保持上面两条原样，零变化。 */
html:not(.dark) .side-nav-item.hover {
  background: color-mix(in srgb, var(--accent, var(--el-color-primary)) 9%, transparent);
}
html:not(.dark) .side-nav-item.active {
  background: color-mix(in srgb, var(--accent, var(--el-color-primary)) 15%, var(--window-bg));
  color: color-mix(in srgb, var(--accent, var(--el-color-primary)) 55%, var(--window-fg));
}
/* 选中项的计数角标：通用规则固定用主色，在绿/紫等语义色项上会撞色，
   亮色下跟随语义色；暗色保持主色不变。 */
html:not(.dark) .side-nav-item.active .badge {
  background: var(--accent, var(--el-color-primary));
  color: #fff;
}
/* 左侧强调条：选中项与侧栏边界之间建立锚点，比单纯背景色更好定位。
   颜色跟随该条目的语义色而不是固定蓝 —— 选中的是"哪一项"这件事本身带着颜色信息 */
.side-nav-item.active::before {
  content: '';
  position: absolute;
  left: -6px; top: 8px; bottom: 8px;
  width: 3px; border-radius: var(--r-full);
  background: var(--accent, var(--el-color-primary));
}
/* 图标：常态就用语义色的一层淡底衬，让整个侧栏在不用读文字的情况下可被"色"定位。
   color-mix 保证深浅主题下都自动从语义色派生，不必再手写两套 rgba。 */
.icon {
  width: 26px; height: 26px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border-radius: var(--r-sm);
  color: var(--accent, var(--window-muted-fg));
  background: color-mix(in srgb, var(--accent, var(--el-color-info)) 12%, transparent);
  transition:
    background var(--dur-fast) var(--ease-standard),
    transform var(--dur-base) var(--ease-spring);
}
.side-nav-item.hover .icon {
  transform: scale(1.06);
  background: color-mix(in srgb, var(--accent, var(--el-color-info)) 20%, transparent);
}
.side-nav-item.active .icon {
  background: color-mix(in srgb, var(--accent, var(--el-color-info)) 26%, transparent);
}
.label { flex: 1; min-width: 0; font-size: var(--fs-base); letter-spacing: var(--ls-snug); }
.item-del {
  flex-shrink: 0;
  width: 18px; height: 18px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: var(--r-full);
  background: transparent;
  color: var(--window-muted-fg);
  cursor: pointer;
  opacity: 0;
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.side-nav-item:hover .item-del,
.item-del:focus-visible { opacity: 1; }
.item-del:hover { background: var(--el-color-danger-light-8); color: var(--fg-danger); }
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