<!--
  启动页 StartUpView（对齐 WindowStartUp.xaml）
  02-主界面重构.md §B10
  尺寸：800×400，最小500
  功能：
    - 加载中 Tab：Logo + Loading + 取消
    - 选择数据库 Tab：左侧 SidePanel（Logo+版本+DataType 切换）
                        右侧：搜索+新建+刷新+列表+恢复
-->
<template>
  <div class="startup-root">
    <!-- ===== 环境光：极缓慢漂移的柔和光斑，营造空间层次（不拦截交互） ===== -->
    <div class="ambient" aria-hidden="true">
      <span class="orb orb-a" />
      <span class="orb orb-b" />
      <span class="orb orb-c" />
    </div>

    <!-- ===== 自定义窗口标题栏（无边框模式） ===== -->
    <TitleBar title="Jvedio · 启动" />
    <div class="startup-window">
      <!-- ===== 左侧 SidePanel ===== -->
      <aside class="startup-side">
        <div class="brand">
          <div class="logo-mark">
            <el-icon :size="30"><VideoPlay /></el-icon>
            <span class="logo-sheen" aria-hidden="true" />
          </div>
          <div class="brand-text">
            <h1 class="wordmark">Jvedio</h1>
            <p class="ver">v{{ appStore.appVersion }}<span class="dot">·</span>Electron</p>
          </div>
        </div>

        <p class="side-label">数据形态</p>
        <div class="segmented" role="group" aria-label="数据类型">
          <span class="seg-thumb" :class="{ right: dataType === 1 }" aria-hidden="true" />
          <button type="button" class="seg-item" :class="{ active: dataType === 0 }" @click="dataType = 0">
            <el-icon><Film /></el-icon><span>视频</span>
          </button>
          <button type="button" class="seg-item" :class="{ active: dataType === 1 }" @click="dataType = 1">
            <el-icon><Picture /></el-icon><span>图片</span>
          </button>
        </div>

        <div class="side-foot">
          <div class="foot-row"><span class="k">媒体库</span><span class="v">{{ dbStore.databases.length }}</span></div>
          <div class="foot-row"><span class="k">数据总量</span><span class="v">{{ totalCount }}</span></div>
        </div>
      </aside>

      <section class="startup-main">
        <!-- 顶部：Tab + 操作 -->
        <div class="top-bar">
          <div class="tabs" role="tablist">
            <span class="tab-ink" :class="{ right: activeTab === 'loading' }" aria-hidden="true" />
            <button type="button" class="tab" :class="{ active: activeTab === 'select' }"
              role="tab" :aria-selected="activeTab === 'select'" @click="activeTab = 'select'">
              选择数据库
            </button>
            <button type="button" class="tab" :class="{ active: activeTab === 'loading' }"
              role="tab" :aria-selected="activeTab === 'loading'" @click="activeTab = 'loading'">
              <el-icon :class="{ spin: activeTab === 'loading' }"><Loading /></el-icon>加载中
            </button>
          </div>

          <div v-if="activeTab === 'select'" class="top-actions">
            <div class="search">
              <el-icon class="search-ic"><Search /></el-icon>
              <input v-model="searchText" class="search-input" type="text" placeholder="搜索库名称" spellcheck="false" />
              <button v-if="searchText" type="button" class="search-clear" aria-label="清除搜索" @click="searchText = ''">
                <el-icon><Close /></el-icon>
              </button>
            </div>
            <button type="button" class="icon-btn" title="刷新库列表" @click="reload">
              <el-icon :class="{ spin: dbStore.loading }"><Refresh /></el-icon>
            </button>
            <button type="button" class="btn-primary" @click="showCreate = true">
              <el-icon><Plus /></el-icon><span>新建库</span>
            </button>
          </div>
        </div>

        <!-- ===== Tab: 选择数据库 ===== -->
        <div v-show="activeTab === 'select'" class="tab-panel select-panel">
          <div v-if="dbStore.loading" class="state-center">
            <div class="load-ring" />
            <p>正在加载库列表…</p>
          </div>

          <template v-else>
            <div class="list-head">
              <div class="head-title">
                <h2>媒体库</h2>
                <span class="head-count">{{ filteredDatabases.length }}</span>
              </div>
              <div class="switch-line">
                <el-switch v-model="showHide" size="small" />
                <span>显示已隐藏</span>
              </div>
            </div>

            <el-scrollbar class="db-scroll">
              <div v-if="filteredDatabases.length === 0" class="state-center empty">
                <div class="empty-mark"><el-icon :size="26"><FolderOpened /></el-icon></div>
                <h3>还没有媒体库</h3>
                <p>创建第一个库，开始整理你的媒体文件</p>
                <button type="button" class="btn-primary" @click="showCreate = true">
                  <el-icon><Plus /></el-icon><span>新建库</span>
                </button>
              </div>
              <div v-else class="db-grid">
                <article
                  v-for="(db, i) in filteredDatabases" :key="db.DBId"
                  class="db-card ds-enter"
                  :class="{ active: dbStore.currentDbId === db.DBId }"
                  :style="{ '--i': i }"
                  @click="dbStore.selectDatabase(db.DBId)"
                  @dblclick="confirmAndEnter(db)">
                  <div class="db-top">
                    <div class="db-ico" :class="db.DataType === 1 ? 'is-pic' : 'is-vid'">
                      <el-icon :size="18"><Picture v-if="db.DataType === 1" /><Film v-else /></el-icon>
                    </div>
                    <div class="db-menu" @click.stop>
                      <el-dropdown trigger="click" @command="(cmd:any)=>onDbMenu(cmd,db)">
                        <button type="button" class="icon-btn sm" aria-label="更多操作">
                          <el-icon><MoreFilled /></el-icon>
                        </button>
                        <template #dropdown>
                          <el-dropdown-menu>
                            <el-dropdown-item command="open">打开</el-dropdown-item>
                            <el-dropdown-item command="rename">重命名</el-dropdown-item>
                            <el-dropdown-item command="hide">{{ db.Hide===1 ? '取消隐藏' : '隐藏' }}</el-dropdown-item>
                            <el-dropdown-item command="delete" divided>
                              <span style="color:var(--fg-danger)">删除</span>
                            </el-dropdown-item>
                          </el-dropdown-menu>
                        </template>
                      </el-dropdown>
                    </div>
                  </div>

                  <h3 class="db-name text-ellipsis">
                    {{ db.Name }}
                    <span v-if="db.Hide === 1" class="db-hidden">已隐藏</span>
                  </h3>

                  <div class="db-count"><b>{{ db.Count }}</b><span>条</span></div>

                  <div class="db-foot">
                    <span class="db-date">
                      {{ db.CreateDate?.slice(0, 10) || '—' }}
                      <span class="db-sep">·</span>{{ db.DataType === 1 ? '图片' : '视频' }}
                    </span>
                    <span class="db-hint">双击进入</span>
                  </div>
                </article>
              </div>
            </el-scrollbar>

            <!-- 底部操作 -->
            <div class="bottom-bar">
              <button type="button" class="btn-ghost" @click="openRestore">
                <el-icon><RefreshLeft /></el-icon><span>恢复旧版数据</span>
              </button>
              <span class="flex-1" />
              <button type="button" class="btn-ghost" @click="goSettings">设置</button>
              <button type="button" class="btn-cta" :disabled="dbStore.currentDbId === 0" @click="enterMain">
                <span>进入主界面</span><el-icon><Right /></el-icon>
              </button>
            </div>
          </template>
        </div>

        <!-- ===== Tab: 加载中 ===== -->
        <div v-show="activeTab === 'loading'" class="tab-panel loading-panel">
          <div class="load-ring lg" />
          <p class="load-phase">{{ loadingPhase < phases.length ? phases[loadingPhase] : '准备完成' }}</p>
          <div class="load-track">
            <div class="load-fill" :style="{ width: Math.round((Math.min(loadingPhase, phases.length) / phases.length) * 100) + '%' }" />
          </div>
          <button type="button" class="btn-ghost" style="margin-top:28px"
            @click="activeTab='select'" :disabled="loadingPhase < phases.length">
            {{ loadingPhase < phases.length ? '取消' : '返回选择' }}
          </button>
        </div>
      </section>
    </div>

    <!-- ===== 新建数据库 Dialog ===== -->
    <el-dialog v-model="showCreate" title="新建数据库" width="520px" @closed="resetCreateForm">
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
          <div class="scan-path-edit">
            <el-tag v-for="(p, i) in createForm.ScanPathList" :key="i" closable style="margin:0 6px 6px 0"
              @close="createForm.ScanPathList.splice(i,1)">
              {{ p }}
            </el-tag>
            <el-input
              v-if="editingPath !== null" v-model="editingPath" size="small" style="width:280px;margin-bottom:6px"
              @keyup.enter="submitEditingPath"
              @blur="submitEditingPath" placeholder="输入路径后回车" />
            <el-button text type="primary" size="small" :icon="Plus" @click="onAddScanPath">添加路径</el-button>
            <el-button text size="small" style="margin-left:8px" :icon="FolderOpened" @click="onPickScanDir">浏览...</el-button>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showCreate = false">取消</el-button>
        <el-button type="primary" :disabled="!createForm.Name.trim()" @click="doCreate">创建</el-button>
      </template>
    </el-dialog>

    <!-- ===== 恢复旧版数据 Dialog ===== -->
    <el-dialog v-model="showRestore" title="恢复旧版 Jvedio 数据" width="600px">
      <el-alert type="warning" show-icon :closable="false" style="margin-bottom:16px"
        title="恢复说明"
        :description="['自动查找旧版默认目录（如 %APPDATA%/Jvedio）中的 app_datas.sqlite。',
                       '可点击“选择文件”手动指定旧版数据库文件。'].join('\n')" />
      <el-space direction="vertical" style="width:100%">
        <!-- 模式选择 -->
        <el-radio-group v-model="restoreForm.mode" :disabled="restoreRunning">
          <el-radio value="clean">清洗迁移（推荐）</el-radio>
          <el-radio value="full">完整恢复（旧）</el-radio>
        </el-radio-group>
        <el-alert
          v-if="restoreForm.mode === 'clean'"
          type="info" :closable="false" show-icon
          title="清洗迁移（推荐）"
          description="自动识别两类旧库：①老版 Jvedio（movie/actress 表）；②已升级的同构库（metadata 等 21 表）。两者都会增量融合进「当前选中的库」：保留 VID/标题/演员/标签/来源页等信息，剔除失效本地路径与过期远程图片；有效本地路径会保留。无路径影片默认隐藏，扫描可重新按 VID 关联。" />
        <el-alert
          v-else
          type="info" :closable="false" show-icon
          title="完整恢复（旧）"
          description="直接复制旧库文件，保留全部原始数据（含可能失效的路径/图片地址），不清洗。" />
        <el-descriptions :column="1" border size="small">
          <el-descriptions-item label="datas 文件">
            <span v-if="restoreForm.datasPath" class="path-text">{{ restoreForm.datasPath }}</span>
            <span v-else style="color:var(--el-text-color-secondary)">未选择</span>
          </el-descriptions-item>
          <el-descriptions-item v-if="restoreForm.mode === 'full'" label="configs 文件（可选）">
            <span v-if="restoreForm.configsPath" class="path-text">{{ restoreForm.configsPath }}</span>
            <span v-else style="color:var(--el-text-color-secondary)">未选择</span>
          </el-descriptions-item>
        </el-descriptions>
        <div>
          <el-button :icon="Search" @click="onAutoDetectLegacy">自动检测</el-button>
          <el-button :icon="FolderOpened" style="margin-left:8px" @click="onPickLegacyDatas">选择 datas 文件...</el-button>
          <el-button v-if="restoreForm.mode === 'full'" :icon="Document" style="margin-left:8px" @click="onPickLegacyConfigs">选择 configs 文件...</el-button>
        </div>
        <el-progress v-if="restoreRunning" :percentage="restoreProgress" :status="restoreProgress===100?'success':undefined" />
        <el-alert v-if="restoreResult" :type="restoreResult.ok ? 'success' : 'error'" :closable="false" show-icon
          :title="restoreResult.ok ? '操作成功' : '操作失败'" :description="restoreResult.message" />
      </el-space>
      <template #footer>
        <el-button @click="showRestore = false" :disabled="restoreRunning">取消</el-button>
        <el-button type="primary" @click="doRestoreLegacy" :disabled="restoreRunning || !restoreForm.datasPath" :loading="restoreRunning">
          {{ restoreRunning ? '恢复中...' : '开始恢复' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  VideoPlay, Film, Picture, FolderOpened, Loading, Search, Refresh,
  Plus, Close, MoreFilled, Right, RefreshLeft, Document
} from '@element-plus/icons-vue';
import { useAppStore } from '@/stores/app.store';
import { useDatabaseStore } from '@/stores/database.store';
import { useApi, toPlain } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';
import TitleBar from '@/components/layout/TitleBar.vue';
import type { AppDatabase } from '@/types/database';

const router = useRouter();
const appStore = useAppStore();
const dbStore = useDatabaseStore();
const { api, hasApi } = useApi();

/* ---------- 左侧 / 顶部 ---------- */
const activeTab = ref<'select' | 'loading'>('select');
const dataType = ref(0);  // 0=视频 1=图片
const searchText = ref('');
const showHide = ref(false);

const phases = ['检查数据库文件...', '加载配置...', '加载元数据缓存...', '准备界面...'];
const loadingPhase = ref(phases.length);

/* ---------- 数据库列表 ---------- */
const filteredDatabases = computed(() => {
  const all = showHide.value ? dbStore.databases : dbStore.visibleDatabases;
  const byType = all.filter(d => d.DataType === dataType.value);
  const kw = searchText.value.trim().toLowerCase();
  return kw ? byType.filter(d => d.Name.toLowerCase().includes(kw)) : byType;
});
const totalCount = computed(() => dbStore.databases.reduce((sum, d) => sum + (d.Count || 0), 0));

async function reload(): Promise<void> {
  await dbStore.loadDatabases();
  if (dbStore.databases.length && !dbStore.currentDbId) {
    dbStore.selectDatabase(dbStore.databases[0].DBId);
  }
}

async function enterMain(): Promise<void> {
  if (dbStore.currentDbId === 0) {
    ElMessage.warning('请先选择一个数据库');
    return;
  }
  // 同步 appStore
  appStore.currentDbId = dbStore.currentDbId;
  appStore.showSoft = false;
  // 【需求：记住最近库】进入主界面前持久化当前库 ID，下次启动可自动进入
  if (hasApi && api?.config) {
    try { await api.config.set('WindowConfig.Main.CurrentDBId', dbStore.currentDbId); } catch {}
  }
  // 【性能修复】先切路由让主界面立即渲染，窗口尺寸调整改为后台并行执行。
  // 原实现先 await resizeMain() 再 router.push，导致窗口已放大但内容仍停留在启动页 3~4s。
  router.push('/main');
  if (hasApi) void api.window.resizeMain().catch(() => {});
}

function confirmAndEnter(db: AppDatabase): void {
  dbStore.selectDatabase(db.DBId);
  setTimeout(enterMain, 80);
}

function goSettings(): void {
  router.push('/settings');
}

/* ---------- 右键菜单 ---------- */
async function onDbMenu(cmd: string, db: AppDatabase): Promise<void> {
  dbStore.selectDatabase(db.DBId);
  switch (cmd) {
    case 'open':   confirmAndEnter(db); break;
    case 'rename':
      try {
        const { value } = await ElMessageBox.prompt('输入新的库名称', '重命名', {
          inputValue: db.Name, confirmButtonText: '确定', cancelButtonText: '取消',
        });
        if (value && value.trim()) {
          // 调用 update（此处简化：仅本地重命名 + 成功提示）
          db.Name = value.trim();
          ElMessage.success('已重命名');
        }
      } catch {} break;
    case 'hide':
      db.Hide = db.Hide === 1 ? 0 : 1; ElMessage.success(db.Hide ? '已隐藏' : '取消隐藏'); break;
    case 'delete':
      if (await dbStore.deleteDatabase(db.DBId)) ElMessage.success('删除成功');
      break;
  }
}

/* ---------- 新建表单 ---------- */
const showCreate = ref(false);
const createForm = ref({ Name: '', DataType: 0, ScanPathList: [] as string[] });
const editingPath = ref<string | null>(null);
function resetCreateForm(): void {
  createForm.value = { Name: '', DataType: 0, ScanPathList: [] };
  editingPath.value = null;
}
function onAddScanPath(): void {
  editingPath.value = '';
}
async function onPickScanDir(): Promise<void> {
  try {
    if (!hasApi || !api?.dialog) {
      editingPath.value = '';
      return;
    }
    const resp = await api.dialog.openDirectory({ title: '选择扫描目录' });
    if (resp?.ok && resp.data) {
      const p = resp.data as string;
      if (!createForm.value.ScanPathList.includes(p)) {
        createForm.value.ScanPathList.push(p);
      } else {
        ElMessage.info('该路径已存在');
      }
    }
  } catch (e: any) {
    ElMessage.error(`选择目录失败：${e?.message || String(e)}`);
  }
}
function submitEditingPath(): void {
  const v = editingPath.value?.trim();
  if (v && !createForm.value.ScanPathList.includes(v)) {
    createForm.value.ScanPathList.push(v);
  }
  editingPath.value = null;
}
async function doCreate(): Promise<void> {
  // 最上游第一道防线：先把 createForm（Vue ref Proxy）中的字段剥离为纯对象，
  // 再传到 store，避免后续任何链路碰到 Vue Proxy 对象
  const rawName = createForm.value.Name;
  const rawDataType = createForm.value.DataType;
  // ScanPathList 是 Vue 响应式数组 Proxy，必须做一次浅拷贝 + 深 JSON 化
  const rawScanPathList = Array.isArray(createForm.value.ScanPathList)
    ? [...createForm.value.ScanPathList]
    : [];
  const cfg = toPlain({
    Name: String(rawName || '').trim(),
    DataType: typeof rawDataType === 'number' ? rawDataType : 0,
    ScanPath: rawScanPathList,
  }) as { Name: string; ScanPath?: string | string[]; DataType?: number };
  if (import.meta.env.DEV) {
    // 开发模式下额外确认：ScanPath 已不再是 Proxy
    // eslint-disable-next-line no-console
    console.log('[StartUpView.doCreate] final cfg:', cfg,
      'ScanPath.isArray:', Array.isArray(cfg.ScanPath),
      'ScanPath[0] sample:', (cfg.ScanPath as any[])?.[0]);
  }
  const id = await dbStore.createDatabase(cfg);
  if (id) {
    ElMessage.success(`创建成功：${createForm.value.Name}`);
    dbStore.selectDatabase(id);
    showCreate.value = false;
  }
}

/* ---------- 恢复旧版数据 ---------- */
const showRestore = ref(false);
const restoreForm = ref({ datasPath: '', configsPath: '', mode: 'clean' as 'clean' | 'full' });
const restoreRunning = ref(false);
const restoreProgress = ref(0);
const restoreResult = ref<{ ok: boolean; message: string } | null>(null);

function openRestore(): void {
  restoreResult.value = null;
  showRestore.value = true;
}

async function onPickLegacyDatas(): Promise<void> {
  try {
    if (!hasApi || !api?.dialog) { ElMessage.warning('当前环境不支持文件选择'); return; }
    const resp = await api.dialog.openFile({
      title: '选择旧版 app_datas.sqlite',
      filters: [{ name: 'SQLite 数据库', extensions: ['sqlite', 'sqlite3', 'db'] }, { name: '所有文件', extensions: ['*'] }]
    });
    if (resp?.ok && resp.data) restoreForm.value.datasPath = resp.data as string;
  } catch (e: any) {
    ElMessage.error(`选择文件失败：${e?.message || String(e)}`);
  }
}

async function onPickLegacyConfigs(): Promise<void> {
  try {
    if (!hasApi || !api?.dialog) { ElMessage.warning('当前环境不支持文件选择'); return; }
    const resp = await api.dialog.openFile({
      title: '选择旧版 app_configs.sqlite（可选）',
      filters: [{ name: 'SQLite 数据库', extensions: ['sqlite', 'sqlite3', 'db'] }, { name: '所有文件', extensions: ['*'] }]
    });
    if (resp?.ok && resp.data) restoreForm.value.configsPath = resp.data as string;
  } catch (e: any) {
    ElMessage.error(`选择文件失败：${e?.message || String(e)}`);
  }
}

function onAutoDetectLegacy(): void {
  // 提示用户常见位置（渲染进程无法直接读 %APPDATA%，但可以建议）
  ElMessage.info('请使用“选择 datas 文件...”手动浏览到以下位置：\n%APPDATA%\\Jvedio\\app_datas.sqlite');
}

async function doRestoreLegacy(): Promise<void> {
  restoreResult.value = null;
  if (!restoreForm.value.datasPath) {
    ElMessage.warning('请先选择 app_datas.sqlite 文件');
    return;
  }
  if (!hasApi) {
    ElMessage.warning('当前环境不支持导入');
    return;
  }
  try {
    restoreRunning.value = true;
    restoreProgress.value = 10;

    if (restoreForm.value.mode === 'clean') {
      // 清洗迁移：自动识别旧库类型，增量融合进当前选中的库
      const r = await runAction(
        () => api.migrateLegacy.start({
          datasPath: restoreForm.value.datasPath,
          targetDbId: dbStore.currentDbId || undefined,
        }),
        { label: '迁移', onError: (msg) => { restoreResult.value = { ok: false, message: msg }; } },
      );
      restoreProgress.value = 100;
      // 信封 ok 只代表「调用成功」：业务是否成功还要看 data.ok（失败时主进程仍回 ok:true）
      const d = r.data as { ok?: boolean; message?: string; dbId?: number } | undefined;
      if (r.ok && d?.ok !== false) {
        restoreResult.value = { ok: true, message: d?.message || '迁移完成' };
        if (d?.dbId) {
          await dbStore.loadDatabases();
          dbStore.selectDatabase(d.dbId);
        }
        ElMessage.success('清洗迁移完成，已合并进当前库；无路径影片请在「主界面 → 扫描」重新关联');
        return;
      }
      if (r.ok) {
        restoreResult.value = { ok: false, message: d?.message || '未知错误' };
        ElMessage.error(`迁移失败：${d?.message || '未知错误'}`);
      }
    } else {
      // 完整恢复（旧）：复制原文件
      if (!api?.importLegacy) { ElMessage.warning('当前环境不支持导入'); return; }
      const r = await runAction(
        () => api.importLegacy.start({
          datasPath: restoreForm.value.datasPath,
          configsPath: restoreForm.value.configsPath || undefined,
          mode: 'copy',
        }),
        { label: '恢复', onError: (msg) => { restoreResult.value = { ok: false, message: msg }; } },
      );
      restoreProgress.value = 100;
      if (r.ok) {
        restoreResult.value = { ok: true, message: '已完整恢复（复制旧库文件）' };
        ElMessage.success('恢复成功，已刷新列表');
        await reload();
      }
    }
  } finally {
    restoreRunning.value = false;
    setTimeout(() => { restoreProgress.value = 0; }, 800);
  }
}

async function simulateRestore(): Promise<void> {
  // 保留原函数兼容：直接走真实恢复流程（若无文件则提示）
  if (!restoreForm.value.datasPath) {
    ElMessage.info('请先选择旧版 datas 数据库文件，再点击开始恢复');
    return;
  }
  await doRestoreLegacy();
}

/* ---------- 生命周期 ---------- */
onMounted(async () => {
  // 首次进入启动页：调整窗口到启动页尺寸（800×480）
  if (hasApi) try { await api.window.resizeStartUp(); } catch {}
  void reload();

  // 【性能修复】空闲时预取主界面模块，点击「进入主界面」时无需等待动态 import 解析，
  // 消除切换时的空窗期（窗口已变大但内容仍是启动页）。
  const prefetchMain = () => { void import('@/views/MainView.vue'); };
  const ric = (window as any).requestIdleCallback;
  if (typeof ric === 'function') ric(prefetchMain, { timeout: 2000 });
  else setTimeout(prefetchMain, 800);

  // 【问题 1】从主界面 EmptyDbHint 跳转过来的用户：自动打开「新建数据库」对话框
  try {
    if (appStore.startupAutoOpenCreate === true) {
      // 清掉标记（防止后续每次进入都弹）
      appStore.startupAutoOpenCreate = false;
      await nextTick();
      showCreate.value = true;
    }
  } catch {}
});

/* ---------- fake loading when switching to loading tab ---------- */
watch(activeTab, (v) => {
  if (v !== 'loading') return;
  (async () => {
    for (loadingPhase.value = 0; loadingPhase.value < phases.length; loadingPhase.value++) {
      await new Promise(r => setTimeout(r, 500));
    }
  })();
});
</script>

<style scoped>
/* ============================================================
   启动页 —— 入口体验
   排版：品牌字收紧字距、数字加大加粗形成锚点
   留白：统一 4 的倍数栅格；动效：入场用减速曲线，微交互用回弹曲线
   ============================================================ */
.startup-root {
  width: 100%; height: 100%; flex: 1; min-width: 0; min-height: 0;
  position: relative; overflow: hidden;
  background: var(--window-bg);
  color: var(--window-fg);
  display: flex; flex-direction: column; align-items: stretch;
}

/* ---------- 环境光：极缓漂移，仅作空间层次，不干扰内容对比 ---------- */
.ambient { position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 0; }
.orb { position: absolute; border-radius: 50%; filter: blur(64px); will-change: transform; }
.orb-a {
  width: 420px; height: 420px; left: -130px; top: -150px; opacity: .32;
  background: radial-gradient(circle, var(--el-color-primary), transparent 70%);
  animation: ds-drift-a var(--dur-ambient) ease-in-out infinite;
}
.orb-b {
  width: 360px; height: 360px; right: -110px; bottom: -170px; opacity: .2;
  background: radial-gradient(circle, var(--el-color-success), transparent 70%);
  animation: ds-drift-b calc(var(--dur-ambient) * 1.3) ease-in-out infinite;
}
.orb-c {
  width: 300px; height: 300px; right: 24%; top: -90px; opacity: .13;
  background: radial-gradient(circle, var(--el-color-warning), transparent 70%);
  animation: ds-drift-a calc(var(--dur-ambient) * 1.6) ease-in-out infinite reverse;
}
html:not(.dark) .orb-a { opacity: .17; }
html:not(.dark) .orb-b { opacity: .11; }
html:not(.dark) .orb-c { opacity: .08; }

.startup-window {
  position: relative; z-index: 1;
  width: 100%; height: 100%; flex: 1; min-width: 0; min-height: 0;
  display: grid; grid-template-columns: 272px 1fr;
  overflow: hidden;
}

/* ===== 侧栏：品牌面板 ===== */
.startup-side {
  position: relative; overflow: hidden;
  padding: var(--sp-8) var(--sp-6);
  display: flex; flex-direction: column; gap: var(--sp-7);
  background: linear-gradient(165deg, #16202e 0%, #1f3a5f 55%, #2b5278 100%);
  color: #fff;
}
.startup-side::after {
  content: ''; position: absolute; inset: 0; pointer-events: none;
  background: radial-gradient(120% 60% at 20% 0%, rgba(255,255,255,.13), transparent 60%);
}
.brand { position: relative; z-index: 1; display: flex; align-items: center; gap: var(--sp-3); }
.logo-mark {
  position: relative; flex-shrink: 0; overflow: hidden;
  width: 52px; height: 52px; border-radius: var(--r-xl);
  background: linear-gradient(140deg, var(--el-color-primary), #2b7fd4);
  display: flex; align-items: center; justify-content: center; color: #fff;
  box-shadow: 0 8px 22px rgba(64,158,255,.38), inset 0 1px 0 rgba(255,255,255,.35);
}
.logo-sheen {
  position: absolute; inset: 0;
  background: linear-gradient(115deg, transparent 30%, rgba(255,255,255,.5) 50%, transparent 70%);
  transform: translateX(-120%);
  animation: sheen 5s var(--ease-smooth) infinite;
}
@keyframes sheen { 0%, 62%, 100% { transform: translateX(-120%); } 80% { transform: translateX(120%); } }
.brand-text { min-width: 0; }
.wordmark {
  margin: 0; font-size: var(--fs-3xl); font-weight: var(--fw-extrabold);
  letter-spacing: var(--ls-tight); line-height: var(--lh-tight); color: #fff;
}
.ver { margin: 5px 0 0; font-size: var(--fs-xs); color: rgba(255,255,255,.66); letter-spacing: var(--ls-wide); }
.ver .dot { margin: 0 5px; opacity: .6; }

.side-label {
  position: relative; z-index: 1; margin: 0;
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold);
  text-transform: uppercase; letter-spacing: var(--ls-caps);
  color: rgba(255,255,255,.5);
}

/* 分段控件（自绘，替代 el-radio-group） */
.segmented {
  position: relative; z-index: 1;
  display: grid; grid-template-columns: 1fr 1fr; padding: 4px;
  border-radius: var(--r-lg);
  background: rgba(255,255,255,.10); border: 1px solid rgba(255,255,255,.14);
}
.seg-thumb {
  position: absolute; top: 4px; left: 4px; bottom: 4px; width: calc(50% - 4px);
  border-radius: var(--r-md); background: #fff;
  box-shadow: 0 2px 8px rgba(0,0,0,.18);
  transition: transform var(--dur-base) var(--ease-spring);
}
.seg-thumb.right { transform: translateX(100%); }
.seg-item {
  position: relative; z-index: 1;
  display: flex; align-items: center; justify-content: center; gap: 6px;
  padding: 9px 0; border: none; background: transparent; cursor: pointer;
  font-size: var(--fs-base); font-weight: var(--fw-semibold); font-family: inherit;
  color: rgba(255,255,255,.82); border-radius: var(--r-md);
  transition: color var(--dur-fast) var(--ease-standard);
}
.seg-item:hover { color: #fff; }
.seg-item.active { color: #1b2b3f; }

.side-foot { position: relative; z-index: 1; margin-top: auto; display: flex; flex-direction: column; gap: 9px; }
.foot-row { display: flex; align-items: center; justify-content: space-between; }
.foot-row .k { font-size: var(--fs-xs); color: rgba(255,255,255,.55); letter-spacing: var(--ls-wide); }
.foot-row .v { font-size: var(--fs-md); font-weight: var(--fw-bold); color: #fff; }

/* ===== 主区 ===== */
.startup-main { position: relative; display: flex; flex-direction: column; min-width: 0; }
.top-bar {
  display: flex; align-items: center; justify-content: space-between; gap: var(--sp-4);
  padding: var(--sp-4) var(--sp-6);
  border-bottom: 1px solid var(--divider-color); flex-shrink: 0;
}
.tabs { position: relative; display: inline-flex; padding: 4px; gap: 2px; background: var(--sidebar-bg); border-radius: var(--r-lg); }
.tab {
  position: relative; z-index: 1; width: 116px;
  padding: 7px 14px; border: none; background: transparent; border-radius: var(--r-md);
  cursor: pointer; font-size: var(--fs-base); font-weight: var(--fw-semibold); font-family: inherit;
  color: var(--window-sub-fg);
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  transition: color var(--dur-fast) var(--ease-standard);
}
.tab:hover { color: var(--window-fg); }
.tab.active { color: var(--el-color-primary); }
.tab-ink {
  position: absolute; z-index: 0; top: 4px; left: 4px; bottom: 4px; width: 116px;
  border-radius: var(--r-md); background: var(--window-bg); box-shadow: var(--elev-1);
  transition: transform var(--dur-base) var(--ease-spring);
}
.tab-ink.right { transform: translateX(118px); }

.top-actions { display: flex; align-items: center; gap: var(--sp-2); }
.search { position: relative; display: flex; align-items: center; }
.search-ic { position: absolute; left: 10px; font-size: 14px; color: var(--window-muted-fg); pointer-events: none; }
.search-input {
  width: 210px; height: 34px; padding: 0 30px 0 32px;
  border: 1px solid transparent; border-radius: var(--r-lg);
  background: var(--sidebar-bg); color: var(--window-fg);
  font-size: var(--fs-base); font-family: inherit; outline: none;
  transition: border-color var(--dur-fast) var(--ease-standard), background var(--dur-fast), box-shadow var(--dur-fast);
}
.search-input::placeholder { color: var(--window-muted-fg); }
.search-input:focus {
  border-color: var(--el-color-primary); background: var(--window-bg);
  box-shadow: 0 0 0 3px var(--el-color-primary-light-8);
}
.search-clear {
  position: absolute; right: 6px; width: 22px; height: 22px;
  border: none; border-radius: var(--r-full); cursor: pointer;
  background: var(--divider-color); color: var(--window-sub-fg);
  display: flex; align-items: center; justify-content: center; font-size: 12px;
  transition: all var(--dur-fast) var(--ease-standard);
}
.search-clear:hover { background: var(--el-color-danger); color: #fff; }

.icon-btn {
  width: 34px; height: 34px; border: 1px solid transparent; border-radius: var(--r-lg);
  background: var(--sidebar-bg); color: var(--window-sub-fg); cursor: pointer;
  display: flex; align-items: center; justify-content: center; font-size: 15px;
  transition: all var(--dur-fast) var(--ease-standard);
}
.icon-btn:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }
.icon-btn.sm { width: 28px; height: 28px; font-size: 14px; border-radius: var(--r-md); background: transparent; }

.btn-primary {
  height: 34px; padding: 0 var(--sp-4); border: none; border-radius: var(--r-lg);
  cursor: pointer; background: var(--el-color-primary); color: #fff;
  font-size: var(--fs-base); font-weight: var(--fw-semibold); font-family: inherit;
  display: inline-flex; align-items: center; gap: 6px;
  box-shadow: 0 4px 12px rgba(64,158,255,.28);
  transition: transform var(--dur-fast) var(--ease-spring), box-shadow var(--dur-fast), filter var(--dur-fast);
}
.btn-primary:hover { transform: translateY(-1px); filter: brightness(1.06); box-shadow: 0 6px 16px rgba(64,158,255,.34); }
.btn-primary:active { transform: translateY(0); }

.btn-ghost {
  height: 34px; padding: 0 var(--sp-3); border-radius: var(--r-lg); cursor: pointer;
  border: 1px solid var(--divider-color); background: transparent; color: var(--window-sub-fg);
  font-size: var(--fs-base); font-weight: var(--fw-medium); font-family: inherit;
  display: inline-flex; align-items: center; gap: 6px;
  transition: all var(--dur-fast) var(--ease-standard);
}
.btn-ghost:hover:not(:disabled) { border-color: var(--el-color-primary); color: var(--el-color-primary); background: var(--sidebar-active-bg); }
.btn-ghost:disabled { opacity: .45; cursor: not-allowed; }

.btn-cta {
  height: 40px; padding: 0 var(--sp-5); border: none; border-radius: var(--r-lg); cursor: pointer;
  background: linear-gradient(135deg, var(--el-color-primary), #2b7fd4);
  color: #fff; font-size: var(--fs-md); font-weight: var(--fw-semibold); font-family: inherit;
  display: inline-flex; align-items: center; gap: 7px;
  box-shadow: 0 8px 22px rgba(64,158,255,.32);
  transition: transform var(--dur-base) var(--ease-spring), box-shadow var(--dur-base), opacity var(--dur-fast);
}
.btn-cta:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 12px 28px rgba(64,158,255,.42); }
.btn-cta:active:not(:disabled) { transform: translateY(0); }
.btn-cta:disabled { opacity: .4; cursor: not-allowed; box-shadow: none; }

.tab-panel { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: var(--sp-5) var(--sp-6); }

.list-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: var(--sp-4); flex-shrink: 0; }
.head-title { display: flex; align-items: baseline; gap: 8px; }
.head-title h2 { margin: 0; font-size: var(--fs-lg); font-weight: var(--fw-bold); letter-spacing: var(--ls-snug); color: var(--window-fg); }
.head-count {
  min-width: 22px; padding: 1px 7px; border-radius: var(--r-full);
  background: var(--sidebar-bg); color: var(--window-muted-fg);
  font-size: var(--fs-xs); font-weight: var(--fw-semibold);
}
.switch-line { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-sm); color: var(--window-sub-fg); cursor: pointer; }

.db-scroll { flex: 1; min-height: 0; }
.db-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(232px, 1fr)); gap: var(--sp-3); padding-right: 4px; }

/* ---------- 库卡片 ---------- */
.db-card {
  position: relative; overflow: hidden;
  padding: var(--sp-4); border-radius: var(--r-xl);
  border: 1px solid var(--divider-color); background: var(--card-bg);
  cursor: pointer;
  transition: transform var(--dur-base) var(--ease-smooth), box-shadow var(--dur-base) var(--ease-smooth), border-color var(--dur-base) var(--ease-standard);
}
.db-card::before {
  content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 3px;
  background: var(--el-color-primary); opacity: 0;
  transition: opacity var(--dur-base) var(--ease-standard);
}
.db-card:hover { transform: translateY(-3px); box-shadow: var(--elev-3); border-color: var(--el-color-primary-light-5); }
.db-card:hover::before { opacity: .55; }
.db-card.active { border-color: var(--el-color-primary); box-shadow: 0 0 0 1px var(--el-color-primary), var(--elev-2); }
.db-card.active::before { opacity: 1; }

.db-top { display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: var(--sp-3); }
.db-ico {
  width: 38px; height: 38px; border-radius: var(--r-lg);
  display: flex; align-items: center; justify-content: center;
  background: var(--sidebar-bg); color: var(--el-color-primary);
  border: 1px solid var(--divider-color);
  transition: transform var(--dur-base) var(--ease-spring);
}
.db-card:hover .db-ico { transform: scale(1.06); }
.db-ico.is-pic { color: var(--fg-success); }
.db-menu { opacity: 0; transition: opacity var(--dur-fast) var(--ease-standard); }
.db-card:hover .db-menu, .db-card.active .db-menu { opacity: 1; }

.db-name {
  margin: 0 0 6px; font-size: var(--fs-md); font-weight: var(--fw-semibold);
  color: var(--window-fg); letter-spacing: var(--ls-snug);
}
.db-hidden {
  margin-left: 6px; padding: 1px 6px; border-radius: var(--r-xs);
  background: var(--chip-info-bg); color: var(--chip-info-fg);
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold); vertical-align: middle;
}
.db-count { display: flex; align-items: baseline; gap: 3px; margin-bottom: var(--sp-3); }
.db-count b { font-size: var(--fs-2xl); font-weight: var(--fw-extrabold); letter-spacing: var(--ls-tight); line-height: 1; color: var(--window-fg); }
.db-count span { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.db-foot { display: flex; align-items: center; justify-content: space-between; }
.db-date { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.db-sep { margin: 0 5px; opacity: .45; }
.db-hint {
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold); color: var(--el-color-primary);
  opacity: 0; transform: translateX(-4px);
  transition: opacity var(--dur-base) var(--ease-decelerate), transform var(--dur-base) var(--ease-decelerate);
}
.db-card:hover .db-hint { opacity: 1; transform: none; }

/* ---------- 状态：空 / 加载 ---------- */
.state-center { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--sp-3); color: var(--window-muted-fg); }
.state-center p { margin: 0; font-size: var(--fs-base); }
.empty-mark {
  width: 64px; height: 64px; border-radius: var(--r-2xl); margin-bottom: var(--sp-2);
  display: flex; align-items: center; justify-content: center;
  background: var(--sidebar-bg); color: var(--window-muted-fg);
}
.empty h3 { margin: 0; font-size: var(--fs-lg); font-weight: var(--fw-bold); color: var(--window-fg); }
.empty p { margin: 0; font-size: var(--fs-base); color: var(--window-muted-fg); }
.empty .btn-primary { margin-top: var(--sp-3); }

/* ---------- 加载环（conic-gradient 圆环，比进度条更克制） ---------- */
.load-ring {
  width: 34px; height: 34px; border-radius: 50%;
  background: conic-gradient(from 0deg, transparent 0deg, var(--el-color-primary) 300deg, transparent 360deg);
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px));
  animation: ds-spin .9s linear infinite;
}
.load-ring.lg {
  width: 60px; height: 60px;
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 4px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 4px));
}
.loading-panel { align-items: center; justify-content: center; gap: var(--sp-4); }
.load-phase { margin: 0; font-size: var(--fs-md); font-weight: var(--fw-semibold); color: var(--window-fg); letter-spacing: var(--ls-snug); }
.load-track { width: 260px; height: 4px; border-radius: var(--r-full); background: var(--divider-color); overflow: hidden; }
.load-fill { height: 100%; border-radius: var(--r-full); background: linear-gradient(90deg, var(--el-color-primary), var(--el-color-success)); transition: width var(--dur-slow) var(--ease-smooth); }

.bottom-bar {
  display: flex; align-items: center; gap: var(--sp-3);
  padding-top: var(--sp-4); margin-top: var(--sp-4);
  border-top: 1px solid var(--divider-color); flex-shrink: 0;
}
.spin { animation: ds-spin .9s linear infinite; }

/* ===== 新建库对话框内：扫描路径编辑 ===== */
.scan-path-edit { display: flex; flex-wrap: wrap; align-items: center; }
.path-text {
  display: inline-block; max-width: 420px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: Consolas, monospace; font-size: 12px;
  color: var(--el-text-color-primary);
}

/* ---------- 响应式：窗口可缩放，窄窗口下侧栏转为横向条 ----------
   【修复】断点原来是 900px，而启动窗口的内容尺寸正是 900 —— 默认打开就直接命中
   「窄窗口」分支，272px 的品牌侧栏（这一页最有力的视觉锚点）用户根本看不到。
   阈值下调到 820：默认尺寸走竖版侧栏，真窄了才退化成横向条。 */
@media (max-width: 820px) {
  .startup-window { grid-template-columns: 1fr; grid-template-rows: auto 1fr; }
  .startup-side { flex-direction: row; align-items: center; gap: var(--sp-5); padding: var(--sp-4) var(--sp-5); }
  .side-label, .side-foot { display: none; }
  .segmented { width: 220px; flex-shrink: 0; }
  .wordmark { font-size: var(--fs-2xl); }
}
@media (max-width: 560px) {
  .top-bar { flex-wrap: wrap; row-gap: var(--sp-3); }
  .search-input { width: 150px; }
  .db-grid { grid-template-columns: 1fr; }
}
/* 侧栏转横条后主区反而变宽，此时把库卡片列下限放宽，避免一屏只摆两列显得空旷 */
@media (min-width: 821px) and (max-width: 1000px) {
  .db-grid { grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); }
}
</style>
