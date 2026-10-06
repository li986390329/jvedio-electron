<!--
  设置页 · 影片扫描数据源
  ------------------------------------------------------------
  一个库（数据库）的扫描源管理，按用途分成四个区块，避免功能重复：
    ① 扫描目录   ：唯一的目录管理入口。合并了原先「扫描目录(配置)」与「已扫描目录(历史)」
                    两张表 —— 两者本就是同一批路径，分开维护会出现「这边删了那边还在」
                    以及两套「开启自动 / 重扫 / 移除」按钮。现在以路径为主键合并，
                    历史信息（上次扫描/结果/次数）作为列展示。
    ② 库操作     ：整库级别的动作（扫描新增 / 全量重扫 / 补全 / 清理 / 校验）+ 操作日志。
    ③ 识别选项   ：全局扫描识别开关（属 ScanConfig，需点右上角「保存设置」）。
    ④ 自动扫描   ：定时策略，作用于 ① 中打开了「自动」开关的目录。
  目录配置写入库表 app_databases.ScanPath，扫描任务直接读取。
-->
<template>
  <div class="panel">
    <div class="panel-head">
      <p class="desc">
        配置该库从哪些目录扫描影片，并可随时对目录或整库发起扫描。
        目录会写入库表 <code>app_databases.ScanPath</code>，扫描任务直接读取。
      </p>
      <el-button :icon="Refresh" :loading="loading" @click="loadDatabases">刷新库列表</el-button>
    </div>

    <!-- 目标库 + 概要 -->
    <div class="db-bar">
      <span class="lbl">目标数据库</span>
      <el-select v-model="dbId" placeholder="选择要管理目录的库" style="width:280px" @change="onDbChange">
        <el-option
          v-for="d in databases"
          :key="d.DBId"
          :label="`${d.Name}（${d.Count || 0} 条）`"
          :value="d.DBId" />
      </el-select>
      <span v-if="!databases.length" class="muted">暂无数据库，请先到启动页创建</span>
      <div class="spacer" />
      <div v-if="dbId" class="stats">
        <span class="stat">目录 <b>{{ dirRows.length }}</b></span>
        <span class="stat">自动 <b>{{ autoCount }}</b></span>
        <span class="stat">上次扫描 <b>{{ lastScanText }}</b></span>
      </div>
    </div>

    <el-tabs v-model="tab" class="src-tabs">
      <!-- ===== ① 扫描目录 ===== -->
      <el-tab-pane :label="`扫描目录（${dirRows.length}）`" name="dirs">
        <div class="toolbar">
          <el-button size="small" :icon="Plus" @click="startAdd">手动添加</el-button>
          <el-button size="small" :icon="FolderOpened" @click="pickOne">浏览…</el-button>
          <el-button size="small" type="primary" :icon="FolderOpened" @click="pickMulti">选择多个目录</el-button>
          <el-divider direction="vertical" />
          <el-button size="small" :icon="Check" :disabled="!dbId || !selectedPaths.length" @click="setAuto(true)">
            开启自动<template v-if="selectedPaths.length">（{{ selectedPaths.length }}）</template>
          </el-button>
          <el-button size="small" :icon="CircleClose" :disabled="!dbId || !selectedPaths.length" @click="setAuto(false)">
            关闭自动
          </el-button>
          <el-button
            size="small" :icon="RefreshRight" :loading="rescanning"
            :disabled="!dbId || !selectedPaths.length" @click="rescanSelected">
            重扫选中
          </el-button>
          <el-button size="small" type="danger" plain :icon="Delete" :disabled="!dbId || !selectedPaths.length" @click="removeSelected">
            移除
          </el-button>
          <div class="spacer" />
          <el-button size="small" :icon="Refresh" :loading="foldersLoading" @click="loadFolders">刷新</el-button>
          <el-button size="small" type="success" :icon="Check" :disabled="!dbId || !dirty" :loading="saving" @click="() => savePaths(true)">
            {{ dirty ? '保存目录' : '已保存' }}
          </el-button>
        </div>
        <div class="hint">
          「自动」开关决定该目录是否参与定时自动扫描；勾选多行后可批量开启/关闭、重扫或移除。
          增删目录后需点「保存目录」写入库表（移除操作会自动保存）。
        </div>

        <el-table
          ref="pathTableRef"
          :data="dirRows"
          :row-key="(r: DirRow) => r.path"
          size="small" border stripe empty-text="暂无扫描目录，请点击上方按钮添加"
          max-height="420"
          @selection-change="onSelectionChange">
          <el-table-column type="selection" width="42" />
          <el-table-column type="index" label="#" width="50" align="center" />
          <el-table-column label="目录路径" min-width="320">
            <template #default="{ row }">
              <el-input
                v-if="editingPath === row.path"
                v-model="editingValue"
                size="small"
                @keyup.enter="confirmEdit" />
              <template v-else>
                <span class="path-text" :title="row.path">{{ row.path }}</span>
                <el-tag v-if="!row.inConfig" size="small" type="warning" effect="plain" class="row-tag">仅历史记录</el-tag>
                <el-tag v-if="row.exists === false" size="small" type="danger" effect="plain" class="row-tag">目录不存在</el-tag>
              </template>
            </template>
          </el-table-column>
          <el-table-column label="上次扫描" width="150" align="center">
            <template #default="{ row }">
              <el-tag v-if="!row.lastScan" size="small" type="info" effect="plain">未扫描</el-tag>
              <el-tooltip v-else-if="row.lastTip" placement="top" :content="row.lastTip">
                <span>{{ row.lastScan }}</span>
              </el-tooltip>
              <span v-else>{{ row.lastScan }}</span>
            </template>
          </el-table-column>
          <el-table-column label="结果" width="88" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.lastStatus" size="small" :type="statusTagType(row.lastStatus)" effect="plain">
                {{ statusText(row.lastStatus) }}
              </el-tag>
              <span v-else class="muted">—</span>
            </template>
          </el-table-column>
          <el-table-column label="次数" width="64" align="center">
            <template #default="{ row }">{{ row.scanCount }}</template>
          </el-table-column>
          <el-table-column label="自动扫描" width="86" align="center">
            <template #default="{ row }">
              <el-switch
                :model-value="row.auto"
                :disabled="!dbId"
                @change="(v: any) => onPathAutoChange(row.path, !!v)" />
            </template>
          </el-table-column>
          <el-table-column label="操作" width="170" align="center">
            <template #default="{ row }">
              <template v-if="editingPath === row.path">
                <el-button size="small" type="primary" link @click="confirmEdit">保存</el-button>
                <el-button size="small" link @click="cancelEdit">取消</el-button>
              </template>
              <template v-else>
                <el-button
                  v-if="row.inConfig" size="small" type="primary" link :icon="EditPen"
                  @click="beginEdit(row.path)">编辑</el-button>
                <el-button size="small" type="primary" link :icon="RefreshRight" @click="rescanFolder(row.path)">重扫</el-button>
                <el-button size="small" type="danger" link :icon="Delete" @click="removeDirs([row.path])">移除</el-button>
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
      </el-tab-pane>

      <!-- ===== ② 库操作 ===== -->
      <el-tab-pane label="库操作" name="ops">
        <div class="hint">以下动作作用于「目标数据库」整个库，扫描类任务在后台执行，进度可在底部任务面板查看。</div>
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
        <div class="log-head">
          <span>操作日志</span>
          <el-button v-if="log.length" size="small" text @click="clearLog">清空</el-button>
        </div>
        <div class="log-box">
          <template v-if="log.length">
            <div v-for="(l, i) in log.slice(-30)" :key="i" class="log-line">
              <span class="log-time">{{ l.time }}</span><span>{{ l.text }}</span>
            </div>
          </template>
          <span v-else class="muted">暂无操作记录</span>
        </div>
      </el-tab-pane>

      <!-- ===== ③ 识别选项 ===== -->
      <el-tab-pane label="识别选项" name="options">
        <div class="hint">全局设置，作用于所有库的扫描；需点击页面右上角「保存设置」才会写入。</div>
        <el-form label-width="180px" class="form">
          <el-form-item label="启动时自动扫描"><el-switch v-model="scan.ScanOnStartUp" /></el-form-item>
          <el-form-item label="识别 VID / 番号"><el-switch v-model="scan.FetchVID" /></el-form-item>
          <el-form-item label="扫描 NFO 文件"><el-switch v-model="scan.ScanNfo" /></el-form-item>
          <el-form-item label="扫描后加载数据"><el-switch v-model="scan.LoadDataAfterScan" /></el-form-item>
          <el-form-item label="最小文件大小 (MB)">
            <el-input-number v-model="scan.MinFileSize" :min="0" :max="4096" style="width:160px" />
          </el-form-item>
        </el-form>
      </el-tab-pane>

      <!-- ===== ④ 自动扫描 ===== -->
      <el-tab-pane label="自动扫描" name="auto">
        <div class="toolbar">
          <el-tag v-if="autoStatus?.running" size="small" type="primary" effect="dark">正在扫描…</el-tag>
          <el-tag v-else-if="autoStatus?.enabled" size="small" type="success" effect="plain">
            下次：{{ nextRunText }}
          </el-tag>
          <el-tag v-else size="small" type="info" effect="plain">未启用</el-tag>
          <div class="spacer" />
          <el-button type="primary" size="small" :icon="RefreshRight" :loading="autoRunning" :disabled="!autoForm.enabled" @click="runAutoNow">
            立即扫描
          </el-button>
        </div>
        <div class="hint">
          仅扫描「扫描目录」中打开了「自动」开关的条目（当前 {{ autoStatus?.folderCount ?? autoCount }} 个）。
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
          <el-form-item v-if="autoStatus?.lastRunAt" label="上次执行">
            <span class="muted">
              {{ formatTime(autoStatus.lastRunAt) }}
              <template v-if="autoStatus.lastResult"> · {{ autoStatus.lastResult }}</template>
              <template v-if="autoStatus.lastError"> · <b class="err-text">{{ autoStatus.lastError }}</b></template>
            </span>
          </el-form-item>
        </el-form>
      </el-tab-pane>
    </el-tabs>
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

/** 目录行：以路径为主键，把「配置目录」与「历史记录」合并成一份数据 */
interface DirRow {
  path: string;
  /** 是否在库表 ScanPath 配置中（false = 只剩历史记录，曾经扫过但未再配置） */
  inConfig: boolean;
  hasHistory: boolean;
  /** 目录在磁盘上是否还存在（仅历史记录会带回该字段） */
  exists: boolean | null;
  lastScan: string;
  lastTip: string;
  scanCount: number;
  lastStatus: string;
  auto: boolean;
}

const tab = ref<string>('dirs');

const databases = ref<DbRow[]>([]);
const dbId = ref<number>(0);
const paths = ref<string[]>([]);
const dirty = ref(false);
const saving = ref(false);
const loading = ref(false);
const log = ref<{ time: string; text: string }[]>([]);

const adding = ref(false);
const addValue = ref('');
/** 正在编辑的目录（用路径而非下标定位：合并表后下标不再稳定对应配置数组） */
const editingPath = ref<string>('');
const editingValue = ref('');

const autoFolderSet = ref<Set<string>>(new Set());
const pathTableRef = ref<any>(null);
/** 合并表中已勾选的目录路径 */
const selectedPaths = ref<string[]>([]);
const rescanning = ref(false);

function onSelectionChange(rows: DirRow[]): void { selectedPaths.value = (rows || []).map(r => r.path); }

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
    // 同步历史行字段，避免两处状态不一致
    const row = scannedFolders.value.find(x => x.Folder === folder);
    if (row) row.AutoScan = auto ? 1 : 0;
    void loadAutoStatus();
  } catch (e: any) {
    ElMessage.error('设置异常：' + (e?.message || e));
  }
}

/** 勾选多行后批量开启/关闭自动扫描 */
async function setAuto(auto: boolean): Promise<void> {
  if (!hasApi || !dbId.value || !selectedPaths.value.length) return;
  const folders = selectedPaths.value.slice();
  try {
    const r: any = await api.scan.folderAuto({ dbId: dbId.value, folders, auto });
    if (!r?.ok) { ElMessage.error('设置失败：' + (r?.error || '未知错误')); return; }
    const next = new Set(autoFolderSet.value);
    for (const f of folders) { if (auto) next.add(f); else next.delete(f); }
    autoFolderSet.value = next;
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

function pushLog(text: string): void {
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  log.value.push({ time: `${p(n.getHours())}:${p(n.getMinutes())}:${p(n.getSeconds())}`, text });
}
function clearLog(): void { log.value = []; }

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
  editingPath.value = '';
  adding.value = false;
  selectedPaths.value = [];
  void loadFolders();
  void loadAutoFolders();
}

function onDbChange(id: number): void {
  if (dirty.value) {
    ElMessageBox.confirm('当前目录有未保存的修改，切换库会丢失，是否继续？', '提示', { type: 'warning' })
      .then(() => applyDb(databases.value.find(d => d.DBId === id)))
      .catch(() => { /* 取消：保持当前选择不变 */ });
    return;
  }
  applyDb(databases.value.find(d => d.DBId === id));
}

/* ---------- 目录增删改（写配置数组，点「保存目录」才落库） ---------- */
function startAdd(): void { adding.value = true; addValue.value = ''; }
function confirmAdd(): void {
  const v = addValue.value.trim();
  if (v && !paths.value.includes(v)) paths.value.push(v);
  adding.value = false;
  addValue.value = '';
  dirty.value = true;
}
function beginEdit(p: string): void {
  editingPath.value = p;
  editingValue.value = p;
}
function confirmEdit(): void {
  const old = editingPath.value;
  if (!old) return;
  const v = editingValue.value.trim();
  if (v && v !== old) {
    const i = paths.value.indexOf(old);
    if (i >= 0 && !paths.value.includes(v)) paths.value[i] = v;
    dirty.value = true;
  }
  editingPath.value = '';
}
function cancelEdit(): void { editingPath.value = ''; }

/* ---------- 已扫描目录历史 ---------- */
interface ScannedFolder {
  Id: number; DBId: number; Folder: string; FirstScanDate: string; LastScanDate: string;
  ScanCount: number; VideoCount: number; FileCount: number;
  AutoScan?: number; LastScanStatus?: string; LastNewAdded?: number;
  LastFileCount?: number; LastDurationMs?: number; Exists?: boolean;
}

const scannedFolders = ref<ScannedFolder[]>([]);
const foldersLoading = ref(false);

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
function lastScanTip(f: ScannedFolder): string {
  const parts: string[] = [];
  if (f.LastFileCount != null) parts.push(`发现 ${f.LastFileCount} 个文件`);
  if (f.LastNewAdded != null) parts.push(`新增 ${f.LastNewAdded}`);
  if (f.LastDurationMs) parts.push(`耗时 ${(f.LastDurationMs / 1000).toFixed(1)}s`);
  return parts.join('，') || `状态：${statusText(f.LastScanStatus)}`;
}

/**
 * 合并后的唯一目录列表：配置目录 + 仅存在于历史的目录。
 * 配置目录优先，历史信息作为附加列，避免两张表各自维护一套状态。
 */
const dirRows = computed<DirRow[]>(() => {
  const hist = new Map<string, ScannedFolder>();
  for (const f of scannedFolders.value) hist.set(f.Folder, f);
  const out = new Map<string, DirRow>();

  const build = (p: string, h: ScannedFolder | undefined, inConfig: boolean): DirRow => ({
    path: p,
    inConfig,
    hasHistory: !!h,
    exists: h?.Exists ?? null,
    lastScan: h?.LastScanDate || '',
    lastTip: h ? lastScanTip(h) : '',
    scanCount: Number(h?.ScanCount || 0),
    lastStatus: h?.LastScanStatus || '',
    auto: autoFolderSet.value.has(p) || Number(h?.AutoScan) === 1,
  });

  for (const p of paths.value) out.set(p, build(p, hist.get(p), true));
  for (const [p, h] of hist) if (!out.has(p)) out.set(p, build(p, h, false));
  return [...out.values()];
});

const autoCount = computed(() => dirRows.value.filter(r => r.auto).length);
const lastScanText = computed(() => {
  let latest = '';
  for (const f of scannedFolders.value) {
    const d = f.LastScanDate || '';
    if (d && d > latest) latest = d;
  }
  return latest || '—';
});

/* ---------- 重扫 / 移除 ---------- */
async function rescanSelected(): Promise<void> {
  if (!dbId.value) { ElMessage.warning('请先选择数据库'); return; }
  const folders = selectedPaths.value.filter(Boolean);
  if (!folders.length) { ElMessage.warning('请先勾选要重扫的目录'); return; }
  rescanning.value = true;
  pushLog(`重新扫描 ${folders.length} 个目录：${folders.join(' | ')}`);
  try {
    const r: any = await api.scan.start({ dbId: dbId.value, scanType: 'byId', paths: folders, reScan: true });
    if (r?.ok) {
      ElMessage.success(`已启动 ${folders.length} 个目录的扫描，可在「任务面板」查看进度`);
      pathTableRef.value?.clearSelection?.();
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
  await removeDirs(selectedPaths.value.slice());
}

/**
 * 移除目录：从配置中删除 + 清除历史记录 + 取消自动标记，三者一次做完，
 * 不再需要分别到两张表里各点一次「移除」。
 */
async function removeDirs(list: string[]): Promise<void> {
  if (!dbId.value || !list.length) return;
  try {
    await ElMessageBox.confirm(
      `确认移除 ${list.length} 个目录？\n将从扫描配置中删除并清除其扫描记录，不会删除磁盘上的任何文件。`,
      '移除目录', { type: 'warning', confirmButtonText: '确认移除', cancelButtonText: '取消' }
    );
  } catch { return; }

  const set = new Set(list);
  paths.value = paths.value.filter(p => !set.has(p));
  dirty.value = true;
  for (const f of list) {
    try { await api.scan.folderRemove({ dbId: dbId.value, folder: f }); } catch { /* 单条失败继续 */ }
  }
  scannedFolders.value = scannedFolders.value.filter(f => !set.has(f.Folder));
  const next = new Set(autoFolderSet.value);
  for (const f of list) next.delete(f);
  autoFolderSet.value = next;
  selectedPaths.value = selectedPaths.value.filter(p => !set.has(p));
  ElMessage.success(`已移除 ${list.length} 个目录`);
  pushLog(`移除目录：${list.join(' | ')}`);
  // 自动落库，避免「面板上没了、库里还在」
  await savePaths(false);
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

/* ---------- 整库操作 ---------- */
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

/** 目录配置落库；notify=false 时静默保存（用于移除目录后自动同步，不再弹提示） */
async function savePaths(notify: boolean): Promise<boolean> {
  if (!dbId.value) { if (notify) ElMessage.warning('请先选择数据库'); return false; }
  if (!hasApi) { if (notify) ElMessage.warning('当前环境不支持保存'); return false; }
  saving.value = true;
  try {
    const r: any = await api.db.update(dbId.value, { ScanPath: paths.value.slice() });
    if (!r?.ok) { if (notify) ElMessage.error('保存失败：' + (r?.error || '未知错误')); return false; }
    const db = databases.value.find(d => d.DBId === dbId.value);
    if (db) db.ScanPath = JSON.stringify(paths.value);
    dirty.value = false;
    pushLog(`已保存扫描目录：共 ${paths.value.length} 条`);
    if (notify) ElMessage.success('扫描目录已保存到数据库');
    return true;
  } catch (e: any) {
    if (notify) ElMessage.error('保存异常：' + (e?.message || e));
    return false;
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
.panel { display: flex; flex-direction: column; gap: var(--sp-1); }
.panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--sp-4); }
.panel-head h3 { margin: 0 0 4px; font-size: var(--fs-lg); font-weight: var(--fw-semibold); }
.panel-head .desc { margin: 0; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }
.panel-head code { background: var(--el-fill-color-light); padding: 1px 5px; border-radius: 4px; }

/* 目标库 + 概要：常驻显示，切换分区不影响 */
.db-bar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  margin-top: 12px; padding: 10px 12px;
  background: var(--sidebar-bg); border-radius: 8px;
}
.db-bar .lbl { font-size: var(--fs-base); color: var(--window-sub-fg); flex-shrink: 0; }
.spacer { flex: 1; }
.stats { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.stat { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.stat b { color: var(--window-fg); font-weight: var(--fw-semibold); margin-left: 2px; }

.src-tabs { margin-top: 14px; }
.src-tabs :deep(.el-tabs__header) { margin-bottom: 12px; }
.form { max-width: 820px; }

.toolbar { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin-bottom: 8px; }
.hint { font-size: var(--fs-sm); color: var(--window-muted-fg); margin-bottom: 8px; line-height: 1.6; }
.path-text { font-family: Consolas, Menlo, monospace; font-size: var(--fs-sm); word-break: break-all; }
.row-tag { margin-left: 6px; }
.add-row { display: flex; gap: var(--sp-2); margin-top: 10px; max-width: 820px; }
.ops { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.verify-box {
  margin-top: 12px; font-size: var(--fs-sm); color: var(--window-fg);
  background: var(--sidebar-bg); border-radius: 8px; padding: 8px 12px; max-width: 820px;
}
.verify-box .ok { color: var(--el-color-success); }
.verify-box .warn { color: var(--el-color-danger); }
.log-head {
  display: flex; align-items: center; justify-content: space-between;
  margin-top: 18px; font-size: var(--fs-base); font-weight: var(--fw-semibold);
}
.log-box {
  margin-top: 6px; max-height: 180px; overflow-y: auto;
  background: var(--el-fill-color-light); border-radius: 6px; padding: 8px 12px;
  font-family: Consolas, Menlo, monospace; font-size: var(--fs-sm); max-width: 820px;
}
.log-line { line-height: 1.7; }
.log-time { color: var(--el-color-primary); margin-right: 8px; }
.err-text { color: var(--el-color-danger); font-weight: 500; }
.muted { font-size: var(--fs-sm); color: var(--window-muted-fg); }
</style>
