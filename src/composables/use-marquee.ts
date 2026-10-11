/* ============================================================
   useMarquee - 拖拽框选（橡皮筋选择）
   ------------------------------------------------------------
   为什么单独抽成 composable：
    演员页与主界面网格都要「按住拖一片就能选中」，两处如果各写一份，
    边界处理（拖完误触发 click、拖到容器外、拖到边缘要自动滚动、
    Ctrl/Alt 的加/减语义）必然会长成两套不一样的行为。

   设计要点：
    1) 坐标一律换算到**滚动内容坐标系**（client - 容器左上 + scrollLeft/Top）。
       矩形框作为容器的 absolute 子元素会随内容一起滚动，命中判定也用同一套
       坐标，所以拖动中途滚动、或者内容本身已经滚到一半，都不会错位。
    2) 阈值 4px：小于它按「点击」处理，不产生框选、不吞掉 click。
       否则用户想点一下勾一张卡，手抖半像素就变成一次空框选，把选中集清空了。
    3) 拖完必须吞掉紧随其后的那一次 click —— mousedown 在 A 上、mouseup 在 B 上，
       浏览器仍会派发 click 到共同祖先，于是「框选完又被当成点了一下卡片」，
       表现为选中集被覆盖 / 详情面板被换掉。
    4) 实时预览：拖动过程中就把命中集算出来并回传，用户能看着勾选框一个个亮起，
       而不是松手才知道选到了什么。以 rAF 节流，避免每帧上百次 getBoundingClientRect。
    5) 修饰键：Ctrl/Cmd = 追加，Alt = 排除，不按 = 重新选择（与资源管理器一致）。
   ============================================================ */
import { onBeforeUnmount, ref, type Ref } from 'vue'

export interface MarqueeOptions {
  /** 滚动容器：矩形框挂在其上，命中判定也基于它的可视区域 */
  containerRef: Ref<HTMLElement | null>
  /** 参与框选的元素选择器（如 '.a-card' / '.video-card'） */
  itemSelector: string
  /** 是否启用。通常 = 处于批量选择模式 */
  enabled: () => boolean
  /** 从 DOM 元素取出条目 id（取不到则跳过该元素） */
  getKey: (el: HTMLElement) => string | number | null
  /** 命中结果（全量覆盖语义）：调用方直接拿它替换当前选中集 */
  onSelect: (ids: (string | number)[]) => void
  /**
   * 拖拽开始瞬间的当前选中集。Ctrl / Alt 的「追加 / 排除」要以它为基准 ——
   * 若拖拽过程中直接读实时选中集，会与本次的命中结果自我叠加，越拖越乱。
   */
  snapshot?: () => (string | number)[]
  /** 拖动阈值（px），默认 4 */
  threshold?: number
}

/** 矩形框的类名（样式由各使用方在自己的 scoped 样式里 :deep() 定义，或直接吃这里的行内样式） */
const BOX_CLASS = 'marquee-box'

export function useMarquee(opts: MarqueeOptions): { dragging: Ref<boolean> } {
  const dragging = ref(false)

  /** 起始点（内容坐标系） */
  let startX = 0
  let startY = 0
  /** 指针当前位置（视口坐标系，用于自动滚动时重算） */
  let lastClientX = 0
  let lastClientY = 0
  /** 拖拽开始时的选中集：追加/排除都基于它，避免拖动过程中自我叠加 */
  let baseIds: (string | number)[] = []
  let mode: 'replace' | 'add' | 'subtract' = 'replace'
  /** 是否已经越过阈值（真正开始框选） */
  let armed = false
  let box: HTMLElement | null = null
  let rafId = 0
  let suppressClick = false
  /** 自动滚动的方向与速度 */
  let autoScrollDy = 0

  const threshold = opts.threshold ?? 4

  function isInteractive(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    if (!el || !el.closest) return false
    // 勾选框 / 按钮 / 链接上的按下不启动框选：那是有明确语义的控件
    return !!el.closest('button, a, input, textarea, select, label, .el-checkbox, .el-radio')
  }

  /** 把视口坐标换算成容器内容坐标 */
  function toContentX(container: HTMLElement, clientX: number): number {
    return clientX - container.getBoundingClientRect().left + container.scrollLeft
  }
  function toContentY(container: HTMLElement, clientY: number): number {
    return clientY - container.getBoundingClientRect().top + container.scrollTop
  }

  function ensureBox(container: HTMLElement): HTMLElement {
    if (box && box.parentElement === container) return box
    if (box && box.parentElement) box.remove()
    box = document.createElement('div')
    box.className = BOX_CLASS
    // 行内样式兜底：使用方不必为了框选额外写一套 CSS
    box.style.cssText =
      'position:absolute;z-index:5;pointer-events:none;box-sizing:border-box;' +
      'border:1px solid var(--el-color-primary);' +
      'background:var(--el-color-primary-light-8,rgba(64,158,255,.16));' +
      'border-radius:2px;opacity:.9;'
    container.appendChild(box)
    return box
  }

  function removeBox(): void {
    if (box && box.parentElement) box.remove()
    box = null
  }

  /** 计算与当前矩形相交的条目 id */
  function hitsIn(container: HTMLElement, x1: number, y1: number, x2: number, y2: number): (string | number)[] {
    const left = Math.min(x1, x2)
    const top = Math.min(y1, y2)
    const right = Math.max(x1, x2)
    const bottom = Math.max(y1, y2)
    // 零面积（只有起点）视为未选中任何东西
    if (right - left < 2 && bottom - top < 2) return []

    const cr = container.getBoundingClientRect()
    const sl = container.scrollLeft
    const st = container.scrollTop
    const out: (string | number)[] = []
    const els = container.querySelectorAll<HTMLElement>(opts.itemSelector)
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      // 隐藏元素（display:none / 未挂载完）不参与
      if (!el.offsetParent && el.offsetWidth === 0) continue
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height) continue
      const ex1 = r.left - cr.left + sl
      const ey1 = r.top - cr.top + st
      const ex2 = ex1 + r.width
      const ey2 = ey1 + r.height
      // 矩形相交：只要有一角落在框内就算命中（与资源管理器一致，比"完全包含"更好用）
      const hit = !(ex2 < left || ex1 > right || ey2 < top || ey1 > bottom)
      if (!hit) continue
      const key = opts.getKey(el)
      if (key !== null && key !== undefined) out.push(key)
    }
    return out
  }

  function applyHits(container: HTMLElement): void {
    const x2 = toContentX(container, lastClientX)
    const y2 = toContentY(container, lastClientY)
    const hits = hitsIn(container, startX, startY, x2, y2)

    let next: (string | number)[]
    if (mode === 'replace') {
      next = hits
    } else {
      const base = new Set(baseIds)
      if (mode === 'add') for (const h of hits) base.add(h)
      else for (const h of hits) base.delete(h)
      next = Array.from(base)
    }
    opts.onSelect(next)
  }

  /** 每帧：更新矩形框 + 自动滚动 + 重算命中 */
  function tick(): void {
    rafId = 0
    const container = opts.containerRef.value
    if (!container || !armed) return

    if (autoScrollDy !== 0) {
      const before = container.scrollTop
      container.scrollTop = before + autoScrollDy
      // 已滚到尽头就停下，避免空转
      if (container.scrollTop === before) autoScrollDy = 0
    }

    const x2 = toContentX(container, lastClientX)
    const y2 = toContentY(container, lastClientY)
    const b = ensureBox(container)
    b.style.left = Math.min(startX, x2) + 'px'
    b.style.top = Math.min(startY, y2) + 'px'
    b.style.width = Math.abs(x2 - startX) + 'px'
    b.style.height = Math.abs(y2 - startY) + 'px'

    applyHits(container)
    rafId = requestAnimationFrame(tick)
  }

  function schedule(): void {
    if (!rafId) rafId = requestAnimationFrame(tick)
  }

  /** 拖到容器上下边缘时自动滚动，否则只能靠滚轮，长列表根本框不完 */
  function updateAutoScroll(container: HTMLElement): void {
    const cr = container.getBoundingClientRect()
    const EDGE = 44
    const MAX = 18
    if (lastClientY < cr.top + EDGE) {
      autoScrollDy = -Math.round(MAX * Math.min(1, (cr.top + EDGE - lastClientY) / EDGE))
    } else if (lastClientY > cr.bottom - EDGE) {
      autoScrollDy = Math.round(MAX * Math.min(1, (lastClientY - (cr.bottom - EDGE)) / EDGE))
    } else {
      autoScrollDy = 0
    }
  }

  /**
   * 监听挂在 document 上而不是容器上。
   * 容器节点是被 v-if 控制的（骨架 / 空态 / 网格↔列表切换都会换掉它），
   * 挂容器上就得靠 MutationObserver 反复摘挂，容易漏摘造成监听泄漏；
   * 挂在 document 上再用 contains 判定归属，节点怎么换都不会错。
   */
  function onMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return
    const container = opts.containerRef.value
    if (!container) return
    if (!container.contains(e.target as Node)) return
    if (!opts.enabled()) return
    if (isInteractive(e.target)) return
    // 落在滚动条上的按下不能算框选（原生滚动条在容器边缘）
    const cr = container.getBoundingClientRect()
    if (e.clientX > cr.right - 12 || e.clientY > cr.bottom - 12) return

    startX = toContentX(container, e.clientX)
    startY = toContentY(container, e.clientY)
    lastClientX = e.clientX
    lastClientY = e.clientY
    mode = e.ctrlKey || e.metaKey ? 'add' : e.altKey ? 'subtract' : 'replace'
    baseIds = []
    armed = false

    // 容器必须是定位上下文，否则矩形框会飘到页面上
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative'

    // 起始选中集：追加 / 排除模式的基准
    if (typeof opts.snapshot === 'function') {
      try { baseIds = opts.snapshot() || [] } catch { baseIds = [] }
    }

    document.addEventListener('mousemove', onMouseMove, true)
    document.addEventListener('mouseup', onMouseUp, true)
    window.addEventListener('keydown', onKeyDown, true)
  }

  function onMouseMove(e: MouseEvent): void {
    lastClientX = e.clientX
    lastClientY = e.clientY
    const container = opts.containerRef.value
    if (!container) return

    if (!armed) {
      const dx = Math.abs(toContentX(container, e.clientX) - startX)
      const dy = Math.abs(toContentY(container, e.clientY) - startY)
      if (dx < threshold && dy < threshold) return
      armed = true
      dragging.value = true
      suppressClick = true
      // 拖动期间禁止原生文本选中：否则整片文字跟着被刷蓝
      document.body.style.userSelect = 'none'
      document.body.style.webkitUserSelect = 'none'
      document.body.classList.add('is-marquee')
    }
    e.preventDefault()
    updateAutoScroll(container)
    schedule()
  }

  function finish(): void {
    document.removeEventListener('mousemove', onMouseMove, true)
    document.removeEventListener('mouseup', onMouseUp, true)
    window.removeEventListener('keydown', onKeyDown, true)
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0 }

    /**
     * 【必须】松手前同步结算一次最终矩形。
     * 命中结算跑在 rAF 里，而最后一次 mousemove 与 mouseup 完全可能落在同一帧
     * （快速一甩 / 触摸板惯性）：此时 rAF 还没执行就被上面 cancel 掉了，
     * 结果就是"明明框到了、松手却回到上一帧的选中集"—— 极端情况下（整段拖拽
     * 都在一帧内完成）甚至一个都选不中。
     */
    if (armed) {
      const container = opts.containerRef.value
      if (container) applyHits(container)
    }

    autoScrollDy = 0
    removeBox()
    document.body.style.userSelect = ''
    document.body.style.webkitUserSelect = ''
    document.body.classList.remove('is-marquee')
    if (armed) {
      // 松手后的 click 仍会派发到共同祖先 → 吞掉它。
      // 用捕获阶段的 document 监听，保证先于组件内部的 click 处理器执行。
      if (suppressClick) {
        const swallow = (ev: MouseEvent): void => {
          ev.stopPropagation()
          ev.preventDefault()
        }
        document.addEventListener('click', swallow, true)
        // click 在 mouseup 之后同轮派发，下一帧即可摘掉
        setTimeout(() => document.removeEventListener('click', swallow, true), 0)
      }
    }
    armed = false
    suppressClick = false
    dragging.value = false
  }

  function onMouseUp(_e: MouseEvent): void {
    finish()
  }

  /** Esc 取消本次框选：拖到一半发现选错了，不用先松手再手动清空 */
  function onKeyDown(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !armed) return
    e.preventDefault()
    e.stopPropagation()
    opts.onSelect(baseIds)
    armed = false
    finish()
  }

  document.addEventListener('mousedown', onMouseDown)

  onBeforeUnmount(() => {
    document.removeEventListener('mousedown', onMouseDown)
    finish()
  })

  return { dragging }
}
