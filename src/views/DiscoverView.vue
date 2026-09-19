<!--
  发现栏目 DiscoverView
  侧栏「发现」下三个子栏目：演员排行榜 / 高评价 / 新发行
  三项均已接入，共用 discovery-service（演员排行榜=star_mostfav.php；
  高评价/新发行=vl_bestrated.php / vl_newrelease.php，经 discovery:videoRanking）
-->
<template>
  <div class="discover-view">
    <!-- 子栏目切换 -->
    <div class="kind-nav">
      <button
        v-for="k in KINDS"
        :key="k.key"
        class="kind-btn"
        :class="{ active: active === k.key }"
        @click="select(k.key)">
        {{ k.label }}
      </button>
    </div>

    <div class="discover-body">
      <ActorRankingPanel
        v-if="active === 'actorRanking'"
        @search-actor="name => emit('searchActor', name)" />

      <BestRatedPanel
        v-else-if="active === 'bestRated' || active === 'newRelease'"
        :kind="active === 'newRelease' ? 'newRelease' : 'bestRated'"
        @search-vid="vid => emit('searchVid', vid)" />

      <JavDbPanel v-else-if="active === 'javdb'" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import ActorRankingPanel from '@/components/discover/ActorRankingPanel.vue';
import BestRatedPanel from '@/components/discover/BestRatedPanel.vue';
import JavDbPanel from '@/components/discover/JavDbPanel.vue';
import type { DiscoverKind } from '@/types';

const props = defineProps<{ kind?: DiscoverKind }>();
const emit = defineEmits<{
  searchActor: [name: string];
  searchVid: [vid: string];
  change: [kind: DiscoverKind];
}>();

const KINDS: { key: DiscoverKind; label: string }[] = [
  { key: 'actorRanking', label: '演员排行榜' },
  { key: 'bestRated',    label: '高评价' },
  { key: 'newRelease',   label: '新发行' },
  { key: 'javdb',        label: 'JavDB' },
];

const active = ref<DiscoverKind>(props.kind || 'actorRanking');
watch(() => props.kind, v => { if (v && v !== active.value) active.value = v; });

function select(k: DiscoverKind): void {
  if (active.value === k) return;
  active.value = k;
  emit('change', k);
}
</script>

<style scoped>
.discover-view {
  width: 100%;
  height: 100%;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--window-bg);
  color: var(--window-fg);
}

.kind-nav {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
}
.kind-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  font-size: 13px;
  border-radius: 999px;
  border: 1px solid var(--divider-color);
  background: transparent;
  color: var(--window-sub-fg);
  cursor: pointer;
  transition: all .14s;
}
.kind-btn:hover {
  color: var(--window-fg);
  border-color: var(--el-color-primary-light-5);
}
.kind-btn.active {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg);
  border-color: var(--sidebar-active-fg);
  font-weight: 600;
}

.discover-body {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
}
</style>
