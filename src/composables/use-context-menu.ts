/* ============================================================
   use-context-menu —— 右键菜单的「开 / 关 / 靠边翻转」公共件
   ------------------------------------------------------------
   之前这套逻辑写了两遍，且**质量不一样**：

   | | ActorView.vue | PlayerView.vue |
   |---|---|---|
   | 定位 | `clamp()` 用**硬编码**的 176×190 估算菜单尺寸 | `nextTick` 后量**真实** `offsetWidth/offsetHeight` |
   | 后果 | 菜单一旦比估算值高（多一项 / 换行 / 大字号），靠下右键会被窗口截断，且看不出来 | 靠右/靠下自动向左/向上翻转 |

   所以这次不只是去重：把 PlayerView 那个正确做法提出来，ActorView 顺带修掉截断。
   （`VideoContextMenu.vue` 是带子菜单的独立组件，粒度不同，不在本件范围内 ——
     它只复用本件的定位，菜单本体仍自己实现。）

   用法：
   ```ts
   const ctx = useContextMenu<ActorRow>({ ignore: ['.el-dialog', '.el-overlay'] })
   // 模板： <div v-if="ctx.state.value" class="ctx-overlay" @click="ctx.close()" @contextmenu.prevent="ctx.close()" />
   //       <div ref="ctx.menuRef" class="ctx-menu" :style="ctx.style.value">
   // 事件： @contextmenu="(e) => ctx.open(e, row)"
   // 菜单项： const row = ctx.take(); if (!row) return; ...
   ```
   ============================================================ */
import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue';

export interface ContextMenuState<T> {
  x: number;
  y: number;
  /** 打开菜单时带上的业务对象（哪一行/哪张卡被右键了） */
  data: T;
}

export interface ContextMenuOptions {
  /**
   * 右键落在这些选择器内时不接管，保留系统菜单。
   * 典型场景：弹层里右键应该能「复制/粘贴」，不该被应用的菜单拦掉。
   */
  ignore?: string[];
  /** 与窗口边缘的最小间距，默认 6 */
  margin?: number;
}

export interface ContextMenuHandle<T = unknown> {
  /** 当前菜单状态；null = 关闭。模板用 `v-if="ctx.state"` */
  state: Ref<ContextMenuState<T> | null>;
  /** 绑到菜单根元素（`:ref` 或 `ref="..."`），定位要靠它量真实尺寸 */
  menuRef: Ref<HTMLElement | null>;
  /** 可直接绑到 :style 的定位样式 */
  style: ComputedRef<{ left: string; top: string }>;
  /** 挂在 @contextmenu 上。返回 false 表示未接管（落在 ignore 里） */
  open: (e: MouseEvent, data?: T) => boolean;
  close: () => void;
  /** 取数据并立即关闭 —— 菜单项 handler 的常规写法，省掉每个 handler 里的判空 */
  take: () => T | null;
  /** 菜单是否打开 */
  visible: ComputedRef<boolean>;
}

/** 兜底尺寸：菜单还没渲染出来（首帧）时用，避免算出 0 导致贴边 */
const FALLBACK_W = 180;
const FALLBACK_H = 200;

export function useContextMenu<T = unknown>(options: ContextMenuOptions = {}): ContextMenuHandle<T> {
  const state = ref<ContextMenuState<T> | null>(null) as Ref<ContextMenuState<T> | null>;
  const menuRef = ref<HTMLElement | null>(null) as Ref<HTMLElement | null>;
  const margin = options.margin ?? 6;

  const visible = computed(() => state.value !== null);
  const style = computed(() => ({
    left: `${state.value?.x ?? 0}px`,
    top: `${state.value?.y ?? 0}px`,
  }));

  /**
   * 按菜单**真实**尺寸纠偏：右侧不够就往左翻，下方不够就往上翻。
   * 必须先等一帧（nextTick）—— 菜单刚挂载时 offsetWidth/Height 还是 0，
   * 立刻量会得到 0，钳制等于没做。
   */
  function clampToViewport(): void {
    const el = menuRef.value;
    const pos = state.value;
    if (!el || !pos) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
    const mw = el.offsetWidth || FALLBACK_W;
    const mh = el.offsetHeight || FALLBACK_H;
    let x = pos.x;
    let y = pos.y;
    if (x + mw > vw - margin) x = Math.max(margin, x - mw);
    if (y + mh > vh - margin) y = Math.max(margin, y - mh);
    // 翻转后仍要保证左上不越界
    x = Math.max(margin, Math.min(x, Math.max(margin, vw - mw - margin)));
    y = Math.max(margin, Math.min(y, Math.max(margin, vh - mh - margin)));
    if (x !== pos.x || y !== pos.y) state.value = { ...pos, x, y };
  }

  function open(e: MouseEvent, data?: T): boolean {
    e.preventDefault();
    const target = e.target as HTMLElement | null;
    if (options.ignore?.length && target?.closest) {
      for (const sel of options.ignore) {
        if (target.closest(sel)) return false;
      }
    }
    state.value = { x: e.clientX, y: e.clientY, data: data as T };
    void nextTick(clampToViewport);
    return true;
  }

  function close(): void {
    state.value = null;
  }

  function take(): T | null {
    const s = state.value;
    state.value = null;
    return s ? s.data : null;
  }

  return { state, menuRef, style, open, close, take, visible };
}
