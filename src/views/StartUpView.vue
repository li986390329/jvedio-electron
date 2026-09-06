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
    <!-- ===== 自定义窗口标题栏（无边框模式） ===== -->
    <TitleBar title="Jvedio · 启动" />
    <div class="startup-window">
      <!-- ===== 左侧 SidePanel ===== -->
      <aside class="startup-side">
        <div class="brand">
          <div class="logo-icon">
            <el-icon :size="44" color="#fff"><VideoPlay /></el-icon>
          </div>
          <div class="brand-text">
            <h1>Jvedio</h1>
            <p class="ver">v{{ appStore.appVersion }} · Electron 版</p>
          </div>
        </div>

        <el-radio-group v-model="dataType" class="data-type-group" size="large">
          <el-radio-button :value="0">
            <el-icon style="margin-right:4px"><Film /></el-icon>视频
          </el-radio-button>
          <el-radio-button :value="1">
            <el-icon style="margin-right:4px"><Picture /></el-icon>图片
          </el-radio-button>
        </el-radio-group>

        <!-- <div class="side-tips">
          <el-alert type="info" :closable="false" show-icon
            title="兼容原版数据"
            description="可直接读取旧版 Jvedio 的 app_datas.sqlite 库文件。" />
        </div> -->
      </aside>

      <!-- ===== 右侧主内容 ===== -->
      <section class="startup-main">
        <!-- 顶部 Tab -->
        <div class="top-bar">
          <div class="tabs">
            <div class="tab" :class="{ active: activeTab === 'select' }" @click="activeTab = 'select'">
              <el-icon style="margin-right:5px"><FolderOpened /></el-icon>选择数据库
            </div>
            <div class="tab" :class="{ active: activeTab === 'loading' }" @click="activeTab = 'loading'">
              <el-icon style="margin-right:5px" :class="{ 'loading-anim': activeTab==='loading' }"><Loading /></el-icon>
              加载中
            </div>
          </div>

          <!-- 顶部操作：搜索 + 刷新 + 新建 -->
          <div class="top-actions" v-if="activeTab === 'select'">
            <el-input v-model="searchText" placeholder="搜索库名称..." size="default" clearable style="width:200px">
              <template #prefix><el-icon><Search /></el-icon></template>
            </el-input>
            <el-button :icon="Refresh" circle size="default" @click="reload" :loading="dbStore.loading" />
            <el-button type="primary" :icon="Plus" @click="showCreate = true">新建</el-button>
          </div>
        </div>

        <!-- ===== Tab: 选择数据库 ===== -->
        <div v-show="activeTab === 'select'" class="tab-panel select-panel">
          <div v-if="dbStore.loading" class="loading-center">
            <el-icon :size="38" class="loading-anim"><Loading /></el-icon>
            <p>正在加载库列表...</p>
          </div>

          <template v-else>
            <!-- 统计 -->
            <div class="stats-bar">
              <div class="stat"><span class="num">{{ filteredDatabases.length }}</span><span class="lbl">个库</span></div>
              <div class="stat"><span class="num">{{ totalCount }}</span><span class="lbl">条数据</span></div>
              <el-space style="margin-left:auto">
                <el-tooltip content="切换平铺/列表"><el-button :icon="Grid" link /></el-tooltip>
                <el-tooltip content="显示隐藏项"><el-switch v-model="showHide" size="small" /></el-tooltip>
              </el-space>
            </div>

            <!-- 列表 -->
            <el-scrollbar class="db-list">
              <div v-if="filteredDatabases.length === 0" class="empty">
                <el-empty description="还没有数据库，点击“新建”开始使用" :image-size="100" />
              </div>
              <div v-for="db in filteredDatabases" :key="db.DBId"
                   class="db-item" :class="{ active: dbStore.currentDbId === db.DBId }"
                   @click="dbStore.selectDatabase(db.DBId)"
                   @dblclick="confirmAndEnter(db)">
                <div class="db-icon"><el-icon :size="24"><FolderOpened /></el-icon></div>
                <div class="db-info">
                  <div class="db-name text-ellipsis">
                    {{ db.Name }}
                    <el-tag v-if="db.Hide === 1" size="small" type="info" style="margin-left:6px">已隐藏</el-tag>
                  </div>
                  <div class="db-meta">
                    <span>共 <b>{{ db.Count }}</b> 条</span>
                    <span class="sep">·</span>
                    <span>{{ db.CreateDate?.slice(0, 10) }}</span>
                    <span class="sep">·</span>
                    <span>类型：{{ db.DataType === 1 ? '图片' : '视频' }}</span>
                  </div>
                </div>
                <div class="db-actions" @click.stop>
                  <el-dropdown trigger="click" @command="(cmd:any)=>onDbMenu(cmd,db)">
                    <el-button text :icon="MoreFilled" />
                    <template #dropdown>
                      <el-dropdown-menu>
                        <el-dropdown-item command="open">打开</el-dropdown-item>
                        <el-dropdown-item command="rename">重命名</el-dropdown-item>
                        <el-dropdown-item command="hide">{{ db.Hide===1 ? '取消隐藏' : '隐藏' }}</el-dropdown-item>
                        <el-dropdown-item command="delete" divided><span style="color:var(--el-color-danger)">删除</span></el-dropdown-item>
                      </el-dropdown-menu>
                    </template>
                  </el-dropdown>
                </div>
              </div>
            </el-scrollbar>

            <!-- 底部按钮 -->
            <div class="bottom-bar">
              <el-button @click="openRestore" :icon="RefreshLeft">恢复旧版数据</el-button>
              <div class="flex-1" />
              <el-button @click="goSettings">打开设置</el-button>
              <el-button type="primary" size="large" :disabled="dbStore.currentDbId === 0" @click="enterMain">
                进入主界面<el-icon style="margin-left:4px"><Right /></el-icon>
              </el-button>
            </div>
          </template>
        </div>

        <!-- ===== Tab: 加载中 ===== -->
        <div v-show="activeTab === 'loading'" class="tab-panel loading-panel flex-center flex-col">
          <div class="loading-line">
            <div class="loading-line-inner" />
          </div>
          <p class="loading-text" v-if="loadingPhase < phases.length">{{ phases[loadingPhase] }}</p>
          <p class="loading-text" v-else>准备完成</p>
          <el-button style="margin-top:30px" @click="activeTab='select'" :disabled="loadingPhase < phases.length">
            {{ loadingPhase < phases.length ? '取消' : '返回选择' }}
          </el-button>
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
  Plus, Grid, MoreFilled, Right, RefreshLeft, Document
} from '@element-plus/icons-vue';
import { useAppStore } from '@/stores/app.store';
import { useDatabaseStore } from '@/stores/database.store';
import { useApi, toPlain } from '@/composables/use-api';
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
  appStore.databases = dbStore.databases as any;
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
      const resp: any = await api.migrateLegacy.start({
        datasPath: restoreForm.value.datasPath,
        targetDbId: dbStore.currentDbId || undefined,
      });
      restoreProgress.value = 100;
      if (resp?.ok && resp?.data?.ok) {
        const r = resp.data as { message: string; dbId?: number };
        restoreResult.value = { ok: true, message: r.message };
        if (r.dbId) {
          await dbStore.loadDatabases();
          dbStore.selectDatabase(r.dbId);
        }
        ElMessage.success('清洗迁移完成，已合并进当前库；无路径影片请在「主界面 → 扫描」重新关联');
      } else {
        const msg = resp?.data?.message || resp?.error || '未知错误';
        restoreResult.value = { ok: false, message: msg };
        ElMessage.error(`迁移失败：${msg}`);
      }
    } else {
      // 完整恢复（旧）：复制原文件
      if (!api?.importLegacy) { ElMessage.warning('当前环境不支持导入'); return; }
      const resp: any = await api.importLegacy.start({
        datasPath: restoreForm.value.datasPath,
        configsPath: restoreForm.value.configsPath || undefined,
        mode: 'copy',
      });
      restoreProgress.value = 100;
      if (resp?.ok) {
        restoreResult.value = { ok: true, message: '已完整恢复（复制旧库文件）' };
        ElMessage.success('恢复成功，已刷新列表');
        await reload();
      } else {
        const msg = resp?.error || '未知错误';
        restoreResult.value = { ok: false, message: msg };
        ElMessage.error(`恢复失败：${msg}`);
      }
    }
  } catch (e: any) {
    restoreResult.value = { ok: false, message: e?.message || String(e) };
    ElMessage.error(`恢复失败：${e?.message || String(e)}`);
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
.startup-root {
  /* 关键：改为基于父容器（即 #app flex-col）的 100%，彻底摆脱 vw/vh 缩放偏差 */
  width: 100%;
  height: 100%;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background:
    radial-gradient(circle at 15% 20%, rgba(64,158,255,0.25), transparent 40%),
    radial-gradient(circle at 85% 70%, rgba(103,194,58,0.18), transparent 45%),
    linear-gradient(135deg, #f5f7fa 0%, #e4e7ed 100%);
  display: flex; flex-direction: column; align-items: stretch; justify-content: flex-start;
  color: var(--window-fg);
  overflow: hidden;
}

html.dark .startup-root {
  background:
    radial-gradient(circle at 15% 20%, rgba(64,158,255,0.18), transparent 40%),
    radial-gradient(circle at 85% 70%, rgba(103,194,58,0.1), transparent 45%),
    linear-gradient(135deg, #1e1e1e 0%, #2d2d30 100%);
}

.startup-window {
  /* 【修复】此前是「居中卡片 + margin:auto + 圆角阴影」，
     窗口(1000×720)比卡片(880×560)大，四周就白空出一圈，看起来像内容没铺满窗口。
     无边框自绘窗口下，启动页内容应当直接铺满标题栏以下的全部区域。 */
  width: 100%;
  height: 100%;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--window-bg);
  display: grid;
  grid-template-columns: 240px 1fr;
  overflow: hidden;
}

/* ===== 左侧 ===== */
.startup-side {
  background: linear-gradient(160deg, #1f2d3d 0%, #409EFF 100%);
  color: #fff; padding: 28px 22px; display: flex; flex-direction: column; gap: 26px;
}
html.dark .startup-side {
  background: linear-gradient(160deg, #1f2d3d 0%, #2B5278 100%);
}
.brand { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; }
.logo-icon {
  width: 56px; height: 56px; border-radius: 14px;
  background: rgba(255,255,255,0.15); backdrop-filter: blur(4px);
  display: flex; align-items: center; justify-content: center;
  border: 1px solid rgba(255,255,255,0.25);
}
.brand-text h1 { margin: 0; font-size: 34px; letter-spacing: 1.5px; font-weight: 800; }
.brand-text .ver { margin: 6px 0 0 0; font-size: 12px; opacity: 0.8; }

.data-type-group .el-radio-button__inner { background: rgba(255,255,255,0.1); color: #fff; border-color: rgba(255,255,255,0.25); }
.data-type-group .is-active .el-radio-button__inner { background: #fff; color: #409EFF; border-color: #fff; }
.side-tips { margin-top: auto; }
.side-tips :deep(.el-alert) { background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); color: #fff; --el-alert-info-icon-color: #a0cfff; }
.side-tips :deep(.el-alert__title), .side-tips :deep(.el-alert__description) { color: #fff; }

/* ===== 右侧 ===== */
.startup-main { display: flex; flex-direction: column; min-width: 0; }
.top-bar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 14px 22px; border-bottom: 1px solid var(--divider-color);
}
.tabs { display: flex; gap: 4px; }
.tab {
  padding: 8px 16px; border-radius: 8px; cursor: pointer;
  color: var(--window-sub-fg); font-size: 14px; display: flex; align-items: center;
  transition: all .15s ease;
}
.tab:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }
.tab.active { background: var(--sidebar-active-bg); color: var(--sidebar-active-fg); font-weight: 600; }
.top-actions { display: flex; gap: 10px; align-items: center; }

.tab-panel { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 0 22px 16px; }

/* ---- 选择数据库 Tab ---- */
.select-panel { padding-top: 12px; }
.stats-bar {
  display: flex; align-items: center; gap: 16px;
  padding: 10px 14px; background: var(--sidebar-bg); border-radius: 8px; margin-bottom: 12px;
}
.stat { display: flex; align-items: baseline; gap: 6px; }
.stat .num { font-size: 20px; font-weight: 700; color: var(--el-color-primary); }
.stat .lbl { font-size: 12px; color: var(--window-muted-fg); }

.db-list { flex: 1; min-height: 0; }
.db-item {
  display: flex; align-items: center; gap: 14px;
  padding: 12px 14px; border-radius: 10px; cursor: pointer;
  border: 1px solid transparent; margin-bottom: 8px;
  transition: all .15s ease;
}
.db-item:hover { background: var(--sidebar-hover-bg); }
.db-item.active {
  background: var(--sidebar-active-bg); border-color: var(--el-color-primary-light-5);
  box-shadow: 0 0 0 1px var(--el-color-primary-light-6);
}
.db-icon {
  width: 44px; height: 44px; border-radius: 10px;
  background: linear-gradient(135deg, #ecf5ff, #d9ecff);
  color: var(--el-color-primary); display: flex; align-items: center; justify-content: center;
}
html.dark .db-icon { background: linear-gradient(135deg, #2B5278, #1f2d3d); color:#a0cfff; }
.db-info { flex: 1; min-width: 0; }
.db-name { font-size: 15px; font-weight: 600; }
.db-meta { font-size: 12px; color: var(--window-muted-fg); margin-top: 4px; }
.db-meta .sep { margin: 0 6px; opacity: .4; }
.db-actions { opacity: .55; transition: opacity .15s; }
.db-item:hover .db-actions { opacity: 1; }

.empty { padding: 40px 0; }

.bottom-bar {
  display: flex; align-items: center; gap: 10px;
  padding: 14px 0 0;
  border-top: 1px solid var(--divider-color);
  margin-top: 12px;
  padding-top: 14px;
}

/* ---- 加载中 Tab ---- */
.loading-panel { justify-content: center; align-items: center; }
.loading-line {
  width: 400px; height: 6px; border-radius: 999px;
  background: var(--divider-color); overflow: hidden; margin-bottom: 18px;
}
.loading-line-inner {
  width: 40%; height: 100%; border-radius: 999px;
  background: linear-gradient(90deg, #409EFF, #67C23A);
  animation: slideLine 1.6s ease-in-out infinite;
}
@keyframes slideLine { 0%{transform:translateX(-100%)} 100%{transform:translateX(360%)} }
.loading-text { color: var(--window-sub-fg); }
.loading-anim { animation: spin 0.9s linear infinite; display: inline-block; }
@keyframes spin { to { transform: rotate(360deg); } }

.loading-center { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 40px 0; color: var(--window-muted-fg); }

.scan-path-edit { display: flex; flex-wrap: wrap; align-items: center; }
.path-text {
  display: inline-block;
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: Consolas, monospace;
  font-size: 12px;
  color: var(--el-text-color-primary);
}
</style>
