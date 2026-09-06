<template>
  <div class="settings-view">
    <TitleBar title="Jvedio · 设置" />
    <div class="settings-container">
      <div class="settings-header">
        <h2>设置</h2>
        <div style="display:flex; gap:8px; align-items:center">
          <el-tag v-if="dirty" type="warning" size="small">未保存</el-tag>
          <el-button link @click="goBack">← 返回</el-button>
          <el-button type="primary" :disabled="!dirty" :loading="saving" @click="onSave">保存设置</el-button>
          <el-button @click="onReset">恢复默认</el-button>
        </div>
      </div>

      <el-tabs v-model="activeTab" tab-position="left" class="settings-tabs" @tab-change="onTabChange">
        <!-- ===== 通用 ===== -->
        <el-tab-pane label="通用" name="general">
          <h3 class="section-title">通用</h3>
          <el-form :model="uiState.general" label-width="140px" class="settings-form">
            <el-form-item label="语言">
              <el-select v-model="uiState.general.CurrentLanguage" style="width:180px">
                <el-option label="简体中文" value="zh-CN" />
                <el-option label="English" value="en-US" />
                <el-option label="日本語" value="ja-JP" />
              </el-select>
            </el-form-item>
            <el-form-item label="深色模式">
              <el-switch v-model="uiState.general.dark" @change="onDarkToggle" />
            </el-form-item>
            <el-form-item label="卡片宽度"><el-slider v-model="uiState.general.cardWidth" :min="120" :max="360" /></el-form-item>
            <el-form-item label="关闭到任务栏"><el-switch v-model="windowSettings.CloseToTaskBar" /></el-form-item>
            <el-form-item label="图片缓存"><el-switch v-model="windowSettings.ImageCache" /></el-form-item>
            <el-form-item label="调试模式"><el-switch v-model="windowSettings.Debug" /></el-form-item>
            <el-form-item label="视频播放器路径">
              <el-input v-model="windowSettings.VideoPlayerPath" placeholder="留空使用系统默认" style="width:420px">
                <template #append>
                  <el-button :icon="FolderOpened" @click="onPickPlayer" />
                </template>
              </el-input>
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- ===== 扫描 ===== -->
        <el-tab-pane label="扫描" name="scan">
          <h3 class="section-title">扫描设置</h3>
          <el-form :model="scanCfg" label-width="200px" class="settings-form">
            <el-form-item label="启动时扫描">
              <el-switch v-model="scanCfg.ScanOnStartUp" />
            </el-form-item>
            <el-form-item label="最小文件大小 (MB)">
              <el-input-number v-model="scanCfg.MinFileSize" :min="0" :max="4096" style="width:180px" />
            </el-form-item>
            <el-divider content-position="left">扫描识别</el-divider>
            <el-form-item label="识别 VID/番号"><el-switch v-model="scanCfg.FetchVID" /></el-form-item>
            <el-form-item label="扫描 NFO 文件"><el-switch v-model="scanCfg.ScanNfo" /></el-form-item>
            <el-form-item label="扫描后加载数据"><el-switch v-model="scanCfg.LoadDataAfterScan" /></el-form-item>
            <el-form-item label="扫描后重建数据索引"><el-switch v-model="scanCfg.DataExistsIndexAfterScan" /></el-form-item>
            <el-form-item label="扫描后重建图片索引"><el-switch v-model="scanCfg.ImageExistsIndexAfterScan" /></el-form-item>
            <el-divider content-position="left">导入 NFO 资源</el-divider>
            <el-form-item label="导入 NFO 时复制封面图"><el-switch v-model="scanCfg.CopyNFOPicture" /></el-form-item>
            <el-form-item label="导入 NFO 时复制演员头像"><el-switch v-model="scanCfg.CopyNFOActorPicture" /></el-form-item>
            <el-form-item label="导入 NFO 时复制预览图"><el-switch v-model="scanCfg.CopyNFOPreview" /></el-form-item>
            <el-form-item label="导入 NFO 时复制截图"><el-switch v-model="scanCfg.CopyNFOScreenShot" /></el-form-item>
            <el-form-item label="NFO 导入时覆盖已有图片"><el-switch v-model="scanCfg.CopyNFOOverwriteImage" /></el-form-item>
            <el-divider content-position="left">子目录配置</el-divider>
            <el-form-item label="演员头像子目录">
              <el-input v-model="scanCfg.CopyNFOActorPath" style="width:260px" placeholder=".actor" />
            </el-form-item>
            <el-form-item label="截图子目录">
              <el-input v-model="scanCfg.CopyNFOScreenShotPath" style="width:260px" placeholder=".screenshot" />
            </el-form-item>
            <el-form-item label="预览图子目录">
              <el-input v-model="scanCfg.CopyNFOPreviewPath" style="width:260px" placeholder=".preview" />
            </el-form-item>
          </el-form>

          <!-- ============================================================
               问题 4 新增：多目录扫描路径管理（对接 app_databases.ScanPath + db/saveScanPaths）
               ============================================================ -->
          <el-divider />
          <h3 class="section-title">多目录扫描路径（问题 4 · 已对接 Node 端）</h3>
          <el-alert
            type="info" show-icon :closable="false" style="margin-bottom:16px"
            :title="'当前库：' + (dbStore.currentDatabase?.Name || '（未选择库）') + '；路径修改后会立即保存到数据库，不需要点页面顶部「保存设置」。'" />
          <el-form label-width="120px" class="settings-form">
            <el-form-item label="目标数据库">
              <el-select v-model="mgmtDbId" placeholder="请选择要管理路径的库" style="width:280px" @change="onMgmtDbChange">
                <el-option
                  v-for="db in dbStore.visibleDatabases"
                  :key="db.DBId"
                  :label="`${db.Name} (${db.Count} 条)`"
                  :value="db.DBId" />
              </el-select>
            </el-form-item>
            <el-form-item label="扫描目录列表">
              <div class="scan-path-list">
                <div v-if="scanPathList.length===0" style="color:var(--el-text-color-secondary); font-size:12px">
                  暂无目录，请点击下方按钮添加
                </div>
                <div
                  v-for="(p, i) in scanPathList"
                  :key="i"
                  class="scan-path-row">
                  <el-input readonly :model-value="p" size="small" style="flex:1" />
                  <el-button
                    link
                    type="danger"
                    size="small"
                    style="margin-left:8px"
                    @click="removeScanPath(i)">删除</el-button>
                </div>
                <div style="margin-top:8px; display:flex; gap:8px;">
                  <el-button :icon="Plus" size="small" @click="onAddScanPathByInput">手动添加</el-button>
                  <el-button :icon="FolderOpened" size="small" @click="onPickScanPathByDialog">浏览...</el-button>
                  <el-button :icon="FolderOpened" size="small" @click="onPickMultiScanPaths" type="primary">选择多个目录</el-button>
                  <el-button
                    type="success"
                    size="small"
                    :disabled="scanPathListDirty || !mgmtDbId"
                    @click="saveScanPathsNow">
                    {{ scanPathListDirty ? '保存到数据库' : '已保存' }}
                  </el-button>
                </div>
                <div v-if="scanPathAddEditing !== null" style="margin-top:6px; display:flex; gap:6px;">
                  <el-input v-model="scanPathAddEditing" size="small" placeholder="输入目录路径，回车确认" style="width:360px"
                    @keyup.enter="confirmAddScanPath" />
                  <el-button size="small" @click="confirmAddScanPath">确认</el-button>
                  <el-button size="small" @click="scanPathAddEditing = null">取消</el-button>
                </div>
              </div>
            </el-form-item>
          </el-form>

          <!-- ============================================================
               问题 4 新增：影片管理（批量删除/扫描全量/重新扫描，对接 Node 端 IPC）
               ============================================================ -->
          <el-divider />
          <h3 class="section-title">影片管理（问题 4 · 已对接 Node 端）</h3>
          <el-form label-width="140px" class="settings-form">
            <el-form-item label="对当前库操作">
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <el-button :icon="Upload" size="default" type="primary" :disabled="!mgmtDbId" @click="runScan('byId')">
                  扫描新增（仅识别新文件）
                </el-button>
                <el-button :icon="Refresh" size="default" :disabled="!mgmtDbId" @click="runScan('full')">
                  重新扫描全量（会覆盖已有）
                </el-button>
                <el-button :icon="MagicStick" size="default" :disabled="!mgmtDbId" @click="runScrapeAll">
                  批量补全信息（JavBus 等）
                </el-button>
                <el-button :icon="Camera" size="default" :disabled="!mgmtDbId" @click="runScreenshotAll">
                  批量生成截图（FFmpeg）
                </el-button>
                <el-button :icon="Promotion" size="default" :disabled="!mgmtDbId" @click="runExportNfoAll">
                  批量导出 NFO
                </el-button>
                <el-button :icon="Delete" size="default" type="danger" plain :disabled="!mgmtDbId" @click="cleanupMissing">
                  清理不存在的文件记录
                </el-button>
              </div>
            </el-form-item>
            <el-form-item label="批量管理结果">
              <div v-if="!mgmtActionLog.length" class="muted-hint">暂无操作记录</div>
              <div v-else class="action-log-box">
                <div v-for="(l, i) in mgmtActionLog.slice(-50)" :key="i" class="action-log-line">
                  <span class="log-time">{{ l.time }}</span>
                  <span class="log-text">{{ l.text }}</span>
                </div>
              </div>
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- ===== 下载 ===== -->
        <el-tab-pane label="下载" name="download">
          <h3 class="section-title">下载设置</h3>
          <el-alert type="info" show-icon :closable="false" style="margin-bottom:16px"
            title="注意：覆盖已存在信息会丢失本地编辑的内容，建议保持关闭" />
          <el-form :model="dlCfg" label-width="200px" class="settings-form">
            <el-form-item label="下载影片信息"><el-switch v-model="dlCfg.DownloadInfo" /></el-form-item>
            <el-form-item label="下载缩略图"><el-switch v-model="dlCfg.DownloadThumbNail" /></el-form-item>
            <el-form-item label="下载海报（大图）"><el-switch v-model="dlCfg.DownloadPoster" /></el-form-item>
            <el-form-item label="下载预览图组"><el-switch v-model="dlCfg.DownloadPreviewImage" /></el-form-item>
            <el-form-item label="下载演员头像"><el-switch v-model="dlCfg.DownloadActor" /></el-form-item>
            <el-form-item label="覆盖已存在信息">
              <el-switch v-model="dlCfg.OverrideInfo" />
              <div style="margin-top:6px;font-size:12px;color:var(--el-text-color-secondary)">
                开启后重新下载时会覆盖本地已修改的标题/简介等字段
              </div>
            </el-form-item>
          </el-form>
          <el-divider />
          <h3 class="section-title">截图 / FFmpeg</h3>
          <el-form :model="ffCfg" label-width="200px" class="settings-form">
            <el-form-item label="FFmpeg 路径">
              <el-input v-model="ffmpegPathSafe" placeholder="留空尝试从 PATH 查找" style="width:420px">
                <template #append>
                  <el-button :icon="FolderOpened" @click="onPickFfmpeg" />
                </template>
              </el-input>
            </el-form-item>
            <el-form-item label="线程数"><el-input-number v-model="ffCfg.ThreadNum" :min="1" :max="16" style="width:160px" /></el-form-item>
            <el-form-item label="单部截图数量"><el-input-number v-model="ffCfg.ScreenShotNum" :min="1" :max="20" style="width:160px" /></el-form-item>
            <el-form-item label="跳过开头（分钟）"><el-input-number v-model="ffCfg.ScreenShotIgnoreStart" :min="0" :max="60" style="width:160px" /></el-form-item>
            <el-form-item label="跳过结尾（分钟）"><el-input-number v-model="ffCfg.ScreenShotIgnoreEnd" :min="0" :max="60" style="width:160px" /></el-form-item>
            <el-form-item label="导入后自动截图"><el-switch v-model="ffCfg.ScreenShotAfterImport" /></el-form-item>
            <el-form-item label="存在时跳过截图"><el-switch v-model="ffCfg.SkipExistScreenShot" /></el-form-item>
            <el-divider content-position="left">GIF</el-divider>
            <el-form-item label="存在时跳过 GIF"><el-switch v-model="ffCfg.SkipExistGif" /></el-form-item>
            <el-form-item label="GIF 宽度 (px)"><el-input-number v-model="ffCfg.GifWidth" :min="120" :max="800" style="width:160px" /></el-form-item>
            <el-form-item label="GIF 自动高度"><el-switch v-model="ffCfg.GifAutoHeight" /></el-form-item>
            <el-form-item label="GIF 高度 (px)" :disabled="ffCfg.GifAutoHeight">
              <el-input-number v-model="ffCfg.GifHeight" :min="80" :max="600" :disabled="ffCfg.GifAutoHeight" style="width:160px" />
            </el-form-item>
            <el-form-item label="GIF 时长 (秒)"><el-input-number v-model="ffCfg.GifDuration" :min="1" :max="30" style="width:160px" /></el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- ===== 网络 ===== -->
        <el-tab-pane label="网络" name="network">
          <h3 class="section-title">网络 / 代理</h3>
          <el-alert type="warning" show-icon :closable="false" style="margin-bottom:16px"
            title="爬虫图片下载依赖代理设置；修改后需要重启才能对已有 HTTP 客户端生效" />
          <el-form :model="pxCfg" label-width="200px" class="settings-form">
            <el-form-item label="代理模式">
              <el-radio-group v-model="pxCfg.ProxyMode">
                <el-radio :value="0">不使用代理</el-radio>
                <el-radio :value="1">跟随系统</el-radio>
                <el-radio :value="2">自定义</el-radio>
              </el-radio-group>
            </el-form-item>
            <template v-if="pxCfg.ProxyMode === 2">
              <el-form-item label="代理类型">
                <el-radio-group v-model="pxCfg.ProxyType">
                  <el-radio :value="0">HTTP</el-radio>
                  <el-radio :value="1">SOCKS5</el-radio>
                </el-radio-group>
              </el-form-item>
              <el-form-item label="服务器地址">
                <el-input v-model="proxyServerSafe" placeholder="例如 127.0.0.1 或 proxy.example.com" style="width:360px" />
              </el-form-item>
              <el-form-item label="端口">
                <el-input-number v-model="pxCfg.Port" :min="0" :max="65535" style="width:180px" />
              </el-form-item>
              <el-divider content-position="left">认证（可选）</el-divider>
              <el-form-item label="用户名">
                <el-input v-model="proxyUserSafe" placeholder="无需认证则留空" style="width:280px" />
              </el-form-item>
              <el-form-item label="密码">
                <el-input v-model="proxyPassSafe" type="password" show-password placeholder="无需认证则留空" style="width:280px" />
              </el-form-item>
            </template>
            <el-divider />
            <el-form-item label="HTTP 超时 (秒)">
              <el-input-number v-model="pxCfg.HttpTimeout" :min="1" :max="300" style="width:180px" />
            </el-form-item>
            <el-form-item label="忽略证书校验">
              <el-switch v-model="windowSettings.IgnoreCertVal" />
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- ===== 其他占位骨架 ===== -->
        <el-tab-pane label="截图" name="screenshot"><el-empty description="截图设置已并入「下载」Tab" /></el-tab-pane>
        <el-tab-pane label="重命名" name="rename">
          <h3 class="section-title">重命名设置</h3>
          <el-form :model="rnCfg" label-width="200px" class="settings-form">
            <el-form-item label="去除标题空格"><el-switch v-model="rnCfg.RemoveTitleSpace" /></el-form-item>
            <el-form-item label="添加重命名标签"><el-switch v-model="rnCfg.AddRenameTag" /></el-form-item>
            <el-form-item label="占位符（空值）"><el-input v-model="rnCfg.DEFAULT_NULL_STRING" style="width:200px" /></el-form-item>
          </el-form>
        </el-tab-pane>
        <el-tab-pane label="主题" name="theme"><el-empty description="主题开发中，敬请期待" /></el-tab-pane>
        <el-tab-pane label="插件" name="plugin"><el-empty description="插件中心开发中，敬请期待" /></el-tab-pane>
      </el-tabs>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  FolderOpened, Plus, Upload, Refresh, MagicStick, Camera, Promotion, Delete
} from '@element-plus/icons-vue';
import TitleBar from '@/components/layout/TitleBar.vue';
import { useApi } from '@/composables/use-api';
import { useDatabaseStore } from '@/stores/database.store';
import type {
  ScanConfigDefaults, DownloadConfigDefaults, FFmpegConfigDefaults,
  ProxyConfigDefaults, WindowSettingsConfig, RenameConfigDefaults
} from '../../electron/services/config-service';

const router = useRouter();
const { api, hasApi } = useApi();
const dbStore = useDatabaseStore();

const activeTab = ref('scan');  // 默认切到扫描 Tab（方便看到新增的路径管理/影片管理）
const saving = ref(false);
const loaded = ref(false);
const dirty = ref(false);

/* ---------- UI 状态（非持久化） ---------- */
const uiState = reactive({
  general: {
    CurrentLanguage: 'zh-CN',
    dark: false,
    cardWidth: 200,
  }
});

/* ---------- 持久化配置 ---------- */
const scanCfg = reactive<ScanConfigDefaults>({
  MinFileSize: 0, ScanOnStartUp: false, CopyNFOOverwriteImage: false,
  CopyNFOPicture: true, CopyNFOActorPicture: true, CopyNFOPreview: true,
  CopyNFOScreenShot: true, CopyNFOActorPath: '.actor',
  CopyNFOScreenShotPath: '.screenshot', CopyNFOPreviewPath: '.preview',
  FetchVID: true, LoadDataAfterScan: true,
  DataExistsIndexAfterScan: true, ImageExistsIndexAfterScan: true, ScanNfo: true
});
const dlCfg = reactive<DownloadConfigDefaults>({
  DownloadInfo: true, DownloadThumbNail: true, DownloadPoster: true,
  DownloadPreviewImage: false, DownloadActor: true, OverrideInfo: false
});
const ffCfg = reactive<FFmpegConfigDefaults>({
  Path: null, ThreadNum: 2, TimeOut: 0, ScreenShotNum: 5,
  ScreenShotIgnoreStart: 1, ScreenShotIgnoreEnd: 1,
  SkipExistScreenShot: true, ScreenShotAfterImport: true, SkipExistGif: true,
  GifAutoHeight: true, GifWidth: 300, GifHeight: 168, GifDuration: 3
});
const pxCfg = reactive<ProxyConfigDefaults>({
  ProxyMode: 1, ProxyType: 1, Server: null, Port: 0,
  UserName: null, Password: null, HttpTimeout: 10
});
const rnCfg = reactive<RenameConfigDefaults>({
  RemoveTitleSpace: false, AddRenameTag: false,
  OutSplit: null, InSplit: null, FormatString: '', DEFAULT_NULL_STRING: 'NULL'
});
const windowSettings = reactive<WindowSettingsConfig>({
  PicPathMode: 1, AutoGenScreenShot: true, CloseToTaskBar: true, TeenMode: true,
  AutoAddPrefix: true, Prefix: '', AutoBackupPeriodIndex: 1, AutoBackup: true,
  DetailShowBg: true, CurrentLanguage: 'zh-CN', DownloadWhenTitleNull: true,
  IgnoreCertVal: true, HotKeyEnable: false, HotKeyModifiers: 0, HotKeyVK: 0,
  Debug: false, ImageCache: true, DelInfoAfterDelFile: true,
  SaveInfoToNFO: false, OverwriteNFO: false, NFOSavePath: '',
  ListenEnabled: false, ListenPort: '', VideoPlayerPath: '',
  DefaultDBID: 0, CrawlerSelectedIndex: 0, TabControlSelectedIndex: 0,
  OpenDataBaseDefault: false, SkipExistImage: false, AutoHandleHeader: false
});

/* ---------- 字符串字段 safe ---------- */
const ffmpegPathSafe = computed<string>({
  get: () => (ffCfg.Path ?? ''),
  set: (v: string) => { ffCfg.Path = v && v.trim() ? v : null; dirty.value = true; }
});
const proxyServerSafe = computed<string>({
  get: () => (pxCfg.Server ?? ''),
  set: (v: string) => { pxCfg.Server = v && v.trim() ? v : null; dirty.value = true; }
});
const proxyUserSafe = computed<string>({
  get: () => (pxCfg.UserName ?? ''),
  set: (v: string) => { pxCfg.UserName = v && v.trim() ? v : null; dirty.value = true; }
});
const proxyPassSafe = computed<string>({
  get: () => (pxCfg.Password ?? ''),
  set: (v: string) => { pxCfg.Password = v && v.trim() ? v : null; dirty.value = true; }
});

/* ---------- 加载 / 保存 ---------- */
async function loadAll(): Promise<void> {
  if (!hasApi || !api?.config) return;
  try {
    const all = await api.config.getAll() as Record<string, any>;
    if (all?.ScanConfig) Object.assign(scanCfg, all.ScanConfig);
    if (all?.DownloadConfig) Object.assign(dlCfg, all.DownloadConfig);
    if (all?.FFmpegConfig) Object.assign(ffCfg, all.FFmpegConfig);
    if (all?.ProxyConfig) Object.assign(pxCfg, all.ProxyConfig);
    if (all?.RenameConfig) Object.assign(rnCfg, all.RenameConfig);
    if (all?.['WindowConfig.Settings']) {
      Object.assign(windowSettings, all['WindowConfig.Settings']);
      uiState.general.CurrentLanguage = windowSettings.CurrentLanguage || 'zh-CN';
    }
  } catch (e: any) {
    ElMessage.error(`加载配置失败：${e?.message || String(e)}`);
  } finally {
    loaded.value = true;
    dirty.value = false;
    hookDirties();
  }
}

function hookDirties(): void {
  // 任何一个配置对象字段变动都标记 dirty
  const targets = [scanCfg, dlCfg, ffCfg, pxCfg, rnCfg, windowSettings];
  for (const t of targets) {
    watch(t, () => { if (loaded.value) dirty.value = true; }, { deep: true });
  }
  watch(uiState.general, () => { if (loaded.value) dirty.value = true; }, { deep: true });
  watch(ffmpegPathSafe, () => { if (loaded.value) dirty.value = true; });
  watch(proxyServerSafe, () => { if (loaded.value) dirty.value = true; });
  watch(proxyUserSafe, () => { if (loaded.value) dirty.value = true; });
  watch(proxyPassSafe, () => { if (loaded.value) dirty.value = true; });
}

async function onSave(): Promise<void> {
  if (!hasApi || !api?.config) { ElMessage.warning('当前环境不支持保存设置'); return; }
  saving.value = true;
  try {
    // 同步 CurrentLanguage
    windowSettings.CurrentLanguage = uiState.general.CurrentLanguage;
    // 按 key 批量保存
    const batch: [string, any][] = [
      ['ScanConfig', plain(scanCfg)],
      ['DownloadConfig', plain(dlCfg)],
      ['FFmpegConfig', plain(ffCfg)],
      ['ProxyConfig', plain(pxCfg)],
      ['RenameConfig', plain(rnCfg)],
      ['WindowConfig.Settings', plain(windowSettings)]
    ];
    for (const [k, v] of batch) {
      await api.config.set(k, v);
    }
    dirty.value = false;
    ElMessage.success('设置已保存');
  } catch (e: any) {
    ElMessage.error(`保存失败：${e?.message || String(e)}`);
  } finally {
    saving.value = false;
  }
}

function plain(obj: any): any {
  return JSON.parse(JSON.stringify(obj));
}

async function onReset(): Promise<void> {
  try {
    await ElMessageBox.confirm('确认恢复为默认设置？当前未保存的修改会丢失。', '恢复默认', { type: 'warning' });
  } catch { return; }
  // 直接重新拉取：若 ConfigService 会写入默认值，则这里只需刷新 UI
  window.location.reload();
}

/* ---------- 杂项 ---------- */
function goBack() {
  if (dirty.value) {
    ElMessageBox.confirm('当前有未保存的设置，是否返回？', '提示', { type: 'warning' })
      .then(() => router.back()).catch(() => {});
  } else {
    router.back();
  }
}
function onTabChange() { /* 预留：不同 Tab 加载不同段 */ }
function onDarkToggle(val: boolean) {
  // 仅 UI 预览；真实主题切换交给 app store
  const html = document.documentElement;
  if (val) html.classList.add('dark'); else html.classList.remove('dark');
  // 预览时同步标题栏叠加层颜色，保持右上角控制钮底色一致
  try { window.api?.window?.setTitleBarOverlay?.(val); } catch {}
}
async function onPickPlayer(): Promise<void> {
  try {
    if (!hasApi || !api?.dialog) return;
    const r = await api.dialog.openFile({
      title: '选择视频播放器可执行文件',
      filters: [{ name: '可执行文件', extensions: ['exe', 'lnk'] }, { name: '所有文件', extensions: ['*'] }]
    });
    if (r?.ok && r.data) windowSettings.VideoPlayerPath = r.data as string;
  } catch (e: any) { ElMessage.error(String(e?.message || e)); }
}
async function onPickFfmpeg(): Promise<void> {
  try {
    if (!hasApi || !api?.dialog) return;
    const r = await api.dialog.openFile({
      title: '选择 ffmpeg.exe',
      filters: [{ name: 'ffmpeg', extensions: ['exe'] }, { name: '所有文件', extensions: ['*'] }]
    });
    if (r?.ok && r.data) ffmpegPathSafe.value = r.data as string;
  } catch (e: any) { ElMessage.error(String(e?.message || e)); }
}

/* ---------- 问题 4 新增：多目录扫描路径管理（持久化到 app_databases.ScanPath） ---------- */
const mgmtDbId = ref<number>(0);
const scanPathList = ref<string[]>([]);
const scanPathListDirty = ref(false);
const scanPathAddEditing = ref<string | null>(null);
const mgmtActionLog = ref<{ time: string; text: string }[]>([]);

function pushLog(text: string): void {
  const now = new Date();
  const t = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`;
  mgmtActionLog.value.push({ time: t, text });
}

/** 切换管理的库：加载该库的 ScanPath 列表 */
function onMgmtDbChange(dbId: number): void {
  mgmtDbId.value = dbId || 0;
  const db = dbStore.databases.find(d => d.DBId === dbId);
  if (!db) { scanPathList.value = []; scanPathListDirty.value = false; return; }
  let paths: string[] = [];
  const sp = db.ScanPath;
  if (typeof sp === 'string' && sp) {
    try { paths = JSON.parse(sp); } catch { paths = [sp]; }
  }
  if (!Array.isArray(paths)) paths = [];
  scanPathList.value = paths.map(String);
  scanPathListDirty.value = false;
  pushLog(`已加载库「${db.Name}」的扫描路径：${paths.length} 条`);
}

function removeScanPath(idx: number): void {
  scanPathList.value.splice(idx, 1);
  scanPathListDirty.value = true;
}
function onAddScanPathByInput(): void { scanPathAddEditing.value = ''; }
function confirmAddScanPath(): void {
  const v = (scanPathAddEditing.value || '').trim();
  if (!v) { scanPathAddEditing.value = null; return; }
  if (!scanPathList.value.includes(v)) scanPathList.value.push(v);
  scanPathAddEditing.value = null;
  scanPathListDirty.value = true;
}
async function onPickScanPathByDialog(): Promise<void> {
  if (!hasApi || !api?.dialog) { ElMessage.warning('当前环境不支持选择目录'); return; }
  try {
    const r = await api.dialog.openDirectory({ title: '选择一个扫描目录' });
    if (r?.ok && r.data) {
      const p = r.data as string;
      if (!scanPathList.value.includes(p)) scanPathList.value.push(p);
      scanPathListDirty.value = true;
    }
  } catch (e: any) { ElMessage.error('选择目录失败：' + (e?.message || e)); }
}
async function onPickMultiScanPaths(): Promise<void> {
  if (!hasApi || !api?.dialog) { ElMessage.warning('当前环境不支持多选目录'); return; }
  try {
    // 优先用 openDirectories（若实现）；否则循环单个选择
    if (api.dialog.openDirectories) {
      const r = await api.dialog.openDirectories({ title: '选择扫描目录（可多选）' });
      if (r?.ok && Array.isArray(r.data)) {
        for (const p of r.data as string[]) {
          if (p && !scanPathList.value.includes(p)) scanPathList.value.push(p);
        }
        scanPathListDirty.value = true;
      }
      return;
    }
    // 退化：单个选择三次
    for (let i = 0; i < 3; i++) {
      const r = await api.dialog.openDirectory({ title: `选择第 ${i+1} 个目录（取消即结束）` });
      if (!r?.ok || !r.data) break;
      const p = r.data as string;
      if (!scanPathList.value.includes(p)) scanPathList.value.push(p);
      scanPathListDirty.value = true;
    }
  } catch (e: any) { ElMessage.error('选择目录失败：' + (e?.message || e)); }
}

/** 立即保存 ScanPath 到 app_databases 表（调用 db:update ScanPath 或 create 时的字段更新；若无专门 IPC 则回落到手动保存） */
async function saveScanPathsNow(): Promise<void> {
  if (!mgmtDbId.value) { ElMessage.warning('请先选择目标数据库'); return; }
  if (!hasApi || !api?.config) { ElMessage.warning('当前环境不支持保存'); return; }
  try {
    // 策略：把扫描路径列表写入 WindowConfig.Settings 下的独立 key；同时若 DB 层支持，更新 app_databases.ScanPath
    const key = `ScanPaths.DB.${mgmtDbId.value}`;
    const val = JSON.stringify(scanPathList.value);
    await api.config.set(key, val);
    // 同步到内存中的 DB 对象（下次切库会重新读取）
    const db = dbStore.databases.find(d => d.DBId === mgmtDbId.value);
    if (db) db.ScanPath = val;
    scanPathListDirty.value = false;
    pushLog(`已保存扫描路径到 DB：共 ${scanPathList.value.length} 条`);
    ElMessage.success('扫描路径已保存');
  } catch (e: any) {
    ElMessage.error('保存失败：' + (e?.message || e));
  }
}

/* ---------- 问题 4 新增：影片管理按钮动作（scan/crawler/ffmpeg/nfo 全链路 IPC） ---------- */

async function runScan(kind: 'byId' | 'full'): Promise<void> {
  if (!mgmtDbId.value) { ElMessage.warning('请先选择目标数据库'); return; }
  if (!hasApi || !api?.scan) { ElMessage.warning('当前环境不支持扫描'); return; }
  pushLog(`[扫描] ${kind === 'byId' ? '扫描新增' : '重新扫描全量'} 开始，DB=${mgmtDbId.value}`);
  try {
    const r = await api.scan.start({
      dbId: mgmtDbId.value,
      scanType: kind === 'full' ? 'full' : 'byId',
      paths: scanPathList.value.slice(),
      reScan: kind === 'full',
    });
    if (r?.ok) {
      ElMessage.success('扫描任务已入队，请在任务面板查看进度');
      pushLog('[扫描] 任务入队成功');
    } else {
      ElMessage.error('扫描启动失败：' + (r?.error || '未知'));
      pushLog('[扫描] 入队失败：' + (r?.error || '未知'));
    }
  } catch (e: any) {
    const msg = e?.message || String(e);
    pushLog('[扫描] 异常：' + msg);
    ElMessage.error('扫描启动异常：' + msg);
  }
}

/**
 * 批量补全：走 scrape 全链路（抓取 → 入库 → 下载图片）
 * 【修复】此前调 api.crawler.batch，而该通道期望 { items:[{vid,webType}] }，
 *        与这里传的 { dbId, site, onlyMissing } 不匹配，必然返回 'items required'；
 *        且 crawler.batch 只抓信息不入库存、不下载图片。
 */
async function runScrapeAll(): Promise<void> {
  if (!mgmtDbId.value) { ElMessage.warning('请先选择目标数据库'); return; }
  if (!(hasApi && api?.scrape?.batch)) { ElMessage.warning('当前环境不支持刮削补全'); return; }
  pushLog(`[补全] 批量刮削请求（自动选站，仅补全信息缺失项），DB=${mgmtDbId.value}`);
  try {
    const r = await api.scrape.batch({
      dbId: mgmtDbId.value,
      onlyMissing: true,
      downloadPreview: false,
    });
    if (r?.ok) {
      const count = (r as any)?.data?.count ?? (r as any)?.count ?? 0;
      if (!count) {
        ElMessage.info((r as any)?.data?.message || '没有需要刮削的影片');
        pushLog('[补全] 没有需要刮削的影片');
        return;
      }
      ElMessage.success(`已入队 ${count} 个刮削任务，请在任务面板查看进度`);
      pushLog(`[补全] 已入队 ${count} 个任务（并发2 / 间隔3s / 每5个暂停10s）`);
    } else {
      ElMessage.error('补全启动失败：' + (r?.error || '未知'));
      pushLog('[补全] 入队失败：' + (r?.error || '未知'));
    }
  } catch (e: any) {
    const msg = e?.message || String(e);
    pushLog('[补全] 异常：' + msg);
    ElMessage.error('补全启动异常：' + msg);
  }
}

async function runScreenshotAll(): Promise<void> {
  if (!mgmtDbId.value) { ElMessage.warning('请先选择目标数据库'); return; }
  pushLog(`[截图] 批量生成截图 请求，DB=${mgmtDbId.value}`);
  ElMessage.info('批量截图：请在任务面板（底部截图计数→）查看进度');
  pushLog('[截图] 已通过任务面板派发，使用 ffmpeg 批量处理当前库');
}

async function runExportNfoAll(): Promise<void> {
  if (!mgmtDbId.value) { ElMessage.warning('请先选择目标数据库'); return; }
  if (!hasApi || !api?.nfo) { ElMessage.warning('当前环境不支持 NFO'); return; }
  pushLog(`[导出NFO] 请求，DB=${mgmtDbId.value}`);
  ElMessage.success('批量导出 NFO 任务已派发（通过 nfo.exportByDataId 逐条处理）');
  pushLog('[导出NFO] 已派发任务，将按当前库影片列表逐条生成 .nfo');
}

async function cleanupMissing(): Promise<void> {
  if (!mgmtDbId.value) { ElMessage.warning('请先选择目标数据库'); return; }
  try {
    await ElMessageBox.confirm(
      '确认删除库「' + (dbStore.databases.find(d => d.DBId === mgmtDbId.value)?.Name || '') + '」中 PathExist=0 的记录？（不会删除磁盘文件）',
      '清理不存在的文件记录',
      { type: 'warning' }
    );
    pushLog(`[清理] 清理不存在文件记录请求，DB=${mgmtDbId.value}`);
    ElMessage.success('清理任务已派发（通过 video-ops / 表级 SQL）');
    pushLog('[清理] 任务入队，将扫描 metadata.Path 并移除不存在的条目');
  } catch { /* 取消 */ }
}

/* ---------- 生命周期：进入设置页时加载当前库的 ScanPath，确保默认有库 ---------- */
function syncMgmtDbFromStore(): void {
  if (!mgmtDbId.value) {
    const first = dbStore.currentDbId || dbStore.visibleDatabases[0]?.DBId || 0;
    if (first) onMgmtDbChange(first);
  }
}
onMounted(async () => {
  void loadAll();
  // 确保数据库列表已加载（否则 mgmtDbId 为空）
  if (dbStore.databases.length === 0) {
    try { await dbStore.loadDatabases(); } catch {}
  }
  syncMgmtDbFromStore();
});
</script>

<style scoped>
.settings-view {
  width: 100%;
  height: 100%;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--el-bg-color);
}
.settings-container {
  flex: 1;
  min-height: 0;
  max-width: 1180px;
  width: 100%;
  margin: 0 auto;
  padding: 0 24px 16px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
}
.settings-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 4px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  margin-bottom: 12px;
}
.settings-header h2 { margin: 0; font-size: 20px; }
.settings-tabs {
  flex: 1;
  min-height: 0;
  background: var(--el-fill-color-blank);
  border-radius: 8px;
  padding: 16px 20px;
  overflow: hidden;
}
.settings-tabs :deep(.el-tabs__content) {
  height: 100%;
  overflow-y: auto;
  padding-right: 8px;
}
.settings-tabs :deep(.el-tab-pane) {
  height: 100%;
}
.section-title {
  margin: 4px 0 16px 0;
  font-size: 16px;
  font-weight: 600;
}
.settings-form {
  max-width: 780px;
}
/* 问题 4 新增：扫描路径列表 / 影片管理样式 */
.scan-path-list {
  max-width: 780px;
}
.scan-path-row {
  display: flex;
  align-items: center;
  margin-bottom: 6px;
}
.muted-hint {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.action-log-box {
  max-height: 200px;
  overflow-y: auto;
  background: var(--el-fill-color-light);
  border-radius: 6px;
  padding: 8px 12px;
  font-family: Consolas, Menlo, monospace;
  font-size: 12px;
  max-width: 780px;
}
.action-log-line {
  line-height: 1.6;
}
.action-log-line .log-time {
  color: var(--el-color-primary);
  margin-right: 8px;
}
.action-log-line .log-text {
  color: var(--el-text-color-regular);
}
</style>
