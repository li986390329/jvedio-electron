<!--
  内置播放器窗口页 PlayerView.vue
  ------------------------------------------------------------
  路由：#/player?path=<视频绝对路径>&dataId=<库内ID>
  - 通过 player:mediaUrl 拿到可播放地址后交给 VideoPlayer（主进程协议支持 Range）
  - 不设二级工具栏：文件名在标题栏，「用外部播放器打开」等入口在窗口右键菜单
  - 「播放记录」：右侧贴边窄条开关（‹/›），hover 展开、移开 3s 自动收起，点击固定
  - 窗口复用时通过 player:open 事件切换片源，不整页重载
-->
<template>
  <div class="pv-root" @contextmenu="onContextMenu" @mousemove="onRootMouseMove">
    <!-- custom-controls：控制层是透明窗口，系统 titleBarOverlay 不可用，三钮必须自绘
         custom-drag：同理由 —— 控制层是 movable:false 的子窗口，原生区域拖拽拖不动，
         必须显式 startDrag 由主进程转发到播放器主窗口 -->
    <TitleBar
      :title="fileName || '播放器'"
      :custom-controls="true"
      :custom-drag="true"
      :class="{ 'tb-hidden': isFullscreen && !controlsVisible }" />

    <div class="pv-body">
      <!-- 画面 -->
      <div class="pv-stage">
        <VideoPlayer
          v-if="path"
          ref="playerRef"
          :path="path"
          :data-id="dataId"
          :has-prev="hasPrev"
          :has-next="hasNext"
          @request-external="openExternal"
          @prev="navHistory(-1)"
          @next="navHistory(1)"
          @controls-change="onControlsChange"
          @ended="onEnded"
          @trim="onTrim" />
        <div v-else class="pv-empty">
          <p>{{ loading ? '正在打开视频…' : '未能加载视频' }}</p>
          <button v-if="!loading" class="pv-act" @click="openExternal">用外部播放器打开</button>
        </div>
      </div>

      <!-- 播放记录贴边开关：‹ 展开 / › 收起（全屏时随下方功能栏一起隐藏/展示） -->
      <button
        class="pv-edge"
        :class="{ open: showHistory, 'is-hidden': isFullscreen && !controlsVisible }"
        :title="showHistory ? '收起播放记录' : '展开播放记录'"
        @mouseenter="openHistoryHover"
        @mouseleave="scheduleHideHistory"
        @click="toggleHistoryPin">
        <span>{{ showHistory ? '›' : '‹' }}</span>
      </button>

      <!-- 播放记录抽屉：hover 展开，移开 3s 自动收起（点击开关可固定） -->
      <aside
        v-if="showHistory"
        class="pv-history"
        @mouseenter="openHistoryHover"
        @mouseleave="scheduleHideHistory">
        <div class="ph-head">
          <span>最近播放</span>
          <span class="pv-gap" />
          <button class="ph-mini" :disabled="!history.length" @click="onClearHistory">清空</button>
        </div>

        <div v-if="!history.length" class="ph-empty">还没有播放记录</div>

        <ul v-else class="ph-list">
          <li
            v-for="h in history"
            :key="h.Id"
            class="ph-item"
            :class="{ active: h.Path === path }"
            @click="playHistory(h)">
            <div class="ph-main">
              <span class="ph-title" :title="h.Title || fileNameOf(h.Path)">{{ h.Title || fileNameOf(h.Path) }}</span>
              <span class="ph-sub">
                {{ h.PlayDate }}
                <template v-if="h.DurationSec"> · {{ dur(h.DurationSec) }}</template>
              </span>
            </div>
            <div class="ph-side">
              <span v-if="progOf(h.Path)" class="ph-prog">{{ progOf(h.Path) }}</span>
              <button class="ph-mini danger" title="删除这条记录" @click.stop="onRemoveHistory(h.Id)">×</button>
            </div>
          </li>
        </ul>
      </aside>
    </div>

    <!-- 窗口右键菜单：外播 / 播放记录 / 截断 等入口集中在这里 -->
    <Teleport to="body">
      <div
        v-if="ctxMenu"
        class="pv-ctx-overlay"
        @click="closeCtx"
        @contextmenu.prevent="closeCtx">
        <div
          ref="ctxRef"
          class="pv-ctx"
          :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
          @click.stop>
          <div class="pv-ctx-item" @click="ctxAct('external')">用外部播放器打开</div>
          <div class="pv-ctx-item" @click="ctxAct('history')">
            {{ showHistory ? '收起播放记录' : '播放记录' }}
          </div>
          <div class="pv-ctx-divider" />
          <div class="pv-ctx-item" @click="ctxAct('subtitle')">字幕设置…</div>
          <div class="pv-ctx-item" @click="ctxAct('trim')">截断片头…</div>
          <div class="pv-ctx-divider" />
          <div class="pv-ctx-item" :class="{ disabled: !path }" @click="ctxAct('clearProgress')">
            清空本片续播进度
          </div>
          <div class="pv-ctx-item" @click="ctxAct('fullscreen')">进入 / 退出全屏</div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import TitleBar from '@/components/layout/TitleBar.vue';
import VideoPlayer from '@/components/player/VideoPlayer.vue';
import { useApi } from '@/composables/use-api';

interface HistoryItem {
  Id: number; Path: string; DataID: number; DBId: number;
  Title: string; VID: string; DurationSec: number; PlayDate: string;
}

const route = useRoute();
const { api, hasApi } = useApi();

const path = ref(decodeURIComponent((route.query.path as string) || ''));
const dataId = ref<number | undefined>(
  route.query.dataId ? Number(route.query.dataId) || undefined : undefined
);
const loading = ref(true);
/** 播放器组件句柄：stop() 释放文件、currentTime 供截断预填 */
const playerRef = ref<InstanceType<typeof VideoPlayer> | null>(null);
/** 播放记录抽屉自动隐藏定时器 */
let hideTimer = 0;
/** 控制栏显隐（全屏时标题栏跟着同步隐藏/展示） */
const controlsVisible = ref(true);
const isFullscreen = ref(false);

function onControlsChange(v: boolean): void {
  controlsVisible.value = v;
}

/* ---------- 窗口右键菜单 ---------- */
const ctxMenu = ref<{ x: number; y: number } | null>(null);
/** 菜单元素：渲染后量一次真实尺寸，用于靠边时翻转，避免被窗口截断 */
const ctxRef = ref<HTMLElement | null>(null);

function onContextMenu(e: MouseEvent): void {
  const t = e.target as HTMLElement | null;
  // 字幕设置等弹层内右键不拦（保留系统行为）
  if (t?.closest('.el-dialog') || t?.closest('.el-overlay')) return;
  e.preventDefault();
  ctxMenu.value = { x: e.clientX, y: e.clientY };
  // 等菜单渲染出来再按实际尺寸纠偏（靠右/靠下时向左/向上翻转）
  void nextTick(clampCtxMenu);
}

/** 把菜单收回窗口可视范围内：右侧不够就往左翻，下方不够就往上翻 */
function clampCtxMenu(): void {
  const el = ctxRef.value;
  const pos = ctxMenu.value;
  if (!el || !pos) return;
  const mw = el.offsetWidth || 180;
  const mh = el.offsetHeight || 200;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let x = pos.x;
  let y = pos.y;
  if (x + mw > vw - 6) x = Math.max(6, x - mw);
  if (y + mh > vh - 6) y = Math.max(6, y - mh);
  if (x !== pos.x || y !== pos.y) ctxMenu.value = { x, y };
}
function closeCtx(): void {
  ctxMenu.value = null;
}
async function ctxAct(action: string): Promise<void> {
  closeCtx();
  // 让菜单关闭动画先走一步再执行（避免弹窗打断视觉）
  switch (action) {
    case 'external': await openExternal(); break;
    case 'history': await toggleHistoryPin(); break;
    case 'subtitle': playerRef.value?.openSubtitleSettings?.(); break;
    case 'trim': void onTrim(); break;
    case 'fullscreen': playerRef.value?.toggleFullscreen?.(); break;
    case 'clearProgress': {
      if (!path.value) return;
      if (!api?.player?.clearProgress) { ElMessage.info('当前环境不支持'); return; }
      await api.player.clearProgress(path.value).catch(() => {});
      ElMessage.success('已清除本片续播进度，下次从头播放');
      break;
    }
  }
}

/* ---------- 播放记录 ---------- */
const showHistory = ref(false);
const history = ref<HistoryItem[]>([]);
/** 路径 → 续播进度文本（如 "12:30 / 45:00"） */
const progressMap = ref<Record<string, string>>({});

const fileName = computed(() => (path.value || '').split(/[\\/]/).pop() || '');
function fileNameOf(p: string): string {
  return (p || '').split(/[\\/]/).pop() || '';
}

function dur(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${pad(m)}:${pad(ss)}`;
}

function progOf(p: string): string {
  return progressMap.value[p] || '';
}

async function loadHistory(): Promise<void> {
  if (!hasApi || !api?.player?.history) return;
  try {
    const r: any = await api.player.history(50);
    const list = (r?.data || []) as HistoryItem[];
    history.value = list;
    // 并发取每条的续播进度（条数有限，开销可忽略）
    if (api?.player?.getProgress) {
      const entries = await Promise.all(
        list.map(async (h) => {
          try {
            const pr: any = await api.player.getProgress(h.Path);
            const p = pr?.data;
            if (!p || !p.PositionSec) return [h.Path, ''] as const;
            const pos = Number(p.PositionSec) || 0;
            const total = Number(p.DurationSec) || h.DurationSec || 0;
            const text = p.Finished
              ? '已看完'
              : (total > 0 ? `${dur(pos)} / ${dur(total)}` : `续播 ${dur(pos)}`);
            return [h.Path, text] as const;
          } catch {
            return [h.Path, ''] as const;
          }
        })
      );
      progressMap.value = Object.fromEntries(entries);
    }
  } catch (e: any) {
    ElMessage.error('读取播放记录失败：' + String(e?.message || e));
  }
}

/** 是否由点击「固定」展开（固定后不参与自动收起，直到再次点击取消） */
const historyPinned = ref(false);

async function toggleHistoryPin(): Promise<void> {
  clearTimeout(hideTimer);
  historyPinned.value = !historyPinned.value;
  showHistory.value = historyPinned.value;
  if (showHistory.value) await loadHistory();
}

/** hover 展开；鼠标移开后自动收起 */
function openHistoryHover(): void {
  clearTimeout(hideTimer);
  if (!showHistory.value) {
    showHistory.value = true;
    void loadHistory();
  }
}
function scheduleHideHistory(): void {
  clearTimeout(hideTimer);
  // 点击固定的情况下不自动收起（由用户再次点击收起）
  if (historyPinned.value) return;
  hideTimer = window.setTimeout(() => { showHistory.value = false; }, 2000);
}
/**
 * 兜底自动收起：抽屉是"凭空出现在鼠标下方"的，这种情况下 mouseenter/mouseleave
 * 都不一定触发（鼠标不动就不会产生新的 enter/leave 事件），导致抽屉一直挂着。
 * 因此用全局 mousemove 判断：只要鼠标不在抽屉/贴边开关上，就进入收起倒计时。
 */
function onRootMouseMove(e: MouseEvent): void {
  if (!showHistory.value || historyPinned.value) return;
  const t = e.target as HTMLElement | null;
  if (t?.closest?.('.pv-history') || t?.closest?.('.pv-edge')) return;
  scheduleHideHistory();
}

/** 上一个 / 下一个：在播放记录中循环导航（列表按时间倒序，「下一个」= 更早看的） */
function navHistory(dir: -1 | 1): void {
  const list = history.value;
  if (!list.length) { ElMessage.info('暂无播放记录'); return; }
  const idx = list.findIndex(h => h.Path === path.value);
  let target: number;
  if (idx < 0) target = dir > 0 ? 0 : list.length - 1;
  else {
    target = idx + dir;
    if (target < 0) target = list.length - 1;
    if (target >= list.length) target = 0;
  }
  void playHistory(list[target]);
}

const hasPrev = computed(() => history.value.length > 1);
const hasNext = computed(() => history.value.length > 1);

/**
 * 截断片头（集成进播放器）：
 * 预填当前播放时间作为截断点 → 确认后**停止播放释放文件** → 提交覆盖截断任务 → 关闭播放器。
 * 截断在后台任务里跑（copy 模式秒级完成），进度见任务面板。
 */
async function onTrim(): Promise<void> {
  if (!path.value) return;
  if (!hasApi || !api?.ffmpeg?.trim) { ElMessage.info('当前环境不支持截断'); return; }
  const curSec = Number(playerRef.value?.currentTime ?? 0) || 0;
  const curText = dur(curSec);
  let value = '';
  try {
    ({ value } = await ElMessageBox.prompt(
      `将去掉片头指定秒数并覆盖原文件（流拷贝：秒级完成、画质无损）。\n当前播放到 ${curText}，可直接作为截断点。`,
      '截断片头',
      {
        inputValue: curSec > 0 ? String(Math.floor(curSec)) : '',
        inputPlaceholder: '输入要截掉的秒数，如 8',
        inputPattern: /^\d+(\.\d+)?$/,
        inputErrorMessage: '请输入有效的秒数',
        confirmButtonText: '开始截取',
        cancelButtonText: '取消',
      }
    ));
  } catch { return; }
  const startSec = Number(value);
  if (!(startSec > 0)) { ElMessage.warning('截断秒数必须大于 0'); return; }
  try {
    await ElMessageBox.confirm(
      `确认从「${fileName.value}」开头截掉 ${startSec} 秒并覆盖原文件？\n确定后将停止播放、释放文件，截断在后台进行。`,
      '确认截断',
      { type: 'warning', confirmButtonText: '确定', cancelButtonText: '再想想' }
    );
  } catch { return; }

  // 1) 停止播放，释放视频句柄（避免截断时文件被占用）
  try { playerRef.value?.stop(); } catch { /* ignore */ }
  // 2) 提交覆盖截断任务（后台执行）
  try {
    const r: any = await api.ffmpeg.trim({
      input: path.value,
      dataId: dataId.value,
      startSec,
      mode: 'copy',
      overwrite: true,
    });
    if (r && r.ok === false && r.error) {
      ElMessage.error('提交截断任务失败：' + r.error);
      return;
    }
  } catch (e: any) {
    ElMessage.error('提交截断任务失败：' + String(e?.message || e));
    return;
  }
  // 3) 关闭播放器（任务后台跑，进度见任务面板）
  // 【mpv 架构】本页面运行在控制层 overlay 窗口里，要关的是播放器主窗口
  // → 走 window:close IPC，主进程 windowForSender 会把它落到 playerWin
  ElMessage.success(`已提交截断任务（去掉开头 ${startSec}s），可在任务面板查看进度`);
  try { await api?.window?.close?.(); } catch { window.close(); }
}

/* ---------- 分段视频连续播放 ----------
 * 扫描时同番号的分段（cd1/cd2、-1/-2…）会合并成一条记录，Path 只指向第一段，
 * 全部分段路径存在 SubSection 字段里（'|' 分隔）。这里在播完一段后自动接下一段。 */
const sections = ref<string[]>([]);
const sectionIndex = computed(() => sections.value.findIndex(p => p === path.value));

async function loadSections(): Promise<void> {
  sections.value = [];
  if (!dataId.value || !hasApi || !api?.video?.get) return;
  try {
    const r: any = await api.video.get(String(dataId.value));
    const v = r?.data || r;
    const raw = String(v?.SubSection || '').trim();
    if (!raw) return;
    sections.value = raw.split(/[|;,\u0007]/).map((s: string) => s.trim()).filter(Boolean);
  } catch { /* 取不到就当作单段 */ }
}

/** 播完一段 → 自动接下一段（已是最后一段则不做处理） */
async function onEnded(): Promise<void> {
  const i = sectionIndex.value;
  if (!sections.value.length || i < 0 || i + 1 >= sections.value.length) return;
  const next = sections.value[i + 1];
  ElMessage.info(`自动播放下一段（${i + 2}/${sections.value.length}）`);
  path.value = next;
  await loadSrc();
}

async function playHistory(h: HistoryItem): Promise<void> {
  if (!h?.Path) return;
  path.value = h.Path;
  dataId.value = h.DataID ? Number(h.DataID) : undefined;
  await loadSrc();
}

async function onRemoveHistory(id: number): Promise<void> {
  if (!api?.player?.removeHistory) return;
  await api.player.removeHistory(id).catch(() => {});
  await loadHistory();
}

async function onClearHistory(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定清空全部播放记录？（不会删除影片文件）', '清空播放记录', {
      type: 'warning',
    });
  } catch { return; }
  if (!api?.player?.clearHistory) return;
  await api.player.clearHistory().catch(() => {});
  history.value = [];
  progressMap.value = {};
  ElMessage.success('已清空播放记录');
}

/* ---------- 播放 ---------- */
/** 取可播放地址（jvedio://media/...，主进程协议支持 Range） */
async function loadSrc(): Promise<void> {
  // 分段信息随片源刷新（切换分段 / 切换影片都要重取）
  void loadSections();
  if (!path.value) { loading.value = false; return; }
  loading.value = true;
  try {
    // 续播：读上次进度，mpv 加载时直接 seek 过去（mpv 直接读本地文件，无需 URL）
    let startSec = 0;
    let durSec = 0;
    if (hasApi && api?.player?.getProgress) {
      try {
        const pr: any = await api.player.getProgress(path.value);
        const p = pr?.data;
        if (p && !p.Finished && Number(p.PositionSec) > 5) startSec = Number(p.PositionSec) || 0;
        durSec = Number(p.DurationSec) || 0;
      } catch { /* 读不到进度就从头播 */ }
    }
    if (hasApi && api?.mpv?.load) {
      const r: any = await api.mpv.load({
        path: path.value,
        dataId: dataId.value ? Number(dataId.value) : 0,
        startSec,
        durationSec: durSec,
      });
      if (r && r.ok === false) ElMessage.error(r?.error || 'mpv 加载失败');
    } else {
      ElMessage.info('当前环境不支持内置播放器');
    }
  } catch (e: any) {
    ElMessage.error(String(e?.message || e));
  } finally {
    loading.value = false;
  }
  // 切片后若记录面板开着，顺带刷新进度显示
  if (showHistory.value) void loadHistory();
}

/** 降级：用外部播放器打开（无视「使用内置播放器」设置，始终可用） */
async function openExternal(): Promise<void> {
  if (!path.value) return;
  if (!hasApi || !api?.player?.playExternal) {
    ElMessage.info('当前环境不支持外部播放');
    return;
  }
  try {
    const r: any = await api.player.playExternal(path.value);
    if (!r?.ok) ElMessage.error(r?.error || '打开外部播放器失败');
  } catch (e: any) {
    ElMessage.error(String(e?.message || e));
  }
}

let stopPlayerOpen: (() => void) | null = null;
let stopState: (() => void) | null = null;

onMounted(() => {
  void loadSrc();
  // 播放记录提前加载：供「上一个/下一个」导航与计数徽标
  void loadHistory();
  // 全屏状态：标题栏需要与功能栏同步隐藏/展示
  try {
    stopState = (api as any)?.window?.onStateChange?.((s: any) => {
      if (s && typeof s.fullscreen === 'boolean') {
        isFullscreen.value = s.fullscreen;
        // 退出全屏时控制栏必然常显，标题栏同步恢复
        if (!s.fullscreen) controlsVisible.value = true;
      }
    }) ?? null;
  } catch { /* ignore */ }
  try {
    stopPlayerOpen = (api as any)?.window?.onPlayerOpen?.((p: { path: string; dataId?: number | string }) => {
      if (!p?.path) return;
      path.value = p.path;
      dataId.value = p.dataId ? Number(p.dataId) || undefined : undefined;
      void loadSrc();
    }) ?? null;
  } catch { /* 订阅失败不影响直接播放 */ }
});

onBeforeUnmount(() => {
  try { stopPlayerOpen?.(); } catch { /* ignore */ }
  try { stopState?.(); } catch { /* ignore */ }
  clearTimeout(hideTimer);
});
</script>

<style>
/* 【mpv 控制层】本页面运行在透明 overlay 窗口里。
   全局 main.css 给 html/body 设了不透明的 --window-bg 深色底，
   会把 overlay 之下 mpv 渲染的画面整个盖住（表现为整窗深灰、无画面）。
   PlayerView 只在播放器 overlay 中加载，这里的全局覆盖不影响其它窗口。 */
html, body, #app {
  background: transparent !important;
}
</style>

<style scoped>
.pv-root {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  /* 【mpv 架构】本页面是透明控制层：mpv 画在下面，这里必须全透明 */
  background: transparent;
  color: var(--window-fg);
}
/* 标题栏改半透明，透出下面的画面（拖拽/控制钮照常可用） */
.pv-root :deep(.title-bar) {
  background: linear-gradient(to bottom, rgba(0, 0, 0, .6), rgba(0, 0, 0, .25));
  transition: opacity .25s ease, transform .25s ease;
}
/* 【拖拽】控制层是 movable:false 的子窗口，全局样式里的原生区域拖拽只会去拖它自己
   （表现为拖不动）。关掉原生区域拖拽，改由 TitleBar 的 customDrag 走
   startDrag() → 主进程转发到播放器主窗口。 */
.pv-root :deep(.title-bar .tb-drag) {
  -webkit-app-region: no-drag;
}
/* 全屏时标题栏与下方功能栏同步隐藏/展示 */
.pv-root :deep(.title-bar.tb-hidden) {
  opacity: 0;
  transform: translateY(-100%);
  pointer-events: none;
}

.pv-gap { flex: 1 1 auto; }
.pv-act {
  flex: 0 0 auto;
  padding: 5px 12px;
  font-size: 12px;
  border-radius: 6px;
  border: 1px solid var(--divider-color);
  background: transparent;
  color: var(--window-fg);
  cursor: pointer;
  transition: all .15s;
}
.pv-act:hover {
  border-color: var(--el-color-primary-light-5, #79bbff);
  color: var(--el-color-primary, #409eff);
}

/* 播放记录贴边开关：浮在画面右侧。
   【注意】原来是 flex 项（占 16px + 左右 margin），会把画面区连同底部功能栏
   一起挤窄 20px —— 表现为"功能栏右侧缺一块"。改成绝对定位浮层，
   不参与布局，功能栏才能铺满整个窗口宽度。 */
.pv-edge {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 64px;
  border: 1px solid var(--divider-color);
  border-radius: 8px;
  background: rgba(30, 30, 34, .82);
  color: var(--window-muted-fg, #999);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  transition: right .15s, color .15s, border-color .15s, background .15s, opacity .25s ease;
  z-index: 12;
}
/* 全屏时与功能栏同步隐藏（移回画面边缘才显示） */
.pv-edge.is-hidden {
  opacity: 0;
  pointer-events: none;
}
.pv-edge:hover {
  color: var(--el-color-primary, #409eff);
  border-color: var(--el-color-primary, #409eff);
  background: rgba(30, 30, 34, .95);
}
.pv-edge.open { color: var(--el-color-primary, #409eff); right: 304px; }

.pv-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  /* 贴边开关 / 播放记录抽屉都是浮层，父级提供定位上下文 */
  position: relative;
}
.pv-stage {
  flex: 1 1 auto;
  min-width: 0;
  width: 100%;
  display: flex;
  background: transparent;
}
.pv-empty {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--window-muted-fg);
  font-size: 13px;
}
.pv-empty p { margin: 0; }

/* ---- 播放记录抽屉：浮层，不挤压画面与功能栏宽度 ---- */
.pv-history {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: 300px;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--divider-color);
  background: var(--window-bg);
  z-index: 11;
}
.ph-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  font-size: 13px;
  font-weight: 600;
  border-bottom: 1px solid var(--divider-color);
}
.ph-mini {
  padding: 2px 7px;
  font-size: 12px;
  border-radius: 4px;
  border: 1px solid var(--divider-color);
  background: transparent;
  color: var(--window-muted-fg);
  cursor: pointer;
}
.ph-mini:hover:not(:disabled) { color: var(--el-color-primary, #409eff); }
.ph-mini:disabled { opacity: .45; cursor: default; }
.ph-mini.danger:hover { color: #f56c6c; border-color: #f56c6c; }

.ph-empty {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: var(--window-muted-fg);
}

.ph-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  margin: 0;
  padding: 4px;
  list-style: none;
}
.ph-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background .15s;
}
.ph-item:hover { background: var(--hover-bg, rgba(255, 255, 255, .06)); }
.ph-item.active { background: var(--sidebar-active-bg, rgba(64, 158, 255, .14)); }

.ph-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ph-title {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ph-sub {
  font-size: 11px;
  color: var(--window-muted-fg);
}
.ph-side {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 4px;
}
.ph-prog {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--chip-info-bg, rgba(64, 158, 255, .12));
  color: var(--chip-info-fg, var(--el-color-primary, #409eff));
  white-space: nowrap;
}

/* ====== 窗口右键菜单 ====== */
.pv-ctx-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
}
.pv-ctx {
  position: fixed;
  min-width: 180px;
  padding: 5px;
  border-radius: 8px;
  background: #232327;
  border: 1px solid #3f3f46;
  box-shadow: 0 8px 24px rgba(0, 0, 0, .5);
}
.pv-ctx-item {
  padding: 7px 14px;
  font-size: 13px;
  border-radius: 6px;
  color: #e2e2e2;
  cursor: pointer;
  white-space: nowrap;
}
.pv-ctx-item:hover { background: rgba(255, 255, 255, .1); }
.pv-ctx-item.disabled { opacity: .4; cursor: default; }
.pv-ctx-divider { height: 1px; margin: 4px 8px; background: #3a3a40; }
</style>
