// ScrapeManager：刮削任务管理器
// 对标 C# Core/Tasks/DownloadManager.cs —— C# 里 DownLoadTask（刮削任务）就跑在 DownloadManager 上
// 参数照搬：并发2 / 间隔3000ms / 每5个暂停10s
// ⚠️ 不设 randomDelayAfterTask：C# DownloadManager 没有该参数，
//    随机 0~3000ms 防封延迟在 DownLoadTask.DoWork 内部（DownLoadTask.cs:494），ScrapeTask 已实现
import { BaseManager, type TaskSnapshot } from './base-manager'
import { TaskDispatcher } from './task-dispatcher'
import { ScrapeTask, type ScrapeTaskOptions, type ScrapeTaskResult } from '../scrape-task'
import { configService } from '../config-service'

export interface ScrapeSnapshot extends TaskSnapshot {
  dataId: number
  vid: string
  result?: ScrapeTaskResult
}

export class ScrapeManager extends BaseManager<ScrapeTask> {
  protected taskType = 'scrape'

  protected createFromPayload(payload: any, id: string): ScrapeTask {
    return new ScrapeTask({
      dataId: Number(payload?.dataId) || 0,
      dbId: Number(payload?.dbId) || 0,
      vid: payload?.vid,
      webType: payload?.webType,
      overrideInfo: payload?.overrideInfo,
      downloadPreview: payload?.downloadPreview,
      autoSyncActorInfo: payload?.autoSyncActorInfo,
    }, id)
  }

  /** 进度变化（由 AbstractTask.setProgress 触发） */
  onTaskProgress?: (snapshot: ScrapeSnapshot) => void
  /** 信息已写库，UI 可立即刷新该卡片（C# onDownloadSuccess） */
  onTaskInfoSaved?: (dataId: number) => void
  /** 单张预览图落盘（C# onDownloadPreview） */
  onTaskPreview?: (dataId: number, filePath: string) => void
  /** 任务结束（完成/失败/取消） */
  onTaskDone?: (snapshot: ScrapeSnapshot) => void

  private static instance: ScrapeManager | null = null

  private constructor() {
    super(new TaskDispatcher<ScrapeTask>({
      taskCount: 2,
      taskDelay: 3000,
      enableLongTaskDelay: true,
      longTaskCount: 5,
      longTaskDelay: 10_000,
    }))
  }

  static getInstance(): ScrapeManager {
    if (!ScrapeManager.instance) ScrapeManager.instance = new ScrapeManager()
    return ScrapeManager.instance
  }

  /**
   * 从 ScrapeConfig.Concurrency 读取并应用到调度器。
   * 每次提交任务时调用一次，保证「设置在运行中修改后即时生效」。
   */
  private applyConfigConcurrency(): void {
    const n = Number(configService.get('ScrapeConfig.Concurrency', 2)) || 2
    this.dispatcher.setConcurrency(n)
  }

  /** 外部（设置页滑块）实时调整并发：立即生效，正在跑的任务也会按新上限补/收 */
  setConcurrency(n: number): void {
    this.dispatcher.setConcurrency(n)
  }

  protected onTaskFinished(task: ScrapeTask): void {
    try { this.onTaskDone?.(this.snapshotOf(task)) } catch { /* 通知失败不影响任务流转 */ }
  }

  private snapshotOf(task: ScrapeTask): ScrapeSnapshot {
    return {
      id: task.id,
      title: task.title,
      progress: task.progress,
      status: task.status,
      running: task.running,
      message: task.message,
      success: task.success,
      elapsedMs: task.elapsedMs,
      type: this.taskType,
      createdAt: task.createdAt,
      finishedAt: task.finishedAt,
      dataId: task.dataId,
      vid: task.vid,
      result: task.result,
    }
  }

  /** BaseManager.listSnapshots 不含 dataId/vid/result，这里补齐 */
  listScrapeSnapshots(): ScrapeSnapshot[] {
    return [...this.listCurrent(), ...this.listHistory()].map(t => this.snapshotOf(t))
  }

  addTask(task: ScrapeTask): void {
    if (this.exists(task)) return
    // 先绑自己的回调，再交给 BaseManager（它只改 onCompleted/onError/onCanceled，不会覆盖这些）
    task.onProgress = (t) => {
      try { this.onTaskProgress?.(this.snapshotOf(t as ScrapeTask)) } catch { /* 忽略 */ }
    }
    task.onInfoSaved = (dataId) => {
      try { this.onTaskInfoSaved?.(dataId) } catch { /* 忽略 */ }
    }
    task.onPreviewDownloaded = (dataId, filePath) => {
      try { this.onTaskPreview?.(dataId, filePath) } catch { /* 忽略 */ }
    }
    super.addTask(task)
  }

  /**
   * 去重：除任务 id 外，同一部片（同库 + 同 DataID）在队列/运行中已有任务时不再重复入队。
   *
   * 【修复】基类只按任务 id 去重，而 id 是每次新建的，于是重复点「扫描新增」、
   * 或「扫描入库后自动同步」与「扫描新增」叠加时，同一部片会被排进队列多次：
   * 白白占用并发、对站点重复请求同一番号，等待列表里还全是重复条目。
   */
  exists(task: ScrapeTask): boolean {
    if (super.exists(task)) return true
    for (const t of this.currentTasks.values()) {
      if (t !== task && t.dataId === task.dataId && t.dbId === task.dbId) return true
    }
    return false
  }

  /** 提交单条刮削；同一部片已在队列中则跳过，返回空串（调用方据此不计数） */
  start(opts: ScrapeTaskOptions): string {
    this.applyConfigConcurrency()
    const task = new ScrapeTask(opts)
    if (this.exists(task)) return ''
    this.addTask(task)
    return task.id
  }

  /** 批量提交（走同一个调度器，自动遵守并发/防封策略） */
  startBatch(items: ScrapeTaskOptions[]): string[] {
    this.applyConfigConcurrency()
    const ids: string[] = []
    for (const it of items) {
      const id = this.start(it)
      // 被去重跳过的不再计入，保证「已将 N 部影片加入同步队列」是真实入队数
      if (id) ids.push(id)
    }
    return ids
  }
}

export const scrapeManager = ScrapeManager.getInstance()
