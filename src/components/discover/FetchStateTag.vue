<!--
  发现栏目统一的数据状态标记：获取中… / 旧缓存 / 缓存 / 实时
  此前「高评价」「演员排行榜」「演员作品页」「影片详情」四处各写了一遍同样的四个
  el-tag 分支，改文案要改四遍且容易漏。统一后由 payload 的元信息推导。
-->
<template>
  <!--
    【坑】el-tag 的 type 只接受 primary/success/info/warning/danger，传 '' 会触发
    Vue 的 prop 校验告警（"Invalid prop: validation failed for prop type"）。
    缓存态本来想用「无 type 的默认态」，改成传 undefined：Vue 对 null/undefined
    会跳过校验并取组件默认值，于是既不告警又保留默认外观。
  -->
  <el-tag v-if="state" size="small" :type="state.type || undefined" effect="plain">
    {{ state.label }}
  </el-tag>
</template>

<script setup lang="ts">
import { computed } from 'vue';

/** 只需缓存元信息：stale（降级）/ fromCache（命中）/ 是否有数据 */
interface StateLike {
  stale?: boolean;
  fromCache?: boolean;
}

const props = defineProps<{
  loading?: boolean;
  payload?: StateLike | null;
}>();

type TagType = 'info' | 'warning' | 'success';

/** undefined = 用 el-tag 默认外观（不指定 type） */
const state = computed<{ label: string; type?: TagType } | null>(() => {
  if (props.loading) return { label: '获取中…', type: 'info' };
  const p = props.payload;
  if (!p) return null;
  if (p.stale) return { label: '旧缓存', type: 'warning' };
  if (p.fromCache) return { label: '缓存' };
  return { label: '实时', type: 'success' };
});
</script>
