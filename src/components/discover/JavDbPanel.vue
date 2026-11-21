<!--
  发现 → JavDB：内嵌网页（主进程 WebContentsView 版）

  【与旧实现的差异】
  旧版用 <webview> 元素把站点嵌进 DOM：所有方法调用都走 Electron 内建的
  GUEST_VIEW_MANAGER_CALL 通道，导航被 stop()/新导航顶替时该通道的 Promise 以
  ERR_ABORTED(-3) reject，Electron 会在**主进程**打印
  「Error occurred in handler for 'GUEST_VIEW_MANAGER_CALL'」，渲染层 catch 不到；
  而且 guest 卡住会拖住主渲染线程，逼得之前自研了 30s 看门狗 + 自动重载 + 恢复计数。

  现在网页由**主进程**的 WebContentsView 承载：
  - 本组件只发指令（attach / bounds / visible / detach / load / command）；
  - 页面状态通过 javdb:viewEvent 反向推送，本组件只负责渲染 UI；
  - 视图是独立合成层，页面卡死也不影响本页面的交互 —— 看门狗/自动恢复整套删除。
-->
<template>
  <div class="javdb-panel">
    <div class="toolbar">
      <span class="tool-brand ds-micro">JavDB <span class="brand-slash">/</span> Browse</span>
      <span class="tool-divider" aria-hidden="true"></span>
      <button class="tb-btn" :disabled="!canGoBack" title="后退" @click="act('back')">
        <el-icon><ArrowLeft /></el-icon>
      </button>
      <button class="tb-btn" :disabled="!canGoForward" title="前进" @click="act('forward')">
        <el-icon><ArrowRight /></el-icon>
      </button>
      <button v-if="loading" class="tb-btn" title="停止" @click="act('stop')">
        <el-icon><CircleClose /></el-icon>
      </button>
      <button v-else class="tb-btn" title="刷新" @click="act('reload')">
        <el-icon><Refresh /></el-icon>
      </button>
      <button class="tb-btn" title="回到站点首页（配置域名）" @click="goHome">
        <el-icon><HomeFilled /></el-icon>
      </button>

      <el-input
        v-model="addr"
        class="addr"
        size="small"
        placeholder="输入网址后回车跳转"
        @keyup.enter="navigate">
        <template #prefix><el-icon><Link /></el-icon></template>
      </el-input>

      <button class="tb-btn" title="用系统默认浏览器打开" @click="openExternal">
        <el-icon><ChromeFilled /></el-icon>
      </button>

      <span class="src" :title="`当前配置的站点域名：${configUrl}`">
        <el-icon><Connection /></el-icon>
        {{ configUrl || '未配置' }}
      </span>
    </div>

    <div v-show="loading" class="progress"><div class="bar" /></div>

    <!-- 宿主区：原生视图按这个矩形的实际位置绘制在上方，这里只留占位与状态层 -->
    <div ref="hostRef" class="view-host">
      <div v-if="!ready || loading" class="ph">
        <span class="ph-mark">J<span class="ph-dot">.</span></span>
        <el-icon class="spin" :size="20"><Loading /></el-icon>
        <span class="ph-label ds-micro">{{ ready ? 'Loading' : 'Connecting' }}</span>
        <span class="ph-text">{{ ready ? '加载中…' : '正在打开 JavDB…' }}</span>
      </div>

      <div v-if="error" class="err">
        <el-icon :size="26"><WarningFilled /></el-icon>
        <p class="t">页面加载失败</p>
        <p class="d">{{ error }}</p>
        <div class="ops">
          <el-button size="small" type="primary" @click="act('reload')">重试</el-button>
          <el-button size="small" @click="goHome">回到首页</el-button>
          <el-button size="small" @click="openExternal">用浏览器打开</el-button>
        </div>
        <p class="hint">
          若域名已失效，请到「设置 → 影片数据源」把 JavDB 的服务器地址换成当前可用域名。
        </p>
      </div>
      <div v-else-if="warn" class="warnbar" @click="showDiag = !showDiag">
        <el-icon><InfoFilled /></el-icon>
        <span class="w">{{ warn }}</span>
        <span class="more">{{ showDiag ? '收起诊断' : '查看诊断' }}</span>
      </div>

      <!-- 诊断：直接展示主进程推来的事件流（网络排查用） -->
      <div v-if="showDiag" class="diag">
        <div class="diag-hd">
          <span>视图事件流</span>
          <el-button link size="small" @click="showDiag = false">关闭</el-button>
        </div>
        <ul class="diag-list">
          <li v-for="(l, i) in diag" :key="i">{{ l }}</li>
          <li v-if="!diag.length" class="muted">暂无记录</li>
        </ul>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import {
  ArrowLeft, ArrowRight, Refresh, CircleClose, HomeFilled,
  ChromeFilled, Link, Connection, Loading, WarningFilled, InfoFilled,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { JavDbViewEvent } from '@/vite-env';

const { api, hasApi } = useApi();

const hostRef = shallowRef<HTMLDivElement | null>(null);

const configUrl = ref('');
const addr = ref('');
const loading = ref(false);
const ready = ref(false);
const canGoBack = ref(false);
const canGoForward = ref(false);
const error = ref('');
const warn = ref('');
const showDiag = ref(false);
const diag = ref<string[]>([]);

let unsub: (() => void) | null = null;
let ro: ResizeObserver | null = null;
let mo: MutationObserver | null = null;
/** 挂载动画期轮巡同步位置（transform 变化时 ResizeObserver 不触发） */
let rafId = 0;
let rafDeadline = 0;

function pushDiag(msg: string): void {
  const line = `${new Date().toLocaleTimeString('zh-CN', { hour12: false })} ${msg}`;
  diag.value.push(line);
  if (diag.value.length > 60) diag.value.splice(0, diag.value.length - 60);
}

/** 宿主矩形 → 窗口内容区坐标（渲染层画布与窗口内容区 1:1，直接用 clientRect） */
function rectOf(): { x: number; y: number; width: number; height: number } | null {
  const el = hostRef.value;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

/** 矩形真的变了才发 IPC，避免 ResizeObserver/scroll 高频抖动 */
const lastRect = { x: -1, y: -1, width: -1, height: -1 };
function syncBounds(): void {
  if (!hasApi || !api?.javdb?.bounds) return;
  const r = rectOf();
  if (!r || r.width <= 0 || r.height <= 0) return;
  if (r.x === lastRect.x && r.y === lastRect.y
    && r.width === lastRect.width && r.height === lastRect.height) return;
  Object.assign(lastRect, r);
  api.javdb.bounds(r);
}

/** 挂载动画期（<Transition> 的 transform）逐帧对齐，最多 600ms */
function tickRaf(): void {
  syncBounds();
  if (Date.now() < rafDeadline) rafId = requestAnimationFrame(tickRaf);
  else rafId = 0;
}
function startRaf(): void {
  rafDeadline = Date.now() + 600;
  if (!rafId) rafId = requestAnimationFrame(tickRaf);
}
function stopRaf(): void {
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
}

/**
 * 弹层遮挡处理：原生视图盖在 DOM 之上，弹窗/全局提示会被它压住「看得见点不到」。
 *
 * 【坑】不能只判断「元素存在」：Element Plus 的 .el-overlay 是**常驻 DOM** 的
 * （el-dialog 用 v-show 关闭，容器留着复用），实测本页常驻 7 个隐藏的弹层容器，
 * 按存在判定会让网页被永久隐藏。必须看它当前是否真的可见。
 * 另外不认 .el-popper（下拉/提示气泡）：它们跟着工具条飘，为它隐藏网页是错的。
 */
const OCCLUSION_SELECTOR =
  '.el-overlay, .el-message, .el-notification, .el-message-box__wrapper';

function isVisibleNow(el: Element): boolean {
  const cs = getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity || '1') > 0.05;
}

/** 当前视图是否可见（用于只在状态变化时发 IPC） */
let viewVisible = true;

function syncOcclusion(): void {
  if (!hasApi || !api?.javdb?.visible) return;
  const blocked = Array.from(document.querySelectorAll(OCCLUSION_SELECTOR)).some(isVisibleNow);
  const next = !blocked;
  if (next === viewVisible) return; // 状态没变就不打扰主进程
  viewVisible = next;
  api.javdb.visible(next);
}

/**
 * 弹层检测节流：DOM 变动在本页非常频繁（列表渲染、输入…），
 * 每次都做 querySelectorAll + getComputedStyle 会持续触发样式重算。
 * 合并到下一帧，一帧最多一次；且只在结果变化时才真正发 IPC。
 */
let occRaf = 0;
function scheduleOcclusion(): void {
  if (occRaf) return;
  occRaf = requestAnimationFrame(() => { occRaf = 0; syncOcclusion(); });
}
function stopOcc(): void {
  if (occRaf) { cancelAnimationFrame(occRaf); occRaf = 0; }
}

// ==================== 指令 ====================

function act(a: 'back' | 'forward' | 'reload' | 'stop'): void {
  if (!hasApi) return;
  void api.javdb.command(a);
}

async function navigate(): Promise<void> {
  const url = addr.value.trim();
  if (!url || !hasApi) return;
  error.value = '';
  warn.value = '';
  await api.javdb.load(url);
}

async function goHome(): Promise<void> {
  if (!hasApi) return;
  const target = configUrl.value || addr.value.trim();
  if (!target) return;
  error.value = '';
  warn.value = '';
  await api.javdb.load(target);
}

function openExternal(): void {
  const url = addr.value.trim() || configUrl.value;
  if (!url || !hasApi) return;
  void api.javdb.openExternal(url);
}

// ==================== 主进程事件 ====================

function onViewEvent(e: JavDbViewEvent): void {
  const t = e?.type;
  if (e?.canGoBack !== undefined) canGoBack.value = !!e.canGoBack;
  if (e?.canGoForward !== undefined) canGoForward.value = !!e.canGoForward;

  if (t === 'loading') {
    loading.value = true;
    error.value = '';
    warn.value = '';
    pushDiag('开始加载');
    return;
  }
  if (t === 'dom-ready') {
    // DOM 就绪即可交互：站点部分 CDN 子资源在墙内会 hang，不能等 did-stop-loading
    loading.value = false;
    if (e.url) addr.value = e.url;
    pushDiag('DOM 就绪');
    return;
  }
  if (t === 'loaded') {
    loading.value = false;
    pushDiag('加载结束');
    return;
  }
  if (t === 'navigate') {
    if (e.url) addr.value = e.url;
    pushDiag(`导航 → ${e.url || ''}`);
    return;
  }
  if (t === 'fail') {
    loading.value = false;
    error.value = e.text || '加载失败';
    pushDiag(`加载失败：${error.value}`);
    return;
  }
  if (t === 'crash') {
    loading.value = false;
    error.value = e.text || '页面渲染进程崩溃';
    pushDiag(`崩溃：${error.value}`);
    return;
  }
  if (t === 'unresponsive') {
    // 只提示，不再自动重载：视图是独立合成层，页面卡住不会拖累本页交互
    warn.value = '页面无响应——可点「停止」后重试，或用系统浏览器打开';
    pushDiag('页面无响应');
    return;
  }
  if (t === 'responsive') {
    if (warn.value) warn.value = '';
    pushDiag('页面恢复响应');
  }
}

// ==================== 生命周期 ====================

onMounted(async () => {
  if (!hasApi) return;

  try {
    const r: any = await api.javdb.config();
    configUrl.value = String(r?.data?.url || '').trim();
    addr.value = configUrl.value;
  } catch { /* 读不到配置就让主进程用默认域名 */ }

  if (api.javdb?.onViewEvent) unsub = api.javdb.onViewEvent(onViewEvent);

  // 位置跟随：布局变化 + 祖先滚动 + 窗口尺寸 + 挂载动画
  const el = hostRef.value;
  if (el) {
    ro = new ResizeObserver(() => syncBounds());
    ro.observe(el);
  }
  window.addEventListener('resize', syncBounds);
  window.addEventListener('scroll', syncBounds, true);

  // 弹层出现/消失时切换视图可见性（节流到下一帧）
  mo = new MutationObserver(scheduleOcclusion);
  mo.observe(document.body, { childList: true, subtree: true });

  // 先按当前布局算一次，再交给主进程挂载并加载首页
  syncBounds();
  try {
    const r: any = await api.javdb.attach({
      bounds: rectOf() || { x: 0, y: 0, width: 0, height: 0 },
      url: configUrl.value,
    });
    if (r?.ok) {
      if (r.url) addr.value = r.url;
      canGoBack.value = !!r.canGoBack;
      canGoForward.value = !!r.canGoForward;
    } else if (r?.error) {
      error.value = r.error;
    }
  } catch { /* attach 失败时界面停在占位层，用户可手动重试 */ }
  ready.value = true;
  // 切进本页时可能正好有轻提示/弹层在场（MutationObserver 这时未必会触发）
  scheduleOcclusion();
  startRaf();
});

onBeforeUnmount(() => {
  stopRaf();
  try { unsub?.(); } catch { /* ignore */ }
  try { ro?.disconnect(); } catch { /* ignore */ }
  try { mo?.disconnect(); } catch { /* ignore */ }
  window.removeEventListener('resize', syncBounds);
  window.removeEventListener('scroll', syncBounds, true);
  stopOcc();
  if (hasApi) api.javdb.detach();
});
</script>

<style scoped>
.javdb-panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--window-bg);
  color: var(--window-fg);
}

.toolbar {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--el-color-primary) 3%, var(--window-bg)),
    var(--window-bg) 88%);
}
.tool-brand {
  flex-shrink: 0;
  color: var(--window-fg);
  white-space: nowrap;
}
.brand-slash { color: var(--el-color-primary); margin: 0 3px; }
.tool-divider {
  flex-shrink: 0;
  width: 1px;
  height: 18px;
  background: var(--divider-color);
  margin: 0 var(--sp-1);
}
.tb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--window-sub-fg);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
.tb-btn:hover:not(:disabled) {
  color: var(--window-fg);
  background: var(--el-fill-color-light);
  transform: translateY(-1px);
}
.tb-btn:active:not(:disabled) { transform: translateY(0); }
.tb-btn:disabled { opacity: .38; cursor: not-allowed; }

.addr { flex: 1 1 auto; max-width: 620px; min-width: 120px; }

.src {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  margin-left: auto;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}

.progress {
  height: 2px;
  overflow: hidden;
  background: transparent;
  flex-shrink: 0;
}
.progress .bar {
  height: 100%;
  width: 40%;
  background: var(--el-color-primary);
  animation: jdb-slide 1s ease-in-out infinite;
}
@keyframes jdb-slide {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(320%); }
}

/* 宿主区只负责占位与承载状态层；原生视图按它的矩形叠在上方 */
.view-host {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.ph {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
  pointer-events: none;
}
.ph-mark {
  font-size: var(--fs-4xl);
  font-weight: var(--fw-extrabold);
  line-height: 1;
  letter-spacing: var(--ls-tight);
  color: var(--cf-num-fill);
  -webkit-text-stroke: 1px var(--cf-num-edge);
  margin-bottom: var(--sp-1);
}
.ph-dot { color: var(--el-color-primary); -webkit-text-stroke: 0; }
.ph-label { letter-spacing: var(--ls-caps); color: var(--el-color-primary); }
.ph-text { font-size: var(--fs-xs); }

.spin { animation: jdb-rot 1s linear infinite; color: var(--el-color-primary); }
@keyframes jdb-rot { to { transform: rotate(360deg); } }

.warnbar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-3);
  font-size: var(--fs-xs);
  color: var(--fg-warning);
  background: var(--window-bg);
  border-bottom: 1px solid var(--el-color-warning-light-7, rgba(230, 162, 60, .3));
  cursor: pointer;
  user-select: none;
}
.warnbar .w { flex: 1 1 auto; }
.warnbar .more { opacity: .75; white-space: nowrap; }

.err {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  padding: var(--sp-5);
  text-align: center;
  background: var(--window-bg);
  color: var(--window-muted-fg);
}
.err .t { margin: 0; font-size: var(--fs-md); font-weight: var(--fw-semibold); color: var(--window-fg); }
.err .d { margin: 0; font-size: var(--fs-sm); color: var(--fg-danger); word-break: break-all; }
.err .ops { display: flex; gap: var(--sp-2); margin-top: 6px; }
.err .hint { margin: 4px 0 0; font-size: var(--fs-xs); opacity: .8; }

.diag {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  max-height: 45%;
  display: flex;
  flex-direction: column;
  background: var(--window-bg);
  border-top: 1px solid var(--divider-color);
  box-shadow: 0 -4px 12px rgba(0, 0, 0, .18);
  z-index: 5;
}
.diag-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--sp-1) var(--sp-3);
  font-size: var(--fs-sm);
  font-weight: 600;
  border-bottom: 1px solid var(--divider-color);
}
.diag-list {
  margin: 0;
  padding: var(--sp-2) var(--sp-3);
  overflow: auto;
  list-style: none;
  font-family: Consolas, Menlo, monospace;
  font-size: var(--fs-xs);
  line-height: 1.7;
  color: var(--window-muted-fg);
}
.diag-list .muted { opacity: .6; }
</style>
