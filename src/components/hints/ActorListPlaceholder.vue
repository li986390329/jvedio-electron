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
        <el-radio-group v-model="viewMode" size="small">
          <el-radio-button value="grid"><el-icon><Grid /></el-icon></el-radio-button>
          <el-radio-button value="list"><el-icon><List /></el-icon></el-radio-button>
        </el-radio-group>
      </div>
    </div>

    <el-empty v-if="!actors.length" description="暂无演员数据，请先扫描/导入影片" :image-size="120" />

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
import { computed, onMounted, ref } from 'vue';
import { Search, Grid, List, User } from '@element-plus/icons-vue';
import type { ActorInfo } from '@/types/actor';

const props = defineProps<{ dbId: number }>();
defineEmits<{ choose: [actorId: number] }>();

const keyword = ref('');
const viewMode = ref<'grid' | 'list'>('grid');

/* ---------- 演示数据：无IPC时展示20个样例 ---------- */
const raw = ref<ActorInfo[]>([]);
const SAMPLE = ['三上悠亚','深田咏美','桥本有菜','相泽南','桃乃木香奈','伊藤舞雪','坂道美琉','七泽米亚',
  '明里紬','松本一香','日向真凛','新有菜','七森莉莉','未步奈奈','石川澪','宫岛芽衣',
  '神木丽','儿玉七海','东云圣罗','希岛爱理'];
function demo(): ActorInfo[] {
  return SAMPLE.map((n, i) => ({
    ActorID: 1000 + i,
    ActorName: n,
    Country: 'JP', Nation: '日本', BirthPlace: '', Birthday: '',
    Age: 20 + (i % 15), BloodType: ['A','B','O','AB'][i % 4],
    Height: 150 + (i * 3) % 30, Weight: 40 + (i % 15), Gender: 1, Hobby: '',
    Cup: ['A','B','C','D','E','F','G'][i % 7], Chest: 80 + (i * 2) % 20, Waist: 55 + (i % 10), Hipline: 80 + (i % 15),
    WebType: '', WebUrl: '', Grade: 5 - (i % 5), ExtraInfo: '',
    CreateDate: '', UpdateDate: '', ImageUrl: '',
    _count: 20 + ((i * 7) % 160),
  } as ActorInfo & { _count: number }));
}

onMounted(async () => {
  try {
    // TODO: IPC: actor.list(dbId)
    // @ts-ignore fallback
    if (window.api?.actor?.list) raw.value = await window.api.actor.list(props.dbId);
  } catch (_) { /* ignore */ }
  if (!raw.value.length) raw.value = demo();
});

const actors = computed(() => {
  if (!keyword.value.trim()) return raw.value;
  const k = keyword.value.trim().toLowerCase();
  return raw.value.filter(a => a.ActorName.toLowerCase().includes(k));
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
.toolbar-row { display:flex; align-items:center; justify-content: space-between; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 14px 10px;
  padding: 4px;
}
.actor-card {
  background: var(--card-bg, #fff);
  border: 1px solid var(--divider-color, #eee);
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
  transition: transform .15s, box-shadow .15s;
}
.actor-card:hover { transform: translateY(-2px); box-shadow: 0 4px 12px rgba(0,0,0,0.08); }
.avatar {
  aspect-ratio: 3 / 4;
  background: var(--el-color-info-light-8);
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;
}
.avatar img { width: 100%; height: 100%; object-fit: cover; }
.name-row { padding: 8px 10px 4px; display:flex; align-items:center; justify-content:space-between; gap:6px; }
.name { font-size: 13px; font-weight: 600; color: var(--window-fg); }
.meta { padding: 0 10px 10px; font-size: 11.5px; color: var(--window-muted-fg); }
.text-ellipsis { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; min-width:0; }
.flex-between { display:flex; justify-content: space-between; align-items:center; }
</style>