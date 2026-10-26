/* ============================================================
   主进程格式化（format.ts）
   ------------------------------------------------------------
   与渲染层 `src/utils/format.ts` 是同源的两份实现：
   主进程（tsconfig.electron.json）与渲染层（vue-tsc）是两个独立的 TS 工程，
   互相 import 会把渲染层代码拖进主进程打包，所以这里单独保留一份。

   口径必须与 `src/utils/format.ts` 的 formatBytes 一致：
   同一份体积在任务日志与界面上不能出现「500 MB」/「500.0 MB」两种写法。
   主进程只用得到体积这一项（任务日志），别的功能别往这里加。
   ============================================================ */

const KiB = 1024
const MiB = 1024 * 1024
const GiB = 1024 * 1024 * 1024

export interface BytesOptions {
  /** 空值 / 0 时显示什么，默认 '0 B'（主进程用于日志，不用 '—'） */
  fallback?: string
  /** MB 档的小数位，默认 1 */
  mbDigits?: 0 | 1 | 2
}

/** 字节 → 人类可读：B → KB（0 位）→ MB（mbDigits 位）→ GB（2 位） */
export function formatBytes(b?: number | null, opts: BytesOptions = {}): string {
  const fallback = opts.fallback ?? '0 B'
  const n = Number(b || 0)
  if (!n || !Number.isFinite(n) || n < 0) return fallback
  if (n < KiB) return `${n} B`
  if (n < MiB) return `${(n / KiB).toFixed(0)} KB`
  if (n < GiB) return `${(n / MiB).toFixed(opts.mbDigits ?? 1)} MB`
  return `${(n / GiB).toFixed(2)} GB`
}
