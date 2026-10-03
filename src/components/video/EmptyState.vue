<!--
  空状态 EmptyState.vue：搜索空 / 数据库空 / 分类空
-->
<template>
  <div class="empty-state">
    <div class="empty-card">
      <div class="empty-icon">
        <el-icon v-if="mode==='search'" :size="56"><Search /></el-icon>
        <el-icon v-else-if="mode==='classify'" :size="56"><CollectionTag /></el-icon>
        <el-icon v-else :size="56"><FolderOpened /></el-icon>
      </div>
      <h3 class="empty-title">{{ title }}</h3>
      <p class="empty-desc">{{ desc }}</p>
      <div v-if="mode==='empty'" class="empty-actions">
        <el-button type="primary" @click="$emit('scan-new')">
          <el-icon style="margin-right:4px"><Upload /></el-icon>扫描新增
        </el-button>
        <el-button @click="$emit('goto-startup')">
          <el-icon style="margin-right:4px"><Plus /></el-icon>新建数据库
        </el-button>
      </div>
      <div v-if="mode==='search'" class="empty-actions">
        <el-button text @click="$emit('clear-search')">清除搜索条件</el-button>
        <el-button type="primary" plain @click="$emit('advanced-search')">高级搜索</el-button>
      </div>
      <div v-if="mode==='classify'" class="empty-actions">
        <el-tag type="info" size="large">{{ classifyKey }}：暂无条目</el-tag>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Search, CollectionTag, FolderOpened, Upload, Plus } from '@element-plus/icons-vue';

const props = withDefaults(defineProps<{
  mode?: 'empty' | 'search' | 'classify';
  keyword?: string;
  classifyKey?: string;
}>(), { mode: 'empty', keyword: '', classifyKey: '' });

defineEmits<{
  'scan-new': []; 'goto-startup': []; 'clear-search': []; 'advanced-search': [];
}>();

const title = computed(() => {
  switch (props.mode) {
    case 'search':   return `"${props.keyword}" 没有匹配结果`;
    case 'classify': return `${props.classifyKey || '分类'}下暂无内容`;
    default:         return '数据库是空的';
  }
});
const desc = computed(() => {
  switch (props.mode) {
    case 'search':   return '试试换个关键词，或者缩小筛选条件';
    case 'classify': return '去"全部视频"选中影片后，给它打上分类标签吧';
    default:         return '从"扫描新增"开始，或新建一个数据库导入旧版 Jvedio 数据';
  }
});
</script>

<style scoped>
.empty-state {
  flex: 1; display: flex; align-items: center; justify-content: center;
  padding: var(--sp-10) var(--sp-5);
}
.empty-card {
  max-width: 420px;
  text-align: center;
  padding: var(--sp-7) var(--sp-6);
  background: var(--card-bg);
  border: 1px dashed var(--divider-color);
  border-radius: var(--r-xl);
  animation: ds-fade-up var(--dur-slower) var(--ease-decelerate) both;
}
.empty-icon {
  color: var(--el-color-primary-light-5);
  margin-bottom: var(--sp-3);
  animation: floaty 2.4s ease-in-out infinite;
}
@keyframes floaty {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-6px); }
}
.empty-title {
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  margin: var(--sp-2) 0 var(--sp-1);
  color: var(--window-fg);
}
.empty-desc {
  font-size: var(--fs-sm);
  line-height: var(--lh-normal);
  color: var(--window-muted-fg);
  margin: 0 0 var(--sp-4);
}
.empty-actions {
  display: flex; gap: var(--sp-3); justify-content: center; flex-wrap: wrap;
}
</style>