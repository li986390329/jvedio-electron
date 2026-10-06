<!--
  多目录扫描对话框 MultiScanDialog.vue
  由侧边栏左下角「多目录扫描」唤起：可自由添加/移除多个扫描目录，
  并配置「扫描后是否自动同步未同步影片的信息」。
  确认后 emit('start') 给调用方，由调用方调 api.scan.start({ dbId, paths, ... })。
-->
<template>
  <el-dialog
    v-model="visible"
    title="多目录扫描"
    width="640px"
    :close-on-click-modal="false"
    append-to-body>
    <div class="multi-scan-dialog">

      <div class="lib-tip">
        <el-icon :size="13"><FolderOpened /></el-icon>
        <span>正在为库 <b>{{ dbName || '（未选择）' }}</b> 配置扫描目录，可添加多个目录依次扫描入库。</span>
      </div>

      <!-- 目录列表 -->
      <div class="blk">
        <div class="blk-hd">
          <span class="blk-title">扫描目录（{{ paths.length }}）</span>
          <div class="hd-actions">
            <el-button size="small" :icon="Plus" @click="onPickDirs">添加目录</el-button>
            <el-button size="small" link type="danger" :disabled="!paths.length" @click="paths = []">
              清空
            </el-button>
          </div>
        </div>

        <div v-if="paths.length" class="path-list">
          <div v-for="(p, i) in paths" :key="i" class="path-row">
            <el-icon class="path-ico"><FolderOpened /></el-icon>
            <span class="path-text" :title="p">{{ p }}</span>
            <el-button size="small" link type="danger" :icon="Delete" @click="removePath(i)" />
          </div>
        </div>
        <div v-else class="path-empty">
          尚未添加任何目录。点击「添加目录」可一次选择多个文件夹。
        </div>
      </div>

      <!-- 扫描后自动同步配置 -->
      <div class="blk">
        <div class="blk-hd"><span class="blk-title">扫描入库后</span></div>
        <div class="opt-grid">
          <el-checkbox v-model="autoSync">自动同步新入库影片的信息</el-checkbox>
          <el-checkbox v-model="overrideInfo" :disabled="!autoSync">覆盖已有信息</el-checkbox>
          <el-checkbox v-model="downloadPreview" :disabled="!autoSync">同时下载预览图</el-checkbox>
          <div class="opt-inline">
            <span class="opt-lbl">数据源</span>
            <el-select v-model="site" size="small" class="site-sel" :disabled="!autoSync">
              <el-option label="自动选站" value="" />
              <el-option label="JavBus" value="javbus" />
              <el-option label="JavDB" value="javdb" />
              <el-option label="JavLibrary" value="javlibrary" />
              <el-option label="FC2" value="fc2" />
            </el-select>
          </div>
        </div>
        <div class="sync-tip">
          <el-icon :size="13"><InfoFilled /></el-icon>
          <span>已存在相同 VID 的影片只会更新本地路径，不会重复建条。</span>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :disabled="!paths.length" @click="onConfirm">
        开始扫描（{{ paths.length }} 个目录）
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { ElMessage } from 'element-plus';
import { FolderOpened, InfoFilled, Plus, Delete } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

const emit = defineEmits<{
  start: [payload: {
    paths: string[];
    autoSync: boolean;
    autoSyncOptions: { site: string; overrideInfo: boolean; downloadPreview: boolean };
  }];
}>();

const { api, hasApi } = useApi();

const visible = ref(false);
const dbName = ref('');
const paths = ref<string[]>([]);

const autoSync = ref(false);
const overrideInfo = ref(false);
const downloadPreview = ref(false);
const site = ref('javlibrary');

function open(opts: { dbName?: string; paths?: string[] } = {}): void {
  dbName.value = opts.dbName || '';
  paths.value = Array.isArray(opts.paths) ? [...opts.paths] : [];
  visible.value = true;
}

/** 添加目录：优先用系统多选目录对话框，一次可添加多个 */
async function onPickDirs(): Promise<void> {
  if (!hasApi || !api?.dialog?.openDirectories) {
    ElMessage.warning('当前环境不支持选择目录');
    return;
  }
  try {
    const r: any = await api.dialog.openDirectories({ title: '选择扫描目录（可多选）' });
    const picked: string[] = r?.ok && Array.isArray(r.data) ? (r.data as string[]) : [];
    if (!picked.length) return;
    let added = 0;
    for (const p of picked) {
      const s = String(p || '').trim();
      if (s && !paths.value.includes(s)) { paths.value.push(s); added++; }
    }
    if (added) ElMessage.success(`已添加 ${added} 个目录`);
    else ElMessage.info('所选目录均已在列表中');
  } catch (e: any) {
    ElMessage.error('选择目录失败：' + (e?.message || String(e)));
  }
}

function removePath(i: number): void {
  paths.value.splice(i, 1);
}

function onConfirm(): void {
  if (!paths.value.length) {
    ElMessage.warning('至少需要一个扫描目录');
    return;
  }
  emit('start', {
    paths: [...paths.value],
    autoSync: autoSync.value,
    autoSyncOptions: {
      site: site.value,
      overrideInfo: overrideInfo.value,
      downloadPreview: downloadPreview.value,
    },
  });
  visible.value = false;
}

defineExpose({ open });
</script>

<style scoped>
.multi-scan-dialog { display: flex; flex-direction: column; gap: var(--sp-4); }
.lib-tip {
  display: flex; align-items: center; gap: var(--sp-2);
  font-size: var(--fs-sm); color: var(--window-muted-fg);
  background: var(--sidebar-bg); border-radius: 8px; padding: var(--sp-2) var(--sp-3);
}
.lib-tip b { color: var(--window-fg); }
.blk { border: 1px solid var(--divider-color); border-radius: 10px; padding: var(--sp-3) var(--sp-3); }
.blk-hd { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.blk-title { font-size: var(--fs-base); font-weight: var(--fw-semibold); color: var(--window-fg); }
.hd-actions { display: flex; align-items: center; gap: var(--sp-2); }

.path-list {
  display: flex; flex-direction: column; gap: var(--sp-2);
  max-height: 220px; overflow-y: auto;
}
.path-row {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-2); border-radius: 8px;
  background: var(--sidebar-bg);
}
.path-ico { color: var(--window-muted-fg); flex-shrink: 0; }
.path-text {
  flex: 1; min-width: 0; font-size: var(--fs-sm); color: var(--window-fg);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.path-empty {
  font-size: var(--fs-sm); color: var(--window-muted-fg);
  padding: var(--sp-4) var(--sp-2); text-align: center;
}

.opt-grid { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; }
/* 复选框在亮/暗色主题下的可见性由全局 .el-dialog .el-checkbox 规则统一保证（见 main.css） */
.opt-inline { display: flex; align-items: center; gap: var(--sp-2); }
.opt-lbl { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.site-sel { width: 140px; }
.sync-tip {
  display: flex; align-items: flex-start; gap: var(--sp-2);
  margin-top: 10px; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.5;
}
</style>
