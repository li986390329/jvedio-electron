// task-persistence.ts：任务状态持久化（跨进程重启保留）
// ------------------------------------------------------------
// 解决：重启服务后「上次没完成的任务列表都丢失、只能重头再来」的问题。
//   - 任意任务 add / 进入历史 / 取消 / 重启 → 触发防抖落盘
//   - 启动时为各管理器 hydrate：
//       · 未完成（pending/running）→ 自动继续（重新入队）
//       · 已结束（completed/failed/canceled）→ 放回历史，供面板展示 + 重试/重新下载
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { setTaskChangeHook, type PersistedTask } from './base-manager'
import { downloadManager } from './download-manager'
import { screenshotManager } from './screenshot-manager'
import { compressManager } from './compress-manager'
import { trimManager } from './trim-manager'
import { scanManager } from './scan-manager'
import { archiveManager } from './archive-manager'
import { scrapeManager } from './scrape-manager'
import { logService } from '../log-service'

const STATE_FILE = path.join(app.getPath('userData'), 'task-state.json')

let saveTimer: ReturnType<typeof setTimeout> | null = null
let dirty = false

/** 汇总所有管理器的任务快照 */
function collectState(): PersistedTask[] {
  const all: PersistedTask[] = []
  try { all.push(...downloadManager.serializeTasks()) } catch (e) { logService.warn('TaskPersist', `[collect] download: ${e}`); }
  try { all.push(...screenshotManager.serializeTasks()) } catch (e) { logService.warn('TaskPersist', `[collect] screenshot: ${e}`); }
  try { all.push(...compressManager.serializeTasks()) } catch (e) { logService.warn('TaskPersist', `[collect] compress: ${e}`); }
  try { all.push(...trimManager.serializeTasks()) } catch (e) { logService.warn('TaskPersist', `[collect] trim: ${e}`); }
  try { all.push(...scrapeManager.serializeTasks()) } catch (e) { logService.warn('TaskPersist', `[collect] scrape: ${e}`); }
  try { all.push(...scanManager.serializeTasks()) } catch (e) { logService.warn('TaskPersist', `[collect] scan: ${e}`); }
  try { all.push(...archiveManager.serializeTasks()) } catch (e) { logService.warn('TaskPersist', `[collect] archive: ${e}`); }
  return all
}

/** 防抖写盘：变更高频时最多每 800ms 落一次 */
function scheduleSave(): void {
  dirty = true
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    if (dirty) { dirty = false; void saveNowAsync() }
  }, 800)
}

/** 立即写盘（供 before-quit 同步调用） */
export function saveNow(): void {
  try {
    const data = collectState()
    fs.writeFileSync(STATE_FILE, JSON.stringify({ version: 1, savedAt: Date.now(), tasks: data }, null, 0))
  } catch (e) {
    logService.warn('TaskPersist', `[saveNow] 失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

/**
 * 异步写盘（周期落盘走这里）。
 * 【修复】此前 saveNow 用 fs.writeFileSync 在定时器回调里同步写盘，
 * 任务状态较大时（批量补全上千条任务）会阻塞主进程事件循环数秒，
 * 导致渲染层依赖主进程的 IPC（如移除任务后的 refresh）长时间无响应 → 界面假死。
 * 改为 fs.promises.writeFile：定时器回调立刻返回，磁盘 I/O 在 libuv 线程池完成，
 * 主进程事件循环保持响应。before-quit 仍用同步 saveNow 保证退出前落盘。
 */
async function saveNowAsync(): Promise<void> {
  try {
    const data = collectState()
    const json = JSON.stringify({ version: 1, savedAt: Date.now(), tasks: data }, null, 0)
    await fs.promises.writeFile(STATE_FILE, json)
  } catch (e) {
    logService.warn('TaskPersist', `[saveNowAsync] 失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

/**
 * 启动时恢复任务：按 kind 分发到对应管理器的 hydrate。
 * 未完成任务会被自动继续（重新入队），已结束任务进入历史列表。
 */
export function restoreTaskState(): void {
  if (!fs.existsSync(STATE_FILE)) return
  let parsed: { tasks?: PersistedTask[] } | null = null
  try {
    parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'))
  } catch {
    logService.warn('TaskPersist', '[restore] 状态文件损坏，已跳过')
    return
  }
  const tasks = parsed?.tasks || []
  if (!tasks.length) return
  const byKind: Record<string, PersistedTask[]> = {}
  for (const t of tasks) (byKind[t.kind] ||= []).push(t)

  for (const [kind, list] of Object.entries(byKind)) {
    try {
      if (kind === 'download') downloadManager.hydrate(list)
      else if (kind === 'screenshot') screenshotManager.hydrate(list)
      else if (kind === 'compress') compressManager.hydrate(list)
      else if (kind === 'trim') trimManager.hydrate(list)
      else if (kind === 'scrape') scrapeManager.hydrate(list)
      else if (kind === 'scan') scanManager.hydrate(list)
      else if (kind === 'archive') archiveManager.hydrate(list)
    } catch (e) {
      logService.warn('TaskPersist', `[restore] kind=${kind} 失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  logService.info('TaskPersist', `[restore] 已恢复 ${tasks.length} 条任务（未完成自动继续）`)
}

/** 注册变更钩子：各管理器任意变更都会触发防抖落盘 */
export function initTaskPersistence(): void {
  setTaskChangeHook(scheduleSave)
}
