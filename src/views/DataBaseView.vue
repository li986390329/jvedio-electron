<!--
  数据库管理 DataBaseView.vue（对应 Window_DataBase.xaml）
  03-核心业务功能.md §B7
--><template>
  <div class="db-root ds-view-root">
    <TitleBar title="数据库管理" />
    <div class="db-body">
      <div class="toolbar">
        <el-button type="primary" :icon="Plus" @click="onCreate">新建数据库</el-button>
        <el-button :icon="Refresh" @click="reload">刷新</el-button>
        <el-button :icon="Upload" @click="openImport">导入旧版数据</el-button>
        <div class="db-spacer" />
        <el-input v-model="keyword" placeholder="搜索库名称..." clearable class="kw-input">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-switch v-model="showHide" active-text="显示隐藏" />
      </div>

      <!-- 表格卡片化：让密集数据有一个明确的容器边界 -->
      <div class="table-card">
        <el-table :data="filteredList" v-loading="loading" stripe style="width:100%" empty-text="暂无数据库">
        <el-table-column type="index" label="#" width="60" align="center" />
        <el-table-column prop="Name" label="名称" min-width="200">
          <template #default="{ row }">
            <span class="cell-name">{{ row.Name }}</span>
            <el-tag v-if="row.Hide===1" size="small" type="info" class="tag-hidden">已隐藏</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="类型" width="90" align="center">
          <template #default="{ row }">
            <el-tag :type="row.DataType===1 ? 'success' : 'primary'" size="small">
              {{ row.DataType===1 ? '图片' : '视频' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="Count" label="数据量" width="100" align="right" class-name="num-cell" />
        <el-table-column prop="ViewCount" label="总浏览" width="100" align="right" class-name="num-cell" />
        <el-table-column prop="CreateDate" label="创建时间" width="180" />
        <el-table-column prop="UpdateDate" label="更新时间" width="180" />
        <el-table-column label="操作" width="260" fixed="right" align="center">
          <template #default="{ row }">
            <el-button size="small" type="primary" link @click="onOpen(row)">打开</el-button>
            <el-button size="small" link @click="onToggleHide(row)">{{ row.Hide===1 ? '取消隐藏' : '隐藏' }}</el-button>
            <el-button size="small" link @click="onRename(row)">重命名</el-button>
            <el-button size="small" type="danger" link @click="onDelete(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      </div>
    </div>

    <!-- 新建 DB 对话框（与启动页共享） -->
    <el-dialog v-model="showCreate" title="新建数据库" width="520px">
      <el-form :model="createForm" label-width="90px">
        <el-form-item label="名称" required>
          <el-input v-model="createForm.Name" placeholder="例如：我的视频库" maxlength="50" show-word-limit />
        </el-form-item>
        <el-form-item label="数据类型">
          <el-radio-group v-model="createForm.DataType">
            <el-radio :value="0">视频库</el-radio>
            <el-radio :value="1">图片库</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="扫描目录">
          <div class="path-row">
            <el-tag v-for="(p, i) in createForm.ScanPathList" :key="i" closable
              @close="createForm.ScanPathList.splice(i,1)">{{ p }}</el-tag>
            <el-input v-if="editingPath !== null" v-model="editingPath" size="small" class="path-input"
              @keyup.enter="submitEditingPath" @blur="submitEditingPath" placeholder="输入路径后回车" />
            <el-button v-else text type="primary" size="small" :icon="Plus" @click="editingPath=''">添加路径</el-button>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showCreate = false">取消</el-button>
        <el-button type="primary" :disabled="!createForm.Name.trim()" @click="doCreate">创建</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="showImport" title="导入旧版 Jvedio 数据" width="560px">
      <el-alert type="info" show-icon :closable="false" class="dlg-block"
        title="自动查找旧版默认目录中的 app_datas.sqlite 与 app_configs.sqlite"
        description="导入方式：复制（不会修改旧版文件）。" />
      <el-space class="dlg-block">
        <el-button :icon="Search" :loading="detecting" @click="onAutoDetect">自动检测</el-button>
        <el-button :icon="FolderOpened" @click="onPickFile">选择数据库文件...</el-button>
      </el-space>
      <div v-if="selectedFile" class="dlg-block detect-result">
        <el-icon><Select /></el-icon>
        <span class="df-path" :title="selectedFile">{{ selectedFile }}</span>
      </div>
      <el-progress v-if="importProgress > 0" :percentage="importProgress"
        :status="importDone ? 'success' : (importError ? 'exception' : undefined)" />
      <el-alert v-if="importError" type="error" show-icon :closable="false" class="dlg-block" :title="importError" />
      <template #footer>
        <el-button @click="showImport = false">取消</el-button>
        <el-button type="primary" :disabled="!selectedFile || importing" :loading="importing" @click="onStartImport">开始导入</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Plus, Refresh, Upload, Search, FolderOpened, Select } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import TitleBar from '@/components/layout/TitleBar.vue';
import { useDatabaseStore } from '@/stores/database.store';
import { useAppStore } from '@/stores/app.store';
import type { AppDatabase } from '@/types/database';

const router = useRouter();
const dbStore = useDatabaseStore();
const appStore = useAppStore();
const loading = computed(() => dbStore.loading);
const keyword = ref('');
const showHide = ref(false);

const filteredList = computed(() => {
  const list = showHide.value ? dbStore.databases : dbStore.visibleDatabases;
  const kw = keyword.value.trim().toLowerCase();
  return kw ? list.filter(d => String(d.Name || '').toLowerCase().includes(kw)) : list;
});

async function reload() { await dbStore.loadDatabases(); }

function onOpen(row: AppDatabase) {
  dbStore.selectDatabase(row.DBId);
  appStore.currentDbId = row.DBId;
  appStore.showSoft = false;
  router.push('/main');
}
async function onToggleHide(row: AppDatabase) {
  const prev = row.Hide;
  const next = prev === 1 ? 0 : 1;
  row.Hide = next; // 乐观更新
  const ok = await dbStore.updateDatabase(row.DBId, { Hide: next });
  if (ok) {
    ElMessage.success(next === 1 ? '已隐藏' : '已取消隐藏');
  } else {
    row.Hide = prev; // 失败回滚
    ElMessage.error('隐藏状态更新失败');
  }
}
async function onRename(row: AppDatabase) {
  try {
    const { value } = await ElMessageBox.prompt('输入新的库名称', '重命名', { inputValue: row.Name });
    const name = value?.trim();
    if (!name || name === row.Name) return;
    const prev = row.Name;
    row.Name = name; // 乐观更新
    const ok = await dbStore.updateDatabase(row.DBId, { Name: name });
    if (ok) {
      ElMessage.success('已重命名');
    } else {
      row.Name = prev; // 失败回滚
      ElMessage.error('重命名失败');
    }
  } catch {}
}
async function onDelete(row: AppDatabase) { await dbStore.deleteDatabase(row.DBId); }

// ---------- 新建 ----------
const showCreate = ref(false);
const createForm = ref({ Name: '', DataType: 0, ScanPathList: [] as string[] });
const editingPath = ref<string | null>(null);
function onCreate() { createForm.value = { Name: '', DataType: 0, ScanPathList: [] }; showCreate.value = true; }
function submitEditingPath() {
  const v = editingPath.value?.trim();
  if (v && !createForm.value.ScanPathList.includes(v)) createForm.value.ScanPathList.push(v);
  editingPath.value = null;
}
async function doCreate() {
  const id = await dbStore.createDatabase({
    Name: createForm.value.Name,
    DataType: createForm.value.DataType,
    ScanPath: createForm.value.ScanPathList,
  });
  if (id) { ElMessage.success('创建成功'); showCreate.value = false; }
}

// ---------- 导入旧版 ----------
const showImport = ref(false);
function openImport() {
  selectedFile.value = ''; selectedConfig.value = '';
  importProgress.value = 0; importDone.value = false; importError.value = '';
  showImport.value = true;
}
const detecting = ref(false);
const importing = ref(false);
const selectedFile = ref('');
const selectedConfig = ref('');
const importProgress = ref(0);
const importDone = ref(false);
const importError = ref('');
const { api, hasApi } = useApi();

async function onAutoDetect() {
  if (!hasApi || !api?.importLegacy?.detect) { ElMessage.warning('当前环境不支持自动检测'); return; }
  detecting.value = true; importError.value = ''; importDone.value = false; importProgress.value = 0;
  try {
    const r = await api.importLegacy.detect();
    if (!r.ok) { importError.value = r.error || '检测失败'; return; }
    if (!r.data) { ElMessage.warning('未检测到旧版 Jvedio 数据'); return; }
    selectedFile.value = r.data.datasPath || '';
    selectedConfig.value = r.data.configPath || '';
    if (selectedFile.value) { importProgress.value = 100; ElMessage.success('已检测到旧版数据库'); }
    else { ElMessage.warning('未检测到旧版 Jvedio 数据'); }
  } finally {
    detecting.value = false;
  }
}

async function onPickFile() {
  if (!hasApi || !api?.dialog?.openFile) { ElMessage.warning('当前环境不支持文件选择'); return; }
  importError.value = ''; importProgress.value = 0; importDone.value = false;
  const r = await api.dialog.openFile({
    title: '选择旧版 app_datas.sqlite',
    filters: [{ name: 'SQLite 数据库', extensions: ['sqlite', 'db'] }],
  });
  if (!r.ok) return;
  const p = Array.isArray(r.data) ? (r.data[0] as string) : (r.data as string);
  if (p) { selectedFile.value = String(p); selectedConfig.value = ''; ElMessage.success('已选择文件'); }
}

async function onStartImport() {
  if (!selectedFile.value) { ElMessage.warning('请先选择或检测数据库文件'); return; }
  if (!hasApi || !api?.importLegacy?.start) { ElMessage.warning('当前环境不支持导入'); return; }
  importing.value = true; importDone.value = false; importError.value = ''; importProgress.value = 30;
  try {
    const r = await api.importLegacy.start({
      datasPath: selectedFile.value,
      configsPath: selectedConfig.value || undefined,
      mode: 'copy',
    });
    if (!r.ok) { importError.value = r.error || '导入失败'; return; }
    importProgress.value = 100; importDone.value = true;
    ElMessage.success('导入成功');
    await dbStore.loadDatabases();
    setTimeout(() => { showImport.value = false; }, 600);
  } catch (e) {
    importError.value = e instanceof Error ? e.message : String(e);
  } finally {
    importing.value = false;
  }
}

onMounted(async () => {
  await reload();
});
</script>

<style scoped>
/* 根容器十件套下沉到 .ds-view-root（src/styles/design-system.css） */

.db-body {
  flex: 1; min-width: 0; min-height: 0; overflow: hidden;
  display: flex; flex-direction: column;
  padding: var(--sp-4) var(--sp-5);
  gap: var(--sp-3);
}
.toolbar {
  display: flex; align-items: center; gap: var(--sp-2);
  flex-shrink: 0; flex-wrap: wrap;
}
.db-spacer { flex: 1 1 auto; }
.kw-input { width: 260px; }

/* 名称列：加粗是表内唯一的层级手段（其余列都是等权元数据） */
.cell-name { font-weight: var(--fw-semibold); }
.tag-hidden { margin-left: var(--sp-2); }
/* 数字列用等宽数字：数据量/总浏览会实时变化，9→10 时整列会左右抖一下 */
.table-card :deep(.num-cell) {
  font-variant-numeric: tabular-nums;
  font-feature-settings: 'tnum' 1;
}
.path-row { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; }
.path-input { width: 260px; }
.dlg-block { margin-bottom: var(--sp-3); }
.detect-result {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  background: var(--toolbar-bg);
  color: var(--fg-success, var(--el-color-success));
}
.df-path {
  flex: 1; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--fg-primary, var(--el-text-color-primary));
  font-size: var(--fs-sm);
}

.table-card {
  flex: 1; min-height: 0;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  background: var(--window-bg);
  box-shadow: var(--elev-1);
  overflow: hidden;
}

/* 表头：收紧字距 + 略淡背景，与卡片边界呼应 */
.table-card :deep(.el-table__header-wrapper th.el-table__cell) {
  background: var(--toolbar-bg);
  font-size: var(--fs-sm);
  letter-spacing: var(--ls-snug);
}
.table-card :deep(.el-table__row) { transition: background var(--dur-fast) var(--ease-standard); }

@media (max-width: 820px) {
  .db-body { padding: var(--sp-3); }
  .kw-input { width: 100%; }
}
</style>
