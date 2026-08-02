<!--
  分类浏览（标签/类型/系列/工作室/导演）
  classify: Label | Genre | Series | Studio | Director
-->
<template>
  <div class="label-browser w-full h-full p-12 min-w-0 min-h-0 overflow-auto">
    <div class="toolbar flex-between mb-8">
      <div class="seg-left">
        <el-tag size="large" :type="tagColor" effect="dark" round>{{ classifyLabel }}</el-tag>
        <el-input v-model="kw" size="default" placeholder="搜索名称..." clearable style="width:240px;margin-left:10px">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
      </div>
      <div class="seg-right">
        <el-radio-group v-model="sort" size="small">
          <el-radio-button value="count">按数量</el-radio-button>
          <el-radio-button value="name">按名称</el-radio-button>
        </el-radio-group>
      </div>
    </div>

    <div class="chips" v-if="filtered.length">
      <div
        v-for="(c, i) in filtered" :key="i"
        class="chip-item"
        @click="$emit('select', classify, c.name)">
        <div class="chip-head">
          <span class="chip-name text-ellipsis" :title="c.name">{{ c.name }}</span>
          <span class="chip-count">{{ c.count }}</span>
        </div>
        <el-progress
          :percentage="Math.min(100, Math.round(c.count / maxCount * 100))"
          :stroke-width="4"
          :show-text="false" />
      </div>
    </div>
    <el-empty v-else description="暂无分类数据" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Search } from '@element-plus/icons-vue';

const props = withDefaults(defineProps<{
  classify: 'Label' | 'Genre' | 'Series' | 'Studio' | 'Director';
  dbId: number;
}>(), { classify: 'Label' });
defineEmits<{ select: [classify: string, value: string] }>();

const kw = ref('');
const sort = ref<'count' | 'name'>('count');
const list = ref<{ name: string; count: number }[]>([]);

const CLS_NAMES: Record<string, string> = {
  Label: '我的标签', Genre: '类型', Series: '系列', Studio: '工作室', Director: '导演',
};
const CLS_COLOR: Record<string, 'primary' | 'success' | 'warning' | 'info' | 'danger'> = {
  Label: 'primary', Genre: 'success', Series: 'warning', Studio: 'info', Director: 'danger',
};

const classifyLabel = computed(() => CLS_NAMES[props.classify] || '分类');
const tagColor = computed(() => CLS_COLOR[props.classify] || 'info');

onMounted(async () => {
  try {
    // TODO: IPC: video.classify(dbId, classify) -> {name,count}[]
    // @ts-ignore
    if (window.api?.video?.classify) list.value = await window.api.video.classify(props.dbId, props.classify);
  } catch (_) { /* ignore */ }
  if (!list.value.length) list.value = demo();
});

function demo(): { name: string; count: number }[] {
  const prefix = { Label: '标签', Genre: '类型', Series: '系列', Studio: 'S', Director: '监督' } as const;
  const NAMES = ['精选','高清','中字','剧情','单体','多人','制服','OL','女教师','护士',
    '美少女','清纯','辣妹','人妻','姐姐','妹妹','出道作','VR','4K','无码','喜剧','悬疑','爱情','动作'];
  return NAMES.map((n, i) => ({
    name: props.classify === 'Studio' ? `${prefix[props.classify]}${100 + i}` :
          props.classify === 'Series' ? `${n}系列`      :
          props.classify === 'Director' ? `${n}${prefix[props.classify]}` :
          props.classify === 'Genre' ? n : `${n}${prefix[props.classify]}`,
    count: 1 + ((i * 13) % 180),
  }));
}

const maxCount = computed(() => Math.max(1, ...list.value.map(c => c.count)));
const filtered = computed(() => {
  let arr = list.value;
  if (kw.value.trim()) {
    const k = kw.value.trim().toLowerCase();
    arr = arr.filter(c => c.name.toLowerCase().includes(k));
  }
  arr = [...arr];
  if (sort.value === 'count') arr.sort((a, b) => b.count - a.count);
  else arr.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return arr;
});
</script>

<style scoped>
.w-full { width: 100%; } .h-full { height: 100%; }
.p-12 { padding: 12px; }
.min-w-0 { min-width: 0; } .min-h-0 { min-height: 0; }
.overflow-auto { overflow: auto; }
.mb-8 { margin-bottom: 8px; }
.flex-between { display: flex; justify-content: space-between; align-items: center; }
.chips {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px 12px;
  padding: 4px;
}
.chip-item {
  background: var(--card-bg, #fff);
  border: 1px solid var(--divider-color, #eee);
  border-radius: 10px;
  padding: 10px 12px;
  cursor: pointer;
  transition: transform .12s, box-shadow .12s, border-color .12s;
}
.chip-item:hover {
  transform: translateY(-1px);
  border-color: var(--el-color-primary-light-5);
  box-shadow: 0 4px 10px rgba(64,158,255,0.1);
}
.chip-head {
  display: flex; align-items: center; justify-content: space-between;
  margin-bottom: 8px; gap: 8px;
}
.chip-name {
  font-size: 13.5px; font-weight: 600; color: var(--window-fg);
}
.chip-count {
  font-size: 12px; font-weight: 700;
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-8);
  padding: 1px 8px; border-radius: 999px;
}
.text-ellipsis { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; min-width:0; }
</style>