<!--
  状态栏 StatusBar.vue（对齐 Window_Main:1010-1160）
  02-主界面重构.md §B6
  高度30：左 - 当前库/过滤后计数；中 - 任务计数（截图/扫描/下载/导入/补全/导出/任务面板）；右 - 系统信息（CPU/内存/Jvedio/版本/主题切换）
-->
<template>
  <div class="statusbar" :style="{ height: height + 'px' }">
    <!-- 左：库计数 -->
    <div class="seg seg-left">
      <el-icon :size="14" color="var(--el-color-primary)"><Coin /></el-icon>
      <span class="seg-txt">{{ dbName }}</span>
      <el-divider direction="vertical" />
      <span class="seg-txt muted">共 <b>{{ totalCount }}</b> 项，当前 <b>{{ filteredCount }}</b></span>
    </div>

    <!-- 中：任务计数 -->
    <div class="seg seg-center">
      <StatusChip icon="Camera"       :count="screenshotCount" label="截图" @click="$emit('open-task', 'screenshot')" />
      <StatusChip icon="View"         :count="scanCount"       label="扫描" :color="'primary'" @click="$emit('open-task', 'scan')" />
      <StatusChip icon="Download"     :count="downloadCount"   label="下载" :color="'success'" @click="$emit('open-task', 'download')" />
      <StatusChip icon="Upload"       :count="importCount"     label="导入" :color="'warning'" @click="$emit('open-task', 'import')" />
      <StatusChip icon="MagicStick"   :count="scrapeCount"     label="补全" :color="'info'"    @click="$emit('open-task', 'scrape')" />
      <StatusChip icon="Promotion"    :count="exportCount"     label="导出" :color="'danger'"  @click="$emit('open-task', 'export')" />
      <StatusChip icon="Histogram"    :count="compressCount"   label="压缩" :color="'warning'" @click="$emit('open-task', 'compress')" />
      <el-button size="small" text @click="$emit('open-task', 'all')">
        <el-icon style="margin-right:4px"><List /></el-icon>任务面板
      </el-button>
    </div>

    <!-- 右：系统信息 -->
    <div class="seg seg-right">
      <span v-if="cpuPct!=null" class="seg-txt muted">
        <el-icon :size="12" :color="cpuColor"><Cpu /></el-icon>
        CPU {{ cpuPct }}%
      </span>
      <span v-if="memMb!=null" class="seg-txt muted" style="margin-left:10px;">
        <el-icon :size="12"><Monitor /></el-icon>
        {{ memMb }}MB
      </span>
      <el-divider direction="vertical" />
      <el-tooltip content="Jvedio 本体">
        <span class="seg-txt muted" style="cursor:help">
          <el-icon :size="12" color="var(--jvedio-star-color)"><VideoPlay /></el-icon>
          {{ jvedioStatus }}
        </span>
      </el-tooltip>
      <el-divider direction="vertical" />
      <span class="seg-txt muted">v{{ appVersion }}</span>
      <el-tooltip content="切换主题">
        <el-button
          style="margin-left:6px"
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
import * as ICONS from '@element-plus/icons-vue';
import { Coin, List, Cpu, Monitor, VideoPlay, Sunny, Moon } from '@element-plus/icons-vue';
import { useAppStore } from '@/stores/app.store';
import { useDatabaseStore } from '@/stores/database.store';
import StatusChip from './StatusChip.vue';

const props = withDefaults(defineProps<{
  height?: number;
  totalCount?: number;
  filteredCount?: number;
  screenshotCount?: number;
  scanCount?: number;
  downloadCount?: number;
  importCount?: number;
  scrapeCount?: number;
  exportCount?: number;
  compressCount?: number;
  cpuPct?: number | null;
  memMb?: number | null;
  jvedioStatus?: string;
}>(), {
  height: 30,
  totalCount: 0,
  filteredCount: 0,
  screenshotCount: 0,
  scanCount: 0,
  downloadCount: 0,
  importCount: 0,
  scrapeCount: 0,
  exportCount: 0,
  compressCount: 0,
  cpuPct: null,
  memMb: null,
  jvedioStatus: '未运行',
});

defineEmits<{ 'open-task': [kind: string] }>();

const appStore = useAppStore();
const dbStore = useDatabaseStore();
const dbName = computed(() => dbStore.currentDatabase?.Name || '（未选择数据库）');
const appVersion = computed(() => appStore.appVersion);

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
.seg { display: flex; align-items: center; gap: 8px; }
.seg-center { justify-content: center; gap: 4px; }
.seg-right  { justify-content: flex-end; }
.seg-txt { font-size: 12px; }
.seg-txt b { color: var(--window-fg); font-weight: 600; margin: 0 2px; }
.seg-txt.muted { color: var(--window-muted-fg); }
</style>