<!--
  发现栏目 DiscoverView
  侧栏「发现」下四个子栏目：演员排行榜 / 高评价 / 新发行 / JavDB
  前三项经 discovery-service（演员排行榜=star_mostfav.php；高评价/新发行=
  vl_bestrated.php / vl_newrelease.php，经 discovery:videoRanking）。
  【导航】栏目切换由顶栏 TabBar 承担：侧栏每个子栏目已开成独立 tab
  （payload.kind 不同），本组件只按 props.kind 渲染对应面板，不再自绘一层导航。
-->
<template>
  <div class="discover-view ds-view-root">
    <div class="discover-body">
      <!-- 面板切换：同时进出 + 离场绝对定位，避免 out-in 的空白间隙（DISC-1） -->
      <Transition name="disc-swap">
        <div :key="active" class="panel-wrap">
          <ActorRankingPanel
            v-if="active === 'actorRanking'"
            @search-actor="name => emit('searchActor', name)"
            @search-vid="vid => emit('searchVid', vid)"
            @goto-actor="(...a) => emit('gotoActor', ...a)" />

          <BestRatedPanel
            v-else-if="active === 'bestRated' || active === 'newRelease'"
            :kind="active === 'newRelease' ? 'newRelease' : 'bestRated'"
            @search-vid="vid => emit('searchVid', vid)"
            @goto-actor="(...a) => emit('gotoActor', ...a)" />

          <WishlistPanel
            v-else-if="active === 'wishlist'"
            @search-vid="vid => emit('searchVid', vid)"
            @goto-actor="(...a) => emit('gotoActor', ...a)" />

          <JavDbPanel v-else-if="active === 'javdb'" />

          <JavBusPanel v-else-if="active === 'javbus'" />

          <OnlineViewedPanel
            v-else-if="active === 'onlineViewed'"
            @search-vid="vid => emit('searchVid', vid)" />
        </div>
      </Transition>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import ActorRankingPanel from '@/components/discover/ActorRankingPanel.vue';
import BestRatedPanel from '@/components/discover/BestRatedPanel.vue';
import WishlistPanel from '@/components/discover/WishlistPanel.vue';
import JavDbPanel from '@/components/discover/JavDbPanel.vue';
import JavBusPanel from '@/components/discover/JavBusPanel.vue';
import OnlineViewedPanel from '@/components/discover/OnlineViewedPanel.vue';
import type { DiscoverKind } from '@/types';

const props = defineProps<{ kind?: DiscoverKind }>();
const emit = defineEmits<{
  searchActor: [name: string];
  searchVid: [vid: string];
  gotoActor: [actorId: number, name: string];
}>();

/** 栏目由顶栏 tab 决定，本组件只是 props.kind 的渲染函数 */
const active = computed<DiscoverKind>(() => props.kind || 'actorRanking');
</script>

<style scoped>
/* 根容器十件套由共享 .ds-view-root 提供，这里只管内容区 */

/* ===== 面板区（栏目切换由顶栏 TabBar 承担，本视图无内部导航） ===== */
.discover-body {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
}
.panel-wrap {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
}
.panel-wrap > * { flex: 1; min-width: 0; min-height: 0; }

/* 面板切换：离场瞬间让位、入场轻淡入，且两块都不做位移。
   旧版让新旧面板同时做 240ms 交叉淡入淡出 + 相反方向 translateY，
   两个半透明面板叠着错位移动 = 肉眼可见的重影/闪烁；面板内卡片又各自
   播放逐项错峰入场，三层动画叠加。现改为离场 90ms 快速淡出（仍是绝对
   定位避免并排跳版）、入场 160ms 淡入、无位移，切换干净不抢注意力。 */
.disc-swap-enter-active { transition: opacity var(--dur-fast) var(--ease-standard); }
.disc-swap-leave-active { transition: opacity var(--dur-instant) linear; position: absolute; top: 0; left: 0; right: 0; bottom: 0; }
.disc-swap-enter-from { opacity: 0; }
.disc-swap-leave-to   { opacity: 0; }
</style>
