// dir-walk.ts：目录递归遍历的单一真源
//
// 背景：ScanService 里曾有两份「枚举目录下符合条件的媒体文件」实现 ——
//       enumerateFiles()（同步递归）与 enumerateFilesAsync()（显式栈 + 定期让出）。
//       两者的业务规则是**逐行重复**的：同一份排除目录名单、同一个
//       realpath 软链去重、同一个扩展名过滤。差别只在「同步 / 异步让出」。
//       这类重复最危险的地方在于它不报错：给排除名单加一个目录，
//       只改了其中一份的话，手动扫描（同步）和后台自动扫描（异步）
//       会扫出**不同的文件集合**，而用户只会觉得「怎么这次扫出来的数量不一样」。
//
// 这里把规则收成一份，同步/异步两个版本共用同一套判定。
// 注意：遍历本身仍是同步 readdir（后台扫描靠「每 N 个目录 await 一次」让出，
// 见 walkFilesAsync），不要在这里引入 fs.promises —— 会改变错误时序。

import * as fs from 'fs'
import * as path from 'path'

/**
 * 扫描时一律跳过的目录。
 * 系统/回收站/NAS 缩略图缓存里既没有影片，又动辄几十万个小文件，
 * 走进去只会把扫描时间拉长好几倍（@eadir 是群晖的索引目录）。
 */
export const SCAN_EXCLUDE_DIRS: ReadonlySet<string> = new Set([
  '$RECYCLE.BIN', 'System Volume Information', '@eadir', '.thumbnails', 'node_modules',
])

/** 取真实路径（软链/ junction 指向同一目录时用于去重）；取不到就返回原路径 */
export function safeRealPath(p: string): string {
  try { return fs.realpathSync(p) } catch { return p }
}

export interface WalkOptions {
  /** 只要这些扩展名（带前导点、小写，如 media-extensions 的 VIDEO_EXT）；不传 = 全部文件 */
  exts?: ReadonlySet<string>
  /** 命中一个文件时回调（同步版本里也是同步调用） */
  onFile?: (full: string) => void
}

/** 同步递归枚举。roots 里不存在的目录自动跳过。 */
export function walkFilesSync(roots: string[], opts: WalkOptions = {}): string[] {
  const { exts, onFile } = opts
  const out: string[] = []
  const seen = new Set<string>()

  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }

    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (SCAN_EXCLUDE_DIRS.has(e.name)) continue
        const real = safeRealPath(full)
        if (seen.has(real)) continue
        seen.add(real)
        walk(full)
      } else if (e.isFile()) {
        if (exts && !exts.has(path.extname(e.name).toLowerCase())) continue
        out.push(full)
        onFile?.(full)
      }
    }
  }

  for (const r of roots) {
    try { if (fs.statSync(r).isDirectory()) walk(r) } catch { /* 不存在/无权限：跳过 */ }
  }
  return out
}

/**
 * 异步枚举：与 walkFilesSync 结果一致，但每处理 yieldEvery 个目录让出一次事件循环。
 * 后台自动扫描面对上万文件的目录树时，同步递归会把主进程独占几百毫秒到数秒，
 * 期间所有 IPC / 渲染进程「未响应」，所以这里改成显式栈 + 定期 await。
 *
 * @param shouldStop 返回 true 时立即结束（任务取消），已收集的结果照常返回
 */
export async function walkFilesAsync(
  roots: string[],
  opts: WalkOptions = {},
  shouldStop?: () => boolean,
  yieldEvery = 50,
): Promise<string[]> {
  const { exts, onFile } = opts
  const out: string[] = []
  const seen = new Set<string>()
  const stack: string[] = []

  for (const r of roots) {
    try { if (fs.statSync(r).isDirectory()) stack.push(r) } catch { /* 同上 */ }
  }

  let processed = 0
  while (stack.length) {
    if (shouldStop && shouldStop()) return out
    const dir = stack.pop()!
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }

    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (SCAN_EXCLUDE_DIRS.has(e.name)) continue
        const real = safeRealPath(full)
        if (seen.has(real)) continue
        seen.add(real)
        stack.push(full)
      } else if (e.isFile()) {
        if (exts && !exts.has(path.extname(e.name).toLowerCase())) continue
        out.push(full)
        onFile?.(full)
      }
    }

    if (++processed % yieldEvery === 0) await new Promise<void>(r => setImmediate(r))
  }
  return out
}
