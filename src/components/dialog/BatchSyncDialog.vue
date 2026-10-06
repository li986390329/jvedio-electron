<!--
  批量同步对话框 BatchSyncDialog.vue
  在主页面勾选影片后点「批量同步」弹出：确认范围 + 刮削选项。
  只负责收集参数，真正的入队由 MainView 调 scrape:batch 完成。
-->
<template>
  <el-dialog
    v-model="visible"
    title="批量同步影片信息"
    width="520px"
    :close-on-click-modal="false"
    append-to-body>
    <div class="sync-dialog">
      <div class="scope-row">
        <el-icon :size="16" color="var(--el-color-primary)"><MagicStick /></el-icon>
        <span v-if="scope === 'selected'">将同步已勾选的 <b>{{ count }}</b> 条影片</span>
        <span v-else-if="scope === 'pageUnsynced'">将同步当前页未同步的 <b>{{ count }}</b> 条影片</span>
        <span v-else>将同步当前库中<b>所有未同步</b>的影片（标题 / 封面 / 网页地址为空的条目）</span>
      </div>

      <el-alert
        v-if="scope === 'allUnsynced'"
        type="info"
        :closable="false"
        show-icon
        title="全库同步可能耗时较久"
        description="任务会进入队列按防封策略逐个执行（并发 2、间隔 3s），可随时在任务面板取消。" />

      <div class="opt-grid">
        <div class="opt-inline">
          <span class="opt-lbl">数据源</span>
          <el-select v-model="site" size="small" class="site-sel">
            <el-option label="自动选站" value="" />
            <el-option label="JavBus" value="javbus" />
            <el-option label="JavDB" value="javdb" />
            <el-option label="JavLibrary" value="javlibrary" />
            <el-option label="FC2" value="fc2" />
          </el-select>
        </div>
        <el-checkbox v-model="overrideInfo">覆盖已有信息</el-checkbox>
        <el-checkbox v-model="downloadPreview">同时下载预览图</el-checkbox>
        <div class="opt-inline">
          <span class="opt-lbl">上限</span>
          <el-input-number v-model="limit" :min="0" :max="5000" :step="20" size="small" controls-position="right" />
          <span class="opt-unit">条（0 = 不限）</span>
        </div>
      </div>

      <div class="tip-row">
        <el-icon :size="13"><InfoFilled /></el-icon>
        <span>同步包含「抓取信息 → 写入数据库 → 下载封面/缩略图/演员头像」，完成后列表会自动刷新，进度可在任务面板实时查看。</span>
      </div>
    </div>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" @click="onConfirm">开始同步</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { MagicStick, InfoFilled } from '@element-plus/icons-vue';

export type BatchSyncScope = 'selected' | 'pageUnsynced' | 'allUnsynced';

const emit = defineEmits<{
  confirm: [payload: {
    scope: BatchSyncScope;
    site: string;
    overrideInfo: boolean;
    downloadPreview: boolean;
    limit: number;
  }];
}>();

const visible = ref(false);
const scope = ref<BatchSyncScope>('selected');
const count = ref(0);

const site = ref('javlibrary');
const overrideInfo = ref(false);
const downloadPreview = ref(false);
const limit = ref(50);

function open(opts: { scope: BatchSyncScope; count: number }): void {
  scope.value = opts.scope;
  count.value = opts.count;
  visible.value = true;
}

function onConfirm(): void {
  emit('confirm', {
    scope: scope.value,
    site: site.value,
    overrideInfo: overrideInfo.value,
    downloadPreview: downloadPreview.value,
    limit: Math.max(0, Number(limit.value) || 0),
  });
  visible.value = false;
}

defineExpose({ open });
</script>

<style scoped>
.sync-dialog { display: flex; flex-direction: column; gap: var(--sp-4); }
.scope-row {
  display: flex; align-items: center; gap: var(--sp-2); font-size: 13.5px; color: var(--window-fg);
}
.scope-row b { color: var(--el-color-primary); font-size: var(--fs-md); margin: 0 2px; }
.opt-grid { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px; }
.opt-inline { display: flex; align-items: center; gap: var(--sp-2); }
.opt-lbl { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.opt-unit { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.site-sel { width: 140px; }
.tip-row {
  display: flex; align-items: flex-start; gap: var(--sp-2);
  font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6;
}
</style>
