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
        <el-button size="small" :icon="Check" :disabled="!dbId || !pathSelected.length" @click="setPathAuto(true)">开启自动</el-button>
        <el-button size="small" :icon="CircleClose" :disabled="!dbId || !pathSelected.length" @click="setPathAuto(false)">关闭自动</el-button>
        <el-button size="small" type="success" :icon="Check" :disabled="!dbId || !dirty" :loading="saving" @click="save">
          {{ dirty ? '保存目录' : '已保存' }}
        </el-button>
      </div>
      <div class="hint">
        每个目录可用「自动扫描」开关单独控制是否参与定时自动扫描（无需先扫描过）；
        勾选多行后可用「开启/关闭自动」批量设置。目录修改后记得点「保存目录」。
      </div>

      <el-table
        ref="pathTableRef"
        :data="pathRows"
        :row-key="(r: PathRow) => r.path"
        size="small" border stripe empty-text="暂无扫描目录，请点击上方按钮添加"
        @selection-change="onPathSelectionChange">
        <el-table-column type="selection" width="42" />
        <el-table-column type="index" label="#" width="50" align="center" />
        <el-table-column label="目录路径" min-width="360">
          <template #default="{ row, $index }">
            <el-input
              v-if="editingIndex === $index"
              v-model="editingValue"
              size="small"
              @keyup.enter="confirmEdit" />
            <span v-else class="path-text" :title="row.path">{{ row.path }}</span>
          </template>
        </el-table-column>
        <el-table-column label="上次扫描" width="172" align="center">
          <template #default="{ row }">
            <template v-if="row.lastScan">
              <el-tooltip
                v-if="row.lastStatus"
                placement="top"
                :content="`${statusText(row.lastStatus)} · 共扫描 ${row.scanCount || 0} 次`">
                <span>{{ row.lastScan }}</span>
              </el-tooltip>
              <span v-else>{{ row.lastScan }}</span>
            </template>
            <el-tag v-else size="small" type="info" effect="plain">未扫描</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="自动扫描" width="92" align="center">
          <template #default="{ row }">
            <el-switch
              :model-value="autoFolderSet.has(row.path)"
              :disabled="!dbId"
              @change="(v: any) => onPathAutoChange(row.path, !!v)" />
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
        <div class="spacer" />
        <el-button size="small" type="primary" :icon="RefreshRight" :disabled="!dbId || !selected.length" :loading="rescanning" @click="rescanSelected">
          重扫选中{{ selected.length ? `（${selected.length}）` : '' }}
        </el-button>
        <el-button size="small" :icon="Check" :disabled="!dbId || !selected.length" @click="setAuto(true)">开启自动</el-button>
        <el-button size="small" :icon="CircleClose" :disabled="!dbId || !selected.length" @click="setAuto(false)">关闭自动</el-button>
        <el-button size="small" type="danger" plain :icon="Delete" :disabled="!dbId || !selected.length" @click="removeSelected">移除</el-button>
        <el-button size="small" :loading="foldersLoading" @click="loadFolders">刷新</el-button>
      </div>
      <div class="hint">
        这里记录本库曾经扫描过的所有文件夹。勾选后即可「批量重扫」；打开「自动」开关的目录会参与自动定时扫描。
        扫描在后台执行，不阻塞界面操作，进度可在底部「任务面板」查看。
      </div>
      <el-table
        ref="folderTableRef"
        :data="scannedFolders"
        :row-key="(r: ScannedFolder) => r.Folder"
        size="small" border stripe
        empty-text="暂无扫描记录"
        max-height="320"
        @selection-change="onSelectionChange">
        <el-table-column type="selection" width="46" />
        <el-table-column label="目录路径" min-width="300">
          <template #default="{ row }">
            <span class="path-text" :title="row.Folder">{{ row.Folder }}</span>
            <el-tag v-if="row.Exists === false" size="small" type="danger" effect="plain" style="margin-left:6px">目录不存在</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="自动扫描" width="92" align="center">
          <template #default="{ row }">
            <el-switch
              v-model="row.AutoScan"
              :active-value="1" :inactive-value="0"
              :disabled="!dbId"
              @change="(v: number) => onAutoChange(row, v)" />
          </template>
        </el-table-column>
        <el-table-column label="上次结果" width="130" align="center">
          <template #default="{ row }">
            <el-tooltip v-if="row.LastScanStatus" placement="top" :content="lastScanTip(row)">
              <el-tag size="small" :type="statusTagType(row.LastScanStatus)" effect="plain">
                {{ statusText(row.LastScanStatus) }}
              </el-tag>
            </el-tooltip>
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="最近扫描" width="150">
          <template #default="{ row }">
            <el-tag v-if="!row.LastScanDate" size="small" type="info" effect="plain">从未扫描</el-tag>
            <span v-else>{{ row.LastScanDate }}</span>
          </template>
        </el-table-column>
        <el-table-column label="次数" width="70" align="center">
          <template #default="{ row }">{{ row.ScanCount || 0 }}</template>
        </el-table-column>
        <el-table-column label="操作" width="120" align="center">
          <template #default="{ row }">
            <el-button size="small" type="primary" link :icon="RefreshRight" @click="rescanFolder(row.Folder)">重扫</el-button>
            <el-button size="small" type="danger" link :icon="Delete" @click="removeFolder(row.Folder)">移除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 自动扫描：到点扫描所有勾选了「自动」的目录，全程后台执行 -->
    <div class="block">
      <div class="block-head">
        <span class="block-title">自动扫描</span>
        <div class="spacer" />
        <el-tag v-if="autoStatus?.running" size="small" type="primary" effect="dark">正在扫描…</el-tag>
        <el-tag v-else-if="autoStatus?.enabled" size="small" type="success" effect="plain">
          下次：{{ nextRunText }}
        </el-tag>
        <el-tag v-else size="small" type="info" effect="plain">未启用</el-tag>
      </div>
      <div class="hint">
        仅扫描「扫描目录」和「已扫描目录」里打开了「自动」开关的条目（当前 {{ autoStatus?.folderCount ?? 0 }} 个）。
        到点后由后台任务执行，不会阻塞界面；期间可在任务面板查看进度或取消。
      </div>
      <el-form label-width="140px" class="form">
        <el-form-item label="启用自动扫描">
          <el-switch v-model="autoForm.enabled" @change="applyAutoConfig" />
        </el-form-item>
        <el-form-item label="触发方式">
          <el-radio-group v-model="autoForm.mode" :disabled="!autoForm.enabled" @change="applyAutoConfig">
            <el-radio value="daily">每天固定时间</el-radio>
            <el-radio value="interval">每隔 N 小时</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="autoForm.mode === 'daily'" label="扫描时间">
          <!-- value-format 必须显式指定：否则 el-time-picker 要求 Date 对象，
               传入字符串 '03:00' 会在渲染期抛 "reading 'hour'" 异常，
               中断同页面 el-table 的列注册布局，表格会塌成一条空黑条 -->
          <el-time-picker
            v-model="autoTime" :disabled="!autoForm.enabled"
            format="HH:mm" value-format="HH:mm" placeholder="选择时间" style="width:140px"
            @change="applyAutoConfig" />
        </el-form-item>
        <el-form-item v-else label="间隔（小时）">
          <el-input-number
            v-model="autoForm.intervalHours" :min="1" :max="720" :disabled="!autoForm.enabled"
            style="width:140px" @change="applyAutoConfig" />
        </el-form-item>
        <el-form-item label="扫描后自动同步">
          <el-switch v-model="autoForm.autoSync" :disabled="!autoForm.enabled" @change="applyAutoConfig" />
          <span class="muted" style="margin-left:10px">把本次新增且信息缺失的影片自动投进刮削队列</span>
        </el-form-item>
        <el-form-item label=" ">
          <el-button type="primary" :icon="RefreshRight" :loading="autoRunning" :disabled="!autoForm.enabled" @click="runAutoNow">
            立即扫描
          </el-button>
          <span v-if="autoStatus?.lastRunAt" class="muted" style="margin-left:12px">
            上次：{{ formatTime(autoStatus.lastRunAt) }}
            <template v-if="autoStatus.lastResult"> · {{ autoStatus.lastResult }}</template>
            <template v-if="autoStatus.lastError"> · <b class="err-text">{{ autoStatus.lastError }}</b></template>
          </span>
        </el-form-item>
      </el-form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Refresh, Plus, FolderOpened, Check, EditPen, Delete, Upload, RefreshRight, MagicStick, Connection,
  CircleClose,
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

/* 「扫描目录」的自动扫描勾选：直接对配置目录设置，不依赖是否扫描过 */
interface PathRow {
  path: string;
  /** 上次扫描时间（空 = 从没扫描过） */
  lastScan: string;
  scanCount: number;
  lastStatus: string;
}
/** el-table 必须用对象数组：字符串行在带 selection 列时会触发
    element-plus 内部 WeakMap("Invalid value used as weak map key") 异常导致整表渲染失败 */
const pathRows = computed<PathRow[]>(() => {
  const rec = new Map(scannedFolders.value.map(f => [f.Folder, f] as const));
  return paths.value.map(p => {
    const r = rec.get(p);
    return {
      path: p,
      lastScan: r?.LastScanDate || '',
      scanCount: Number(r?.ScanCount || 0),
      lastStatus: r?.LastScanStatus || '',
    };
  });
});
const autoFolderSet = ref<Set<string>>(new Set());
const pathTableRef = ref<any>(null);
const pathSelected = ref<string[]>([]);

function onPathSelectionChange(rows: PathRow[]): void { pathSelected.value = (rows || []).map(r => r.path); }

/** 读取本库勾选了自动扫描的目录（含未扫描过、仅勾选的配置目录） */
async function loadAutoFolders(): Promise<void> {
  if (!hasApi || !dbId.value || !api.scan?.autoFolders) { autoFolderSet.value = new Set(); return; }
  try {
    const r: any = await api.scan.autoFolders({ dbId: dbId.value });
    autoFolderSet.value = new Set((r?.ok && Array.isArray(r.data)) ? r.data.map(String) : []);
  } catch { autoFolderSet.value = new Set(); }
}

/** 单个目录开关：后端 upsert（未扫描过的目录会补一条仅勾选的记录） */
async function onPathAutoChange(folder: string, auto: boolean): Promise<void> {
  if (!hasApi || !dbId.value) return;
  try {
    const r: any = await api.scan.folderAuto({ dbId: dbId.value, folders: [folder], auto });
    if (!r?.ok) { ElMessage.error('设置失败：' + (r?.error || '未知错误')); return; }
    const next = new Set(autoFolderSet.value);
    if (auto) next.add(folder); else next.delete(folder);
    autoFolderSet.value = next;
    void loadAutoStatus();
  } catch (e: any) {
    ElMessage.error('设置异常：' + (e?.message || e));
  }
}

/** 勾选多行后批量开启/关闭自动扫描 */
async function setPathAuto(auto: boolean): Promise<void> {
  if (!hasApi || !dbId.value || !pathSelected.value.length) return;
  const folders = pathSelected.value.slice();
  try {
    const r: any = await api.scan.folderAuto({ dbId: dbId.value, folders, auto });
    if (!r?.ok) { ElMessage.error('设置失败：' + (r?.error || '未知错误')); return; }
    const next = new Set(autoFolderSet.value);
    for (const f of folders) { if (auto) next.add(f); else next.delete(f); }
    autoFolderSet.value = next;
    ElMessage.success(auto ? `已开启 ${folders.length} 个目录的自动扫描` : `已关闭 ${folders.length} 个目录的自动扫描`);
    void loadAutoStatus();
  } catch (e: any) {
    ElMessage.error('设置异常：' + (e?.message || e));
  }
}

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
  void loadAutoFolders();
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
interface ScannedFolder {
  Id: number; DBId: number; Folder: string; FirstScanDate: string; LastScanDate: string;
  ScanCount: number; VideoCount: number; FileCount: number;
  AutoScan?: number; LastScanStatus?: string; LastNewAdded?: number;
  LastFileCount?: number; LastDurationMs?: number; Exists?: boolean;
}

const scannedFolders = ref<ScannedFolder[]>([]);
const foldersLoading = ref(false);
const rescanning = ref(false);
const folderTableRef = ref<any>(null);
const selected = ref<ScannedFolder[]>([]);

function onSelectionChange(rows: ScannedFolder[]): void { selected.value = rows || []; }

function statusText(s?: string): string {
  if (s === 'ok') return '成功';
  if (s === 'fail') return '失败';
  if (s === 'cancel') return '已取消';
  if (s === 'running') return '进行中';
  return s || '—';
}
function statusTagType(s?: string): 'success' | 'danger' | 'warning' | 'info' {
  if (s === 'ok') return 'success';
  if (s === 'fail') return 'danger';
  if (s === 'cancel') return 'warning';
  return 'info';
}
function lastScanTip(row: ScannedFolder): string {
  const parts: string[] = [];
  if (row.LastFileCount != null) parts.push(`发现 ${row.LastFileCount} 个文件`);
  if (row.LastNewAdded != null) parts.push(`新增 ${row.LastNewAdded}`);
  if (row.LastDurationMs) parts.push(`耗时 ${(row.LastDurationMs / 1000).toFixed(1)}s`);
  return parts.join('，') || `状态：${statusText(row.LastScanStatus)}`;
}

async function setAuto(auto: boolean): Promise<void> {
  if (!hasApi || !dbId.value || !selected.value.length) return;
  const folders = selected.value.map(f => f.Folder);
  try {
    const r: any = await api.scan.folderAuto({ dbId: dbId.value, folders, auto });
    if (!r?.ok) { ElMessage.error('设置失败：' + (r?.error || '未知错误')); return; }
    for (const f of folders) {
      const row = scannedFolders.value.find(x => x.Folder === f);
      if (row) row.AutoScan = auto ? 1 : 0;
    }
    ElMessage.success(auto ? `已开启 ${folders.length} 个目录的自动扫描` : `已关闭 ${folders.length} 个目录的自动扫描`);
    void loadAutoStatus();
  } catch (e: any) {
    ElMessage.error('设置异常：' + (e?.message || e));
  }
}

async function onAutoChange(row: ScannedFolder, v: number): Promise<void> {
  if (!hasApi || !dbId.value) return;
  const auto = Number(v) === 1;
  try {
    const r: any = await api.scan.folderAuto({ dbId: dbId.value, folders: [row.Folder], auto });
    if (!r?.ok) { row.AutoScan = auto ? 0 : 1; ElMessage.error('设置失败：' + (r?.error || '未知错误')); return; }
    void loadAutoStatus();
  } catch {
    row.AutoScan = auto ? 0 : 1;
  }
}

async function rescanSelected(): Promise<void> {
  if (!dbId.value) { ElMessage.warning('请先选择数据库'); return; }
  const folders = selected.value.map(f => f.Folder).filter(Boolean);
  if (!folders.length) { ElMessage.warning('请先勾选要重扫的目录'); return; }
  rescanning.value = true;
  pushLog(`重新扫描 ${folders.length} 个目录：${folders.join(' | ')}`);
  try {
    const r: any = await api.scan.start({ dbId: dbId.value, scanType: 'byId', paths: folders, reScan: true });
    if (r?.ok) {
      ElMessage.success(`已启动 ${folders.length} 个目录的扫描，可在「任务面板」查看进度`);
      folderTableRef.value?.clearSelection?.();
    } else {
      ElMessage.error('扫描启动失败：' + (r?.error || '未知错误'));
    }
  } catch (e: any) {
    ElMessage.error('扫描异常：' + (e?.message || e));
  } finally {
    rescanning.value = false;
    void loadFolders();
  }
}

async function removeSelected(): Promise<void> {
  if (!dbId.value || !selected.value.length) return;
  try {
    await ElMessageBox.confirm(
      `确认移除 ${selected.value.length} 条已扫描目录记录？\n仅清除记录，不会删除磁盘上的任何文件。`,
      '移除扫描记录', { type: 'warning', confirmButtonText: '确认移除', cancelButtonText: '取消' }
    );
  } catch { return; }
  const folders = selected.value.map(f => f.Folder);
  for (const f of folders) {
    try { await api.scan.folderRemove({ dbId: dbId.value, folder: f }); } catch { /* 单条失败继续 */ }
  }
  scannedFolders.value = scannedFolders.value.filter(f => !folders.includes(f.Folder));
  ElMessage.success(`已移除 ${folders.length} 条记录`);
  void loadAutoStatus();
}

/* ---------- 自动扫描 ---------- */
interface AutoForm { enabled: boolean; mode: 'daily' | 'interval'; intervalHours: number; autoSync: boolean }

const autoStatus = ref<AutoScanStatus | null>(null);
const autoForm = ref<AutoForm>({ enabled: false, mode: 'daily', intervalHours: 6, autoSync: false });
const autoTime = ref('03:00');
const autoRunning = ref(false);
let offAuto: (() => void) | null = null;
let offComplete: (() => void) | null = null;

const nextRunText = computed<string>(() => {
  const s = autoStatus.value;
  if (!s) return '—';
  if (!s.enabled) return '未启用';
  if (s.running) return '正在扫描…';
  if (!s.nextRunAt) return '—';
  const d = new Date(s.nextRunAt);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (x: number) => String(x).padStart(2, '0');
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const tmr = new Date(now.getTime() + 86400000);
  return d.toDateString() === tmr.toDateString() ? `明天 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
});

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '—';
  const p = (x: number) => String(x).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function loadAutoStatus(): Promise<void> {
  if (!hasApi || !api.scan?.autoStatus) return;
  try {
    const r: any = await api.scan.autoStatus();
    if (r?.ok && r.data) {
      autoStatus.value = r.data;
      autoForm.value.enabled = !!r.data.enabled;
      autoForm.value.mode = r.data.mode === 'interval' ? 'interval' : 'daily';
      autoForm.value.intervalHours = Number(r.data.intervalHours) || 6;
      autoForm.value.autoSync = !!r.data.autoSync;
      if (r.data.time) autoTime.value = String(r.data.time);
    }
  } catch { /* ignore */ }
}

/**
 * 立即写入后端配置（不走「保存设置」按钮，避免用户忘记保存）。
 * 同时把值同步回父组件的 scan 配置对象，防止之后点「保存设置」把自动扫描配置覆盖回去。
 */
async function applyAutoConfig(): Promise<void> {
  if (!hasApi || !api.scan?.autoConfig) return;
  const time = /^\d{1,2}:\d{2}$/.test(autoTime.value) ? autoTime.value : '03:00';
  const patch = {
    enabled: autoForm.value.enabled,
    mode: autoForm.value.mode,
    time,
    intervalHours: autoForm.value.intervalHours,
    autoSync: autoForm.value.autoSync,
  };
  try {
    const r: any = await api.scan.autoConfig(patch);
    if (r?.ok && r.data) autoStatus.value = r.data;
  } catch (e: any) {
    ElMessage.error('保存自动扫描设置失败：' + (e?.message || e));
    return;
  }
  // 同步回父组件持有的 ScanConfig，避免「保存设置」时回写旧值
  try {
    props.scan.AutoScanEnabled = patch.enabled;
    props.scan.AutoScanMode = patch.mode;
    props.scan.AutoScanTime = patch.time;
    props.scan.AutoScanIntervalHours = patch.intervalHours;
    props.scan.AutoScanAutoSync = patch.autoSync;
  } catch { /* ignore */ }
}

async function runAutoNow(): Promise<void> {
  if (!hasApi || !api.scan?.autoRun) return;
  autoRunning.value = true;
  pushLog('自动扫描：立即执行');
  try {
    const r: any = await api.scan.autoRun();
    if (r?.ok) {
      ElMessage.success('后台扫描已启动，可在「任务面板」查看进度');
      if (r.data) autoStatus.value = r.data;
    } else {
      ElMessage.error('启动失败：' + (r?.error || '未知错误'));
    }
  } catch (e: any) {
    ElMessage.error('启动异常：' + (e?.message || e));
  } finally {
    autoRunning.value = false;
    void loadAutoStatus();
    void loadFolders();
  }
}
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
  const prev = paths.value.slice();
  try {
    const r: any = await api.db.update(dbId.value, { ScanPath: paths.value.slice() });
    if (!r?.ok) { ElMessage.error('保存失败：' + (r?.error || '未知错误')); return; }
    const db = databases.value.find(d => d.DBId === dbId.value);
    if (db) db.ScanPath = JSON.stringify(paths.value);
    dirty.value = false;
    pushLog(`已保存扫描目录：共 ${paths.value.length} 条`);
    ElMessage.success('扫描目录已保存到数据库');
    // 【复盘修复】从配置里移除的目录，同步清掉 common_scan_folders 里的残留记录
    //（否则其 AutoScan=1 标记还在，自动扫描到点仍会去扫已移除的目录）
    const removed = prev.filter(p => !paths.value.includes(p));
    for (const f of removed) {
      try { await api.scan.folderRemove({ dbId: dbId.value, folder: f }); } catch { /* 单条失败继续 */ }
    }
    if (removed.length) {
      ElMessage.info(`已同步移除 ${removed.length} 个目录的扫描记录`);
      void loadFolders();
      void loadAutoFolders();
      void loadAutoStatus();
    }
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

onMounted(() => {
  void loadDatabases();
  void loadAutoStatus();
  // 后台自动扫描的状态（开始/结束/配置变更）由主进程推送，实时更新「下次运行」
  try {
    offAuto = api.scan?.onAutoStatus?.((s: any) => {
      if (!s) return;
      autoStatus.value = s;
      autoForm.value.enabled = !!s.enabled;
      autoForm.value.mode = s.mode === 'interval' ? 'interval' : 'daily';
      autoForm.value.intervalHours = Number(s.intervalHours) || 6;
      autoForm.value.autoSync = !!s.autoSync;
      if (s.time) autoTime.value = String(s.time);
    }) || null;
  } catch { offAuto = null; }
  // 扫描任务完成（成功/失败/取消）后刷新目录列表，让「上次扫描」时间实时更新
  try {
    offComplete = api.scan?.onComplete?.(() => { void loadFolders(); void loadAutoStatus(); }) || null;
  } catch { offComplete = null; }
});

onBeforeUnmount(() => {
  try { offAuto?.(); } catch { /* ignore */ }
  try { offComplete?.(); } catch { /* ignore */ }
  offAuto = null;
  offComplete = null;
});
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
.err-text { color: var(--el-color-danger); font-weight: 500; }
.muted { font-size: 12px; color: var(--window-muted-fg); }
</style>
