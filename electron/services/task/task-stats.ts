// task-stats.ts：任务全量快照与统计聚合（task:stats IPC 与托盘共用）
// 说明：各 manager 的 listXxx 均为内存快照同步读，调用开销可忽略，
//       托盘在任务变更钩子里频繁调用也无需节流。
import { downloadManager } from './download-manager'
import { screenshotManager } from './screenshot-manager'
import { compressManager } from './compress-manager'
import { trimManager } from './trim-manager'
import { scanManager } from './scan-manager'
import { archiveManager } from './archive-manager'
import { scrapeManager } from './scrape-manager'
import { subtitleManager } from './subtitle-manager'

export type StatusKey = 'pending' | 'running' | 'completed' | 'failed' | 'canceled'

/** 任务状态：0 等待 1 进行 2 完成 3 失败 4 取消（TaskStatus 枚举的 key 映射） */
const STATUS_KEY: StatusKey[] = ['pending', 'running', 'completed', 'failed', 'canceled']

export interface StatBucket {
  total: number
  pending: number
  running: number
  completed: number
  failed: number
  canceled: number
}

/** 各类任务的已知 kind；未知 type 归入 download（与 task:stats 既有语义一致） */
export const TASK_KINDS = [
  'scan', 'archive', 'scrape', 'download', 'screenshot', 'compress', 'trim', 'subtitle',
] as const

export function emptyBucket(): StatBucket {
  return { total: 0, pending: 0, running: 0, completed: 0, failed: 0, canceled: 0 }
}

export function accumulate(bucket: StatBucket, status: unknown): void {
  const key = STATUS_KEY[Number(status)]
  if (!key) return
  bucket.total++
  bucket[key]++
}

/** 汇总全部 8 类任务快照（含刮削；task:list 有意不含刮削，渲染层另拉 scrape:list 合并） */
export function listAllTaskSnapshots(): any[] {
  return [
    ...(downloadManager.listDownloads() as any[]),
    ...(screenshotManager.listTasks() as any[]),
    ...(scanManager.listTasks() as any[]),
    ...(compressManager.listTasks() as any[]),
    ...(trimManager.listTasks() as any[]),
    ...(subtitleManager.listSubtitleSnapshots() as any[]),
    ...(archiveManager.listTasks() as any[]),
    ...(scrapeManager.listScrapeSnapshots() as any[]),
  ]
}

export interface TaskStats extends StatBucket {
  byKind: Record<string, StatBucket>
}

/** 全量统计：总数 + 各状态 + 各类型（原 task.ipc.ts 的聚合逻辑，IPC 与托盘共用） */
export function collectTaskStats(): TaskStats {
  const all = listAllTaskSnapshots()
  const byKind: Record<string, StatBucket> = {}
  for (const k of TASK_KINDS) byKind[k] = emptyBucket()
  const overall = emptyBucket()
  for (const t of all) {
    const rawKind = String(t?.type || '').toLowerCase()
    const kind = byKind[rawKind] ? rawKind : 'download'
    accumulate(byKind[kind], t?.status)
    accumulate(overall, t?.status)
  }
  return { ...overall, byKind }
}
