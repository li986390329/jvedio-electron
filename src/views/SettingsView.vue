<!--
  设置页 SettingsView.vue
  【布局】与首页 MainView 保持一致：TitleBar + 左侧导航（SideBar 同款视觉）+ 右侧内容区。
  【结构】导航分两组：
    - 数据源与地址：影片扫描数据源 / 地址配置 / 演员信息数据源（三个模块均支持增删改查）
    - 基础设置：通用 / 下载 / 网络 / 重命名 / 视频压缩
  【返回】只在左侧导航顶部保留一个返回按钮（标题栏不再重复放一个）。
-->
<template>
  <div class="settings-view">
    <!-- 顶部不再放「返回主界面」：左下角侧栏已有返回按钮，两者重复 -->
    <TitleBar title="Jvedio · 设置" />

    <div class="root-horiz">
      <!-- ===== 左侧导航（与首页 SideBar 同款） ===== -->
      <aside class="settings-side">
        <div class="side-top">
          <el-tooltip content="返回主界面">
            <button class="back-btn" @click="goBack">
              <el-icon :size="18"><ArrowLeft /></el-icon>
            </button>
          </el-tooltip>
          <span class="side-top-title">设置</span>
        </div>

        <el-scrollbar class="side-nav">
          <div v-for="g in navGroups" :key="g.title" class="nav-group">
            <div class="nav-group-title">{{ g.title }}</div>
            <div
              v-for="it in g.items"
              :key="it.key"
              class="nav-item"
              :class="{ active: activeNav === it.key }"
              :title="it.desc"
              @click="activeNav = it.key">
              <div class="icon"><el-icon :size="17"><component :is="it.icon" /></el-icon></div>
              <div class="label text-ellipsis">{{ it.label }}</div>
            </div>
          </div>
        </el-scrollbar>

        <div class="side-bottom">
          <span class="mini-logo">
            <el-icon :size="16" color="var(--el-color-primary)"><VideoPlay /></el-icon>
            <span class="logo-text">Jvedio</span>
          </span>
        </div>
      </aside>

      <!-- ===== 右侧内容 ===== -->
      <div class="content">
        <div class="content-head">
          <div class="head-left">
            <h2>{{ currentNav?.label }}</h2>
            <span class="head-desc">{{ currentNav?.desc }}</span>
          </div>
          <div class="head-right">
            <el-tag v-if="dirty" type="warning" size="small">未保存</el-tag>
            <el-button :disabled="!dirty" :loading="saving" type="primary" @click="onSave">保存设置</el-button>
            <el-button @click="onReset">恢复默认</el-button>
          </div>
        </div>

        <el-scrollbar class="content-body">
          <div class="content-inner">
            <ScanSourcePanel v-if="activeNav === 'scan-source'" :scan="scanCfg" />
            <ServersPanel v-else-if="activeNav === 'servers'" />
            <ActorSourcePanel v-else-if="activeNav === 'actor-source'" />
            <R18Panel v-else-if="activeNav === 'r18'" />
            <GeneralPanel v-else-if="activeNav === 'general'" :general="uiState.general" :win="windowSettings" :drive="driveCfg" />
            <DownloadPanel v-else-if="activeNav === 'download'" :dl="dlCfg" :ff="ffCfg" />
            <NetworkPanel v-else-if="activeNav === 'network'" :px="pxCfg" :win="windowSettings" />
            <RenamePanel v-else-if="activeNav === 'rename'" :rn="rnCfg" />
            <VideoCompressPanel v-else-if="activeNav === 'video-compress'" :compress="cpCfg" />
            <SyncPanel v-else-if="activeNav === 'sync'" :scrape="scrapeCfg" />
            <FilenameFixPanel v-else-if="activeNav === 'filename-fix'" />
            <SubtitlePanel v-else-if="activeNav === 'subtitle'" :sub="subCfg" @saved="onSubSaved" />
          </div>
        </el-scrollbar>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  ArrowLeft, VideoPlay, FolderOpened, Link, User, Setting, Picture, Connection, EditPen, Coin, Refresh, Files,
} from '@element-plus/icons-vue';
import TitleBar from '@/components/layout/TitleBar.vue';
import ScanSourcePanel from '@/components/settings/ScanSourcePanel.vue';
import ServersPanel from '@/components/settings/ServersPanel.vue';
import ActorSourcePanel from '@/components/settings/ActorSourcePanel.vue';
import GeneralPanel from '@/components/settings/GeneralPanel.vue';
import DownloadPanel from '@/components/settings/DownloadPanel.vue';
import NetworkPanel from '@/components/settings/NetworkPanel.vue';
import RenamePanel from '@/components/settings/RenamePanel.vue';
import R18Panel from '@/components/settings/R18Panel.vue';
import VideoCompressPanel from '@/components/settings/VideoCompressPanel.vue';
import SyncPanel from '@/components/settings/SyncPanel.vue';
import FilenameFixPanel from '@/components/settings/FilenameFixPanel.vue';
import SubtitlePanel from '@/components/settings/SubtitlePanel.vue';
import { useApi } from '@/composables/use-api';
import type {
  ScanConfigDefaults, DownloadConfigDefaults, FFmpegConfigDefaults,
  ProxyConfigDefaults, WindowSettingsConfig, RenameConfigDefaults,
  CompressConfigDefaults, DriveConfigDefaults, ScrapeConfigDefaults,
  SubtitleConfigDefaults
} from '../../electron/services/config-service';

interface NavItem {
  key: string; label: string; desc: string;
  /** element-plus 图标组件（用于 <component :is>） */
  icon: any;
}

const router = useRouter();
const { api, hasApi } = useApi();

/** 左侧导航（分组，与首页侧栏的分组标题视觉一致） */
const navGroups: { title: string; items: NavItem[] }[] = [
  {
    title: '数据源与地址',
    items: [
      { key: 'scan-source',  label: '影片扫描数据源', desc: '配置每个库从哪些目录扫描影片（增删改查）', icon: FolderOpened },
      { key: 'servers',      label: '地址配置',       desc: '影片刮削站点的入口地址（增删改查）',       icon: Link },
      { key: 'actor-source', label: '演员信息数据源', desc: '演员档案与头像来源（增删改查）',           icon: User },
    ],
  },
  {
    title: '基础设置',
    items: [
      { key: 'general',  label: '通用',   desc: '语言、主题、卡片宽度与播放器路径', icon: Setting },
      { key: 'download', label: '下载',   desc: '刮削下载项与 FFmpeg 截图参数',      icon: Picture },
      { key: 'network',  label: '网络',   desc: '代理与 HTTP 超时设置',              icon: Connection },
      { key: 'rename',   label: '重命名', desc: '批量重命名的默认规则',              icon: EditPen },
      { key: 'video-compress', label: '视频压缩', desc: 'FFmpeg 无损压缩：档位、输出方式与批量任务', icon: Coin },
      { key: 'sync', label: '同步设置', desc: '补全任务的并发数（运行中可实时调整）', icon: Refresh },
      { key: 'filename-fix', label: '文件名规范', desc: '批量修正文件名与番号不一致，并同步库内地址', icon: Files },
      { key: 'subtitle', label: '字幕生成', desc: '离线为影片生成中文字幕（语音识别 + 翻译）', icon: VideoPlay },
    ],
  },
];

const activeNav = ref('scan-source');
const currentNav = computed<NavItem | undefined>(() => {
  for (const g of navGroups) {
    const hit = g.items.find(i => i.key === activeNav.value);
    if (hit) return hit;
  }
  return undefined;
});

const saving = ref(false);
const loaded = ref(false);
const dirty = ref(false);

/* ---------- UI 状态（非持久化） ---------- */
const uiState = reactive({
  general: { CurrentLanguage: 'zh-CN', dark: false, cardWidth: 200 },
});

/* ---------- 持久化配置 ---------- */
const scanCfg = reactive<ScanConfigDefaults>({
  MinFileSize: 0, ScanOnStartUp: false, CopyNFOOverwriteImage: false,
  CopyNFOPicture: true, CopyNFOActorPicture: true, CopyNFOPreview: true,
  CopyNFOScreenShot: true, CopyNFOActorPath: '.actor',
  CopyNFOScreenShotPath: '.screenshot', CopyNFOPreviewPath: '.preview',
  FetchVID: true, LoadDataAfterScan: true,
  DataExistsIndexAfterScan: true, ImageExistsIndexAfterScan: true, ScanNfo: true,
  AutoScanEnabled: false, AutoScanMode: 'daily' as 'daily' | 'interval', AutoScanTime: '03:00',
  AutoScanIntervalHours: 6, AutoScanAutoSync: false,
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
const cpCfg = reactive<CompressConfigDefaults>({
  PresetId: 'visual-lossless-h265', Mode: 'replace', KeepBackup: false,
  Concurrency: 1, Threads: 0, FFmpegPath: null,
});
const scrapeCfg = reactive<ScrapeConfigDefaults>({
  Concurrency: 2,
});
const rnCfg = reactive<RenameConfigDefaults>({
  RemoveTitleSpace: false, AddRenameTag: false,
  OutSplit: null, InSplit: null, FormatString: '', DEFAULT_NULL_STRING: 'NULL'
});
const driveCfg = reactive<DriveConfigDefaults>({
  AutoHide: true
});
const subCfg = reactive<SubtitleConfigDefaults>({
  Enabled: false,
  AsrExePath: '', AsrModelPath: '',
  AsrRoot: '', AsrModelDir: '',
  AsrThreads: 0, AsrBeam: true, AsrMaxContext: 0, AsrProcessors: 1,
  Language: 'ja', Concurrency: 1,
  AudioPreprocess: true, PreferEmbedded: true, PreferExternal: true,
  TranslateBackend: 'none', TranslateCommand: '',
  TranslateDevicePolicy: 'auto',
  TranslateOnlineProvider: 'mymemory', TranslateOnlineConcurrency: 8,
  TranslateOnlineTimeoutMs: 20000, TranslateOnlineEndpoint: '',
  TranslateOnlineKey: '', TranslateOnlineEmail: '',
  OutputSuffix: '.zh',
});
const windowSettings = reactive<WindowSettingsConfig>({
  PicPathMode: 1, AutoGenScreenShot: true, CloseToTaskBar: true, TeenMode: true,
  AutoAddPrefix: true, Prefix: '', AutoBackupPeriodIndex: 1, AutoBackup: true,
  DetailShowBg: true, CurrentLanguage: 'zh-CN', DownloadWhenTitleNull: true,
  IgnoreCertVal: true, HotKeyEnable: false, HotKeyModifiers: 0, HotKeyVK: 0,
  Debug: false, ImageCache: true, DelInfoAfterDelFile: true,
  SaveInfoToNFO: false, OverwriteNFO: false, NFOSavePath: '',
  ListenEnabled: false, ListenPort: '', VideoPlayerPath: '',
  // true = 用内置（自研）播放器；false = 系统默认 / 指定外部播放器
  UseInternalPlayer: true,
  DefaultDBID: 0, CrawlerSelectedIndex: 0, TabControlSelectedIndex: 0,
  OpenDataBaseDefault: false, SkipExistImage: false, AutoHandleHeader: false
});

/* ---------- 加载 / 保存 ---------- */
async function loadAll(): Promise<void> {
  if (!hasApi || !api?.config) return;
  try {
    // 【关键】config:getAll 和 config:get 一样返回 { ok, data } 信封（见 settings.ipc.ts），
    // 必须取 .data。之前直接把信封当配置表用，all.ScanConfig 之类恒为 undefined，
    // 于是所有面板加载到的都是默认值；更糟的是点「保存设置」会把这些默认值写回数据库，
    // 把用户真正保存过的配置覆盖掉 —— 表现就是「保存了，下次进来还要重新填」。
    const resp: any = await api.config.getAll();
    const all = (resp?.ok ? resp.data : resp) as Record<string, any>;
    if (all?.ScanConfig) Object.assign(scanCfg, all.ScanConfig);
    if (all?.DownloadConfig) Object.assign(dlCfg, all.DownloadConfig);
    if (all?.FFmpegConfig) Object.assign(ffCfg, all.FFmpegConfig);
    if (all?.ProxyConfig) Object.assign(pxCfg, all.ProxyConfig);
    if (all?.RenameConfig) Object.assign(rnCfg, all.RenameConfig);
    if (all?.CompressConfig) Object.assign(cpCfg, all.CompressConfig);
    if (all?.ScrapeConfig) Object.assign(scrapeCfg, all.ScrapeConfig);
    if (all?.DriveConfig) Object.assign(driveCfg, all.DriveConfig);
    if (all?.SubtitleConfig) Object.assign(subCfg, all.SubtitleConfig);
    if (all?.['WindowConfig.Settings']) {
      Object.assign(windowSettings, all['WindowConfig.Settings']);
      uiState.general.CurrentLanguage = windowSettings.CurrentLanguage || 'zh-CN';
    }
  } catch (e: any) {
    ElMessage.error(`加载配置失败：${e?.message || String(e)}`);
  } finally {
    loaded.value = true;
    hookDirties();
    // 先注册监听、再以「刚加载完的状态」作为基线，避免把加载本身当成改动
    markBaseline();
  }
}

/**
 * 「未保存」不能一看 watcher 触发就点亮 —— 控件初始化（比如数字框把 0 夹到 min）
 * 也会触发，于是用户什么都没改就看到「未保存」。
 * 改为和「上次保存/加载时的快照」逐字比对，只有内容真的变了才算脏。
 */
let baseline = '';
function currentSnapshot(): string {
  return JSON.stringify([
    scanCfg, dlCfg, ffCfg, pxCfg, rnCfg, cpCfg, scrapeCfg, subCfg, windowSettings, uiState.general,
  ]);
}
/** 记下当前状态为「已保存」基线 */
function markBaseline(): void {
  baseline = currentSnapshot();
  dirty.value = false;
}

function hookDirties(): void {
  const onChange = () => { if (loaded.value) dirty.value = currentSnapshot() !== baseline; };
  for (const t of [scanCfg, dlCfg, ffCfg, pxCfg, rnCfg, cpCfg, scrapeCfg, subCfg, windowSettings]) {
    watch(t, onChange, { deep: true });
  }
  watch(uiState.general, onChange, { deep: true });
}

/** 字幕面板自己即时落盘了，这里同步清掉「未保存」 */
function onSubSaved(): void {
  if (loaded.value) markBaseline();
}

function plain(obj: any): any {
  return JSON.parse(JSON.stringify(obj));
}

async function onSave(): Promise<void> {
  if (!hasApi || !api?.config) { ElMessage.warning('当前环境不支持保存设置'); return; }
  saving.value = true;
  try {
    windowSettings.CurrentLanguage = uiState.general.CurrentLanguage;
    const batch: [string, any][] = [
      ['ScanConfig', plain(scanCfg)],
      ['DownloadConfig', plain(dlCfg)],
      ['FFmpegConfig', plain(ffCfg)],
      ['ProxyConfig', plain(pxCfg)],
      ['RenameConfig', plain(rnCfg)],
      ['CompressConfig', plain(cpCfg)],
      ['ScrapeConfig', plain(scrapeCfg)],
      ['DriveConfig', plain(driveCfg)],
      ['SubtitleConfig', plain(subCfg)],
      ['WindowConfig.Settings', plain(windowSettings)]
    ];
    for (const [k, v] of batch) {
      await api.config.set(k, v);
    }
    // 让「外接磁盘自动隐藏」开关立即生效（关闭时清空离线标记并恢复影片）
    try { await api.drive.setAutoHide(driveCfg.AutoHide); } catch { /* ignore */ }
    markBaseline();
    ElMessage.success('设置已保存');
  } catch (e: any) {
    ElMessage.error(`保存失败：${e?.message || String(e)}`);
  } finally {
    saving.value = false;
  }
}

async function onReset(): Promise<void> {
  try {
    await ElMessageBox.confirm('确认恢复为默认设置？当前未保存的修改会丢失。', '恢复默认', { type: 'warning' });
  } catch { return; }
  window.location.reload();
}

function goBack(): void {
  // 返回「上一页」（从主页/启动页进入设置时即回到对应页面），而非固定跳到 /（会重定向到启动页）。
  // 仅在无历史记录兜底时退回主页，避免深链接直开设置页时 back() 无目标。
  const back = (): void => {
    const state = (window.history.state ?? {}) as { back?: string | null }
    if (state.back) router.back()
    else router.push('/main')
  }
  if (dirty.value) {
    ElMessageBox.confirm('当前有未保存的设置，是否返回主界面？', '提示', { type: 'warning' })
      .then(() => back()).catch(() => {});
  } else {
    back()
  }
}

onMounted(() => void loadAll());
</script>

<style scoped>
.settings-view {
  width: 100%; height: 100%; flex: 1;
  min-width: 0; min-height: 0;
  display: flex; flex-direction: column;
  background: var(--window-bg); color: var(--window-fg);
  overflow: hidden;
}
.root-horiz {
  flex: 1; min-width: 0; min-height: 0; width: 100%;
  display: flex; align-items: stretch; position: relative; overflow: hidden;
}

/* ===== 左侧导航（与 SideBar 同款） ===== */
.settings-side {
  width: 208px; flex-shrink: 0; height: 100%;
  background: var(--sidebar-bg);
  border-right: 1px solid var(--divider-color);
  display: flex; flex-direction: column; min-width: 0;
}
.side-top {
  padding: 10px 12px; display: flex; align-items: center; gap: 8px;
  border-bottom: 1px solid var(--divider-color); min-height: 52px;
}
.side-top-title { font-size: 14px; font-weight: 600; color: var(--window-fg); }
.back-btn {
  width: 32px; height: 32px; flex-shrink: 0;
  border: 1px solid var(--divider-color);
  background: var(--window-bg); color: var(--window-sub-fg);
  border-radius: 8px; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all .15s;
}
.back-btn:hover {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg);
  border-color: var(--el-color-primary-light-5);
}
.side-nav { flex: 1 1 auto; min-height: 0; padding: 8px 6px; }
.nav-group { margin-bottom: 10px; }
.nav-group-title {
  font-size: 11px; color: var(--sidebar-group-title-fg);
  padding: 8px 10px 4px; font-weight: 600; letter-spacing: .5px;
}
.nav-item {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 10px; margin-bottom: 2px; border-radius: 8px;
  cursor: pointer; color: var(--window-sub-fg);
  transition: background .12s, color .12s; position: relative;
}
.nav-item:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }
.nav-item.active {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg); font-weight: 600;
}
.nav-item.active::before {
  content: ''; position: absolute;
  left: -6px; top: 8px; bottom: 8px; width: 3px;
  border-radius: 999px; background: var(--sidebar-active-fg);
}
.nav-item .icon {
  width: 26px; height: 26px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center; border-radius: 6px;
}
.nav-item.active .icon { background: rgba(64,158,255,.12); }
.nav-item .label { flex: 1; min-width: 0; font-size: 13px; }
.side-bottom {
  padding: 8px 12px; border-top: 1px solid var(--divider-color); min-height: 56px;
}
.mini-logo { display: flex; align-items: center; }
.logo-text { margin-left: 4px; font-weight: 700; font-size: 12px; color: var(--window-sub-fg); }

/* ===== 右侧内容 ===== */
.content {
  flex: 1; min-width: 0; min-height: 0;
  display: flex; flex-direction: column;
  background: var(--window-bg);
}
.content-head {
  display: flex; justify-content: space-between; align-items: center; gap: 16px;
  padding: 12px 20px; border-bottom: 1px solid var(--divider-color);
}
.head-left { display: flex; align-items: baseline; gap: 12px; min-width: 0; }
.head-left h2 { margin: 0; font-size: 18px; font-weight: 600; }
.head-desc {
  font-size: 12px; color: var(--window-muted-fg);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.head-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.content-body { flex: 1; min-height: 0; }
.content-inner { padding: 18px 20px 32px; }
</style>
