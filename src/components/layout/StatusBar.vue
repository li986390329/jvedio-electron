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
      <!-- 外接磁盘离线提示：点击立即重测（刚插回盘时不想等轮询） -->
      <span
        v-if="offlineDisks.length"
        class="drive-chip"
        :class="{ off: !driveAutoHide }"
        :title="driveTitle"
        @click="$emit('refresh-drive')">
        <el-icon :size="13"><Connection /></el-icon>
        <span class="drive-chip-txt">{{ driveChipText }}</span>
      </span>
    </div>

    <!-- 中：任务计数 -->
    <div class="seg seg-center">
      <StatusChip icon="Camera"       :count="screenshotCount" label="截图" @click="$emit('open-task', 'screenshot')" />
      <StatusChip icon="View"         :count="scanCount"       label="扫描" :color="'primary'" @click="$emit('open-task', 'scan')" />
      <StatusChip icon="Download"     :count="downloadCount"   label="下载" :color="'success'" @click="$emit('open-task', 'download')" />
      <StatusChip icon="MagicStick"   :count="scrapeCount"     label="补全" :color="'info'"    @click="$emit('open-task', 'scrape')" />
      <StatusChip icon="Histogram"    :count="compressCount"   label="压缩" :color="'warning'" @click="$emit('open-task', 'compress')" />
      <StatusChip icon="Scissor"      :count="trimCount"       label="截断" :color="'danger'"  @click="$emit('open-task', 'trim')" />
      <el-button class="task-panel-btn" size="small" text @click="$emit('open-task', 'all')">
        <el-icon style="margin-right:4px"><List /></el-icon><span class="tpb-label">任务面板</span>
      </el-button>
    </div>

    <!-- 右：资源占用 + 主题切换 -->
    <div class="seg seg-right">
      <span v-if="cpuPct!=null" class="seg-txt muted cpu-mem">
        <el-icon :size="13" :color="cpuColor"><Cpu /></el-icon>
        CPU {{ cpuPct }}%
      </span>
      <span v-if="memMb!=null" class="seg-txt muted cpu-mem">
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
import { List, Cpu, Monitor, Sunny, Moon, Connection } from '@element-plus/icons-vue';
import { useAppStore } from '@/stores/app.store';
import StatusChip from './StatusChip.vue';

interface OfflineDisk { root: string; online: boolean; count: number; allRestored?: boolean }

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
  /** 离线（不可达）的磁盘清单 */
  offlineDisks?: OfflineDisk[];
  /** 是否启用了自动隐藏（false 时离线影片不会被隐藏，仅作提示） */
  driveAutoHide?: boolean;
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
  offlineDisks: () => [],
  driveAutoHide: true,
});

defineEmits<{ 'open-task': [kind: string]; 'refresh-drive': [] }>();

const appStore = useAppStore();

const cpuColor = computed(() => {
  const v = Number(props.cpuPct) || 0;
  return v > 85 ? 'var(--el-color-danger)' : v > 60 ? 'var(--el-color-warning)' : 'var(--el-color-success)';
});

/** 离线影片总数（跨所有离线盘累加） */
const offlineTotal = computed(() =>
  (props.offlineDisks || []).reduce((s, d) => s + (Number(d.count) || 0), 0));

const driveChipText = computed(() => {
  const n = props.offlineDisks?.length || 0;
  if (!props.driveAutoHide) return `${n} 个磁盘离线（未自动隐藏）`;
  return `${n} 个磁盘离线 · 共 ${offlineTotal.value} 部已隐藏`;
});

/** 悬浮提示：列出具体盘符与各自影片数 */
const driveTitle = computed(() => {
  const parts = (props.offlineDisks || []).map(d => {
    const label = d.root.replace(/\\$/g, '');
    return `${label}（${d.count} 部）`;
  });
  return `离线磁盘：${parts.join('、')}　点击立即重测`;
});
</script>

<style scoped>
.statusbar {
  width: 100%; flex-shrink: 0;
  background: var(--statusbar-bg);
  border-top: 1px solid var(--divider-color);
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  padding: 0 12px;
  color: var(--window-sub-fg);
  font-size: 12px;
  overflow: hidden;
}
.seg { display: flex; align-items: center; gap: 10px; min-width: 0; }
.seg-center { justify-content: center; gap: 4px; overflow: hidden; }
.seg-right  { justify-content: flex-end; }
/* 图标与文字同一基线，避免 el-icon 与文字错位 */
.seg-txt { font-size: 12px; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.seg-txt b { color: var(--window-fg); font-weight: 600; margin: 0 2px; }
.seg-txt.muted { color: var(--window-muted-fg); }

/* 外接磁盘离线提示：可点击重测，文字超长时省略号截断（窄窗口不破版） */
.drive-chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 1px 8px; border-radius: 10px;
  background: rgba(230, 162, 60, .16);
  color: var(--el-color-warning);
  cursor: pointer; white-space: nowrap; max-width: 100%;
  border: 1px solid rgba(230, 162, 60, .35);
  transition: background .12s;
}
.drive-chip:hover { background: rgba(230, 162, 60, .28); }
.drive-chip.off { background: rgba(144, 147, 153, .16); color: var(--window-muted-fg); border-color: rgba(144, 147, 153, .3); }
.drive-chip-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ========== 窗口放大/缩小的响应式适配 ========== */
/* 中栏任务计数较多，窗口偏窄时收紧间距，避免溢出被裁切 */
@media (max-width: 1180px) {
  .seg { gap: 6px; }
  .seg-center { gap: 2px; }
}
/* 更小窗口：隐藏 CPU/内存 占用与「任务面板」文字，把空间让给磁盘提示与计数 */
@media (max-width: 920px) {
  .cpu-mem { display: none; }
  .tpb-label { display: none; }
  .seg { gap: 4px; }
}
</style>