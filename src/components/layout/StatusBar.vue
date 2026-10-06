<!--
  状态栏 StatusBar.vue（对齐 Window_Main:1010-1160）
  02-主界面重构.md §B6
  高度30：左 - 过滤后计数；中 - 任务计数（截图/扫描/下载/补全/压缩/截断 + 任务面板）；右 - CPU/内存 + 主题切换
  【精简】库名在标题栏下拉与侧栏下拉各出现一次，此处再显示即三处重复；
          「运行中」「版本号」无信息量，一并移除，只留有用的计数与资源占用。
-->
<template>
  <!-- 容器宿主：状态栏的响应式要按**自身可用宽度**判断，而不是窗口宽度。
       侧栏可从 140 拖到 500px，窗口不变时内容区已窄了一半，用窗口宽做断点会漏判。 -->
  <div class="statusbar-host">
  <div class="statusbar" :style="{ minHeight: height + 'px' }">
    <!-- 左：计数（库名在标题栏/侧栏已有，此处不再重复展示） -->
    <div class="seg seg-left">
      <span class="seg-txt muted ds-num">共 <b>{{ totalCount }}</b> 项，当前 <b>{{ filteredCount }}</b></span>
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

    <!-- 中：任务计数（按需求只保留 任务面板 / 补全 / 截断 / 压缩 / 字幕） -->
    <div class="seg seg-center">
      <el-button class="task-panel-btn" size="small" text @click="$emit('open-task', 'all')">
        <el-icon style="margin-right:4px"><List /></el-icon><span class="tpb-label">任务面板</span>
      </el-button>
      <StatusChip icon="MagicStick"   :count="scrapeCount"     label="补全" :color="'info'"    @click="$emit('open-task', 'scrape')" />
      <StatusChip icon="Scissor"      :count="trimCount"       label="截断" :color="'danger'"  @click="$emit('open-task', 'trim')" />
      <StatusChip icon="Histogram"    :count="compressCount"   label="压缩" :color="'warning'" @click="$emit('open-task', 'compress')" />
      <StatusChip icon="ChatDotSquare" :count="subtitleCount"  label="字幕" :color="'success'" @click="$emit('open-task', 'subtitle')" />
    </div>

    <!-- 右：资源占用 + 主题切换 -->
    <div class="seg seg-right">
      <span v-if="cpuPct!=null" class="seg-txt muted cpu-mem ds-num">
        <el-icon :size="13" :color="cpuColor"><Cpu /></el-icon>
        CPU {{ cpuPct }}%
      </span>
      <span v-if="memMb!=null" class="seg-txt muted cpu-mem ds-num">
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
  subtitleCount?: number;
  cpuPct?: number | null;
  memMb?: number | null;
  /** 离线（不可达）的磁盘清单 */
  offlineDisks?: OfflineDisk[];
  /** 是否启用了自动隐藏（false 时离线影片不会被隐藏，仅作提示） */
  driveAutoHide?: boolean;
}>(), {
  height: 34,
  totalCount: 0,
  filteredCount: 0,
  screenshotCount: 0,
  scanCount: 0,
  downloadCount: 0,
  scrapeCount: 0,
  compressCount: 0,
  trimCount: 0,
  subtitleCount: 0,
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
.statusbar-host {
  flex-shrink: 0;
  width: 100%;
  /* 自身即容器：内部所有 @container 规则按状态栏可用宽度判定（见 design-system.css 说明） */
  container: statusbar / inline-size;
}
.statusbar {
  width: 100%; flex-shrink: 0;
  /* 34px：与标签栏同高，为 12px 文字与 chip 留出上下呼吸空间 */
  min-height: 34px;
  background: var(--statusbar-bg);
  border-top: 1px solid var(--divider-color);
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  column-gap: var(--sp-4);
  padding: 0 var(--sp-4);
  color: var(--window-sub-fg);
  font-size: var(--fs-sm);
  overflow: hidden;
  box-sizing: border-box;
}
.seg { display: flex; align-items: center; gap: var(--sp-3); min-width: 0; }
.seg-center { justify-content: center; gap: var(--sp-1); flex: 1 1 auto; }
.seg-right  { justify-content: flex-end; flex: 0 0 auto; gap: var(--sp-2); }
/* 图标与文字同一基线，避免 el-icon 与文字错位 */
.seg-txt { font-size: var(--fs-sm); display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.seg-txt b { color: var(--window-fg); font-weight: var(--fw-semibold); margin: 0 2px; }
.seg-txt.muted { color: var(--window-muted-fg); }

/* 任务面板入口：与其余 chip 拉开层级（它是"打开",其余是"计数"） */
.task-panel-btn {
  border-radius: var(--r-md);
  font-weight: var(--fw-semibold);
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.task-panel-btn:hover { background: var(--sidebar-active-bg); color: var(--el-color-primary); }

/* 外接磁盘离线提示：可点击重测，文字超长时省略号截断（窄窗口不破版） */
.drive-chip {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 2px 9px; border-radius: var(--r-full);
  background: rgba(230, 162, 60, .16);
  color: var(--el-color-warning);
  cursor: pointer; white-space: nowrap; max-width: 100%;
  border: 1px solid rgba(230, 162, 60, .35);
  transition: background var(--dur-fast) var(--ease-standard);
}
.drive-chip:hover { background: rgba(230, 162, 60, .28); }
.drive-chip.off {
  background: rgba(144, 147, 153, .16);
  color: var(--window-muted-fg);
  border-color: rgba(144, 147, 153, .3);
}
.drive-chip-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ========== 响应式：按状态栏自身宽度收缩（而非窗口宽度） ==========
   三档阈值 980 / 760 / 620 对应「内容区真实可用宽度」，见 design-system.css。
   降级顺序刻意从"信息量最低"的一侧开始：先松间距 → 再砍辅助文案 → 最后才把
   chip 压成纯图标，保证最重要的 Task 计数在任何宽度下都不会破版。 */

/* 980px：中栏任务计数较多，收紧间距避免溢出被裁切 */
@container statusbar (max-width: 980px) {
  .seg { gap: var(--sp-2); }
  .seg-center { gap: 2px; }
}
/* 760px：让出空间给磁盘提示与计数，隐藏 CPU/内存与「任务面板」文字 */
@container statusbar (max-width: 760px) {
  .cpu-mem { display: none; }
  .tpb-label { display: none; }
  .statusbar { column-gap: var(--sp-2); }
}
/* 620px：chip 只保留图标 + 数字 */
@container statusbar (max-width: 620px) {
  .statusbar { padding: 0 var(--sp-2); column-gap: var(--sp-2); }
  .seg { gap: var(--sp-1); }
  .seg-center :deep(.chip-label) { display: none; }
  .seg-center :deep(.chip) { padding: 3px 5px; gap: 3px; }
}
</style>