<!--
  设置页 · 文件名规范化
  用途：批量处理「本地文件名与已识别番号（VID）不一致」的情况，
        例如 489155.com@NMSL-033.mp4 / 107EMOI-040.mp4 / 092113-437-carib.mp4。
  修正 = 本地文件改名（VID + 分段后缀 + 原扩展名） + 同步更新库内地址（metadata.Path）。
-->
<template>
  <div class="panel">
    <div class="panel-head">
      <div>
        <h3>文件名规范化</h3>
        <p class="desc">
          扫描出「本地文件名 ≠ 已识别番号」的影片，勾选后可一键把文件名改为规范的番号命名，
          并同步更新库内地址。分段（-cd1 / _2）会保留。<br />
          <b>仅处理已刮削过的影片</b>（以库内存在真实标题为准）；未刮削的条目番号本身不可信，不会列入修正。
        </p>
      </div>
    </div>

    <div class="toolbar">
      <el-button type="primary" :icon="Search" :loading="loading" @click="doScan">扫描</el-button>
      <el-button :disabled="!needCount" @click="selectAll">全选可修正</el-button>
      <el-button :disabled="!sel.length" @click="clearSel">清空选择</el-button>
      <el-checkbox v-model="onlyNeed" :disabled="!rows.length" style="margin-left:8px">
        只看需要修正的
      </el-checkbox>
      <el-checkbox
        v-model="includeUnverified" :disabled="!rows.length"
        title="未刮削的条目番号可能只是文件名猜出来的，改名有风险">
        包含未刮削条目
      </el-checkbox>
      <div class="spacer" />
      <el-button
        type="success" :icon="Check" :loading="applying"
        :disabled="!sel.length" @click="doApply">
        一键修正（{{ sel.length }}）
      </el-button>
    </div>

    <div v-if="scanned" class="stat">
      <el-tag type="info" effect="plain">共 {{ rows.length }} 条</el-tag>
      <el-tag type="warning" effect="plain">需修正 {{ needCount }}</el-tag>
      <el-tag type="success" effect="plain">已规范 {{ skipCount }}</el-tag>
      <el-tag v-if="unverifiedCount" type="info" effect="plain">
        未刮削 {{ unverifiedCount }}（不修正）
      </el-tag>
      <el-tag v-if="errCount" type="danger" effect="plain">异常 {{ errCount }}</el-tag>
    </div>

    <el-table
      ref="tableRef"
      v-loading="loading"
      :data="filtered" row-key="dataId" size="small" height="380"
      @selection-change="onSel">
      <el-table-column
        type="selection" width="46"
        :selectable="canSelect" />
      <el-table-column prop="vid" label="番号" width="120" />
      <el-table-column prop="title" label="标题（刮削依据）" min-width="150" show-overflow-tooltip />
      <el-table-column label="当前文件名" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">
          <span class="old">{{ row.oldName }}</span>
          <div class="path">{{ row.oldPath }}</div>
        </template>
      </el-table-column>
      <el-table-column label="规范文件名" min-width="180" show-overflow-tooltip>
        <template #default="{ row }">
          <span class="new">{{ row.newName }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="130">
        <template #default="{ row }">
          <el-tag v-if="row.status === 'ok'" size="small" type="warning" effect="plain">待修正</el-tag>
          <el-tag v-else-if="row.status === 'skip'" size="small" type="success" effect="plain">已规范</el-tag>
          <el-tag v-else-if="row.status === 'unverified'" size="small" type="info" effect="plain">
            {{ row.reason || '未刮削' }}
          </el-tag>
          <el-tag v-else size="small" type="danger" effect="plain">{{ row.reason || '异常' }}</el-tag>
        </template>
      </el-table-column>
    </el-table>

    <div v-if="scanned && !filtered.length" class="empty">
      {{ rows.length ? '没有符合当前筛选的条目' : '没有可处理的影片' }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Search, Check } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { useAppStore } from '@/stores/app.store';
import { useDatabaseStore } from '@/stores/database.store';

const { api, hasApi } = useApi();
const appStore = useAppStore();
const dbStore = useDatabaseStore();

const loading = ref(false);
const applying = ref(false);
const scanned = ref(false);
const onlyNeed = ref(true);
/** 是否把「未刮削（无标题）」的条目也纳入可修正范围；默认否，因为这类番号不可信 */
const includeUnverified = ref(false);
const rows = ref<any[]>([]);
const sel = ref<any[]>([]);
const tableRef = ref<any>(null);

/** 「可修正」条数（开启「包含未刮削条目」时会把未刮削的也算进去） */
const needCount = computed(() => rows.value.filter(canSelect).length);
const skipCount = computed(() => rows.value.filter(r => r.status === 'skip').length);
const unverifiedCount = computed(() => rows.value.filter(r => r.status === 'unverified').length);
const errCount = computed(() => rows.value.filter(r => r.status === 'error').length);
/** 只有「可修正」可选；开启「包含未刮削条目」后，未刮削的也可选 */
function canSelect(r: any): boolean {
  return r.status === 'ok' || (includeUnverified.value && r.status === 'unverified');
}
const fixable = computed(() => rows.value.filter(canSelect));
const filtered = computed(() => {
  const base = onlyNeed.value ? fixable.value : rows.value;
  return base;
});

function onSel(list: any[]): void { sel.value = list; }

/** 只勾选可修正的条目（未刮削的只有显式开启开关后才纳入） */
function selectAll(): void {
  tableRef.value?.clearSelection();
  for (const r of fixable.value) tableRef.value?.toggleRowSelection(r, true);
}
function clearSel(): void { tableRef.value?.clearSelection(); }

async function doScan(): Promise<void> {
  if (!hasApi || typeof (api as any)?.filenameFix?.scan !== 'function') {
    ElMessage.warning('当前环境不支持文件名规范化');
    return;
  }
  loading.value = true;
  try {
    const dbId = appStore.currentDbId || (dbStore as any).currentDbId;
    const r: any = await (api as any).filenameFix.scan({ dbId: Number(dbId) || undefined });
    const list = (r?.ok && Array.isArray(r.data) ? r.data : []) as any[];
    rows.value = list;
    sel.value = [];
    scanned.value = true;
    ElMessage.success(`扫描完成：需修正 ${list.filter((i: any) => i.status === 'ok').length} 条`);
  } catch (e: any) {
    ElMessage.error('扫描失败：' + (e?.message || String(e)));
  } finally {
    loading.value = false;
  }
}

async function doApply(): Promise<void> {
  if (!sel.value.length) return;
  try {
    const risky = sel.value.filter((r: any) => r.status === 'unverified').length;
    const warn = risky
      ? `\n\n注意：其中 ${risky} 个属于「未刮削」条目，番号可能只是从文件名猜出来的，改名后可能需要重新刮削校正。`
      : '';
    await ElMessageBox.confirm(
      `将把选中的 ${sel.value.length} 个文件改名为规范的番号命名，并同步更新库内地址。此操作会改动磁盘上的真实文件。${warn}`,
      '确认修正',
      { type: 'warning', confirmButtonText: '开始修正', cancelButtonText: '取消' },
    );
  } catch { return; }

  applying.value = true;
  try {
    const payload = sel.value.map(r => ({
      dataId: r.dataId, oldPath: r.oldPath, newPath: r.newPath,
    }));
    const r: any = await (api as any).filenameFix.apply(payload);
    const list = (r?.ok && Array.isArray(r.data) ? r.data : []) as any[];
    const ok = list.filter(i => i.ok).length;
    const failed = list.length - ok;
    if (failed === 0) ElMessage.success(`已修正 ${ok} 个文件名并同步库内地址`);
    else ElMessage.warning(`修正完成：成功 ${ok} 个，失败 ${failed} 个（失败项见列表提示）`);
    await doScan();
  } catch (e: any) {
    ElMessage.error('修正失败：' + (e?.message || String(e)));
  } finally {
    applying.value = false;
  }
}
</script>

<style scoped>
.panel { display: flex; flex-direction: column; }
.panel-head { margin-bottom: 12px; }
.panel-head h3 { margin: 0 0 4px; font-size: var(--fs-lg); font-weight: var(--fw-semibold); }
.panel-head .desc { margin: 0; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }
.toolbar { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin-bottom: 10px; }
.spacer { flex: 1; }
.stat { display: flex; gap: var(--sp-2); margin-bottom: 10px; flex-wrap: wrap; }
.old { color: var(--window-muted-fg); }
.new { color: var(--el-color-primary); font-weight: var(--fw-semibold); }
.path { font-size: var(--fs-xs); color: var(--window-muted-fg); opacity: .8; }
.empty { text-align: center; padding: 24px; font-size: var(--fs-base); color: var(--window-muted-fg); }
</style>
