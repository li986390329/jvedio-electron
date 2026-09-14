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
        <span v-if="!k.ready" class="soon">待完善</span>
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

      <div v-else class="coming">
        <el-icon :size="34"><Compass /></el-icon>
        <p class="t">{{ currentLabel }}：即将上线</p>
        <p class="s">将抓取 JavLibrary 对应榜单页（{{ currentPath }}），解析后在此展示</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Compass } from '@element-plus/icons-vue';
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

const KINDS: { key: DiscoverKind; label: string; ready: boolean; path: string }[] = [
  { key: 'actorRanking', label: '演员排行榜', ready: true,  path: '/cn/star_mostfav.php' },
  { key: 'bestRated',    label: '高评价',     ready: true,  path: '/cn/vl_bestrated.php' },
  { key: 'newRelease',   label: '新发行',     ready: true,  path: '/cn/vl_newrelease.php' },
  { key: 'javdb',        label: 'JavDB',      ready: true,  path: '站点首页（系统配置域名）' },
];

const active = ref<DiscoverKind>(props.kind || 'actorRanking');
watch(() => props.kind, v => { if (v && v !== active.value) active.value = v; });

const currentLabel = computed(() => KINDS.find(k => k.key === active.value)?.label || '');
const currentPath = computed(() => KINDS.find(k => k.key === active.value)?.path || '');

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
.soon {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--chip-info-bg);
  color: var(--chip-info-fg);
  border: 1px solid var(--chip-info-border);
}

.discover-body {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
}

.coming {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--window-muted-fg);
}
.coming .t { margin: 0; font-size: 14px; font-weight: 600; color: var(--window-sub-fg); }
.coming .s { margin: 0; font-size: 12px; }
</style>
