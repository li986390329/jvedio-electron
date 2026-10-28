/* ============================================================
   use-async-action —— 渲染层「调 IPC → 判 ok → 提示」的唯一写法
   ------------------------------------------------------------
   抽它之前，项目里每个异步动作都要手写同一段样板（一度有 32 处显式 !ok 判断 +
   74 处 catch→ElMessage + 178 次 ElMessage.error）。
   截至 2026-10 已全量收口：`npm run check:asyncstyle` 的棘轮基线是 0，
   仍在手写的地方（文件选择框 / 扁平信封老通道）都在该脚本里登记了豁免理由。

     try {
       const r = await api.xxx(...)
       if (!r?.ok) { ElMessage.error('…失败：' + (r?.error || '未知错误')); return }
       // …成功路径
       ElMessage.success('…')
     } catch (e: any) {
       ElMessage.error('…异常：' + (e?.message || e))
     }

   问题不在重复本身，而在**三处语义每次都可能被写歪**：
     ① `r?.ok` 漏判       → 失败被当成成功往下走（信封 ok=false 时 data 是 undefined）
     ② catch 里没提示     → 用户点了没反应，也不知道失败
     ③ `e?.message || e`  → 有些地方写成 `String(e)`，连错误原因都丢了

   这里把它们收成一条路径：**失败 = 抛异常（带 message），提示由框架统一发**。
   调用方只写「做什么」和「说什么」，不再自己判 ok、自己 try/catch。

   ⚠️ 两种调用**不要**套 runAction：
     ① 文件/目录选择框（api.dialog.openFile / openDirectory / saveFile）
        —— 用户点「取消」时主进程回的是 `{ ok:false, data:null }`，
        套上去会把「取消」弹成一条错误。取消不是失败，保持手写 `if (r?.ok && r.data)`。
        （scripts/check-async-style.cjs 会自动拦这一类误用）
     ② 返回**扁平信封**的老通道（如 r18:lookup 回 `{ ok, result, error }` 而不是
        `{ ok, data }`）—— runAction 只认 `data`，会把 `result` 整个丢掉。
   ============================================================ */
import { ref, type Ref } from 'vue'
import { ElMessage, type MessageHandler } from 'element-plus'

/** IPC 信封（`IpcResult<T>` 的宽松版：异常路径下老 handler 可能直接返回 null） */
export type AsyncEnvelope<T = any> = { ok?: boolean; data?: T; error?: string | null } | null | undefined

/** 异常来源：'envelope' = 主进程回了 ok:false；'throw' = 本地/IPC 抛了 */
export type ErrorKind = 'envelope' | 'throw'

/** runAction 用它区分两种失败，从而给出「…失败：」与「…异常：」两种措辞 */
const ENVELOPE_FLAG = '__jvEnvelope'

/** 取错误文案：优先 message，其次 error 字段，最后兜底 */
export function errorTextOf(e: unknown, fallback = '未知错误'): string {
  if (e instanceof Error) return e.message || fallback
  if (e && typeof e === 'object') {
    const anyE = e as any
    if (typeof anyE.message === 'string' && anyE.message) return anyE.message
    if (typeof anyE.error === 'string' && anyE.error) return anyE.error
  }
  if (typeof e === 'string' && e) return e
  return fallback
}

/** 信封里 ok=false 但没给 error 时用的兜底（对齐此前各组件写的 `r?.error || '未知错误'`） */
const NO_ERROR_TEXT = '未知错误'

/**
 * 把 IPC 信封解成数据。
 * - `ok:true` → 返回 `data`
 * - `ok:false` → 抛 Error，message 取 `error` 字段（没有就 '未知错误'）
 * - `null` / `undefined`（handler 整个没回） → 抛 Error，message 用 `fallback`
 *
 * 单独导出，给那些**不想走统一提示**、只想拿数据自己分支的地方用
 * （静默读取、或失败要走另一条兜底逻辑的场合）。
 */
export async function unwrap<T = any>(
  p: AsyncEnvelope<T> | Promise<AsyncEnvelope<T>>,
  /** handler 整个没回（null/undefined）时用 */
  fallback = '操作失败',
  /** 回了 ok:false 但没带 error 时用 */
  noErrorText = NO_ERROR_TEXT,
): Promise<T> {
  const r = await p
  if (r && r.ok) return r.data as T
  const msg = r === null || r === undefined ? fallback : errorTextOf(r.error, noErrorText)
  const err = new Error(msg)
  try { (err as any)[ENVELOPE_FLAG] = true } catch { /* ignore */ }
  throw err
}

export interface ActionOptions<T = any> {
  /** 失败文案前缀，如 '设置' → '设置失败：xxx'（主进程拒绝）/ '设置异常：xxx'（本地异常） */
  label?: string
  /** 完整失败文案；不给则用 label 推导。函数形式可按来源区分措辞 */
  error?: string | ((msg: string, kind: ErrorKind) => string)
  /** 兜底文案：`ok:false` 没带 error、或 handler 整个没回时用。默认 '未知错误' / '操作失败' */
  fallback?: string
  /** 成功提示；false = 不提示；函数返回 undefined 也不提示 */
  success?: string | false | ((data: T) => string | void | undefined)
  /** loading 标志：进入置 true，结束（无论成败）置 false */
  loading?: Ref<boolean>
  /** 完全静默：不弹提示（读取类 / 后台刷新）。失败只写 console.warn */
  silent?: boolean
  /** 失败后继续把异常抛给调用方（默认 false —— 已经提示过了） */
  rethrow?: boolean
  /** 失败额外回调（如回滚本地状态） */
  onError?: (msg: string, kind: ErrorKind) => void
}

/** '设置' → '设置失败：xxx' / '设置异常：xxx' */
function defaultErrorText(label: string | undefined, msg: string, kind: ErrorKind): string {
  const head = label || '操作'
  return `${head}${kind === 'envelope' ? '失败' : '异常'}：${msg}`
}

/**
 * 动作结果。**为什么要包一层而不是直接返回 data**：
 * 大量 IPC handler 成功时就是 `{ ok: true }`（没有 data，如 folderAuto / video.delete），
 * 若直接返回 `data`，「成功但没数据」与「失败」都是 `undefined`，调用方无法区分 ——
 * 于是 `if (!r) return` 会把成功当成失败。因此这里显式带 `ok`。
 */
export interface ActionResult<T = any> {
  ok: boolean
  data?: T
}

/**
 * 执行一个异步动作并按统一语义收尾（提示 / loading / 失败兜底）。
 *
 * @example
 * // 写入类：失败自动提示「设置失败/异常：原因」，成功提示「已保存」
 * await runAction(() => api.config.set(k, v), { label: '设置', success: '已保存' })
 *
 * @example
 * // 需要知道成败再决定后续动作
 * const r = await runAction(() => api.scan.folderAuto({...}), { label: '设置' });
 * if (!r.ok) return;
 * // …成功才做的事
 */
export async function runAction<T = any>(
  fn: () => Promise<AsyncEnvelope<T>> | AsyncEnvelope<T>,
  options: ActionOptions<T> = {},
): Promise<ActionResult<T>> {
  const o = options
  if (o.loading) o.loading.value = true
  try {
    const data = await unwrap<T>(fn(), o.fallback || '操作失败', o.fallback || NO_ERROR_TEXT)
    if (!o.silent && o.success !== false && o.success !== undefined) {
      const text = typeof o.success === 'function' ? o.success(data) : o.success
      if (text) ElMessage.success(text)
    }
    return { ok: true, data }
  } catch (e: any) {
    const kind: ErrorKind = e && e[ENVELOPE_FLAG] ? 'envelope' : 'throw'
    const msg = errorTextOf(e)
    const text =
      typeof o.error === 'function' ? o.error(msg, kind)
        : typeof o.error === 'string' ? o.error
          : defaultErrorText(o.label, msg, kind)
    if (o.silent) {
      console.warn('[runAction]', kind, msg)
    } else {
      ElMessage.error(text)
    }
    try { o.onError?.(msg, kind) } catch { /* 回调自己炸了不能影响主流程 */ }
    if (o.rethrow) throw e
    return { ok: false }
  } finally {
    if (o.loading) o.loading.value = false
  }
}

/**
 * 只要数据的薄封装：绝大多数读取型调用不关心「是失败还是本来就空」，
 * 只想拿 `data`（失败时 undefined）继续往下算。
 */
export async function runActionData<T = any>(
  fn: () => Promise<AsyncEnvelope<T>> | AsyncEnvelope<T>,
  options: ActionOptions<T> = {},
): Promise<T | undefined> {
  return (await runAction<T>(fn, options)).data
}

/* ---------- 工厂版：自带 running 标志 ---------- */

export interface AsyncActionHandle<T = any> {
  /** 正在执行（可直接绑 :loading） */
  running: Ref<boolean>
  /** 执行；overrides 可临时改文案 / 换 loading */
  run: (overrides?: ActionOptions<T>) => Promise<ActionResult<T>>
}

/**
 * 固定动作 + 固定文案，只留一个 running 给模板用。
 * 适合「一个按钮一件事」的场景，省掉每个组件都写 `const saving = ref(false)`。
 */
export function useAsyncAction<T = any>(
  fn: () => Promise<AsyncEnvelope<T>>,
  options: ActionOptions<T> = {},
): AsyncActionHandle<T> {
  const running = ref(false)
  const run = (overrides: ActionOptions<T> = {}): Promise<ActionResult<T>> =>
    runAction(fn, { ...options, ...overrides, loading: overrides.loading ?? running })
  return { running, run }
}

/* ---------- 前置校验 ---------- */

/** 条件**不**满足时弹 warning 并返回 true（true = 已拦截，调用方应 return） */
export function bail(cond: unknown, msg: string): boolean {
  if (cond) return false
  ElMessage.warning(msg)
  return true
}

/** 统一提示出口，便于将来整体换提示渠道 */
export function notify(text: string, type: 'success' | 'warning' | 'info' | 'error' = 'success'): MessageHandler {
  return (ElMessage as any)[type](text)
}

/* ---------- 并发令牌 ----------
 * 这里原本还有个 `useAsyncToken()`（请求序号，只让最后一次结果落地）。
 * 全库扫过一遍：当前**没有任何**组件还在手写 seq 计数器（切库/换筛选都由
 * 各自 store 的顺序保证），也没有它的调用点 —— 属于为「将来可能需要」预留的实现。
 * 真遇到连点竞态时再补，10 行的事；现在留着只会让 check:dead 一直报警。
 */
