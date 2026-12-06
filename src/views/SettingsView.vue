<!--
  设置页 SettingsView.vue
  【布局】与首页 MainView 保持一致：TitleBar + 左侧导航（SideBar 同款视觉）+ 右侧内容区。
  【结构】导航分两组：
    - 数据源与地址：影片扫描数据源 / 地址配置 / 演员信息数据源（三个模块均支持增删改查）
    - 基础设置：通用 / 下载 / 网络 / 重命名 / 视频压缩
  【返回】只在左侧导航顶部保留一个返回按钮（标题栏不再重复放一个）。
-->
<template>
  <div class="settings-view ds-view-root">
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

        <!-- 导航搜索：11 个面板靠肉眼找不划算，输入即过滤（匹配名称与说明） -->
        <div class="side-search" :class="{ filled: !!navQuery }">
          <svg class="side-search-ico" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.5" />
            <path d="M10.4 10.4 14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" />
          </svg>
          <input
            v-model="navQuery"
            class="side-search-input"
            type="text"
            placeholder="搜索设置项  ↑↓ 切换"
            spellcheck="false"
            aria-label="搜索设置项"
            @keydown.down.prevent="moveNav(1)"
            @keydown.up.prevent="moveNav(-1)"
            @keydown.enter.prevent="activateFocused"
            @keydown.esc="navQuery = ''" />
          <button v-if="navQuery" class="side-search-clear" title="清空搜索" aria-label="清空搜索" @click="navQuery = ''">
            <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
              <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none" />
            </svg>
          </button>
        </div>

        <el-scrollbar class="side-nav">
          <div ref="sideNavEl">
            <div v-for="g in filteredGroups" :key="g.title" class="nav-group">
              <div class="nav-group-title">{{ g.title }}</div>
              <button
                v-for="it in g.items"
                :key="it.key"
                type="button"
                role="tab"
                class="nav-item ds-enter"
                :class="{ active: activeNav === it.key }"
                :aria-selected="activeNav === it.key"
                :data-nav="it.key"
                :style="{ '--i': navIndexOf(it.key) }"
                :title="it.desc"
                @click="activeNav = it.key">
                <span class="icon"><el-icon :size="17"><component :is="it.icon" /></el-icon></span>
                <span class="label text-ellipsis">{{ it.label }}</span>
              </button>
            </div>
            <!-- 搜索无命中：给一句明确的话，否则空列表会被当成「加载中」 -->
            <p v-if="!filteredGroups.length" class="nav-empty">没有匹配「{{ navQuery }}」的设置项</p>
          </div>
        </el-scrollbar>

        <div class="side-bottom">
          <!-- 与主页面 SideBar 底部同款：品牌 logo.svg + 名称，样式保持一致 -->
          <span class="mini-logo" title="Jvedio">
            <img class="logo-img" src="/logo.svg" alt="Jvedio" draggable="false" />
            <span class="logo-text">Jvedio</span>
          </span>
        </div>
      </aside>

      <!-- ===== 右侧内容 ===== -->
      <div class="content">
        <div class="content-head">
          <div class="head-left">
            <!-- 眉标：先说「属于哪一组」，再说「是哪一项」——
                 一行标题看不出层级，切到「通用」时不知道自己还在「基础设置」里 -->
            <span class="head-eyebrow">{{ currentGroup?.title }}</span>
            <h2>{{ currentNav?.label }}</h2>
            <span class="head-desc">{{ currentNav?.desc }}</span>
          </div>
          <div class="head-right">
            <!-- 未保存：一个小圆点比整块黄色标签更克制，也不抢「保存设置」的主次 -->
            <Transition name="dirty-fade">
              <span v-if="dirty" class="dirty-dot" title="有未保存的修改">
                <i /> 未保存
              </span>
            </Transition>
            <el-button
              :disabled="!dirty"
              :loading="saving"
              type="primary"
              title="保存设置 (Ctrl+S)"
              @click="onSave">
              保存设置
            </el-button>
            <el-button @click="onReset">恢复默认</el-button>
          </div>
        </div>

        <el-scrollbar class="content-body">
          <!-- 首次加载：骨架屏（延迟 120ms 出现，避免快加载时的闪一下） -->
          <div v-if="showSkeleton" class="content-inner">
            <div class="sk-block ds-skeleton" style="height: 132px" />
            <div class="sk-block ds-skeleton" style="height: 208px" />
            <div class="sk-block ds-skeleton" style="height: 168px" />
          </div>

          <Transition v-else name="set-swap" mode="out-in">
            <div :key="activeNav" class="content-inner">
              <ResourcePathsPanel v-if="activeNav === 'resource-paths'" />
              <ScanSourcePanel v-if="activeNav === 'scan-source'" :scan="scanCfg" />
              <ServersPanel v-else-if="activeNav === 'servers'" />
              <ActorSourcePanel v-else-if="activeNav === 'actor-source'" />
              <JavxyPanel v-else-if="activeNav === 'javxy'" />
              <R18Panel v-else-if="activeNav === 'r18'" />
              <GeneralPanel v-else-if="activeNav === 'general'" :general="uiState.general" :win="windowSettings" :drive="driveCfg" />
              <DownloadPanel v-else-if="activeNav === 'download'" :dl="dlCfg" :ff="ffCfg" />
              <NetworkPanel v-else-if="activeNav === 'network'" :px="pxCfg" :win="windowSettings" />
              <SiteAccelPanel v-else-if="activeNav === 'site-accel'" />
              <RenamePanel v-else-if="activeNav === 'rename'" :rn="rnCfg" />
              <VideoCompressPanel v-else-if="activeNav === 'video-compress'" :compress="cpCfg" />
              <SyncPanel v-else-if="activeNav === 'sync'" :scrape="scrapeCfg" />
              <FilenameFixPanel v-else-if="activeNav === 'filename-fix'" />
              <SubtitlePanel v-else-if="activeNav === 'subtitle'" :sub="subCfg" @saved="onSubSaved" />
            </div>
          </Transition>
        </el-scrollbar>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  ArrowLeft, VideoPlay, FolderOpened, Link, User, Setting, Picture, Connection, EditPen, Coin, Refresh, Files,
} from '@element-plus/icons-vue';
import TitleBar from '@/components/layout/TitleBar.vue';
import ResourcePathsPanel from '@/components/settings/ResourcePathsPanel.vue';
import ScanSourcePanel from '@/components/settings/ScanSourcePanel.vue';
import ServersPanel from '@/components/settings/ServersPanel.vue';
import ActorSourcePanel from '@/components/settings/ActorSourcePanel.vue';
import JavxyPanel from '@/components/settings/JavxyPanel.vue';
import GeneralPanel from '@/components/settings/GeneralPanel.vue';
import DownloadPanel from '@/components/settings/DownloadPanel.vue';
import NetworkPanel from '@/components/settings/NetworkPanel.vue';
import RenamePanel from '@/components/settings/RenamePanel.vue';
import R18Panel from '@/components/settings/R18Panel.vue';
import VideoCompressPanel from '@/components/settings/VideoCompressPanel.vue';
import SyncPanel from '@/components/settings/SyncPanel.vue';
import FilenameFixPanel from '@/components/settings/FilenameFixPanel.vue';
import SubtitlePanel from '@/components/settings/SubtitlePanel.vue';
import SiteAccelPanel from '@/components/settings/SiteAccelPanel.vue';
import { useApi } from '@/composables/use-api';
import { useVideoStore } from '@/stores/video.store';
import { runAction, runActionData } from '@/composables/use-async-action';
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
// 卡片宽度（SET-1）：设置项直接驱动 video.store.globalImageWidth → 网格即时生效
const videoStore = useVideoStore();

/** 左侧导航（分组，与首页侧栏的分组标题视觉一致） */
const navGroups: { title: string; items: NavItem[] }[] = [
  {
    title: '数据源与地址',
    items: [
      { key: 'scan-source',  label: '影片扫描数据源', desc: '配置每个库从哪些目录扫描影片（增删改查）', icon: FolderOpened },
      { key: 'servers',      label: '地址配置',       desc: '影片刮削站点的入口地址（增删改查）',       icon: Link },
      { key: 'actor-source', label: '演员信息数据源', desc: '演员档案与头像来源（增删改查）',           icon: User },
      { key: 'javxy', label: '影片预告（Javxy）', desc: '个人口令与账号状态，预告片取源鉴权（3.4）', icon: VideoPlay },
    ],
  },
  {
    title: '基础设置',
    items: [
      { key: 'resource-paths', label: '资源存储位置', desc: '数据库 / 刮削图片 / 缓存 / 日志的存放目录，可一键迁移出 C 盘', icon: Files },
      { key: 'general',  label: '通用',   desc: '语言、主题、卡片宽度与播放器路径', icon: Setting },
      { key: 'download', label: '下载',   desc: '刮削下载项与 FFmpeg 截图参数',      icon: Picture },
      { key: 'network',  label: '网络',   desc: '代理与 HTTP 超时设置',              icon: Connection },
      { key: 'site-accel', label: '站点加速', desc: '镜像轮换、DoH 与静态 IP 兜底',    icon: Connection },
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
/** 当前项所属的分组（内容区眉标用） */
const currentGroup = computed(() => {
  for (const g of navGroups) {
    if (g.items.some(i => i.key === activeNav.value)) return g;
  }
  return undefined;
});

/* ---------- 导航搜索 + 键盘导航 ----------
 * 11 个面板排成一列，靠肉眼找不划算：输入即过滤（名称 + 说明全字段匹配），
 * ↑↓ 在结果里移动、回车直达。 */
const navQuery = ref('');
/** 全部条目拉平（顺序与分组渲染一致），键盘导航与错峰序号共用 */
const flatNav = computed(() => navGroups.flatMap(g => g.items));
const filteredGroups = computed(() => {
  const q = navQuery.value.trim().toLowerCase();
  if (!q) return navGroups;
  return navGroups
    .map(g => ({ ...g, items: g.items.filter(i => `${i.label} ${i.desc}`.toLowerCase().includes(q)) }))
    .filter(g => g.items.length);
});
const filteredFlat = computed(() => filteredGroups.value.flatMap(g => g.items));
/** 错峰入场序号：按「过滤后的顺序」编号，否则筛完再渲染会跳号 */
function navIndexOf(key: string): number {
  return Math.min(filteredFlat.value.findIndex(i => i.key === key), 12);
}
/** ↑↓ 在过滤结果里移动；搜索时若当前项已被过滤掉，从第一条开始 */
function moveNav(dir: 1 | -1): void {
  const list = filteredFlat.value;
  if (!list.length) return;
  const i = list.findIndex(it => it.key === activeNav.value);
  const next = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
  activeNav.value = list[next].key;
}
function activateFocused(): void {
  const list = filteredFlat.value;
  if (!list.length) return;
  if (!list.some(i => i.key === activeNav.value)) activeNav.value = list[0].key;
}
/** 激活项滚动进可视区：键盘连按 ↓ 时不会选到看不见的条目上 */
const sideNavEl = ref<HTMLElement | null>(null);
watch(activeNav, () => {
  void nextTick(() => {
    const el = sideNavEl.value?.querySelector(`[data-nav="${activeNav.value}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: 'nearest' });
  });
});

const saving = ref(false);
const loaded = ref(false);
const dirty = ref(false);
/** 骨架屏可见性：延迟 120ms 才亮，避免配置秒回时闪一下骨架 */
const showSkeleton = ref(false);
let skTimer = 0;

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
  PicPathMode: 1, AutoGenScreenShot: true, CloseToTaskBar: true, TrayNotifications: true, TeenMode: true,
  AutoAddPrefix: true, Prefix: '', AutoBackupPeriodIndex: 1, AutoBackup: true,
  DetailShowBg: true, CurrentLanguage: 'zh-CN', DownloadWhenTitleNull: true,
  IgnoreCertVal: true, HotKeyEnable: false, HotKeyModifiers: 0, HotKeyVK: 0,
  Debug: false, ImageCache: true, DelInfoAfterDelFile: true,
  SaveInfoToNFO: false, OverwriteNFO: false, NFOSavePath: '',
  ListenEnabled: false, ListenPort: '', VideoPlayerPath: '',
  // true = 用内置（自研）播放器；false = 系统默认 / 指定外部播放器
  UseInternalPlayer: true,
  PlayerSeekSeconds: 5,
  DefaultDBID: 0, CrawlerSelectedIndex: 0, TabControlSelectedIndex: 0,
  OpenDataBaseDefault: false, SkipExistImage: false, AutoHandleHeader: false
});

/* ---------- 加载 / 保存 ---------- */
async function loadAll(): Promise<void> {
  if (!hasApi || !api?.config) return;
  try {
    // config:getAll 返回 { ok, data } 信封（见 settings.ipc.ts），必须取 data。
    // 之前直接把信封当配置表用，all.ScanConfig 之类恒为 undefined，
    // 于是所有面板加载到的都是默认值；更糟的是点「保存设置」会把这些默认值写回数据库，
    // 把用户真正保存过的配置覆盖掉 —— 表现就是「保存了，下次进来还要重新填」。
    const all = await runActionData(() => api.config.getAll(), { label: '加载配置' }) || {};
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
    // 卡片宽度：真实持久化槽是 VideoConfig.GlobalImageWidth（SET-1）
    if (all?.VideoConfig && typeof (all.VideoConfig as any).GlobalImageWidth === 'number') {
      const gw = (all.VideoConfig as any).GlobalImageWidth as number;
      uiState.general.cardWidth = gw;
      videoStore.setImageWidth(gw);
    }
  } finally {
    loaded.value = true;
    showSkeleton.value = false;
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

/**
 * 卡片宽度（SET-1）：滑块拖动时「即时生效」——直接驱动 video.store 让网格实时改列宽；
 * 落盘走点路径 'VideoConfig.GlobalImageWidth'（config.set 对整体键是「替换」而非「合并」，
 * 若传整个 VideoConfig 会把其余字段清掉，故只写子键），并防抖避免拖动期间刷屏 IPC。
 */
let cardWidthTimer = 0;
watch(() => uiState.general.cardWidth, (w) => {
  if (!loaded.value || typeof w !== 'number') return;
  videoStore.setImageWidth(w); // 本地即时生效，无需等落盘
  if (cardWidthTimer) clearTimeout(cardWidthTimer);
  cardWidthTimer = window.setTimeout(async () => {
    if (hasApi && api?.config) {
      const r = await runAction(() => api.config.set('VideoConfig.GlobalImageWidth', w), {
        label: '保存卡片宽度', success: false,
      });
      if (r.ok) markBaseline(); // 即时落盘后清掉「未保存」标记
    }
  }, 400);
});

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
      // 逐项保存：失败立刻停（避免 halfway 状态），并指明是哪一段配置没写进去
      const r = await runAction(() => api.config.set(k, v), {
        label: `保存 ${k}`, success: false,
      });
      if (!r.ok) return;
    }
    // 让「外接磁盘自动隐藏」开关立即生效（关闭时清空离线标记并恢复影片）
    try { await api.drive.setAutoHide(driveCfg.AutoHide); } catch { /* ignore */ }
    markBaseline();
    ElMessage.success('设置已保存');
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

/** Ctrl / Cmd + S 保存：设置页改完伸手就是 Ctrl+S，不该逼用户去找按钮 */
function onSaveShortcut(e: KeyboardEvent): void {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
  e.preventDefault();
  if (!dirty.value || saving.value) return;
  void onSave();
}

onMounted(() => {
  skTimer = window.setTimeout(() => { if (!loaded.value) showSkeleton.value = true; }, 120);
  void loadAll();
  window.addEventListener('keydown', onSaveShortcut);
});
onBeforeUnmount(() => {
  if (skTimer) window.clearTimeout(skTimer);
  window.removeEventListener('keydown', onSaveShortcut);
});
</script>

<style scoped>
/* 根容器十件套下沉到 .ds-view-root（src/styles/design-system.css） */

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
  padding: var(--sp-3) var(--sp-3); display: flex; align-items: center; gap: var(--sp-2);
  border-bottom: 1px solid var(--divider-color); min-height: 52px;
}
.side-top-title {
  font-size: var(--fs-md); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug); color: var(--window-fg);
}
.back-btn {
  width: 32px; height: 32px; flex-shrink: 0;
  border: 1px solid var(--divider-color);
  background: var(--window-bg); color: var(--window-sub-fg);
  border-radius: var(--r-md); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background var(--dur-fast) var(--ease-standard),
              color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
.back-btn:hover {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg);
  border-color: var(--el-color-primary-light-5);
  transform: translateX(-2px);
}
/* ---- 导航搜索 ---- */
.side-search {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: var(--sp-2) var(--sp-2) 0;
  padding: 0 var(--sp-2);
  height: 30px;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  background: var(--window-bg);
  color: var(--window-muted-fg);
  transition:
    border-color var(--dur-fast) var(--ease-standard),
    box-shadow var(--dur-fast) var(--ease-standard);
}
.side-search:hover { border-color: color-mix(in srgb, var(--window-fg) 22%, transparent); }
.side-search.filled,
.side-search:focus-within {
  border-color: var(--el-color-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-primary) 14%, transparent);
  color: var(--window-sub-fg);
}
.side-search-ico { flex: 0 0 auto; }
.side-search-input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--window-fg);
  font-family: inherit;
  font-size: var(--fs-sm);
  line-height: 1;
}
.side-search-input::placeholder { color: var(--window-muted-fg); }
.side-search-clear {
  flex: 0 0 auto;
  width: 18px; height: 18px;
  display: inline-flex; align-items: center; justify-content: center;
  border: none; border-radius: var(--r-full);
  background: transparent; color: var(--window-muted-fg);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard);
}
.side-search-clear:hover {
  color: var(--window-fg);
  background: color-mix(in srgb, var(--window-fg) 8%, transparent);
}

.side-nav { flex: 1 1 auto; min-height: 0; padding: var(--sp-2) var(--sp-2); }
.nav-group { margin-bottom: var(--sp-3); }
/* 搜索无命中 */
.nav-empty {
  margin: var(--sp-4) var(--sp-2);
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  line-height: var(--lh-normal);
}
.nav-group-title {
  font-size: var(--fs-2xs); color: var(--sidebar-group-title-fg);
  padding: var(--sp-2) var(--sp-2) var(--sp-1);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-caps); text-transform: uppercase;
}
.nav-item {
  width: 100%;
  display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-2); margin-bottom: 2px;
  border: none; border-radius: var(--r-md);
  background: transparent; text-align: left;
  cursor: pointer; color: var(--window-sub-fg);
  transition: background var(--dur-fast) var(--ease-standard),
              color var(--dur-fast) var(--ease-standard);
  position: relative;
}
.nav-item:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }
.nav-item.active {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-fg); font-weight: var(--fw-semibold);
}
/* 激活指示：内嵌左侧圆角条，比外发光更克制 */
.nav-item.active::before {
  content: ''; position: absolute;
  left: calc(var(--sp-2) * -1); top: 6px; bottom: 6px; width: 3px;
  border-radius: var(--r-full); background: var(--sidebar-active-fg);
}
.nav-item .icon {
  width: 26px; height: 26px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border-radius: var(--r-sm);
  transition: background var(--dur-fast) var(--ease-standard);
}
.nav-item:hover .icon { background: var(--window-bg); }
.nav-item.active .icon { background: color-mix(in srgb, var(--el-color-primary) 14%, transparent); }
.nav-item .label { flex: 1; min-width: 0; font-size: var(--fs-base); }
/* 与主页面 SideBar 的 sidebar-bottom 完全对齐：同高、同款 logo 与字重 */
.side-bottom {
  padding: 0 var(--sp-3); border-top: 1px solid var(--divider-color); height: 44px;
  flex-shrink: 0; display: flex; align-items: center;
}
.mini-logo { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
.logo-img {
  width: 24px; height: 24px; border-radius: var(--r-sm);
  flex-shrink: 0; user-select: none;
}
.logo-text {
  font-weight: var(--fw-bold);
  font-size: var(--fs-md); letter-spacing: var(--ls-wide); color: var(--window-fg);
}

/* ===== 右侧内容 ===== */
.content {
  flex: 1; min-width: 0; min-height: 0;
  display: flex; flex-direction: column;
  background: var(--window-bg);
}
.content-head {
  display: flex; justify-content: space-between; align-items: center; gap: var(--sp-4);
  padding: var(--sp-3) var(--sp-5);
  border-bottom: 1px solid var(--divider-color);
  background: var(--window-bg);
}
.head-left { display: flex; align-items: baseline; gap: var(--sp-3); min-width: 0; }
/* 眉标：分组名在前，建立「组 → 项」两级层级。
   小字号 + 一个细分隔符，不用大写/大字距（中文没有大小写，只会散架）。 */
.head-eyebrow {
  flex: 0 0 auto;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  padding-right: var(--sp-3);
  border-right: 1px solid var(--divider-color);
}
.head-left h2 {
  margin: 0;
  font-size: var(--fs-xl); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-tight); line-height: var(--lh-tight);
}
.head-desc {
  font-size: var(--fs-xs); color: var(--window-muted-fg);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.head-right { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }

.dirty-dot {
  display: inline-flex; align-items: center; gap: var(--sp-2);
  font-size: var(--fs-xs); color: var(--fg-warning);
  font-weight: var(--fw-medium);
}
.dirty-dot i {
  width: 6px; height: 6px; border-radius: var(--r-full);
  background: var(--el-color-warning);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-warning) 22%, transparent);
  /* 呼吸提示：未保存是「待处理」，静止的小点太容易被忽略 */
  animation: dirty-pulse 1.8s var(--ease-smooth) infinite;
}
@keyframes dirty-pulse {
  0%, 100% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-warning) 22%, transparent); }
  50%      { box-shadow: 0 0 0 5px color-mix(in srgb, var(--el-color-warning) 8%, transparent); }
}
/* 出现 / 消失走淡入淡出：圆点是「状态变化」，硬闪一下很廉价 */
.dirty-fade-enter-active { transition: opacity var(--dur-base) var(--ease-decelerate); }
.dirty-fade-leave-active { transition: opacity var(--dur-fast) var(--ease-accelerate); }
.dirty-fade-enter-from, .dirty-fade-leave-to { opacity: 0; }

.content-body { flex: 1; min-height: 0; }
.content-inner { padding: var(--sp-5) var(--sp-5) var(--sp-8); }
.sk-block { margin-bottom: var(--sp-4); }

/* 面板切换：淡入 + 轻微上浮 */
.set-swap-enter-active { transition: opacity var(--dur-base) var(--ease-decelerate), transform var(--dur-base) var(--ease-decelerate); }
.set-swap-leave-active { transition: opacity var(--dur-fast) var(--ease-accelerate), transform var(--dur-fast) var(--ease-accelerate); }
.set-swap-enter-from { opacity: 0; transform: translateY(8px); }
.set-swap-leave-to   { opacity: 0; transform: translateY(-4px); }

/* ===== 响应式 ===== */
@media (max-width: 960px) {
  .settings-side { width: 184px; }
  .content-head { padding: var(--sp-3) var(--sp-4); }
  .content-inner { padding: var(--sp-4) var(--sp-4) var(--sp-8); }
}
@media (max-width: 760px) {
  /* 窄屏收成图标条：保留图标与 tooltip，节省横向空间给表单 */
  .settings-side { width: 64px; }
  .side-top-title, .nav-group-title, .nav-item .label, .logo-text { display: none; }
  /* 搜索框在有名字的侧栏里才有用：64px 图标条塞不下一个能输入的框 */
  .side-search { display: none; }
  .nav-item { justify-content: center; padding: var(--sp-2) 0; }
  .nav-item.active::before { left: 0; }
  .side-top, .side-bottom { justify-content: center; }
  /* 眉标与说明在窄屏让位给标题：横向空间优先给表单 */
  .head-eyebrow, .head-desc { display: none; }
}
</style>
