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
    <div v-else-if="loading" class="state-tip">
      <el-icon :size="28" class="is-loading"><Loading /></el-icon>
      <p>正在加载{{ classifyLabel }}…</p>
    </div>
    <el-empty v-else :description="emptyTip" :image-size="110" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Search, Loading } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

const props = withDefaults(defineProps<{
  classify: 'Label' | 'Genre' | 'Series' | 'Studio' | 'Director';
  dbId: number;
}>(), { classify: 'Label' });
defineEmits<{ select: [classify: string, value: string] }>();

const kw = ref('');
const sort = ref<'count' | 'name'>('count');
const list = ref<{ name: string; count: number }[]>([]);
const loading = ref(false);

const CLS_NAMES: Record<string, string> = {
  Label: '我的标签', Genre: '类型', Series: '系列', Studio: '工作室', Director: '导演',
};
const CLS_COLOR: Record<string, 'primary' | 'success' | 'warning' | 'info' | 'danger'> = {
  Label: 'primary', Genre: 'success', Series: 'warning', Studio: 'info', Director: 'danger',
};

const classifyLabel = computed(() => CLS_NAMES[props.classify] || '分类');
const tagColor = computed(() => CLS_COLOR[props.classify] || 'info');
const emptyTip = computed(() => {
  if (loading.value) return '加载中…';
  return props.classify === 'Label'
    ? '暂无标签数据，可在影片右键「标签管理」中添加'
    : `暂无${classifyLabel.value}数据，刮削影片后自动生成`;
});

const { api, hasApi } = useApi();

async function load(): Promise<void> {
  // Vue 在不同 GeoLabel tab 间复用同一组件实例，onMounted 只会触发一次，
  // 因此必须依赖父级传入的 classify/dbId 变化来重新加载
  loading.value = true;
  list.value = [];
  try {
    if (hasApi && api?.video?.classify) {
      const resp: any = await api.video.classify({ dbId: props.dbId, classify: props.classify });
      const arr = resp?.data ?? (Array.isArray(resp) ? resp : null);
      if (Array.isArray(arr)) list.value = arr as { name: string; count: number }[];
    }
  } catch (_) { /* ignore */ }
  finally { loading.value = false; }
}

onMounted(() => void load());
watch(() => [props.classify, props.dbId], () => void load());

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
  gap: var(--sp-3);
  padding: var(--sp-1);
}
.chip-item {
  background: var(--card-bg, #fff);
  border: 1px solid var(--divider-color, #eee);
  border-radius: var(--r-lg);
  padding: var(--sp-3);
  cursor: pointer;
  transition: transform var(--dur-fast) var(--ease-spring),
              box-shadow var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.chip-item:hover {
  transform: translateY(-2px);
  border-color: var(--el-color-primary-light-5);
  box-shadow: var(--elev-2);
}
.chip-head {
  display: flex; align-items: center; justify-content: space-between;
  margin-bottom: var(--sp-2); gap: var(--sp-2);
}
.chip-name {
  font-size: var(--fs-md); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--window-fg);
}
.chip-count {
  font-size: var(--fs-sm); font-weight: var(--fw-bold);
  color: var(--chip-primary-fg);
  background: var(--chip-primary-bg);
  padding: 1px var(--sp-2); border-radius: var(--r-full);
}
.text-ellipsis { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; min-width:0; }
.state-tip {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  padding: var(--sp-16) 0;
  color: var(--window-muted-fg, #909399);
  font-size: var(--fs-base);
}
</style>