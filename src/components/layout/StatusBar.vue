<!--
  状态栏 StatusBar.vue（对齐 Window_Main:1010-1160）
  02-主界面重构.md §B6
  高度30：左 - 过滤后计数；中 - 任务计数（截图/扫描/下载/补全/压缩/截断 + 任务面板）；右 - CPU/内存 + 主题切换
  【精简】库名在标题栏下拉与侧栏下拉各出现一次，此处再显示即三处重复；
          「运行中」「版本号」无信息量，一并移除，只留有用的计数与资源占用。
-->
<template>
  <div class="statusbar" :style="{ height: height + 'px' }">
    <!-- 左：计数（库名在标题栏/侧栏已有，此处不再重复展示） -->
    <div class="seg seg-left">
      <span class="seg-txt muted">共 <b>{{ totalCount }}</b> 项，当前 <b>{{ filteredCount }}</b></span>
    </div>

    <!-- 中：任务计数 -->
    <div class="seg seg-center">
      <StatusChip icon="Camera"       :count="screenshotCount" label="截图" @click="$emit('open-task', 'screenshot')" />
      <StatusChip icon="View"         :count="scanCount"       label="扫描" :color="'primary'" @click="$emit('open-task', 'scan')" />
      <StatusChip icon="Download"     :count="downloadCount"   label="下载" :color="'success'" @click="$emit('open-task', 'download')" />
      <StatusChip icon="MagicStick"   :count="scrapeCount"     label="补全" :color="'info'"    @click="$emit('open-task', 'scrape')" />
      <StatusChip icon="Histogram"    :count="compressCount"   label="压缩" :color="'warning'" @click="$emit('open-task', 'compress')" />
      <StatusChip icon="Scissor"      :count="trimCount"       label="截断" :color="'danger'"  @click="$emit('open-task', 'trim')" />
      <el-button size="small" text @click="$emit('open-task', 'all')">
        <el-icon style="margin-right:4px"><List /></el-icon>任务面板
      </el-button>
    </div>

    <!-- 右：资源占用 + 主题切换 -->
    <div class="seg seg-right">
      <span v-if="cpuPct!=null" class="seg-txt muted">
        <el-icon :size="13" :color="cpuColor"><Cpu /></el-icon>
        CPU {{ cpuPct }}%
      </span>
      <span v-if="memMb!=null" class="seg-txt muted">
        <el-icon :size="13"><Monitor /></el-icon>
        {{ memMb }}MB
      </span>
      <el-tooltip content="切换主题">
        <el-button
          circle size="small"
          :icon="appStore.themeDark ? Sunny : Moon"
          text
          @click="appStore.toggleTheme()" />
      </el-tooltip>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { List, Cpu, Monitor, Sunny, Moon } from '@element-plus/icons-vue';
import { useAppStore } from '@/stores/app.store';
import StatusChip from './StatusChip.vue';

const props = withDefaults(defineProps<{
  height?: number;
  totalCount?: number;
  filteredCount?: number;
  screenshotCount?: number;
  scanCount?: number;
  downloadCount?: number;
  scrapeCount?: number;
  compressCount?: number;
  trimCount?: number;
  cpuPct?: number | null;
  memMb?: number | null;
}>(), {
  height: 30,
  totalCount: 0,
  filteredCount: 0,
  screenshotCount: 0,
  scanCount: 0,
  downloadCount: 0,
  scrapeCount: 0,
  compressCount: 0,
  trimCount: 0,
  cpuPct: null,
  memMb: null,
});

defineEmits<{ 'open-task': [kind: string] }>();

const appStore = useAppStore();

const cpuColor = computed(() => {
  const v = Number(props.cpuPct) || 0;
  return v > 85 ? 'var(--el-color-danger)' : v > 60 ? 'var(--el-color-warning)' : 'var(--el-color-success)';
});
</script>

<style scoped>
.statusbar {
  width: 100%; flex-shrink: 0;
  background: var(--statusbar-bg);
  border-top: 1px solid var(--divider-color);
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  padding: 0 12px;
  color: var(--window-sub-fg);
  font-size: 12px;
  overflow: hidden;
}
.seg { display: flex; align-items: center; gap: 10px; }
.seg-center { justify-content: center; gap: 4px; }
.seg-right  { justify-content: flex-end; }
/* 图标与文字同一基线，避免 el-icon 与文字错位 */
.seg-txt { font-size: 12px; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.seg-txt b { color: var(--window-fg); font-weight: 600; margin: 0 2px; }
.seg-txt.muted { color: var(--window-muted-fg); }
</style>