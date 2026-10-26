/* ============================================================
   use-image-fallback —— 图片「候选链」降级
   ------------------------------------------------------------
   应用内几乎每张图都是「本地已入库大图 → 远程主图 → onerror 镜像 → 占位块」
   这么一条链，而这条链以前被各组件各写了一遍（9 处），写法五花八门：
     - `broken[key]: number` 计数，模板里 `cur < 2` 判断
     - `broken[key]: 'local' | 'remote'` 字符串态
     - `coverLevel: 0..2` 单一计数器
     - `brokenSet: Set` 布尔
   四种写法表达的是同一件事，但**边界各不相同**：有的在最后一级仍会
   无限触发 error（每次都 +1），有的少一级就放弃。

   这里收成一个：**候选数组 + 失败下标**。
   调用方只负责「按顺序给我候选地址」，降级、到底、重置都由 hook 管。
   ============================================================ */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'

/** 一个候选地址；null/'' 表示这一级没有图（自动跳过） */
export type ImgCandidate = string | null | undefined

/** 取第一个非空候选；越界返回 '' */
function pickAt(list: ImgCandidate[], from: number): string {
  for (let i = Math.max(0, from); i < list.length; i++) {
    const v = list[i]
    if (v) return v
  }
  return ''
}

export interface ImageFallback {
  /** 当前在第几级（0 起） */
  level: Ref<number>
  /** 当前该显示的地址；全部失效时为 ''（模板据此切占位块） */
  src: ComputedRef<string>
  /** 全部候选都试过了 */
  broken: ComputedRef<boolean>
  /** 挂在 <img @error> 上 */
  onError: () => void
  /** 回到第 0 级（换了一批数据时调用） */
  reset: () => void
}

/**
 * 单张图的降级链。
 *
 * @param sources 候选地址，按优先级排列。写成 getter 才能跟着数据变化
 *
 * @example
 * const cover = useImageFallback(() => [item.bigimage, item.smallimage, mirror(item.smallimage)])
 * // 模板：<img v-if="cover.src.value" :src="cover.src.value" @error="cover.onError">
 * //       <div v-else class="ph">—</div>
 */
export function useImageFallback(sources: () => ImgCandidate[]): ImageFallback {
  const level = ref(0)
  const list = computed<ImgCandidate[]>(() => {
    try { return sources() || [] } catch { return [] }
  })
  // 换了一批数据（换演员 / 换影片）就回到第 0 级。
  // 少了这一步，上一个条目的「图挂了」会连累下一个 —— 新演员明明有本地头像却被判成失效。
  watch(list, () => { level.value = 0 })
  const src = computed(() => pickAt(list.value, level.value))
  const broken = computed(() => src.value === '')
  const onError = (): void => {
    const l = list.value
    // 已到底：停在原地。少了这个判断，<img> 每触发一次 error 就 +1，level 会无限增长
    if (level.value >= l.length) return
    let i = level.value + 1
    while (i < l.length && !l[i]) i++
    level.value = Math.min(i, l.length)
  }
  const reset = (): void => { level.value = 0 }
  return { level, src, broken, onError, reset }
}

export interface ImageFallbackGroup<K> {
  /** 某个 key 当前该显示的地址 */
  srcOf: (key: K) => string
  /** 某个 key 是否已全部失效 */
  isBroken: (key: K) => boolean
  /** 挂在列表项 <img @error> 上 */
  onError: (key: K) => void
  /** 清空全部记录（整列表刷新时调用） */
  reset: () => void
  /** 只清一个 key */
  resetOne: (key: K) => void
}

/**
 * 把任意 key 归一化成字符串下标。
 * - 原始值：**带类型前缀**，数字 1 与字符串 '1' 是两个 key —— 否则
 *   「按数值 id」和「按字符串 vid」两种用法会撞车，一个条目挂了连累另一个
 * - 对象：用 WeakMap 发号，因此可以直接把 `item` 自身当 key（榜单/作品墙都这么用），
 *   不必先造 `vid -> item` 的映射表
 */
const objIds = new WeakMap<object, number>()
let objSeq = 0
function keyId(key: unknown): string {
  if (key === null || key === undefined) return 'void'
  const t = typeof key
  if (t === 'object') {
    let id = objIds.get(key as object)
    if (id === undefined) { id = ++objSeq; objIds.set(key as object, id) }
    return `obj:${id}`
  }
  return `${t}:${String(key)}`
}

/**
 * 列表里每张图各自一条降级链（榜单 / 作品墙 / 演员墙用这个）。
 *
 * 与 `useImageFallback` 的区别只是「按 key 分组存 level」，语义完全一致。
 * 传**对象**当 key 时，数据刷新（新对象）天然就是新的 key —— 换页不需要手动 reset；
 * 传原始值（vid 字符串）时，若同一个 key 换了图源，需显式 `reset()`。
 *
 * @param sourcesOf 由 key 给出候选地址
 *
 * @example
 * const imgs = useImageFallbackGroup((it: Item) => [it.localBig, it.smallimage, mirror(it.smallimage)])
 * // 模板：<img v-if="imgs.srcOf(key)" :src="imgs.srcOf(key)" @error="imgs.onError(key)">
 */
export function useImageFallbackGroup<K>(
  sourcesOf: (key: K) => ImgCandidate[],
): ImageFallbackGroup<K> {
  const levels = ref<Record<string, number>>({}) as Ref<Record<string, number>>

  const sourcesFor = (key: K): ImgCandidate[] => {
    try { return sourcesOf(key) || [] } catch { return [] }
  }
  const k = keyId

  const srcOf = (key: K): string => pickAt(sourcesFor(key), levels.value[k(key)] ?? 0)
  const isBroken = (key: K): boolean => srcOf(key) === ''

  const onError = (key: K): void => {
    const id = k(key)
    const list = sourcesFor(key)
    let cur = levels.value[id] ?? 0
    while (cur + 1 < list.length && !list[cur + 1]) cur++
    levels.value = { ...levels.value, [id]: Math.min(cur + 1, list.length) }
  }

  const resetOne = (key: K): void => {
    const id = k(key)
    if (!(id in levels.value)) return
    const next = { ...levels.value }
    delete next[id]
    levels.value = next
  }
  const reset = (): void => { levels.value = {} }

  return { srcOf, isBroken, onError, reset, resetOne }
}
