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
  <el-tag
    v-if="state"
    size="small"
    :type="state.type || undefined"
    effect="plain"
    :title="state.title">
    {{ state.label }}
  </el-tag>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { formatFetchAt } from '@/utils/format';

/** 只需缓存元信息：stale（降级）/ fromCache（命中）/ revalidating（后台刷新中）/ 获取时间 */
interface StateLike {
  stale?: boolean;
  fromCache?: boolean;
  /** SWR：缓存已展示，真实抓取在后台进行 */
  revalidating?: boolean;
  /** 内容获取时间（可读文本） */
  fetchedAtText?: string;
}

const props = defineProps<{
  loading?: boolean;
  payload?: StateLike | null;
}>();

type TagType = 'info' | 'warning' | 'success';

/** undefined = 用 el-tag 默认外观（不指定 type） */
const state = computed<{ label: string; type?: TagType; title?: string } | null>(() => {
  if (props.loading) return { label: '获取中…', type: 'info' };
  const p = props.payload;
  if (!p) return null;
  // 详情缓存现在能放 7 天（已收藏的 15 天），只写「缓存」两个字会让人不知道有多旧 ——
  // 把获取时间挂到 title 上，鼠标一停就知道这份数据是几号的。
  const when = p.fetchedAtText ? `（获取于 ${formatFetchAt(p.fetchedAtText)}）` : '';
  if (p.stale) return { label: '旧缓存', type: 'warning', title: `重新获取失败，展示的是旧数据${when}` };
  // SWR：内容已在展示，后台正在拉新数据 —— 明确区分于「还没数据的获取中」。
  if (p.revalidating) return { label: '后台更新中', type: 'info', title: `正在展示缓存，同时后台获取最新内容${when}` };
  if (p.fromCache) return { label: '缓存', title: `本次未重新抓取，用的是缓存${when}` };
  return { label: '实时', type: 'success', title: `本次实时抓取${when}` };
});
</script>
