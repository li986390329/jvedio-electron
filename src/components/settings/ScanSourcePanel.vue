<!--
  设置页 · 影片扫描数据源
  管理「某个库要从哪些目录扫影片」：目录列表的增删改查 + 扫描识别选项 + 库级影片操作。
  【修复】此前扫描目录被写进 config 的 ScanPaths.DB.<id> 键，而扫描任务读的是
         app_databases.ScanPath，两边不一致 → 配好的目录不生效。现改为 db.update 真落库表。
-->
<template>
  <div class="panel">
    <div class="panel-head">
      <div>
        <h3>影片扫描数据源</h3>
        <p class="desc">配置每个数据库从哪些目录扫描影片。目录会写入库表 <code>app_databases.ScanPath</code>，扫描任务直接读取。</p>
      </div>
      <el-button :icon="Refresh" :loading="loading" @click="loadDatabases">刷新库列表</el-button>
    </div>

    <el-form label-width="120px" class="form">
      <el-form-item label="目标数据库">
        <el-select v-model="dbId" placeholder="选择要管理目录的库" style="width:320px" @change="onDbChange">
          <el-option
            v-for="d in databases"
            :key="d.DBId"
            :label="`${d.Name}（${d.Count || 0} 条）`"
            :value="d.DBId" />
        </el-select>
        <span v-if="!databases.length" class="muted" style="margin-left:12px">暂无数据库，请先到启动页创建</span>
      </el-form-item>
    </el-form>

    <div class="block">
      <div class="block-head">
        <span class="block-title">扫描目录（{{ paths.length }}）</span>
        <div class="spacer" />
        <el-button size="small" :icon="Plus" @click="startAdd">手动添加</el-button>
        <el-button size="small" :icon="FolderOpened" @click="pickOne">浏览...</el-button>
        <el-button size="small" type="primary" :icon="FolderOpened" @click="pickMulti">选择多个目录</el-button>
        <el-button size="small" type="success" :icon="Check" :disabled="!dbId || !dirty" :loading="saving" @click="save">
          {{ dirty ? '保存目录' : '已保存' }}
        </el-button>
      </div>

      <el-table :data="paths" size="small" border stripe empty-text="暂无扫描目录，请点击上方按钮添加">
        <el-table-column type="index" label="#" width="50" align="center" />
        <el-table-column label="目录路径" min-width="360">
          <template #default="{ row, $index }">
            <el-input
              v-if="editingIndex === $index"
              v-model="editingValue"
              size="small"
              @keyup.enter="confirmEdit" />
            <span v-else class="path-text" :title="row">{{ row }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="150" align="center">
          <template #default="{ $index }">
            <template v-if="editingIndex === $index">
              <el-button size="small" type="primary" link @click="confirmEdit">保存</el-button>
              <el-button size="small" link @click="cancelEdit">取消</el-button>
            </template>
            <template v-else>
              <el-button size="small" type="primary" link :icon="EditPen" @click="beginEdit($index)">编辑</el-button>
              <el-button size="small" type="danger" link :icon="Delete" @click="removeAt($index)">删除</el-button>
            </template>
          </template>
        </el-table-column>
      </el-table>

      <div v-if="adding" class="add-row">
        <el-input v-model="addValue" size="small" placeholder="输入目录绝对路径，回车确认" style="flex:1"
          @keyup.enter="confirmAdd" />
        <el-button size="small" type="primary" @click="confirmAdd">确认</el-button>
        <el-button size="small" @click="adding = false">取消</el-button>
      </div>
    </div>

    <div class="block">
      <div class="block-head"><span class="block-title">扫描识别选项</span></div>
      <el-form label-width="180px" class="form">
        <el-form-item label="启动时自动扫描"><el-switch v-model="scan.ScanOnStartUp" /></el-form-item>
        <el-form-item label="识别 VID / 番号"><el-switch v-model="scan.FetchVID" /></el-form-item>
        <el-form-item label="扫描 NFO 文件"><el-switch v-model="scan.ScanNfo" /></el-form-item>
        <el-form-item label="扫描后加载数据"><el-switch v-model="scan.LoadDataAfterScan" /></el-form-item>
        <el-form-item label="最小文件大小 (MB)">
          <el-input-number v-model="scan.MinFileSize" :min="0" :max="4096" style="width:160px" />
        </el-form-item>
      </el-form>
      <div class="muted" style="margin-top:-6px">以上选项属全局设置，需点击页面右上角「保存设置」才会写入。</div>
    </div>

    <div class="block">
      <div class="block-head"><span class="block-title">对该库执行</span></div>
      <div class="ops">
        <el-button :icon="Upload" type="primary" :disabled="!dbId" @click="runScan('byId')">扫描新增（仅新文件）</el-button>
        <el-button :icon="RefreshRight" :disabled="!dbId" @click="runScan('full')">重新扫描全量</el-button>
        <el-button :icon="MagicStick" :disabled="!dbId" @click="runScrape">批量补全信息</el-button>
        <el-button :icon="Delete" type="danger" plain :loading="cleaning" :disabled="!dbId" @click="cleanupMissing">清理失效路径</el-button>
        <el-button :icon="Connection" :loading="verifying" :disabled="!dbId" @click="checkLocalFiles">校验本地文件</el-button>
      </div>
      <div v-if="verifyResult" class="verify-box">
        本地文件校验：共 <b>{{ verifyResult.checked }}</b> 个，存在 <b class="ok">{{ verifyResult.exist }}</b>，
        已丢失 <b class="warn">{{ verifyResult.missing }}</b>，本次恢复 <b>{{ verifyResult.recovered }}</b> 条路径状态
      </div>
      <div v-if="log.length" class="log-box">
        <div v-for="(l, i) in log.slice(-30)" :key="i" class="log-line">
          <span class="log-time">{{ l.time }}</span><span>{{ l.text }}</span>
        </div>
      </div>
    </div>

    <div class="block">
      <div class="block-head">
        <span class="block-title">已扫描目录（{{ scannedFolders.length }}）</span>
        <el-button size="small" :loading="foldersLoading" @click="loadFolders">刷新</el-button>
      </div>
      <div class="hint">这里记录本库曾经扫描过的所有文件夹，便于回溯与快速重扫。</div>
      <el-table :data="scannedFolders" size="small" border stripe empty-text="暂无扫描记录" max-height="260">
        <el-table-column label="目录路径" min-width="320">
          <template #default="{ row }"><span class="path-text" :title="row.Folder">{{ row.Folder }}</span></template>
        </el-table-column>
        <el-table-column label="最近扫描" width="170">
          <template #default="{ row }">{{ row.LastScanDate || '—' }}</template>
        </el-table-column>
        <el-table-column label="扫描次数" width="90" align="center">
          <template #default="{ row }">{{ row.ScanCount || 0 }}</template>
        </el-table-column>
        <el-table-column label="操作" width="170" align="center">
          <template #default="{ row }">
            <el-button size="small" type="primary" link :icon="RefreshRight" @click="rescanFolder(row.Folder)">重扫</el-button>
            <el-button size="small" type="danger" link :icon="Delete" @click="removeFolder(row.Folder)">移除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Refresh, Plus, FolderOpened, Check, EditPen, Delete, Upload, RefreshRight, MagicStick, Connection,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { ScanConfigDefaults } from '../../../electron/services/config-service';

const props = defineProps<{ scan: ScanConfigDefaults }>();
const scan = props.scan;

const { api, hasApi } = useApi();

interface DbRow { DBId: number; Name: string; Count?: number; ScanPath?: string }

const databases = ref<DbRow[]>([]);
const dbId = ref<number>(0);
const paths = ref<string[]>([]);
const dirty = ref(false);
const saving = ref(false);
const loading = ref(false);
const log = ref<{ time: string; text: string }[]>([]);

const adding = ref(false);
const addValue = ref('');
const editingIndex = ref<number | null>(null);
const editingValue = ref('');

function pushLog(text: string): void {
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  log.value.push({ time: `${p(n.getHours())}:${p(n.getMinutes())}:${p(n.getSeconds())}`, text });
}

/** ScanPath 在库里存的是 JSON 数组字符串，也可能是一段裸路径，两种都要兼容 */
function parsePaths(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    if (Array.isArray(v)) return v.map(String).filter(Boolean);
  } catch { /* 不是 JSON，按裸路径处理 */ }
  return [s];
}

async function loadDatabases(): Promise<void> {
  if (!hasApi) return;
  loading.value = true;
  try {
    const r: any = await api.db.list();
    const list: DbRow[] = Array.isArray(r) ? r : (r?.data || []);
    databases.value = list;
    if (!dbId.value) {
      const first = list[0]?.DBId || 0;
      if (first) { dbId.value = first; applyDb(list.find(d => d.DBId === first)); }
    }
  } catch (e: any) {
    ElMessage.error('读取数据库列表失败：' + (e?.message || e));
  } finally {
    loading.value = false;
  }
}

function applyDb(db?: DbRow): void {
  paths.value = parsePaths(db?.ScanPath);
  dirty.value = false;
  editingIndex.value = null;
  adding.value = false;
  void loadFolders();
}

function onDbChange(id: number): void {
  if (dirty.value) {
    ElMessageBox.confirm('当前目录有未保存的修改，切换库会丢失，是否继续？', '提示', { type: 'warning' })
      .then(() => applyDb(databases.value.find(d => d.DBId === id)))
      .catch(() => { /* 取消：还原下拉框 */ dbId.value = dbId.value; });
    return;
  }
  applyDb(databases.value.find(d => d.DBId === id));
}

function startAdd(): void { adding.value = true; addValue.value = ''; }
function confirmAdd(): void {
  const v = addValue.value.trim();
  if (v && !paths.value.includes(v)) paths.value.push(v);
  adding.value = false;
  addValue.value = '';
  dirty.value = true;
}
function beginEdit(i: number): void {
  editingIndex.value = i;
  editingValue.value = paths.value[i] || '';
}
function confirmEdit(): void {
  const i = editingIndex.value;
  if (i == null) return;
  const v = editingValue.value.trim();
  if (v) paths.value[i] = v;
  editingIndex.value = null;
  dirty.value = true;
}
function cancelEdit(): void { editingIndex.value = null; }
function removeAt(i: number): void {
  paths.value.splice(i, 1);
  dirty.value = true;
}

/* ---------- 已扫描目录历史 + 本地文件校验 ---------- */
interface ScannedFolder { Id: number; DBId: number; Folder: string; FirstScanDate: string; LastScanDate: string; ScanCount: number; VideoCount: number; FileCount: number }

const scannedFolders = ref<ScannedFolder[]>([]);
const foldersLoading = ref(false);
const verifyResult = ref<{ checked: number; exist: number; missing: number; recovered: number } | null>(null);
const verifying = ref(false);
const cleaning = ref(false);

async function loadFolders(): Promise<void> {
  if (!hasApi || !dbId.value) { scannedFolders.value = []; return; }
  foldersLoading.value = true;
  try {
    const r: any = await api.scan.folders({ dbId: dbId.value });
    scannedFolders.value = (r?.ok && Array.isArray(r.data)) ? r.data : [];
  } catch {
    scannedFolders.value = [];
  } finally {
    foldersLoading.value = false;
  }
}

async function removeFolder(folder: string): Promise<void> {
  if (!hasApi || !dbId.value) return;
  try {
    await api.scan.folderRemove({ dbId: dbId.value, folder });
    scannedFolders.value = scannedFolders.value.filter(f => f.Folder !== folder);
    ElMessage.success('已移除该目录记录');
  } catch (e: any) {
    ElMessage.error('移除失败：' + (e?.message || e));
  }
}

async function rescanFolder(folder: string): Promise<void> {
  if (!dbId.value) { ElMessage.warning('请先选择数据库'); return; }
  pushLog(`重新扫描目录：${folder}`);
  try {
    const r: any = await api.scan.start({ dbId: dbId.value, scanType: 'byId', paths: [folder], reScan: true });
    if (r?.ok) ElMessage.success('扫描任务已启动，可在底部状态栏「任务面板」查看进度');
    else ElMessage.error('扫描启动失败：' + (r?.error || '未知错误'));
    void loadFolders();
  } catch (e: any) {
    ElMessage.error('扫描异常：' + (e?.message || e));
  }
}

async function checkLocalFiles(): Promise<void> {
  if (!dbId.value) { ElMessage.warning('请先选择数据库'); return; }
  verifying.value = true;
  verifyResult.value = null;
  try {
    const r: any = await api.scan.verify({ dbId: dbId.value });
    if (r?.ok && r.data) {
      verifyResult.value = r.data;
      pushLog(`本地文件校验：共 ${r.data.checked} 个，存在 ${r.data.exist}，丢失 ${r.data.missing}，恢复 ${r.data.recovered}`);
    } else {
      ElMessage.error('校验失败：' + (r?.error || '未知错误'));
    }
  } catch (e: any) {
    ElMessage.error('校验异常：' + (e?.message || e));
  } finally {
    verifying.value = false;
  }
}

async function pickOne(): Promise<void> {
  if (!hasApi) return;
  const r: any = await api.dialog.openDirectory({ title: '选择扫描目录' });
  if (r?.ok && r.data && !paths.value.includes(r.data)) {
    paths.value.push(String(r.data));
    dirty.value = true;
  }
}
async function pickMulti(): Promise<void> {
  if (!hasApi) return;
  let picked: string[] = [];
  if (api.dialog.openDirectories) {
    const r: any = await api.dialog.openDirectories({ title: '选择扫描目录（可多选）' });
    if (r?.ok && Array.isArray(r.data)) picked = r.data.map(String);
  } else {
    const r: any = await api.dialog.openDirectory({ title: '选择扫描目录' });
    if (r?.ok && r.data) picked = [String(r.data)];
  }
  for (const p of picked) {
    if (p && !paths.value.includes(p)) { paths.value.push(p); dirty.value = true; }
  }
}

async function save(): Promise<void> {
  if (!dbId.value) { ElMessage.warning('请先选择数据库'); return; }
  if (!hasApi) { ElMessage.warning('当前环境不支持保存'); return; }
  saving.value = true;
  try {
    const r: any = await api.db.update(dbId.value, { ScanPath: paths.value.slice() });
    if (!r?.ok) { ElMessage.error('保存失败：' + (r?.error || '未知错误')); return; }
    const db = databases.value.find(d => d.DBId === dbId.value);
    if (db) db.ScanPath = JSON.stringify(paths.value);
    dirty.value = false;
    pushLog(`已保存扫描目录：共 ${paths.value.length} 条`);
    ElMessage.success('扫描目录已保存到数据库');
  } catch (e: any) {
    ElMessage.error('保存异常：' + (e?.message || e));
  } finally {
    saving.value = false;
  }
}

async function runScan(kind: 'byId' | 'full'): Promise<void> {
  if (!dbId.value) { ElMessage.warning('请先选择数据库'); return; }
  pushLog(kind === 'full' ? '重新扫描全量：任务已提交' : '扫描新增：任务已提交');
  try {
    const r: any = await api.scan.start({
      dbId: dbId.value,
      scanType: kind,
      paths: paths.value.slice(),
      reScan: kind === 'full',
    });
    if (r?.ok) ElMessage.success('扫描任务已启动，可在底部状态栏「任务面板」查看进度');
    else ElMessage.error('扫描启动失败：' + (r?.error || '未知错误'));
  } catch (e: any) {
    ElMessage.error('扫描异常：' + (e?.message || e));
  }
}

async function runScrape(): Promise<void> {
  if (!dbId.value) { ElMessage.warning('请先选择数据库'); return; }
  try {
    const r: any = await api.scrape.batch({ dbId: dbId.value, onlyMissing: true, downloadPreview: false });
    if (r?.ok) ElMessage.success('补全任务已入队，可在任务面板查看进度');
    else ElMessage.error('补全启动失败：' + (r?.error || '未知错误'));
  } catch (e: any) {
    ElMessage.error('补全异常：' + (e?.message || e));
  }
}

async function cleanupMissing(): Promise<void> {
  if (!dbId.value) { ElMessage.warning('请先选择数据库'); return; }
  try {
    await ElMessageBox.confirm(
      '将检查库中所有已记录本地路径的影片，把「磁盘上文件已不存在」的记录清空本地路径，' +
      '使其不再显示。\n影片信息（番号/演员/封面等）保留，文件找回后重新扫描可再次关联。\n不会删除任何磁盘文件。\n' +
      '⚠ 若影片放在未连接的移动硬盘/网络盘上，请先连接后再清理，否则会被误判为失效。',
      '清理失效路径',
      { type: 'warning', confirmButtonText: '确认清理', cancelButtonText: '取消' }
    );
  } catch { return; }
  cleaning.value = true;
  try {
    const r: any = await api.scan.clearMissing({ dbId: dbId.value });
    if (r?.ok && r.data) {
      const { checked, missing, cleared } = r.data;
      ElMessage.success(`已清理 ${cleared} 条失效路径（检查 ${checked} 条，丢失 ${missing} 条）`);
      pushLog(`清理失效路径：检查 ${checked} 条，丢失 ${missing} 条，已清理 ${cleared} 条`);
      verifyResult.value = null;
    } else {
      ElMessage.error('清理失败：' + (r?.error || '未知错误'));
    }
  } catch (e: any) {
    ElMessage.error('清理异常：' + (e?.message || e));
  } finally {
    cleaning.value = false;
  }
}

onMounted(() => void loadDatabases());
</script>

<style scoped>
.panel { display: flex; flex-direction: column; gap: 4px; }
.panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.panel-head h3 { margin: 0 0 4px; font-size: 17px; font-weight: 600; }
.panel-head .desc { margin: 0; font-size: 12px; color: var(--window-muted-fg); line-height: 1.6; }
.panel-head code { background: var(--el-fill-color-light); padding: 1px 5px; border-radius: 4px; }
.form { max-width: 820px; margin-top: 10px; }
.block { margin-top: 18px; }
.block-head {
  display: flex; align-items: center; gap: 8px; margin-bottom: 10px;
  padding-bottom: 6px; border-bottom: 1px solid var(--divider-color);
}
.spacer { flex: 1; }
.block-title { font-size: 14px; font-weight: 600; }
.path-text { font-family: Consolas, Menlo, monospace; font-size: 12px; word-break: break-all; }
.add-row { display: flex; gap: 8px; margin-top: 10px; max-width: 820px; }
.ops { display: flex; flex-wrap: wrap; gap: 8px; }
.verify-box {
  margin-top: 10px; font-size: 12.5px; color: var(--window-fg);
  background: var(--sidebar-bg); border-radius: 8px; padding: 8px 12px;
}
.verify-box .ok { color: var(--el-color-success); }
.verify-box .warn { color: var(--el-color-danger); }
.hint { font-size: 12px; color: var(--window-muted-fg); margin-bottom: 8px; }
.log-box {
  margin-top: 12px; max-height: 160px; overflow-y: auto;
  background: var(--el-fill-color-light); border-radius: 6px; padding: 8px 12px;
  font-family: Consolas, Menlo, monospace; font-size: 12px; max-width: 820px;
}
.log-line { line-height: 1.7; }
.log-time { color: var(--el-color-primary); margin-right: 8px; }
.muted { font-size: 12px; color: var(--window-muted-fg); }
</style>
