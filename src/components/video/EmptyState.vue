<!--
  空状态 EmptyState.vue：搜索空 / 数据库空 / 分类空
-->
<template>
  <div class="empty-state">
    <div class="empty-card" :class="{ 'is-error': mode === 'error' }">
      <div class="empty-icon">
        <el-icon v-if="mode==='search'" :size="56"><Search /></el-icon>
        <el-icon v-else-if="mode==='classify'" :size="56"><CollectionTag /></el-icon>
        <el-icon v-else-if="mode==='error'" :size="56" color="var(--el-color-danger)"><WarningFilled /></el-icon>
        <el-icon v-else :size="56"><FolderOpened /></el-icon>
      </div>
      <h3 class="empty-title">{{ title }}</h3>
      <p class="empty-desc">{{ desc }}</p>
      <!-- 首页默认带「有刮削」筛选：库里全是未刮削影片时列表会是空的，
           此时说「数据库是空的」会把人带偏，必须点明是筛选没命中。 -->
      <p v-if="hint" class="empty-hint">{{ hint }}</p>
      <p v-if="mode==='error'" class="empty-err">{{ error }}</p>
      <div v-if="mode==='empty'" class="empty-actions">
        <el-button type="primary" @click="$emit('scan-new')">
          <el-icon style="margin-right:4px"><Upload /></el-icon>扫描新增
        </el-button>
        <el-button @click="$emit('goto-startup')">
          <el-icon style="margin-right:4px"><Plus /></el-icon>新建数据库
        </el-button>
      </div>
      <!-- 【移除】「高级搜索」：条件与工具栏「筛选」面板完全重合，
           搜索为空时真正的出路是「放宽条件」，第二个按钮指向的还是同一批条件，
           点了等于没点。保留一个明确的动作即可。 -->
      <div v-if="mode==='search'" class="empty-actions">
        <el-button type="primary" plain @click="$emit('clear-search')">清除搜索条件</el-button>
      </div>
      <div v-if="mode==='classify'" class="empty-actions">
        <el-tag type="info" size="large">{{ classifyKey }}：暂无条目</el-tag>
      </div>
      <div v-if="mode==='error'" class="empty-actions">
        <el-button type="primary" @click="$emit('retry')">
          <el-icon style="margin-right:4px"><Refresh /></el-icon>重试
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Search, CollectionTag, FolderOpened, Upload, Plus, WarningFilled, Refresh } from '@element-plus/icons-vue';

const props = withDefaults(defineProps<{
  mode?: 'empty' | 'search' | 'classify' | 'error';
  keyword?: string;
  classifyKey?: string;
  /** mode='error' 时的失败原因（列表接口返回的错误文本） */
  error?: string;
  /** 生效中的默认筛选提示（如「有刮削」），为空则不显示 */
  hint?: string;
}>(), { mode: 'empty', keyword: '', classifyKey: '', error: '', hint: '' });

defineEmits<{
  'scan-new': []; 'goto-startup': []; 'clear-search': []; 'retry': [];
}>();

const title = computed(() => {
  switch (props.mode) {
    case 'search':   return `"${props.keyword}" 没有匹配结果`;
    case 'classify': return `${props.classifyKey || '分类'}下暂无内容`;
    case 'error':    return '列表加载失败';
    default:         return '数据库是空的';
  }
});
const desc = computed(() => {
  switch (props.mode) {
    case 'search':   return '试试换个关键词，或者缩小筛选条件';
    case 'classify': return '去"全部视频"选中影片后，给它打上分类标签吧';
    case 'error':    return '读取影片列表时出错，具体原因见下方信息（也会写入日志文件）';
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
.empty-card.is-error { border-style: solid; border-color: var(--el-color-danger-light-5); }
.empty-err {
  margin: 0 0 var(--sp-4);
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-xs);
  font-family: Consolas, Menlo, monospace;
  line-height: var(--lh-normal);
  color: var(--fg-danger);
  background: var(--el-color-danger-light-9, rgba(255, 0, 0, .06));
  border-radius: var(--r-md);
  word-break: break-all;
  text-align: left;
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
.empty-hint {
  margin: calc(-1 * var(--sp-2)) 0 var(--sp-4);
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-xs);
  line-height: var(--lh-normal);
  color: var(--fg-info, var(--el-color-primary));
  background: var(--el-color-primary-light-9, rgba(64, 158, 255, .08));
  border-radius: var(--r-md);
}
.empty-actions {
  display: flex; gap: var(--sp-3); justify-content: center; flex-wrap: wrap;
}
</style>