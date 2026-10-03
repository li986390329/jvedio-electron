<!-- 演员列表（占位）：后续对接 actor_info + 计数聚合 -->
<template>
  <div class="actor-browser w-full h-full p-12 min-w-0 min-h-0 overflow-auto">
    <div class="toolbar-row flex-between mb-8">
      <div class="left">
        <el-input
          v-model="keyword"
          placeholder="搜索演员名..."
          clearable
          size="default"
          style="width:260px">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
      </div>
      <div class="right">
        <span v-if="total" class="count-tip">共 {{ total }} 位演员</span>
        <el-radio-group v-model="viewMode" size="small">
          <el-radio-button value="grid"><el-icon><Grid /></el-icon></el-radio-button>
          <el-radio-button value="list"><el-icon><List /></el-icon></el-radio-button>
        </el-radio-group>
      </div>
    </div>

    <div v-if="loading" class="state-tip">
      <el-icon :size="30" class="is-loading"><Loading /></el-icon>
      <p>正在加载演员…</p>
    </div>

    <el-empty
      v-else-if="!actors.length"
      :description="keyword.trim()
        ? `没有匹配「${keyword.trim()}」的演员`
        : '本库还没有演员数据，扫描或刮削影片后自动生成（演员由刮削链路写入 actor_info）'"
      :image-size="120" />

    <div v-else-if="viewMode==='grid'" class="grid">
      <div v-for="a in actors" :key="a.ActorID" class="actor-card" @click="$emit('choose', a.ActorID)">
        <div class="avatar">
          <img v-if="a.ImageUrl" :src="a.ImageUrl" loading="lazy" />
          <el-icon v-else :size="42" color="var(--window-muted-fg)"><User /></el-icon>
        </div>
        <div class="name-row">
          <span class="name text-ellipsis" :title="a.ActorName">{{ a.ActorName }}</span>
          <el-tag size="small" type="info" effect="plain" round>{{ (a as any)._count || 0 }}</el-tag>
        </div>
        <div class="meta">
          <span v-if="a.Age">{{ a.Age }}岁</span>
          <span v-if="a.Height"> · {{ a.Height }}cm</span>
          <span v-if="a.Cup && a.Cup !== 'Z'"> · {{ a.Cup }}杯</span>
        </div>
      </div>
    </div>

    <el-table v-else :data="actors as any[]" stripe height="100%" @row-click="(r: any) => $emit('choose', r.ActorID)" style="cursor:pointer">
      <el-table-column prop="ActorName" label="演员" min-width="160">
        <template #default="{row}">
          <div style="display:flex;align-items:center;gap:8px;">
            <el-avatar :size="30" :src="row.ImageUrl" :icon="User" />
            <span>{{ row.ActorName }}</span>
          </div>
        </template>
      </el-table-column>
      <el-table-column prop="Age" label="年龄" width="80" />
      <el-table-column prop="Height" label="身高" width="90">
        <template #default="{row}">{{ row.Height ? row.Height + ' cm' : '—' }}</template>
      </el-table-column>
      <el-table-column prop="Cup" label="罩杯" width="80">
        <template #default="{row}">{{ row.Cup && row.Cup !== 'Z' ? row.Cup : '—' }}</template>
      </el-table-column>
      <el-table-column prop="_count" label="作品数" width="100" sortable>
        <template #default="{row}">{{ (row as any)._count || 0 }}</template>
      </el-table-column>
      <el-table-column prop="Grade" label="评分" width="100" sortable>
        <template #default="{row}">
          <el-rate v-model="row.Grade" disabled size="small" :max="5" />
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Search, Grid, List, User, Loading } from '@element-plus/icons-vue';
import type { ActorInfo } from '@/types/actor';
import { useApi } from '@/composables/use-api';

const props = defineProps<{ dbId: number }>();
defineEmits<{ choose: [actorId: number] }>();

const keyword = ref('');
const viewMode = ref<'grid' | 'list'>('grid');

/**
 * 【修复】原先调 window.api.actor.list，但 preload 从未暴露 api.actor，
 *        于是永远走进下面 20 条写死的 SAMPLE 假数据 —— 库里真实演员一个都不显示。
 *        现在走新加的 actor:list IPC，从 actor_info 真实读取并附带作品数。
 */
const raw = ref<Array<ActorInfo & { _count: number }>>([]);
const loading = ref(false);
const total = ref(0);

async function loadActors(): Promise<void> {
  const { api, hasApi } = useApi();
  if (!hasApi || !api?.actor?.list) return;   // 非 Electron 环境保持空列表，不再造假数据
  loading.value = true;
  try {
    const r = await api.actor.list({ dbId: props.dbId, pageSize: 500 });
    if (r?.ok && r.data) {
      raw.value = (r.data.list || []) as Array<ActorInfo & { _count: number }>;
      total.value = Number(r.data.total || raw.value.length);
    } else {
      raw.value = [];
      total.value = 0;
    }
  } catch (e: any) {
    console.warn('[ActorList] 演员列表加载失败：', e?.message || e);
    raw.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void loadActors(); });
watch(() => props.dbId, () => { void loadActors(); });

const actors = computed(() => {
  if (!keyword.value.trim()) return raw.value;
  const k = keyword.value.trim().toLowerCase();
  return raw.value.filter(a => (a.ActorName || '').toLowerCase().includes(k));
});
</script>

<style scoped>
.p-12 { padding: 12px; }
.w-full { width: 100%; }
.h-full { height: 100%; }
.mb-8 { margin-bottom: 8px; }
.min-w-0 { min-width: 0; }
.min-h-0 { min-height: 0; }
.overflow-auto { overflow: auto; }
.toolbar-row { display:flex; align-items:center; justify-content: space-between; gap: var(--sp-3); }
.count-tip { font-size: var(--fs-sm); color: var(--window-muted-fg); margin-right: var(--sp-1); }
.state-tip {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--sp-3); padding: var(--sp-12) 0;
  color: var(--window-muted-fg); font-size: var(--fs-base);
}
.state-tip p { margin: 0; }
.is-loading { animation: ds-spin 1s linear infinite; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: var(--sp-4) var(--sp-3);
  padding: var(--sp-1);
}
.actor-card {
  background: var(--card-bg, #fff);
  border: 1px solid var(--divider-color, #eee);
  border-radius: var(--r-lg);
  overflow: hidden;
  cursor: pointer;
  transition: transform var(--dur-fast) var(--ease-spring),
              box-shadow var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.actor-card:hover {
  transform: translateY(-3px);
  border-color: var(--el-color-primary-light-5);
  box-shadow: var(--elev-2);
}
.avatar {
  aspect-ratio: 3 / 4;
  background: var(--chip-info-bg);
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;
}
.avatar img {
  width: 100%; height: 100%; object-fit: cover;
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.actor-card:hover .avatar img { transform: scale(1.05); }
.name-row { padding: var(--sp-2) var(--sp-3) var(--sp-1); display:flex; align-items:center; justify-content:space-between; gap: var(--sp-2); }
.name { font-size: var(--fs-base); font-weight: var(--fw-semibold); letter-spacing: var(--ls-snug); color: var(--window-fg); }
.meta { padding: 0 var(--sp-3) var(--sp-3); font-size: var(--fs-xs); color: var(--window-muted-fg); }
.text-ellipsis { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; min-width:0; }
.flex-between { display:flex; justify-content: space-between; align-items:center; }
</style>