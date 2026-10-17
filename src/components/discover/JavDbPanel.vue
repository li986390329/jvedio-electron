<!--
  发现 → JavDB：内嵌网页视图（webview 版）
  用 Electron <webview partition="persist:javdb"> 把站点页面嵌进面板：
  - 域名取自系统配置 Servers（pluginID='db'，如 https://javdb580.com）
  - 会话（代理/UA/Cookie/成人确认）由主进程 javdb:ensureSession 幂等准备
  - webview 是 DOM 内合成，不依赖 WebContentsView 的独立合成层，
    规避其「内容已加载却不绘制=黑屏」的平台问题
-->
<template>
  <div class="javdb-panel">
    <div class="toolbar">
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

    <div ref="hostRef" class="view-host">
      <!-- webview 是普通 DOM 元素，跟随布局自动伸缩，无需手动同步 bounds -->
      <webview
        v-if="mountWebview"
        ref="wvRef"
        class="wv"
        :src="startUrl"
        partition="persist:javdb"
        allowpopups />

      <!-- 占位 / 提示层（盖在 webview 下方，仅未就绪或出错时显示） -->
      <div v-if="!mountWebview || loading" class="ph">
        <el-icon class="spin" :size="22"><Loading /></el-icon>
        <span>{{ mountWebview ? '加载中…' : '正在打开 JavDB…' }}</span>
        <span v-if="warn" class="ph-warn">{{ warn }}</span>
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
      <div v-else-if="warn && !loading" class="warnbar" @click="showDiag = !showDiag">
        <el-icon><InfoFilled /></el-icon>
        <span class="w">{{ warn }}</span>
        <span class="more">{{ showDiag ? '收起诊断' : '查看诊断' }}</span>
      </div>

      <!-- 诊断面板：加载异常时展开查看事件流 -->
      <div v-if="showDiag" class="diag">
        <div class="diag-hd">
          <span>诊断事件流</span>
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
import { onBeforeUnmount, onMounted, ref } from 'vue';
import {
  ArrowLeft, ArrowRight, Refresh, CircleClose, HomeFilled,
  ChromeFilled, Link, Connection, Loading, WarningFilled, InfoFilled,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

const { api, hasApi } = useApi();

/** webview 常见网络错误码 → 中文（与主进程 friendlyNetError 保持一致） */
function friendlyNetError(code: number): string {
  const map: Record<number, string> = {
    [-7]: '连接超时——网络不通或需要代理',
    [-21]: '网络已断开',
    [-100]: '连接被关闭',
    [-101]: '连接被重置——直连被墙时常见，请检查代理',
    [-102]: '服务器拒绝——域名可能已失效',
    [-105]: '域名无法解析——DNS 失败或域名已失效',
    [-109]: '地址不可达',
    [-118]: '连接超时',
    [-200]: '证书错误——系统时间不对或被劫持',
    [-501]: '被安全策略拦截——证书无效',
  };
  return map[code] || `网络错误（code=${code}）`;
}

const hostRef = ref<HTMLDivElement | null>(null);
const wvRef = ref<any>(null);
const mountWebview = ref(false);
const showDiag = ref(false);

const configUrl = ref('');
const startUrl = ref('about:blank');
const addr = ref('');
const loading = ref(false);
const canGoBack = ref(false);
const canGoForward = ref(false);
const error = ref('');
const warn = ref('');
const diag = ref<string[]>([]);

let watchdog: ReturnType<typeof setTimeout> | null = null;
/** guest 渲染进程无响应后的自动恢复定时器（带次数上限，避免无限重载循环） */
let recoverTimer: ReturnType<typeof setTimeout> | null = null;
let unresponsiveCount = 0;

function pushDiag(msg: string): void {
  const line = `${new Date().toLocaleTimeString('zh-CN', { hour12: false })} ${msg}`;
  diag.value.push(line);
  if (diag.value.length > 120) diag.value.splice(0, diag.value.length - 120);
}

function startWatchdog(): void {
  stopWatchdog();
  watchdog = setTimeout(() => {
    if (!loading.value) return;
    warn.value = '加载已超过 30 秒——多为网络/代理不通或站点人机验证，已自动停止本次加载，可点「刷新」重试，或用系统浏览器打开';
    pushDiag('看门狗：30s 未完成加载，已停止');
    // 关键修复：挂起的加载必须主动 stop()，否则会一直转圈卡住界面
    withWv((wv) => { try { wv.stop(); } catch { /* ignore */ } });
    loading.value = false;
  }, 30_000);
}
function stopWatchdog(): void {
  if (watchdog) { clearTimeout(watchdog); watchdog = null; }
}

/** 安排一次自动恢复（guest 无响应后宽限 4s 再 reload）。连续无响应超过 2 次则放弃，避免反复重载循环 */
function scheduleRecovery(): void {
  if (recoverTimer) return;
  recoverTimer = setTimeout(() => {
    recoverTimer = null;
    if (unresponsiveCount >= 2) {
      warn.value = '页面持续无响应，已停止自动恢复——可点「停止」后重试，或用系统浏览器打开';
      pushDiag('页面持续无响应，放弃自动恢复');
      return;
    }
    unresponsiveCount++;
    warn.value = '页面长时间无响应，正在尝试自动重载…';
    pushDiag(`页面无响应，自动重载（第 ${unresponsiveCount} 次）`);
    withWv((wv) => { try { wv.stop(); } catch { /* ignore */ } try { wv.reload(); } catch { /* ignore */ } });
  }, 4000);
}
function clearRecovery(): void {
  if (recoverTimer) { clearTimeout(recoverTimer); recoverTimer = null; }
  // 注意：这里只清定时器，不重置 unresponsiveCount —— 否则每次 reload 触发的
  // did-start-loading 会把计数清零，导致页面始终无响应时无限重载。
  // 计数只在页面真正 dom-ready（成功渲染）时才清零。
}

/**
 * 导航异常分流：
 * loadURL 返回的是 Promise —— 被 stop()（看门狗超时/用户点停止）或新导航顶替时，
 * 它会以 ERR_ABORTED(-3) reject。此前没人接这个 Promise，于是冒泡成
 * 「前端异常：Error invoking remote method 'GUEST_VIEW_MANAGER_CALL'」的 unhandledrejection。
 * 中断不是真的失败：只记诊断并把加载状态收掉，不弹错误层。
 */
function onNavError(e: any, tag: string): void {
  const msg = String(e?.message || e || '');
  pushDiag(`${tag}：${msg || '未知错误'}`);
  if (/ERR_ABORTED|\(-3\)/i.test(msg)) {
    if (loading.value) loading.value = false;
    return;
  }
  error.value = msg || '导航失败';
}

/**
 * webview 未 attach 完成前调用其方法会抛异常，统一包一层；
 * 同时接住返回 Promise 的方法（loadURL），避免未处理的 rejection 冒到全局。
 */
function withWv(fn: (wv: any) => unknown, tag = '操作'): void {
  const wv = wvRef.value;
  if (!wv) return;
  try {
    const r = fn(wv) as unknown;
    if (r && typeof (r as any).catch === 'function') {
      (r as Promise<unknown>).catch((e: any) => onNavError(e, tag));
    }
  } catch (e: any) {
    onNavError(e, tag);
  }
}

function act(a: 'back' | 'forward' | 'reload' | 'stop'): void {
  withWv((wv) => {
    if (a === 'back' && wv.canGoBack()) wv.goBack();
    else if (a === 'forward' && wv.canGoForward()) wv.goForward();
    else if (a === 'reload') wv.reload();
    else if (a === 'stop') wv.stop();
  }, `工具栏·${a}`);
}

function navigate(): void {
  let url = addr.value.trim();
  if (!url) return;
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
  error.value = '';
  warn.value = '';
  // 明确带上 tag：地址栏回车失败时诊断里能一眼看出是「导航」而非页面自身加载
  withWv((wv) => wv.loadURL(url), `地址栏导航 → ${url}`);
}

function goHome(): void {
  error.value = '';
  warn.value = '';
  const target = configUrl.value || addr.value.trim();
  if (!target) return;
  withWv((wv) => wv.loadURL(target), `回到首页 → ${target}`);
}

function openExternal(): void {
  const url = addr.value.trim() || configUrl.value;
  if (!url || !hasApi) return;
  void api.javdb.openExternal(url);
}

/** webview 事件统一挂到元素上（Vue 的事件绑定对 webview 不可靠，手动 addEventListener） */
function bindWebview(wv: any): void {
  const on = (ev: string, fn: (...args: any[]) => void): void => {
    wv.addEventListener(ev, fn);
    cleanups.push(() => wv.removeEventListener(ev, fn));
  };

  on('did-start-loading', () => {
    loading.value = true;
    error.value = '';
    warn.value = '';
    clearRecovery();
    startWatchdog();
    pushDiag('开始加载');
  });
  on('dom-ready', () => {
    // DOM 就绪即可交互。站点部分 CDN 子资源可能被墙 hang 住导致 did-stop-loading
    // 迟迟不来，不能等它 —— 否则就会"一直转圈"。
    stopWatchdog();
    clearRecovery();
    unresponsiveCount = 0; // 页面成功渲染 → 重置无响应计数，允许后续再次自动恢复
    loading.value = false;
    canGoBack.value = !!wv.canGoBack();
    canGoForward.value = !!wv.canGoForward();
    pushDiag('DOM 就绪');
  });
  on('did-stop-loading', () => {
    stopWatchdog();
    clearRecovery();
    loading.value = false;
    canGoBack.value = !!wv.canGoBack();
    canGoForward.value = !!wv.canGoForward();
    pushDiag('加载结束');
  });
  on('did-navigate', () => {
    const url = typeof wv.getURL === 'function' ? wv.getURL() : '';
    if (url) addr.value = url;
    canGoBack.value = !!wv.canGoBack();
    canGoForward.value = !!wv.canGoForward();
    pushDiag(`导航 → ${url}`);
  });
  on('did-navigate-in-page', () => {
    const url = typeof wv.getURL === 'function' ? wv.getURL() : '';
    if (url) addr.value = url;
  });
  on('page-title-updated', () => { /* 标题暂不展示，保留扩展位 */ });
  on('did-fail-load', (_e: any, errorCode: number, errorDescription: string) => {
    const code = Number(errorCode ?? 0);
    if (code === -3 || code === 0) { loading.value = false; return; } // 用户中断
    stopWatchdog();
    loading.value = false;
    error.value = `${friendlyNetError(code)}｜${errorDescription || ''} (code=${code})`;
    pushDiag(`加载失败：${error.value}`);
  });
  on('render-process-gone', () => {
    stopWatchdog();
    clearRecovery();
    loading.value = false;
    error.value = '页面渲染进程崩溃，请点「重试」重新加载';
    pushDiag('渲染进程崩溃');
  });
  on('unresponsive', () => {
    // 关键修复：guest 无响应不能只提示，要自动恢复，否则用户会被永久卡住
    warn.value = '页面长时间无响应，正在尝试自动恢复…';
    pushDiag('页面无响应');
    scheduleRecovery();
  });
}

const cleanups: (() => void)[] = [];

onMounted(async () => {
  if (!hasApi) return;
  try {
    const cfg: any = await api.javdb.config();
    configUrl.value = cfg?.data?.url || '';
    startUrl.value = configUrl.value || 'about:blank';
    addr.value = configUrl.value;
  } catch { /* ignore */ }

  // 会话准备（代理/UA/Cookie）在 webview 挂载前完成
  try { await api.javdb.ensureSession(); } catch { /* 失败不阻断，webview 仍会尝试加载 */ }

  pushDiag(`准备加载 ${configUrl.value || '(未配置域名)'}`);
  mountWebview.value = true;

  // webview 元素是运行时插入的，等 nextTick 后绑定事件
  await new Promise(r => setTimeout(r, 0));
  if (wvRef.value) bindWebview(wvRef.value);

  // 说明：不再用 ResizeObserver 读取 wv.offsetWidth 强制重排。
  // 该写法在 javdb.com 这类重型站点加载时，guest 频繁协商尺寸会触发持续同步重排，
  // 拖垮主渲染线程导致整个「发现」页卡死。webview 已改用绝对定位充满容器，无需此 hack。
});

onBeforeUnmount(() => {
  stopWatchdog();
  clearRecovery();
  for (const c of cleanups) { try { c(); } catch { /* ignore */ } }
  cleanups.length = 0;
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
  padding: var(--sp-2) var(--sp-3);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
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

/* webview 填满容器；占位/错误层用绝对定位盖在上面（仅在未就绪时显示） */
.view-host {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.wv {
  position: absolute;
  inset: 0;
  width: auto;
  height: auto;
  border: 0;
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
.ph .ph-warn {
  max-width: 70%;
  text-align: center;
  font-size: var(--fs-xs);
  color: var(--fg-warning);
}

.spin { animation: jdb-rot 1s linear infinite; }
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
