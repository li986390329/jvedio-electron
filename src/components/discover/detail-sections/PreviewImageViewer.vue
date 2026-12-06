<!--
  详情面板的大图查看器：基于成熟开源库 Viewer.js（MIT）。
  ----------------------------------------------------------------------------
  这里只做四件事：
    1. 把父组件给出的 [{thumb, full, label}] 渲染成隐藏的图片宿主；
    2. 把 Viewer.js 的缩放 / 拖拽 / 旋转 / 胶片条 / 全屏能力挂上；
    3. 图片加载失败时把地址抛回父组件走「重新下载」，不在查看器里写死业务逻辑；
    4. 在 Viewer.js 的容器里补一块「位置胶囊」（3 / 12 · 截图），替代它自带的 title。

  不用自研灯箱的原因：滚轮缩放、双击还原、触屏拖拽、旋转/翻转、缩略图导航
  都是 Viewer.js 已经打磨好的能力，自己写只会得到残缺的 +/- 两个按钮。
  Viewer.js 的容器挂在 body 下，层级必须盖住详情面板（z-index 2400）与标题栏（3000）。

  【视觉层 2026-12 重做，改这里前先看】
  上一版的毛病是「能看，但不好用」：Viewer.js 的 navigation（左右翻页按钮）默认关闭，
  于是翻页只能点底部那排 30×50 的小缩略图；title 又恒显示「预览图」三个字，零信息量。
  现在：
    - navigation 打开 → 左右各一个 46px 圆形按钮，垂直居中，键盘 ←/→ 同样可用；
    - 顶部三段式：左「3 / 12 · 截图」胶囊 / 中工具条 / 右关闭，底部只留胶片条；
    - 胶片条 116×66（原来 30×50 且被压到 0.5 透明度），当前张描边高亮 + 序号角标；
    - title 关掉，位置信息改由胶囊承担（Viewer.js 的 title 固定在底部，还会参与
      图片可视区的高度计算，挪到顶部会把大图压扁，所以不能用它做顶部标签）。
-->
<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Viewer from 'viewerjs';
import 'viewerjs/dist/viewer.css';

export interface PreviewViewerImage {
  thumb: string;
  full: string;
  label: string;
}

const props = defineProps<{ images: PreviewViewerImage[] }>();
const emit = defineEmits<{
  /** 大图加载失败 / 用户点工具栏「重新下载」：交给父组件落盘后回填本地地址 */
  retry: [url: string, index: number];
}>();

const hostRef = ref<HTMLDivElement | null>(null);
// Viewer.js 运行时暴露 index / isShown / 各控件节点，但发行版 d.ts 没声明，这里补一层本地类型
interface ViewerInstance extends Viewer {
  index: number;
  isShown: boolean;
  viewer: HTMLElement;
  navbar: HTMLElement;
  navigation: HTMLElement;
}
let viewer: ViewerInstance | null = null;
/** 当前正在看的地址：图片列表插入/移除时据此把视图定位回同一张 */
let currentFull = '';
/** 顶部「3 / 12 · 截图」胶囊：自己建节点塞进 Viewer 容器，位置与样式完全可控 */
let captionEl: HTMLElement | null = null;
/** 胶片条序号角标靠 data-no 渲染（CSS 的 counter 在 Viewer 只渲染窗口内若干项时会错位） */
let navObserver: MutationObserver | null = null;

/* ---------- 浮层挂载 ----------
   【必须懒挂载】Viewer.js 的 viewer / navbar / navigation 等节点是在第一次 show() 的
   init() 里才赋到实例上的：构造完立刻读 viewer.viewer 是 undefined，appendChild 会抛错，
   整个查看器就打不开了。所以统一在第一次 view 事件（此时 DOM 已建好）里补挂。 */
function ensureOverlay(): void {
  if (!viewer) return;
  if (!captionEl && viewer.viewer) {
    captionEl = document.createElement('div');
    captionEl.className = 'vd-caption';
    captionEl.setAttribute('aria-hidden', 'true');
    viewer.viewer.appendChild(captionEl);
  }
  if (!navObserver && viewer.navbar) {
    const list = viewer.navbar.querySelector('.viewer-list');
    if (list) {
      // 一次观察两件事：
      //   childList —— Viewer.js 每次 view/update 都重建 <li>，序号角标要跟着补；
      //   style     —— renderList 每次都会重写 transform（窗口 resize 也会触发 update），
      //                摆位要跟着重新夹一次，否则「居中于当前张」会把首尾顶出屏幕。
      navObserver = new MutationObserver(() => {
        syncNavBadges();
        positionNav();
      });
      navObserver.observe(list, { childList: true, attributes: true, attributeFilter: ['style'] });
    }
  }
}

/* ---------- 顶部位置胶囊 ---------- */
function updateCaption(): void {
  if (!captionEl || !viewer) return;
  const total = props.images.length;
  const i = Math.min(Math.max(0, viewer.index ?? 0), Math.max(0, total - 1));
  const raw = props.images[i]?.label || '';
  // 「截图 3」的序号已经由 3 / 12 表达，标签里只保留类型，避免「截图 3 · 3 / 12」
  const label = raw.replace(/\s*\d+\s*$/, '').trim();
  const cur = document.createElement('b');
  cur.textContent = String(i + 1);
  const sep = document.createElement('i');
  sep.textContent = '/';
  const all = document.createElement('span');
  all.textContent = String(total);
  const nodes: HTMLElement[] = [cur, sep, all];
  if (label && label !== '预览图') {
    const tag = document.createElement('em');
    tag.textContent = label;
    nodes.push(tag);
  }
  captionEl.replaceChildren(...nodes);
  captionEl.title = raw;
}

/* ---------- 胶片条序号 ---------- */
function syncNavBadges(): void {
  const list = viewer?.navbar?.querySelector('.viewer-list');
  if (!list) return;
  Array.from(list.children).forEach(node => {
    const li = node as HTMLElement;
    const idx = Number(li.getAttribute('data-index'));
    if (!Number.isNaN(idx)) li.setAttribute('data-no', String(idx + 1));
  });
}

/* ---------- 胶片条摆位 ----------
   Viewer.js 的 renderList 只保证「当前张居中」：列表比容器宽时左右两端一起越界，
   比容器窄时又在左侧留一大块空白；而且它在图片没量好尺寸时会算出 0 位移，
   表现为「当前张跑到屏幕外」。这里不读它算出来的 translateX，直接按
   「当前张在列表里的第几格」自己算一次：
     装得下 → 整体居中；装不下 → 夹在 [容器宽-列表宽, 0]，当前张始终可见。 */
function positionNav(): void {
  if (!viewer) return;
  const list = viewer.navbar?.querySelector<HTMLElement>('.viewer-list');
  const box = viewer.viewer;
  if (!list || !box) return;
  const items = Array.from(list.children) as HTMLElement[];
  const boxWidth = box.clientWidth;
  if (!items.length || boxWidth <= 0) return;

  const active = items.find(el => el.classList.contains('viewer-active')) || items[0];
  const step = items.length > 1
    ? items[1].offsetLeft - items[0].offsetLeft
    : items[0].offsetWidth;
  if (!step) return;
  const itemWidth = active.offsetWidth || step;
  const listWidth = Number.parseFloat(list.style.width) || items.length * step;
  const slot = Math.max(0, items.indexOf(active));

  let x: number;
  if (listWidth <= boxWidth) {
    x = (boxWidth - listWidth) / 2;
  } else {
    x = boxWidth / 2 - (slot * step + itemWidth / 2);
    x = Math.min(Math.max(x, boxWidth - listWidth), 0);
  }
  const next = `translateX(${Math.round(x)}px)`;
  // 值没变就不写：这个函数挂在 style 的 MutationObserver 上，无条件写会自激
  if (list.style.transform !== next) list.style.transform = next;
}

function retryCurrent(): void {
  if (!viewer) return;
  const item = props.images[viewer.index];
  if (item?.full) emit('retry', item.full, viewer.index);
}

onMounted(() => {
  if (!hostRef.value) return;
  viewer = new Viewer(hostRef.value, {
    url: 'data-full',
    inline: false,
    zIndex: 3400,
    // 所有样式覆盖都挂在 .vd-viewer 下，避免影响别处可能存在的 Viewer 实例
    className: 'vd-viewer',
    keyboard: true,
    loop: true,
    // 左右翻页按钮：Viewer.js 默认是 false，这正是「大图两侧没有翻页」的原因
    navigation: { prev: { show: 1, size: 'large' }, next: { show: 1, size: 'large' } },
    // 只给位置：size 交给下面的自定义尺寸（Viewer.js 的 viewer-large 会锁死 36×60，
    // 选择器权重比自定义样式高，一开就把胶片条压回「看不清」的小方块）
    navbar: { position: 'bottom' },
    // 自带 title 恒显示「预览图」，零信息量；位置信息交给下面的胶囊
    title: false,
    tooltip: false,
    toolbar: {
      position: 'top',
      zoomIn: 1,
      zoomOut: 1,
      oneToOne: 1,
      reset: 1,
      rotateLeft: 1,
      rotateRight: 1,
      flipHorizontal: 1,
      flipVertical: 1,
      // 自定义按钮：Viewer.js 只会加 .viewer-retry 类，图标在下方全局样式里给
      retry: { show: 1, size: 'medium', click: retryCurrent },
    },
    view(event) {
      // Viewer.js 会在原图失败时静默回退到 <img src>（缩略图），这里抓住第一次失败
      // 并抛给父组件重下；父组件回填 file:// 后会调用 refresh() 重新打开当前张。
      const detail = (event as Viewer.ViewEvent).detail;
      const failedUrl = detail.image.src;
      currentFull = failedUrl;
      if (failedUrl) {
        detail.image.addEventListener('error', () => emit('retry', failedUrl, detail.index), { once: true });
      }
      ensureOverlay();
      updateCaption();
      syncNavBadges();
      // renderList 在 view 事件之后才跑，等这一帧画完再改平移量
      requestAnimationFrame(positionNav);
    },
    // 图真正画完后再校一次：此时 li 的 offsetLeft 才是最终值
    viewed() {
      syncNavBadges();
      positionNav();
    },
  }) as ViewerInstance;
});

// 图片列表变化（在线预览异步到达 / 换片 / 重下成功）后必须 update，否则 Viewer.js
// 仍拿旧 DOM 节点，点开是上一部的图或旧地址。
watch(() => props.images, async () => {
  await nextTick();
  if (!viewer) return;
  viewer.update();
  // 在线预览是异步到达的：它可能插到封面与截图之间，原来的数字下标会整体后移。
  // 已经打开着的大图按地址找回自己，避免用户正看着的图突然变成另一张。
  if (viewer.isShown && currentFull) {
    const idx = props.images.findIndex(g => g.full === currentFull);
    if (idx >= 0 && idx !== viewer.index) viewer.view(idx);
  }
  ensureOverlay();
  updateCaption();
  syncNavBadges();
  positionNav();
}, { deep: true });

onBeforeUnmount(() => {
  navObserver?.disconnect();
  navObserver = null;
  captionEl?.remove();
  captionEl = null;
  viewer?.destroy();
  viewer = null;
});

function open(index: number): void { viewer?.view(index); }
function close(): void { viewer?.hide(); }
function prev(): void { viewer?.prev(); }
function next(): void { viewer?.next(); }
function isOpen(): boolean { return !!viewer?.isShown; }
function refresh(): void { viewer?.update(); }

defineExpose({ open, close, prev, next, isOpen, refresh });
</script>

<template>
  <div ref="hostRef" class="viewer-host" aria-hidden="true">
    <img
      v-for="(g, i) in images"
      :key="`${g.full}-${i}`"
      :src="g.thumb || g.full"
      :data-full="g.full"
      :alt="g.label" />
  </div>
</template>

<style scoped>
/* Viewer.js 从 DOM 里收集 <img>，不能 display:none（会被判定为无尺寸），
   用 1px 透明宿主承载即可；节点始终存在，列表更新走 viewer.update()。 */
.viewer-host {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
}
</style>

<style>
/* ============================================================================
   查看器挂在 body 下，scoped 选择器够不到，这一段必须是全局样式。
   全部挂在 .vd-viewer（className 选项）下，不与其它 Viewer 实例互相污染。
   布局：顶部 [位置胶囊] [工具条] [关闭] / 两侧翻页 / 底部胶片条
   ============================================================================ */

/* ---------- 容器：必须让开 30px 的自定义标题栏 ----------
   Viewer.js 的容器默认 inset:0，会把整个标题栏盖住，于是：
     · Windows 用 titleBarOverlay 把「最小化/最大化/关闭」画在网页**之上**，
       查看器右上角的关闭钮正好被原生钮压住 → 只露出半截（右侧关闭没显示全）；
     · 标题栏的 -webkit-app-region: drag 由系统做命中测试，盖在它上面的浮层
       依然算拖拽区 → 双击查看器顶部会把窗口最大化。
   从标题栏下方开始，两个问题一起消失（取法与详情面板 .vd-root 一致）。 */
.vd-viewer.viewer-container {
  top: var(--titlebar-height, 30px);
  /* 双保险：万一日后浮层再盖到拖拽区，也别把点击变成拖窗口 */
  -webkit-app-region: no-drag;
}

/* ---------- 底色 ---------- */
.vd-viewer.viewer-backdrop {
  background-color: rgba(9, 11, 15, .93);
  backdrop-filter: blur(10px) saturate(120%);
}
.vd-viewer .viewer-canvas > img {
  border-radius: 4px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, .6);
}

/* ---------- 顶部位置胶囊（自建节点） ---------- */
.vd-viewer .vd-caption {
  position: absolute;
  top: 14px;
  left: 16px;
  z-index: 3;
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  padding: 7px 12px;
  border: 1px solid rgba(255, 255, 255, .12);
  border-radius: var(--r-full, 999px);
  background: rgba(18, 20, 26, .66);
  backdrop-filter: blur(10px);
  color: rgba(255, 255, 255, .5);
  font-size: var(--fs-xs, 11px);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  letter-spacing: .02em;
  pointer-events: none;
  user-select: none;
}
.vd-viewer .vd-caption b {
  color: #fff;
  font-size: 14px;
  font-weight: 600;
}
.vd-viewer .vd-caption i {
  font-style: normal;
  opacity: .4;
}
.vd-viewer .vd-caption em {
  margin-left: 3px;
  padding-left: 9px;
  border-left: 1px solid rgba(255, 255, 255, .16);
  color: rgba(255, 255, 255, .62);
  font-style: normal;
}

/* ---------- 工具条：顶部居中的一枚胶囊 ---------- */
.vd-viewer .viewer-toolbar {
  top: 12px;
  bottom: auto;
}
.vd-viewer .viewer-toolbar > ul {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin: 0;
  padding: 5px;
  border: 1px solid rgba(255, 255, 255, .14);
  border-radius: var(--r-full, 999px);
  background: rgba(18, 20, 26, .66);
  backdrop-filter: blur(10px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, .42);
  overflow: visible;
}
.vd-viewer .viewer-toolbar > ul > li {
  display: flex;
  align-items: center;
  justify-content: center;
  float: none;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: transparent;
  transition: background var(--dur-fast, .15s) var(--ease-standard, ease);
}
.vd-viewer .viewer-toolbar > ul > li + li { margin-left: 0; }
.vd-viewer .viewer-toolbar > ul > li:hover { background: rgba(255, 255, 255, .16); }
.vd-viewer .viewer-toolbar > ul > li::before { margin: 0; }

/* ---------- 关闭：右上角实心圆，hover 转红 ---------- */
.vd-viewer .viewer-button {
  top: 13px;
  right: 13px;
  width: 40px;
  height: 40px;
  border: 1px solid rgba(255, 255, 255, .22);
  background: rgba(255, 255, 255, .13);
  backdrop-filter: blur(10px);
  transition: background var(--dur-fast, .15s) var(--ease-standard, ease);
}
.vd-viewer .viewer-button::before {
  top: 10px;
  left: 10px;
  bottom: auto;
}
.vd-viewer .viewer-button:hover { background: var(--el-color-danger); }

/* ---------- 左右翻页：52px 圆形，垂直居中于图片区 ---------- */
.vd-viewer .viewer-navigation { top: calc(50% + 8px); }
.vd-viewer .viewer-navigation > .viewer-prev,
.vd-viewer .viewer-navigation > .viewer-next {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  margin-top: -26px;
  border: 1px solid rgba(255, 255, 255, .22);
  background: rgba(255, 255, 255, .13);
  backdrop-filter: blur(10px);
  box-shadow: 0 10px 28px rgba(0, 0, 0, .5);
  transition: background var(--dur-fast, .15s) var(--ease-standard, ease),
              transform var(--dur-fast, .15s) var(--ease-standard, ease),
              border-color var(--dur-fast, .15s) var(--ease-standard, ease);
}
.vd-viewer .viewer-navigation > .viewer-prev { left: 20px; }
.vd-viewer .viewer-navigation > .viewer-next { right: 20px; }
.vd-viewer .viewer-navigation > .viewer-prev:hover,
.vd-viewer .viewer-navigation > .viewer-next:hover {
  border-color: transparent;
  background: var(--el-color-primary);
  transform: scale(1.08);
}
.vd-viewer .viewer-navigation > .viewer-prev::before,
.vd-viewer .viewer-navigation > .viewer-next::before {
  margin: 0;
  transform: scale(1.25);
}

/* ---------- 底部胶片条：116×66，当前张描边 + 序号角标 ---------- */
.vd-viewer .viewer-navbar {
  padding: 8px 0 12px;
  background: linear-gradient(180deg, rgba(9, 11, 15, 0) 0%, rgba(9, 11, 15, .82) 45%);
  /* 图多到装不下时两端渐隐，避免半张缩略图被硬切 */
  -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 18px, #000 calc(100% - 18px), transparent 100%);
  mask-image: linear-gradient(90deg, transparent 0, #000 18px, #000 calc(100% - 18px), transparent 100%);
}
.vd-viewer .viewer-list {
  height: 66px;
  padding: 0;
}
.vd-viewer .viewer-list > li {
  position: relative;
  float: left;
  width: 116px;
  height: 66px;
  border-radius: 8px;
  overflow: hidden;
  background: rgba(255, 255, 255, .06);
  opacity: .42;
  transition: opacity var(--dur-fast, .15s) var(--ease-standard, ease),
              transform var(--dur-fast, .15s) var(--ease-standard, ease);
}
/* 【必须只给「非首项」加间距】Viewer.js 用 li 宽度 + marginLeft 反推列表总宽
   （outerSize * len - gutter，默认首项没有 margin）。给首项也加 margin-left 会让
   实际内容比 ul 宽 8px，第 11 项直接被挤到第二行 —— 表现就是「最后一张缩略图消失」。 */
.vd-viewer .viewer-list > li + li { margin-left: 8px; }
.vd-viewer .viewer-list > li:hover { opacity: .82; }
.vd-viewer .viewer-list > li.viewer-active {
  opacity: 1;
  transform: scale(1.03);
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
}
.vd-viewer .viewer-list > li > img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.vd-viewer .viewer-list > li::before {
  content: attr(data-no);
  position: absolute;
  left: 5px;
  bottom: 5px;
  z-index: 1;
  min-width: 14px;
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(0, 0, 0, .62);
  color: rgba(255, 255, 255, .92);
  font-size: 10px;
  line-height: 12px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.vd-viewer .viewer-list > li.viewer-active::before { background: var(--el-color-primary); }

/* 工具栏自定义「重新下载」按钮的图标（Viewer.js 只加类名，图标由这里给）
   注意必须显式给颜色：容器是 font-size:0 + 图标全用雪碧图，文本字形默认是黑色，
   暗底上等于看不见。 */
.viewer-retry::before {
  content: '↻';
  color: rgba(255, 255, 255, .92);
  font-size: 17px;
  line-height: 1;
  font-weight: 400;
}

/* ---------- 窄窗口：工具条与胶片条一起收一档，别把大图挤没 ---------- */
@media (max-width: 900px) {
  .vd-viewer .viewer-toolbar > ul > li { width: 26px; height: 26px; }
  .vd-viewer .viewer-list > li { width: 92px; height: 52px; }
  .vd-viewer .viewer-list { height: 52px; }
  .vd-viewer .viewer-navigation > .viewer-prev,
  .vd-viewer .viewer-navigation > .viewer-next { width: 38px; height: 38px; margin-top: -19px; }
}
</style>
