<!--
  内置播放器窗口页 PlayerView.vue
  ------------------------------------------------------------
  路由：#/player?path=<视频绝对路径>&dataId=<库内ID>
  - 通过 player:mediaUrl 拿到可播放地址后交给 VideoPlayer（主进程协议支持 Range）
  - 不设二级工具栏：文件名在标题栏，「用外部播放器打开」等入口在窗口右键菜单
  - 「播放记录」：右侧贴边开关。非全屏常驻、悬停即展开；**鼠标移出列表自动收起**，
    想常驻请点抽屉右上角的「固定」图钉。全屏平时隐藏，鼠标贴近右缘才浮现小条，
    hover 小条即展开列表（固定在全屏不生效）。列表展开期间画面自动向右让位。
    面板内带搜索（片名/番号）与按时间分组（今天 / 昨天 / 最近 7 天 / 月份）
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
      <div class="pv-stage" @click="onStageClick">
        <VideoPlayer
          v-if="path"
          ref="playerRef"
          :path="path"
          :data-id="dataId"
          :has-prev="hasPrev"
          :has-next="hasNext"
          :reserve-right="reserveRight"
          @request-external="openExternal"
          @prev="navHistory(-1)"
          @next="navHistory(1)"
          @controls-change="onControlsChange"
          @ended="onEnded"
          @trim="onTrim"
          @close="closePlayerWindow" />
        <div v-else class="pv-empty">
          <p>{{ loading ? '正在打开视频…' : '未能加载视频' }}</p>
          <button v-if="!loading" class="pv-act" @click="openExternal">用外部播放器打开</button>
        </div>
      </div>

      <!-- 播放记录贴边开关：非全屏常驻、悬停即展开；全屏平时隐藏，
           鼠标贴近右缘（最右 32px）才浮现，hover 即展开列表；
           点击 = 开/关；鼠标移出列表自动收起。 -->
      <button
        class="pv-edge"
        :class="{ open: showHistory, 'is-hidden': edgeHidden }"
        :title="showHistory ? '收起播放记录 (Esc)' : '播放记录'"
        :aria-expanded="showHistory"
        aria-label="播放记录"
        @mouseenter="onEdgeEnter"
        @mouseleave="onEdgeLeave"
        @click="toggleHistory">
        <svg class="pv-edge-ico" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
          <circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" stroke-width="1.7" />
          <path d="M12 7.4V12l3.1 1.9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span v-if="history.length" class="pv-edge-num ds-num">{{ history.length }}</span>
        <span class="pv-edge-caret" :class="{ flip: showHistory }" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="10" height="10">
            <path d="M10.6 3.6 5.2 8l5.4 4.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </button>

      <!-- 播放记录抽屉。
           全屏时：进入全屏无条件收起；贴边小条平时也隐藏，鼠标贴近右缘才浮现，
           hover 小条即展开；打开不会常驻 —— 鼠标移出抽屉即倒计时收起，「固定」在全屏下不生效。
           抽屉存在期间画面用 mpv 的 video-margin-ratio-right 向右让位，
           因此是「画面缩进去」而不是「被压在面板底下」，不再有被切掉的一条。
           抽屉上移动鼠标要主动唤醒控制栏，否则「鼠标停在抽屉上、栏目自己收起」
           会把抽屉一起带走 —— 但鼠标一旦不在面板上就必须停止唤醒（否则控制栏永不隐藏、
           抽屉也就永远赖在右侧）。 -->
      <aside
        ref="drawerRef"
        v-if="showHistory"
        class="pv-history"
        :class="{ 'is-hidden': isFullscreen && !controlsVisible }"
        @mouseenter="onDrawerEnter"
        @mousemove="bumpControls"
        @mouseleave="onDrawerLeave">
        <header class="ph-head">
          <div class="ph-head-row">
            <span class="ph-lead">播放记录</span>
            <span class="pv-gap" />
            <!-- 固定：固定后鼠标移开抽屉也不收起（但仍会随「移出窗口」关闭） -->
            <button
              class="ph-icon-btn"
              :class="{ on: historyPinned }"
              :title="historyPinned ? '取消固定：移开鼠标即收起' : '固定：移开鼠标不收起'"
              :aria-pressed="historyPinned"
              @click="togglePin">
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                <path d="M6.2 2.2h3.6l-.7 4.1 2.7 2.5H4.2l2.7-2.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                <path d="M8 8.8v5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </button>
            <button class="ph-icon-btn" title="收起 (Esc)" aria-label="收起播放记录" @click="closeHistory">
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                <path d="M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none" />
              </svg>
            </button>
          </div>

          <!-- 搜索：标题 / 文件名 / 番号 全字段匹配（记录一多，翻找比滚动快得多） -->
          <div class="ph-search" :class="{ filled: !!kw }">
            <svg class="ph-search-ico" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
              <circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.5" />
              <path d="M10.4 10.4 14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" />
            </svg>
            <input
              ref="searchRef"
              v-model="kw"
              class="ph-search-input"
              type="text"
              placeholder="搜索片名 / 番号"
              spellcheck="false"
              @keydown.esc.prevent="onSearchEsc" />
            <button v-if="kw" class="ph-search-clear" title="清空搜索" aria-label="清空搜索" @click="kw = ''">
              <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
                <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none" />
              </svg>
            </button>
          </div>
        </header>

        <!-- 三态：无记录 / 搜索无命中 / 有记录。空态之间文案不同，
             否则「搜不到」会被误读成「记录丢了」。 -->
        <div v-if="!history.length" class="ph-empty">
          <svg class="ph-empty-ico" viewBox="0 0 48 48" width="40" height="40" aria-hidden="true">
            <circle cx="24" cy="24" r="17" fill="none" stroke="currentColor" stroke-width="1.6" opacity=".55" />
            <path d="M24 14.5V24l6.5 3.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".8" />
          </svg>
          <p class="ph-empty-t">还没有播放记录</p>
          <p class="ph-empty-s">在这里播放过的影片会按时间倒序出现</p>
        </div>
        <div v-else-if="!groups.length" class="ph-empty">
          <p class="ph-empty-t">没有匹配「{{ kw }}」的记录</p>
          <p class="ph-empty-s">试试番号或文件名里的关键词</p>
        </div>

        <div v-else class="ph-scroll">
          <section v-for="g in groups" :key="g.key" class="ph-group">
            <!-- 分组标签：中文不做 uppercase + 大字距（中文没有大小写，只会散架），
                 用小字号 + 一条向右延伸的细线建立层级 -->
            <div class="ph-group-label"><span>{{ g.key }}</span><i /></div>
            <ul class="ph-list">
              <li
                v-for="(h, i) in g.items"
                :key="h.Id"
                class="ph-item ds-enter"
                :class="{ active: h.Path === path }"
                :style="{ '--i': Math.min(i, 8) }"
                tabindex="0"
                @click="playHistory(h)"
                @keydown.enter.prevent="playHistory(h)">
                <!-- 序号 / 悬停换播放符：常态给位置感，悬停给出「点了会播」的确认 -->
                <span class="ph-lead-slot">
                  <span class="ph-idx ds-num">{{ i + 1 }}</span>
                  <svg class="ph-play" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
                    <path d="M5 3.5 12 8l-7 4.5z" fill="currentColor" />
                  </svg>
                </span>
                <div class="ph-main">
                  <span class="ph-title" :title="titleOf(h)">{{ titleOf(h) }}</span>
                  <span class="ph-sub ds-num">
                    {{ timeOf(h.PlayDate) }}
                    <template v-if="h.DurationSec"> · {{ dur(h.DurationSec) }}</template>
                  </span>
                  <span v-if="progPct(h.Path)" class="ph-bar" :title="progText(h.Path)">
                    <i :style="{ width: progPct(h.Path) + '%' }" />
                  </span>
                </div>
                <div class="ph-side">
                  <span v-if="progText(h.Path)" class="ph-prog ds-num">{{ progText(h.Path) }}</span>
                  <button class="ph-del" title="删除这条记录" aria-label="删除这条记录" @click.stop="onRemoveHistory(h.Id)">
                    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                      <path d="M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none" />
                    </svg>
                  </button>
                </div>
              </li>
            </ul>
          </section>
        </div>

        <footer class="ph-foot">
          <span class="ph-foot-info ds-num">
            <template v-if="kw">{{ filtered.length }} / {{ history.length }} 条</template>
            <template v-else>共 {{ history.length }} 条</template>
          </span>
          <span class="pv-gap" />
          <button class="ph-mini is-danger" :disabled="!history.length" @click="onClearHistory">清空</button>
        </footer>
      </aside>
    </div>

    <!-- 窗口右键菜单：外播 / 播放记录 / 截断 等入口集中在这里
         【注意】菜单 Teleport 到 body，拿不到 .pv-root 上的局部变量 ——
         所以色板挂在 :root（见上面全局 style），这里不能引用 .pv-root 定义的变量。 -->
    <Teleport to="body">
      <div
        v-if="ctxMenu"
        class="pv-ctx-overlay"
        @click="closeCtx"
        @contextmenu.prevent="closeCtx">
        <div
          ref="ctxRef"
          class="pv-ctx"
          role="menu"
          :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
          @click.stop>
          <div class="pv-ctx-item" role="menuitem" @click="ctxAct('external')">
            <svg class="pv-ctx-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M12.5 9.5v3a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 4 3.5h3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
            </svg>
            用外部播放器打开
          </div>
          <div class="pv-ctx-item" role="menuitem" @click="ctxAct('history')">
            <svg class="pv-ctx-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.5" />
              <path d="M8 4.8V8l2.1 1.3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            {{ showHistory ? '收起播放记录' : '播放记录' }}
          </div>
          <div class="pv-ctx-divider" />
          <div class="pv-ctx-item" role="menuitem" :class="{ disabled: !hasPrev }" @click="ctxAct('prev')">
            <svg class="pv-ctx-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4 4h1.6v8H4zM12 4v8L6.6 8z" fill="currentColor" />
            </svg>
            上一部
          </div>
          <div class="pv-ctx-item" role="menuitem" :class="{ disabled: !hasNext }" @click="ctxAct('next')">
            <svg class="pv-ctx-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M10.4 4H12v8h-1.6zM4 4v8L9.4 8z" fill="currentColor" />
            </svg>
            下一部
          </div>
          <div class="pv-ctx-divider" />
          <div class="pv-ctx-item" role="menuitem" @click="ctxAct('subtitle')">
            <svg class="pv-ctx-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <rect x="2" y="3.2" width="12" height="9.6" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4" />
              <path d="M4.4 10.2h3.2M9 10.2h2.6M4.4 8h7.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none" />
            </svg>
            字幕设置…
          </div>
          <div class="pv-ctx-item" role="menuitem" :class="{ disabled: !path }" @click="ctxAct('trim')">
            <svg class="pv-ctx-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <circle cx="4.4" cy="11.6" r="1.9" fill="none" stroke="currentColor" stroke-width="1.4" />
              <circle cx="11.6" cy="11.6" r="1.9" fill="none" stroke="currentColor" stroke-width="1.4" />
              <path d="M5.9 10.2 9.9 4.6M10.1 10.2 6.1 4.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none" />
            </svg>
            截断片头…
          </div>
          <div class="pv-ctx-divider" />
          <!-- 破坏性操作单独一档：常态就是警示色，不再等到悬停才变红 -->
          <div class="pv-ctx-item is-danger" role="menuitem" :class="{ disabled: !path }" @click="ctxAct('clearProgress')">
            <svg class="pv-ctx-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M3 4.6h10M6.4 4.6V3.2h3.2v1.4M4.6 4.6l.6 8.2h5.6l.6-8.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            清空本片续播进度
          </div>
          <div class="pv-ctx-item" role="menuitem" @click="ctxAct('fullscreen')">
            <svg class="pv-ctx-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M6 2.6H2.6V6M10 2.6h3.4V6M6 13.4H2.6V10M10 13.4h3.4V10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            进入 / 退出全屏
            <kbd class="pv-kbd">F</kbd>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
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

/** 抽屉上活动鼠标 → 唤醒控制栏（全屏下否则会被 3s 空闲逻辑一起收掉） */
function bumpControls(): void {
  (playerRef.value as any)?.bumpControls?.();
}

/**
 * 全屏 + 抽屉打开期间持续唤醒控制栏。
 * 【坑】只靠 mousemove 唤醒不够：鼠标停在抽屉上**不动**就不产生事件，
 * 3s 空闲一到控制栏收起，抽屉跟着一起消失 —— 面板在光标底下凭空不见，
 * 比常驻遮挡更难受。所以只要抽屉开着就定期唤醒。
 */
let keepAwakeTimer = 0;
function syncKeepAwake(): void {
  const need = showHistory.value && isFullscreen.value;
  if (need && !keepAwakeTimer) {
    keepAwakeTimer = window.setInterval(() => {
      if (!showHistory.value || !isFullscreen.value) return;
      // 【死锁】无脑唤醒会让 controlsVisible 永远为 true，于是
      // `.pv-history.is-hidden`（条件是「全屏且控制栏已隐藏」）永不命中，
      // 抽屉就永久挂在画面右侧。只有鼠标真的还在面板上才维持唤醒。
      if (!pointerOnPanel.value) return;
      (playerRef.value as any)?.bumpControls?.();
    }, 1500);
  } else if (!need && keepAwakeTimer) {
    clearInterval(keepAwakeTimer);
    keepAwakeTimer = 0;
  }
}
/** 关闭播放器窗口：停止态卡片上的「关闭窗口」出口 */
async function closePlayerWindow(): Promise<void> {
  try { await api?.window?.close?.(); } catch { window.close(); }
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
    case 'history': toggleHistory(); break;
    case 'prev': if (hasPrev.value) navHistory(-1); break;
    case 'next': if (hasNext.value) navHistory(1); break;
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
/** 搜索关键词（标题 / 文件名 / 番号 全字段匹配） */
const kw = ref('');
const searchRef = ref<HTMLInputElement | null>(null);
/** 路径 → 续播进度（位置 / 总长 / 是否已看完） */
const progressMap = ref<Record<string, { pos: number; total: number; finished: boolean }>>({});

const fileName = computed(() => (path.value || '').split(/[\\/]/).pop() || '');
function fileNameOf(p: string): string {
  return (p || '').split(/[\\/]/).pop() || '';
}
/** 列表标题：优先库内标题，没有就退回文件名（未刮削的片子也有可读的一行） */
function titleOf(h: HistoryItem): string {
  return (h.Title || '').trim() || fileNameOf(h.Path);
}
/** 播放时间只取「MM-DD HH:mm」：日期部分已由分组标签承担，行内不必重复 */
function timeOf(d: string): string {
  const s = String(d || '');
  return s.length >= 16 ? s.slice(5, 16) : s;
}

function dur(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${pad(m)}:${pad(ss)}`;
}

function progOf(p: string): { pos: number; total: number; finished: boolean } | null {
  return progressMap.value[p] || null;
}
/** 进度条百分比（0 = 无进度不画）；未看完时至少给 4%，避免一条几乎看不见的线 */
function progPct(p: string): number {
  const r = progOf(p);
  if (!r) return 0;
  if (r.finished) return 100;
  if (!(r.total > 0) || r.pos <= 0) return 0;
  return Math.min(100, Math.max(4, (r.pos / r.total) * 100));
}
/** 进度文案：已看完 / 12:30 / 45:00 / 续播 12:30 */
function progText(p: string): string {
  const r = progOf(p);
  if (!r) return '';
  if (r.finished) return '已看完';
  if (!(r.total > 0)) return r.pos > 0 ? `续播 ${dur(r.pos)}` : '';
  return `${dur(r.pos)} / ${dur(r.total)}`;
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
            if (!p || !p.PositionSec) return [h.Path, null] as const;
            return [h.Path, {
              pos: Number(p.PositionSec) || 0,
              total: Number(p.DurationSec) || h.DurationSec || 0,
              finished: !!p.Finished,
            }] as const;
          } catch {
            return [h.Path, null] as const;
          }
        })
      );
      // 过滤掉空值：留着 null 会让「无进度」被当成一条记录渲染
      progressMap.value = Object.fromEntries(entries.filter(e => e[1]) as Array<[string, any]>);
    }
  } catch (e: any) {
    ElMessage.error('读取播放记录失败：' + String(e?.message || e));
  }
}

/* ---------- 搜索 + 分组 ---------- */
/** 命中范围：标题、文件名、番号 —— 记录里找片通常只记得其中一个 */
function haystack(h: HistoryItem): string {
  return `${h.Title || ''} ${fileNameOf(h.Path)} ${h.VID || ''}`.toLowerCase();
}
const filtered = computed(() => {
  const q = kw.value.trim().toLowerCase();
  if (!q) return history.value;
  return history.value.filter(h => haystack(h).includes(q));
});

/** 分组标签：今天 / 昨天 / 最近 7 天 / M 月 / YYYY 年（按记录本身的时间倒序展开） */
function dayLabel(d: string): string {
  const day = String(d || '').slice(0, 10);
  if (!day) return '未知时间';
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const ymd = (dt: Date) => `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  const now = new Date();
  if (day === ymd(now)) return '今天';
  const y = new Date(now.getTime() - 86400000);
  if (day === ymd(y)) return '昨天';
  const w = new Date(now.getTime() - 7 * 86400000);
  if (day > ymd(w)) return '最近 7 天';
  if (day.slice(0, 4) === String(now.getFullYear())) return `${Number(day.slice(5, 7))} 月`;
  return `${day.slice(0, 4)} 年`;
}
/** 分组结果（保持原顺序：history 本身已按时间倒序） */
const groups = computed(() => {
  const out: Array<{ key: string; items: HistoryItem[] }> = [];
  for (const h of filtered.value) {
    const key = dayLabel(h.PlayDate);
    const last = out[out.length - 1];
    if (last && last.key === key) last.items.push(h);
    else out.push({ key, items: [h] });
  }
  return out;
});

/* ---------- 展开 / 收起 ---------- */
/** 是否由点击「固定」钉住：钉住后鼠标移开抽屉不收起，但移出窗口仍然关 */
const historyPinned = ref(false);
/** 鼠标是否停在抽屉 / 贴边开关上 —— 决定全屏下要不要继续唤醒控制栏 */
const pointerOnPanel = ref(false);
/** 本次展开是不是「点了开关」（而不是蹭出来的）：决定收起宽限期的长短 */
const openedByClick = ref(false);
const drawerRef = ref<HTMLElement | null>(null);
const drawerW = ref(0);
let drawerOb: ResizeObserver | null = null;

/**
 * 抽屉是否真的占着画面右侧。
 * `is-hidden`（全屏 + 控制栏已收）时抽屉已经透明且不吃事件，
 * 这时候画面必须立刻铺满 —— 否则「看着没有东西，右侧却永远缺一条」。
 */
const drawerTaking = computed(
  () => showHistory.value && !(isFullscreen.value && !controlsVisible.value)
);
/**
 * `--pv-drawer-w` 的 JS 镜像：`clamp(268px, 30%, 372px)`。
 * 【改一处请两处都改】抽屉刚 v-if 出来那一帧还没量到宽度，若直接按「未知」处理，
 * 画面会先让出一丁点再跳到真实宽度（mpv 连着resize两次，肉眼是抖一下）。
 * 给个同口径估算值垫上，就只剩一次到位。
 */
function estimateDrawerWidth(): number {
  const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
  return Math.min(372, Math.max(268, w * 0.3));
}
/** 画面右侧要让出的宽度 = 抽屉宽 + 贴边开关（26px）及其左右留白 */
const reserveRight = computed(() => {
  if (!drawerTaking.value) return 0;
  const w = drawerW.value > 0 ? drawerW.value : estimateDrawerWidth();
  return w + 36;
});

/* ---------- 贴边开关（小条）在全屏下的浮现 ----------
 * 【用户定稿】全屏要的是干净的画面：小条平时**彻底藏起来**，
 * 鼠标贴近右缘才浮现；hover 小条展开列表，移出列表自动收起。
 * 非全屏维持常驻（右侧有实体空间，不碍事）。 */
/** 右缘热区宽度：贴边开关自身就落在最右 32px（right:6 + width:26），正好覆盖 */
const EDGE_HOT_PX = 32;
/** 略过标题栏一行：全屏下右上角是窗口控制钮，去点关闭不该顺带把小条叫出来 */
const EDGE_HOT_TOP = 56;
/** 鼠标是否正贴着右缘（由全局 mousemove 按 clientX 判定，不依赖 enter/leave 配对） */
const edgeHot = ref(false);
/** 全屏下小条是否该藏起来：不在右缘热区、抽屉也没开着 */
const edgeHidden = computed(
  () => isFullscreen.value && !edgeHot.value && !drawerTaking.value
);

/** 抽屉宽度实测：`--pv-drawer-w` 是 clamp(268px, 30%, 372px)，随窗口宽度变化，不能写死 */
function measureDrawer(): void {
  const el = drawerRef.value;
  if (!el) {
    drawerW.value = 0;
    try { drawerOb?.disconnect(); } catch { /* ignore */ }
    drawerOb = null;
    return;
  }
  drawerW.value = el.offsetWidth || 0;
  if (!drawerOb && typeof ResizeObserver !== 'undefined') {
    drawerOb = new ResizeObserver(() => { drawerW.value = drawerRef.value?.offsetWidth || 0; });
    try { drawerOb.observe(el); } catch { /* ignore */ }
  }
}
watch([showHistory, drawerTaking], () => { void nextTick(measureDrawer); });

// 下面两个 watch 必须放在 showHistory / historyPinned 声明之后：
// watch 的第一个参数是**立即求值**的数组/引用，写在前面会踩 TDZ
// （运行时报 "used before its declaration"，页面直接白屏）。
watch([showHistory, isFullscreen], syncKeepAwake);
/**
 * 全屏：与标题栏 / 功能栏同一套规则。
 * 进入全屏 → 播放记录无条件收起（含固定态）。全屏的意义就是画面铺满，
 * 右侧常驻一条 300px 的面板等于永远切掉一块画面（用户直接反馈过这点）。
 * 退出全屏不自动恢复：要不要看记录由用户自己决定，别替他弹出来。
 */
watch(isFullscreen, (v) => {
  if (v) closeHistory();
});

/** 取消收起倒计时（hideTimer 兼任「倒计时进行中」标志，必须同步归零） */
function cancelHide(): void {
  clearTimeout(hideTimer);
  hideTimer = 0;
}

function closeHistory(): void {
  cancelHide();
  historyPinned.value = false;
  pointerOnPanel.value = false;
  openedByClick.value = false;
  showHistory.value = false;
  kw.value = '';
}

/**
 * 贴边开关：一次点击 = 一次开合。
 * 【不再顺带固定】旧逻辑点击即钉住、鼠标移开不收，结果就是「列表赖着不走」
 * （用户反馈的直接来源）。现在：
 *   关闭态点击 → 展开，**鼠标移出列表会自动收起**；
 *   展开态点击 → 直接收起。
 * 真想常驻请用抽屉右上角的「固定」按钮（图钉）。
 */
function toggleHistory(): void {
  cancelHide();
  if (showHistory.value) { closeHistory(); return; }
  historyPinned.value = false;
  pointerOnPanel.value = true;
  // 显式点击进来的给更长宽限期：这类用户多半是要翻列表 / 打字搜索，
  // 手滑一下就收起来会很难用；hover 蹭出来的则应该很快就走。
  openedByClick.value = true;
  showHistory.value = true;
  void loadHistory();
  void nextTick(() => {
    searchRef.value?.focus();
    // 【必须立刻起倒计时】从右键菜单打开时鼠标可能根本不在抽屉上，
    // 而全屏下 keepAwake 又要靠 pointerOnPanel 才唤醒 —— 不起表就可能一直挂着。
    // 鼠标一旦进抽屉会被 onDrawerEnter 取消。
    scheduleHideHistory();
  });
}

/**
 * 固定开关。取消固定时**不要**立刻启动收起倒计时 —— 点这个按钮时鼠标多半还在
 * 抽屉上，一取消就自己关掉会显得莫名其妙；交给 mouseleave / 全局 mousemove 兜底去收。
 * 注意：固定只在非全屏生效（见 scheduleHideHistory），全屏不承认任何常驻。
 */
function togglePin(): void {
  historyPinned.value = !historyPinned.value;
  if (!historyPinned.value) cancelHide();
}

/** 收起倒计时：hover 蹭出来的很快就收，点开关进来的给足宽限期 */
const HIDE_DELAY_HOVER = 800;
const HIDE_DELAY_CLICK = 2400;

/**
 * hover 小条展开（全屏同样生效 —— 小条已经只在贴近右缘时浮现，
 * 能 hover 到它就说明用户是主动去找的）。
 */
function onEdgeEnter(): void {
  cancelHide();
  pointerOnPanel.value = true;
  if (!showHistory.value) {
    openedByClick.value = false;
    showHistory.value = true;
    void loadHistory();
  }
}
/** 移开贴边开关：没进抽屉就收起 */
function onEdgeLeave(): void {
  pointerOnPanel.value = false;
  scheduleHideHistory();
}
/** 进入抽屉：取消倒计时。全屏下顺手唤醒控制栏（否则 3s 空闲会连抽屉一起带走） */
function onDrawerEnter(): void {
  cancelHide();
  pointerOnPanel.value = true;
  if (isFullscreen.value) bumpControls();
}
/** 移出抽屉：自动隐藏列表（本次诉求 2） */
function onDrawerLeave(): void {
  pointerOnPanel.value = false;
  scheduleHideHistory();
}

/**
 * 延时收起。
 * 【全屏例外】全屏下不承认固定 —— 「固定」是给开播前翻列表用的，全屏的意义是
 * 画面铺满，任何形式的常驻都等于永远切掉一条。
 */
/**
 * 延时收起。
 * 【全屏例外】全屏下不承认固定 —— 「固定」是给开播前翻列表用的，全屏的意义是
 * 画面铺满，任何形式的常驻都等于永远切掉一条。
 * 【已有倒计时不再顺延】否则鼠标持续移动就永远不收（每次 move 都重置）。
 * 期限定在「离开面板」那一刻，进了面板会被 clearTimeout 重新给机会。
 */
function scheduleHideHistory(): void {
  if (!showHistory.value) return;
  if (hideTimer) return;
  if (historyPinned.value && !isFullscreen.value) return;
  hideTimer = window.setTimeout(() => {
    hideTimer = 0;
    // 正在敲搜索就不要收：面板在手底下消失比常驻难受得多。已经搜了一半就再给一轮，
    // 搜索框失焦后由 mouseleave / 全局 mousemove 自然接管。
    if (document.activeElement === searchRef.value && kw.value) { scheduleHideHistory(); return; }
    closeHistory();
  }, openedByClick.value ? HIDE_DELAY_CLICK : HIDE_DELAY_HOVER);
}
/**
 * 全局 mousemove 兜底（抽屉可能"凭空出现在鼠标下方"，enter/leave 不保证触发）：
 * 1. 全屏下按 clientX 判定右缘热区 → 决定贴边开关浮不浮现（不依赖 enter/leave 配对，
 *    鼠标停住不动也不会卡在错误状态）；
 * 2. 鼠标不在抽屉/开关上就进入收起倒计时。
 */
function onRootMouseMove(e: MouseEvent): void {
  if (isFullscreen.value) {
    edgeHot.value =
      e.clientX >= window.innerWidth - EDGE_HOT_PX && e.clientY > EDGE_HOT_TOP;
  }
  if (!showHistory.value) return;
  const t = e.target as HTMLElement | null;
  const overPanel = !!(t?.closest?.('.pv-history') || t?.closest?.('.pv-edge'));
  // 面板上的活动一律刷新状态：比依赖 mouseenter/mouseleave 配对可靠
  pointerOnPanel.value = overPanel;
  if (overPanel) { cancelHide(); return; }
  if (historyPinned.value && !isFullscreen.value) return;
  scheduleHideHistory();
}

/**
 * 鼠标移出整个窗口 → 无条件收起（含固定态）。
 * mouseout 的 relatedTarget 为 null 表示指针已经跨出文档边界；
 * 再补一个 window blur（切到别的应用 / 点到别的窗口）兜住拿不到 mouseout 的情况。
 */
function onPointerOut(e: MouseEvent): void {
  if (!showHistory.value) return;
  if (e.relatedTarget) return;
  closeHistory();
}
function onWindowBlur(): void {
  // 固定态不随失焦收起（切走再回来还想继续看这份列表）；
  // 「移出窗口」那个信号（mouseout）才是无条件收起的那一档。
  // 全屏例外：全屏不承认固定（理由同 scheduleHideHistory）。
  if (showHistory.value && (!historyPinned.value || isFullscreen.value)) closeHistory();
}
/** 点击画面（抽屉之外）收起未固定的抽屉：看片时不想再手动关面板 */
function onStageClick(): void {
  if (showHistory.value && (!historyPinned.value || isFullscreen.value)) closeHistory();
}
/** Esc：先收菜单，再收抽屉；并阻止冒泡，避免同时把全屏也退掉 */
function onEsc(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  if (ctxMenu.value) { closeCtx(); e.stopPropagation(); return; }
  if (showHistory.value) { closeHistory(); e.stopPropagation(); }
}
/** 搜索框内按 Esc：先清关键词，已经空了才收起整个抽屉 */
function onSearchEsc(): void {
  if (kw.value) { kw.value = ''; return; }
  closeHistory();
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
  // 【关键】重新加载前先让播放器清掉上一部片子留下的终态（「已停止播放」蒙层等）。
  // 播同一部片子时 path 不变、组件的 watch 不会触发 —— 只有这里能复位，
  // 漏了它就出现「第二次点播放，已停止的提示还挂着」。
  try { (playerRef.value as any)?.resetPlaybackState?.(); } catch { /* ignore */ }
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
  // 收起抽屉的三个外部信号：鼠标移出窗口 / 窗口失焦 / Esc
  document.addEventListener('mouseout', onPointerOut);
  window.addEventListener('blur', onWindowBlur);
  // 用捕获阶段抢在播放器（Space/Esc 快捷键）之前处理，避免一次 Esc 又收面板又退全屏
  window.addEventListener('keydown', onEsc, true);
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
  if (keepAwakeTimer) clearInterval(keepAwakeTimer);
  try { drawerOb?.disconnect(); } catch { /* ignore */ }
  drawerOb = null;
  document.removeEventListener('mouseout', onPointerOut);
  window.removeEventListener('blur', onWindowBlur);
  window.removeEventListener('keydown', onEsc, true);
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

/* 【色板必须挂在 :root 上】右键菜单用 Teleport 挂到 body，
   已经跑到 .pv-root 之外 —— 写在那上面的 --pv-* 变量一个都继承不到，
   var(--pv-panel-solid) 直接解析失败 → 菜单背景 transparent，
   叠在亮色画面上就是「完全透明、看不清内容」。
   播放器窗口是恒暗界面（底下就是视频画面），整套色板自建、不引用 --window-*。 */
:root {
  --pv-panel:       rgba(20, 20, 24, .94);
  --pv-panel-solid: #141418;
  --pv-elev:        #1d1d22;
  --pv-line:        rgba(255, 255, 255, .10);
  --pv-line-soft:   rgba(255, 255, 255, .06);
  --pv-fg:          #e8e8ea;
  --pv-fg-dim:      #a1a1a8;
  --pv-fg-mute:     #74747c;
  --pv-hover:       rgba(255, 255, 255, .07);
  --pv-active:      rgba(64, 158, 255, .16);
  --pv-danger:      #f56c6c;
  /* 抽屉宽度：贴边开关的位移与抽屉本身共用同一个来源，改一处即可 */
  --pv-drawer-w:    clamp(268px, 30%, 372px);
}
</style>

<style scoped>
.pv-root {
  /* 播放器窗口是恒暗界面（底下就是视频画面）：浮层一律用自建暗色板 --pv-*，
     绝不引用 --window-* —— 亮色主题下它们是白的，浮在画面上会突兀地白成一片。
     色板定义在上面全局 :root，不在本元素上：右键菜单被 Teleport 到 body，
     挂在这里的变量它一个都继承不到（表现为菜单完全透明）。 */
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  /* 【mpv 架构】本页面是透明控制层：mpv 画在下面，这里必须全透明 */
  background: transparent;
  color: var(--pv-fg);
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
/* 加载失败时的兜底按钮：同样不能引用 --window-*（亮色主题下会是深字 + 透明底，
   浮在视频画面上直接看不见） */
.pv-act {
  flex: 0 0 auto;
  padding: 6px var(--sp-4);
  font-size: var(--fs-sm);
  border-radius: var(--r-md);
  border: 1px solid var(--pv-line);
  background: rgba(20, 20, 24, .82);
  color: var(--pv-fg);
  cursor: pointer;
  transition:
    border-color var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard);
}
.pv-act:hover {
  border-color: var(--el-color-primary, #409eff);
  color: var(--el-color-primary-light-3, #79bbff);
  background: rgba(20, 20, 24, .95);
}

/* 播放记录贴边开关：浮在画面右侧。
   【注意】原来是 flex 项（占 16px + 左右 margin），会把画面区连同底部功能栏
   一起挤窄 20px —— 表现为"功能栏右侧缺一块"。改成绝对定位浮层，
   不参与布局，功能栏才能铺满整个窗口宽度。
   位移量与抽屉宽度共用 --pv-drawer-w 这一个来源：两者都以 .pv-body 为包含块，
   clamp 里的百分比基准一致，不会一个 268 一个 300 而对不齐。 */
.pv-edge {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 26px;
  height: 80px;
  padding: 0;
  border: 1px solid var(--pv-line);
  border-radius: var(--r-md);
  background: rgba(20, 20, 24, .74);
  color: var(--pv-fg-dim);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  z-index: 12;
  transition:
    right var(--dur-base) var(--ease-decelerate),
    color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard),
    box-shadow var(--dur-fast) var(--ease-standard),
    opacity var(--dur-base) var(--ease-standard);
}
/* 全屏下平时彻底藏起来：画面要的是干净。浮现条件见 edgeHidden computed ——
   鼠标贴近右缘（最右 32px 热区）或抽屉开着。非全屏常驻。 */
.pv-edge.is-hidden {
  opacity: 0;
  pointer-events: none;
}
.pv-edge:hover {
  color: var(--el-color-primary-light-3, #79bbff);
  border-color: rgba(64, 158, 255, .45);
  background: rgba(24, 24, 29, .95);
  box-shadow: 0 8px 20px rgba(0, 0, 0, .45);
}
.pv-edge:focus-visible {
  outline: 2px solid var(--el-color-primary, #409eff);
  outline-offset: 2px;
}
.pv-edge.open {
  right: calc(var(--pv-drawer-w) + 6px);
  color: var(--el-color-primary, #409eff);
  border-color: rgba(64, 158, 255, .42);
}
.pv-edge-ico { flex: 0 0 auto; }
/* 记录条数：常态就告诉用户里面有多少东西，比"先点开才知道"省一次操作 */
.pv-edge-num {
  font-size: var(--fs-2xs);
  font-weight: var(--fw-bold);
  line-height: 1;
  opacity: .85;
}
.pv-edge-caret {
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform var(--dur-base) var(--ease-standard);
}
.pv-edge-caret.flip { transform: rotate(180deg); }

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
  gap: var(--sp-3);
  color: var(--pv-fg-dim);
  font-size: var(--fs-base);
}
.pv-empty p { margin: 0; }

/* ============================================================
   播放记录抽屉：浮层，不挤压画面与功能栏宽度
   层级：头部（标题 + 固定/收起 + 搜索）→ 按时间分组的列表 → 底栏（计数 + 清空）
   ============================================================ */
.pv-history {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: var(--pv-drawer-w);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--pv-line);
  /* 抽屉压在视频画面上：用近乎不透明的暗色而不是 backdrop-filter ——
     毛玻璃在浮层出现/消失时 Chromium 有概率先合成一帧高亮，看着就是「闪一下」。 */
  background: var(--pv-panel);
  box-shadow: -24px 0 52px rgba(0, 0, 0, .46);
  z-index: 11;
  /* 贴边滑出：抽屉是「从画面右缘长出来」的，直接出现会显得硬 */
  animation: pv-drawer-in var(--dur-base) var(--ease-decelerate);
  /* 抽屉自己就是容器：窄抽屉（小窗口 / 侧边被压缩）时收掉次要信息 */
  container: ph / inline-size;
  transition:
    opacity var(--dur-base) var(--ease-standard),
    transform var(--dur-base) var(--ease-decelerate);
}
/* 全屏 + 控制栏已隐藏：抽屉跟着一起让位，画面恢复完整。
   与下方功能栏同一条规则，鼠标一动两者同时回来。 */
.pv-history.is-hidden {
  opacity: 0;
  transform: translateX(16px);
  pointer-events: none;
}
@keyframes pv-drawer-in {
  from { transform: translateX(14px); opacity: 0; }
  to   { transform: none; opacity: 1; }
}

/* ---- 头部 ---- */
.ph-head {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-3) var(--sp-2);
  border-bottom: 1px solid var(--pv-line-soft);
  /* 极淡的顶部提亮：让头部与列表区有一点分隔，而不只是靠一条线 */
  background: linear-gradient(to bottom, rgba(255, 255, 255, .035), transparent);
}
.ph-head-row {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  min-width: 0;
}
.ph-lead {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--pv-fg);
  letter-spacing: var(--ls-snug);
  flex: 0 0 auto;
}
/* 头部图标按钮：常态克制（几乎看不见），悬停才浮出 ——
   标题行里「固定」和「收起」都是次要动作，不该和标题抢注意力 */
.ph-icon-btn {
  flex: 0 0 auto;
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--pv-fg-mute);
  cursor: pointer;
  transition:
    color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard);
}
.ph-icon-btn:hover {
  color: var(--pv-fg);
  background: var(--pv-hover);
  border-color: var(--pv-line);
}
.ph-icon-btn:focus-visible {
  outline: 2px solid var(--el-color-primary, #409eff);
  outline-offset: 1px;
}
/* 固定态：主色实心底 —— 「当前是锁定状态」必须一眼看得出来，不能只靠颜色深浅 */
.ph-icon-btn.on {
  color: var(--el-color-primary-light-3, #79bbff);
  background: var(--pv-active);
  border-color: rgba(64, 158, 255, .38);
}

/* ---- 搜索 ---- */
.ph-search {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  height: 30px;
  padding: 0 var(--sp-2);
  border: 1px solid var(--pv-line);
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, .28);
  color: var(--pv-fg-mute);
  transition:
    border-color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard),
    box-shadow var(--dur-fast) var(--ease-standard);
}
.ph-search:hover { border-color: rgba(255, 255, 255, .18); }
/* 有关键词时描边略亮一档：把「正在过滤」这件事说清楚，
   否则滚动列表时很容易忘记自己是看着筛选结果 */
.ph-search.filled { border-color: rgba(255, 255, 255, .2); }
/* 聚焦：主色描边 + 一圈极淡光环。只动 border/box-shadow，不改尺寸，
   避免行高变化把下面的列表顶一下。 */
.ph-search:focus-within {
  border-color: var(--el-color-primary, #409eff);
  background: rgba(0, 0, 0, .42);
  box-shadow: 0 0 0 3px rgba(64, 158, 255, .14);
  color: var(--pv-fg-dim);
}
.ph-search-ico { flex: 0 0 auto; }
.ph-search-input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--pv-fg);
  font-family: inherit;
  font-size: var(--fs-sm);
  line-height: 1;
}
.ph-search-input::placeholder { color: var(--pv-fg-mute); }
.ph-search-clear {
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--r-full);
  background: transparent;
  color: var(--pv-fg-mute);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard);
}
.ph-search-clear:hover { color: var(--pv-fg); background: var(--pv-hover); }

/* ---- 空态 ----
   两种空态分开：库里真的没有记录 vs 搜索没命中。
   共用一句「还没有播放记录」会把「搜不到」误读成「记录丢了」。 */
.ph-empty {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  padding: var(--sp-5) var(--sp-4);
  text-align: center;
}
.ph-empty-ico { color: var(--pv-fg-mute); opacity: .75; }
.ph-empty-t {
  margin: 0;
  font-size: var(--fs-sm);
  color: var(--pv-fg-dim);
  font-weight: var(--fw-semibold);
}
.ph-empty-s {
  margin: 0;
  font-size: var(--fs-xs);
  color: var(--pv-fg-mute);
  line-height: var(--lh-normal);
}

/* ---- 列表 ---- */
.ph-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: var(--sp-2) var(--sp-2) var(--sp-3);
}
.ph-group + .ph-group { margin-top: var(--sp-3); }
/* 分组标签：中文不做 uppercase + 大字距（中文没有大小写，0.14em 只会把字拉散），
   改用小字号 + 一条向右延伸的细线来建立层级。 */
.ph-group-label {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 0 var(--sp-1) var(--sp-1);
  font-size: var(--fs-2xs);
  font-weight: var(--fw-semibold);
  color: var(--pv-fg-mute);
}
.ph-group-label i {
  flex: 1 1 auto;
  height: 1px;
  background: var(--pv-line-soft);
}
.ph-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ph-item {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2);
  border-radius: var(--r-md);
  cursor: pointer;
  color: var(--pv-fg-dim);
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.ph-item:hover { background: var(--pv-hover); color: var(--pv-fg); }
/* 当前正在播的那条：主色浅底 + 左侧锚点，和侧栏导航/列表行同一种语言 */
.ph-item.active {
  background: var(--pv-active);
  color: var(--pv-fg);
  box-shadow: inset 2px 0 0 var(--el-color-primary, #409eff);
}
.ph-item:focus-visible {
  outline: 2px solid var(--el-color-primary, #409eff);
  outline-offset: -2px;
}

/* 序号 / 播放符互斥切换：常态给「第几条」的位置感，悬停换成播放符给出
   「点下去会播」的确认。两个元素叠在同一个 16px 格里，只动 opacity。 */
.ph-lead-slot {
  position: relative;
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ph-idx {
  font-size: var(--fs-2xs);
  color: var(--pv-fg-mute);
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.ph-play {
  position: absolute;
  inset: 0;
  margin: auto;
  color: var(--el-color-primary-light-3, #79bbff);
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.ph-item:hover .ph-idx,
.ph-item.active .ph-idx { opacity: 0; }
.ph-item:hover .ph-play { opacity: 1; }

.ph-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ph-title {
  font-size: var(--fs-sm);
  line-height: var(--lh-snug);
  color: var(--pv-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ph-item.active .ph-title { color: var(--el-color-primary-light-3, #79bbff); }
.ph-sub {
  font-size: var(--fs-2xs);
  color: var(--pv-fg-mute);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 续播进度条：贴在条目内的 2px 细轨。
   比一行文字更早被扫到，且不占额外高度（在 flex 列里自然展开）。 */
.ph-bar {
  display: block;
  height: 2px;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, .12);
  overflow: hidden;
}
.ph-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--el-color-primary, #409eff);
  transition: width var(--dur-base) var(--ease-standard);
}

.ph-side {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: var(--sp-1);
}
.ph-prog {
  font-size: var(--fs-2xs);
  padding: 1px 6px;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, .06);
  color: var(--pv-fg-dim);
  white-space: nowrap;
}
/* 删除单条记录：常态隐形，悬停该行才浮出 —— 破坏性操作不该常驻抢注意力 */
.ph-del {
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--r-full);
  background: transparent;
  color: var(--pv-fg-mute);
  cursor: pointer;
  opacity: 0;
  transition:
    opacity var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.ph-item:hover .ph-del,
.ph-item.active .ph-del { opacity: 1; }
.ph-del:hover { background: rgba(245, 108, 108, .18); color: var(--pv-danger); }
.ph-del:focus-visible { opacity: 1; outline: 2px solid var(--pv-danger); outline-offset: 1px; }

/* ---- 底栏：计数 + 清空 ----
   「清空」从头部移到底栏：头部已经有标题 / 固定 / 收起 / 搜索四个元素，
   再塞一个破坏性按钮会让标题行的重心彻底散掉。 */
.ph-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-top: 1px solid var(--pv-line-soft);
}
.ph-foot-info {
  font-size: var(--fs-2xs);
  color: var(--pv-fg-mute);
}
.ph-mini {
  padding: 3px 9px;
  font-size: var(--fs-xs);
  border-radius: var(--r-sm);
  border: 1px solid var(--pv-line);
  background: transparent;
  color: var(--pv-fg-dim);
  cursor: pointer;
  transition:
    color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard);
}
.ph-mini:hover:not(:disabled) {
  color: var(--el-color-primary-light-3, #79bbff);
  border-color: rgba(64, 158, 255, .45);
}
.ph-mini:disabled { opacity: .4; cursor: default; }
.ph-mini.is-danger { color: #f79a9a; border-color: rgba(245, 108, 108, .34); }
.ph-mini.is-danger:hover:not(:disabled) {
  color: #ffb4b4;
  background: rgba(245, 108, 108, .16);
  border-color: rgba(245, 108, 108, .55);
}

/* 窄抽屉：精确进度文案先让位（图形进度条仍在），保证标题不被挤成两三字符 */
@container ph (max-width: 300px) {
  .ph-prog { display: none; }
}

/* ============================================================
   窗口右键菜单
   ============================================================ */
.pv-ctx-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
}
.pv-ctx {
  position: fixed;
  min-width: 208px;
  padding: var(--sp-1);
  border-radius: var(--r-md);
  /* 实色：菜单浮在视频画面上，半透明会被亮画面吃掉（表现为"完全透明看不清"） */
  background: var(--pv-panel-solid);
  border: 1px solid var(--pv-line);
  box-shadow: 0 14px 38px rgba(0, 0, 0, .58);
  color: var(--pv-fg);
  /* 从点击点长出来：菜单出现得太生硬会让人怀疑自己点错了 */
  animation: pv-ctx-in var(--dur-fast) var(--ease-decelerate);
  transform-origin: top left;
}
@keyframes pv-ctx-in {
  from { opacity: 0; transform: scale(.96); }
  to   { opacity: 1; transform: none; }
}
.pv-ctx-item {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-sm);
  border-radius: var(--r-sm);
  color: var(--pv-fg);
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.pv-ctx-item:hover { background: var(--pv-hover); }
/* 图标统一 14px 一格：文字左缘对齐，扫描时是一列而不是锯齿 */
.pv-ctx-ico {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  color: var(--pv-fg-mute);
  transition: color var(--dur-fast) var(--ease-standard);
}
.pv-ctx-item:hover .pv-ctx-ico { color: var(--pv-fg-dim); }
.pv-ctx-item.disabled { opacity: .38; cursor: default; pointer-events: none; }
/* 破坏性操作：常态就是警示色，悬停加重 —— 不靠「悬停才变红」来提示风险 */
.pv-ctx-item.is-danger { color: #f79a9a; }
.pv-ctx-item.is-danger .pv-ctx-ico { color: #f79a9a; }
.pv-ctx-item.is-danger:hover { background: rgba(245, 108, 108, .16); color: #ffb4b4; }
.pv-ctx-divider { height: 1px; margin: var(--sp-1) var(--sp-2); background: var(--pv-line-soft); }
/* 快捷键提示：放在行尾、与文字基线对齐，不参与点击 */
.pv-kbd {
  margin-left: auto;
  padding: 0 5px;
  min-width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--pv-line);
  border-radius: var(--r-xs);
  background: rgba(255, 255, 255, .05);
  color: var(--pv-fg-mute);
  font-size: var(--fs-2xs);
  font-family: inherit;
  line-height: 1;
}
</style>
