<!--
  自定义无边框窗口标题栏 TitleBar.vue
  功能：
    - 拖拽移动窗口（单击拖拽 + 双击最大化/还原）
    - 最小化 / 最大化切换 / 关闭 按钮（视觉对齐原版 SuperControls BaseWindow）
    - Windows 下避免与 titleBarOverlay 原生钮冲突：通过在 Windows 平台仅显示拖拽区而隐藏控制钮，
      或在非 Windows（Linux/Mac 无 titleBarOverlay）完整显示自绘控制钮。
    - 自动响应 window:stateChange 同步最大化状态
  用法：
    <TitleBar title="Jvedio" :extra="extraVNode" />
-->
<template>
  <div class="title-bar no-select" @dblclick="onDblClick" @mousedown="onMouseDown">
    <!-- 左侧拖拽区 + 标题 -->
    <div class="tb-drag">
      <!-- 小 Logo + 应用名（与原版 Window_Main 标题栏左对齐一致） -->
      <span class="tb-brand">
        <el-icon :size="14" color="var(--el-color-primary)"><VideoPlay /></el-icon>
        <span class="tb-title">{{ title }}</span>
      </span>

      <!-- 中间 extra 插槽：放数据库选择器/主题切换器等 -->
      <slot name="extra" />
      <span style="flex:1" />
    </div>

    <!--
      自绘窗口控制钮。Windows 默认走系统 titleBarOverlay 的原生钮（故隐藏自绘钮避免重复），
      但 mpv 播放器的控制层是 transparent 窗口——不支持 titleBarOverlay，
      必须由这里自绘，否则右上角三钮全空。
    -->
    <div class="tb-controls" v-if="!isWin || customControls">
      <button type="button" class="tb-btn" :aria-label="'最小化'" title="最小化" @click.stop="onMin">
        <svg viewBox="0 0 12 12"><rect x="2" y="5.5" width="8" height="1" rx=".5" fill="currentColor"/></svg>
      </button>
      <button type="button" class="tb-btn" :aria-label="isMax ? '还原' : '最大化'" :title="isMax ? '还原' : '最大化'" @click.stop="onMax">
        <svg v-if="!isMax" viewBox="0 0 12 12"><rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1"/></svg>
        <svg v-else viewBox="0 0 12 12">
          <rect x="3.5" y="4.5" width="6" height="6" fill="none" stroke="currentColor" stroke-width="1"/>
          <path d="M2.5,7.5 L2.5,2.5 L7.5,2.5" fill="none" stroke="currentColor" stroke-width="1"/>
        </svg>
      </button>
      <button type="button" class="tb-btn close" aria-label="关闭" title="关闭" @click.stop="onClose">
        <svg viewBox="0 0 12 12"><path d="M2,2 L10,10 M10,2 L2,10" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>
      </button>
    </div>
    <!-- Windows 下保留一个占位宽度，避免 extra 内容被原生控制钮覆盖 -->
    <div v-else class="tb-controls" style="width: var(--window-controls-width); background:transparent; pointer-events:none;">
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed } from 'vue';
import { VideoPlay } from '@element-plus/icons-vue';
import { useApi } from '../../composables/use-api';

const props = withDefaults(defineProps<{
  title?: string;
  /** 是否允许双击切换最大化（默认 true） */
  toggleMaxOnDblClick?: boolean;
  /**
   * 【问题 D 新增】是否阻止默认的关闭窗口（window:close）行为。
   * - true：点击 X 按钮只 emit('close-click')，由父组件决定下一步（比如 DetailsView 场景：router.back() 而不是关闭整个 Electron 窗口）
   * - false/省略：默认行为 = 关闭整个 Electron 窗口
   */
  preventClose?: boolean;
  /**
   * 强制自绘最小化/最大化/关闭钮。
   * Windows 默认隐藏自绘钮（由系统 titleBarOverlay 画原生钮），
   * 但透明窗口（如 mpv 播放器的控制层）不支持 titleBarOverlay，必须自绘。
   */
  customControls?: boolean;
  /**
   * 强制用 startDragging() 拖动窗口（而非 Windows 的 -webkit-app-region 原生区域拖拽）。
   * mpv 播放器的控制层是 movable:false 的透明子窗口，原生区域拖拽只会去拖它自己
   * （拖不动），必须显式调 startDrag，由主进程转发到播放器主窗口。
   */
  customDrag?: boolean;
}>(), {
  title: 'Jvedio',
  toggleMaxOnDblClick: true,
  preventClose: false,
  customControls: false,
  customDrag: false,
});

const emit = defineEmits<{
  /** 关闭按钮点击时触发（无论 preventClose 是否为 true），父组件可用来处理路由返回等自定义逻辑 */
  (e: 'close-click'): void;
}>();

const { api, hasApi } = useApi();
const isWin = computed(() => typeof navigator !== 'undefined' && /Win/.test(navigator.userAgent));

const isMax = ref(false);
let unsubState: (() => void) | null = null;
let lastDownAt = 0;

async function syncMax() {
  if (!hasApi) return;
  try { isMax.value = await api.window.isMaximized(); } catch {}
}

async function onMin() {
  if (!hasApi) return;
  try { await api.window.minimize(); } catch {}
}

async function onMax() {
  if (!hasApi) return;
  try {
    isMax.value = await api.window.toggleMaximize();
  } catch {}
}

async function onClose() {
  // 先通知父组件（无论是否 preventClose），让父组件有机会处理路由返回等
  try { emit('close-click'); } catch {}
  if (props.preventClose) {
    // 父组件自定义关闭 → 不调 window:close 关整个 Electron 窗口
    return;
  }
  if (!hasApi) return;
  try { await api.window.close(); } catch {}
}

async function onDblClick() {
  if (!props.toggleMaxOnDblClick) return;
  await onMax();
}

/**
 * 非 Windows 平台（无原生 titleBarOverlay 拖动能力）需要手动支持拖动。
 * 通过 window.startDrag() 调 BrowserWindow.startDragging()
 */
function onMouseDown(e: MouseEvent) {
  // 左键按下；Windows 默认靠 -webkit-app-region: drag 原生拖，
  // 但 customDrag 场景（播放器控制层子窗口 movable:false）必须走手动拖动：
  // 按屏幕坐标增量交给主进程 setPosition（startDragging 在透明子窗口上不可靠）。
  if (e.button !== 0) return;
  if (isWin.value && !props.customDrag) return;
  // 防误触：点击到按钮/输入框时不拖
  const target = e.target as HTMLElement;
  if (target.closest('button, input, select, textarea, a, [role="button"]')) return;

  lastDownAt = Date.now();
  if (props.customDrag) { beginManualDrag(e); return; }
  if (hasApi) {
    try { api.window.startDrag(); } catch {}
  }
}

/**
 * 手动拖动：用两次 mousemove 之间的**屏幕坐标差**驱动窗口移动。
 * 用 screenX/screenY 差值（而不是 movementX）可以避免浮点取整累积漂移。
 */
function beginManualDrag(e: MouseEvent): void {
  if (!hasApi) return;
  let lastX = e.screenX;
  let lastY = e.screenY;
  const onMove = (ev: MouseEvent): void => {
    const dx = ev.screenX - lastX;
    const dy = ev.screenY - lastY;
    if (!dx && !dy) return;
    lastX = ev.screenX;
    lastY = ev.screenY;
    try { void api.window.dragBy({ dx, dy }); } catch { /* ignore */ }
  };
  const onUp = (): void => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

onMounted(() => {
  syncMax();
  if (hasApi && api.window.onStateChange) {
    unsubState = api.window.onStateChange((state: { maximized?: boolean }) => {
      if (typeof state.maximized === 'boolean') isMax.value = state.maximized;
    });
  }
});

onBeforeUnmount(() => {
  if (unsubState) try { unsubState(); } catch {}
});
</script>

<style scoped>
/* 组件使用 main.css 中全局 .title-bar 样式，此处仅覆盖特殊性 */
</style>
