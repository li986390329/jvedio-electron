// SubtitleManager：字幕生成任务管理器（批量 / 并发 / 取消 / 进度，复用 BaseManager + TaskDispatcher）
//
// 设计要点：
//   1. 默认并发 1 —— ASR 极吃 CPU/GPU，低配机并发 >1 很容易把机器拖到卡死
//   2. 长任务之间插入停顿，给机器散热/喘息
//   3. 只生成新字幕文件（默认 xxx.zh.srt），绝不覆盖原视频或原字幕
import * as path from 'path'
import { AbstractTask, TaskDispatcher } from './task-dispatcher'
import { BaseManager, type TaskSnapshot } from './base-manager'
import { generateSubtitle, translateSubtitleFiles } from '../subtitle-service'
import type { GenerateResult } from '../subtitle/subtitle-format'
import { DBConnection } from '../../db/connection'
import { ConfigService } from '../config-service'
import { logService } from '../log-service'

export interface SubtitleTaskOptions {
  videoPath: string
  dataId?: number
  outputPath?: string
}

export interface SubtitleSnapshot extends TaskSnapshot {
  videoPath: string
  dataId?: number
  output: string
  source: string
  translated: boolean
  segments: number
}

export class SubtitleTask extends AbstractTask {
  videoPath: string
  dataId?: number
  outputPath?: string
  result?: GenerateResult

  constructor(opts: SubtitleTaskOptions, id?: string) {
    super(id)
    this.videoPath = opts.videoPath
    this.dataId = opts.dataId
    this.outputPath = opts.outputPath
    this.title = `字幕: ${path.basename(opts.videoPath || '')}`
  }

  get payload(): any {
    return { videoPath: this.videoPath, dataId: this.dataId, outputPath: this.outputPath }
  }

  protected async doWork(): Promise<void> {
    this.checkStatus()
    this.log(`开始：${path.basename(this.videoPath || '')}`)
    const t0 = Date.now()
    const r = await generateSubtitle({
      videoPath: this.videoPath,
      dataId: this.dataId,
      outputPath: this.outputPath,
      onProgress: (p, msg) => this.setProgress(p, msg),
      // 每一条阶段日志都进任务面板的「日志」列，不再让用户对着空白猜
      onLog: (msg) => this.log(msg),
    })
    this.checkStatus()
    this.result = r
    if (!r.ok) throw new Error(r.error || '字幕生成失败')
    const secs = ((Date.now() - t0) / 1000).toFixed(1)
    this.log(`完成：${r.segments} 条（来源 ${r.source}${r.translated ? '，已翻译' : '，未翻译'}），总耗时 ${secs}s`)
    // generateSubtitle 内部已完成 100% 进度推送
  }
}

/**
 * 已有字幕文件 → 中文。
 * 和「影片生成字幕」共用 SubtitleManager（type=subtitle），这样它在全局任务面板里
 * 和生成任务并排显示，带进度、日志、失败原因，不再像以前那样内联跑完就消失、出错也看不到。
 */
export class SubtitleFileTask extends SubtitleTask {
  files: string[] = []
  /** 翻译结果摘要（与 SubtitleTask 的 result:GenerateResult 不同类型的字段，单独存） */
  fileResult?: { ok: boolean; translated: number; error?: string }

  constructor(opts: { files: string[] }, id?: string) {
    // 复用 SubtitleTask 的骨架，但 videoPath 用不到
    super({ videoPath: '' }, id)
    this.files = (opts?.files || []).filter(Boolean)
    const names = this.files.map(f => path.basename(String(f)))
    this.title = this.files.length === 1
      ? `字幕转中文：${names[0]}`
      : `字幕转中文（${this.files.length} 个文件）`
  }

  get payload(): any {
    return { files: this.files }
  }

  protected async doWork(): Promise<void> {
    this.checkStatus()
    this.log(`开始：将 ${this.files.length} 个日文字幕文件翻成中文`)
    const fwd = forwardFileEvent
    const r = await translateSubtitleFiles(this.files, {
      onFile: (p) => {
        this.log(`[${path.basename(String(p.file))}] ${p.message}`)
        fwd?.('subtitle:fileProgress', p)
      },
      onLine: (done, total) => {
        this.setProgress(Math.round((done / Math.max(1, total)) * 100), `翻译中 ${done}/${total}`)
        fwd?.('subtitle:fileLine', { done, total })
      },
      onLog: (m) => {
        this.log(m)
        fwd?.('subtitle:fileLog', { message: m })
      },
    })
    this.fileResult = r
    if (r.ok === false) {
      // 早校验（未选后端 / 离线命令没配）或翻译阶段整体失败：让任务以红色失败收场，
      // 用户能在任务面板直接看到原因，而不是「成功了 0 个」这种让人摸不着头脑的话。
      throw new Error(r.error || '字幕转中文失败')
    }
    const okCount = r.items.filter(i => i.ok).length
    this.log(`完成：${okCount}/${r.items.length} 个文件已生成中文版`)
    this.setProgress(100, `完成 ${okCount}/${r.items.length} 个`)
  }
}

export class SubtitleManager extends BaseManager<SubtitleTask> {
  protected taskType = 'subtitle'

  protected createFromPayload(payload: any, id: string): SubtitleTask {
    // 「已有字幕转中文」任务与「影片生成字幕」任务共用本管理器（type=subtitle），
    // 靠 payload 里有没有 files 区分重建哪一种。
    if (Array.isArray(payload?.files) && payload.files.length) {
      return new SubtitleFileTask({ files: payload.files as string[] }, id)
    }
    return new SubtitleTask({
      videoPath: String(payload?.videoPath || ''),
      dataId: payload?.dataId,
      outputPath: payload?.outputPath,
    }, id)
  }

  /** 进度变化（由 AbstractTask.setProgress 触发） */
  onTaskProgress?: (snapshot: SubtitleSnapshot) => void
  /** 任务结束（完成/失败/取消）通知 */
  onTaskDone?: (snapshot: SubtitleSnapshot) => void

  private static instance: SubtitleManager | null = null

  private constructor() {
    super(new TaskDispatcher<SubtitleTask>({
      taskCount: 1,          // 默认串行：ASR 很重，防止低配机卡死
      taskDelay: 500,
      // 每完成 2 个长任务喘 3 秒，避免持续满载
      enableLongTaskDelay: true,
      longTaskCount: 2,
      longTaskDelay: 3_000,
    }))
  }

  static getInstance(): SubtitleManager {
    if (!SubtitleManager.instance) SubtitleManager.instance = new SubtitleManager()
    return SubtitleManager.instance
  }

  /** 从配置读取并发并应用（每次提交任务时调用，保证设置里改了即时生效） */
  private applyConfigConcurrency(): void {
    const n = Number(ConfigService.get('SubtitleConfig.Concurrency', 1)) || 1
    this.dispatcher.setConcurrency(Math.max(1, Math.min(4, n)))
  }

  setConcurrency(n: number): void {
    this.dispatcher.setConcurrency(Math.max(1, Math.min(4, Math.floor(n) || 1)))
  }

  protected onTaskFinished(task: SubtitleTask): void {
    try { this.onTaskDone?.(this.snapshotOf(task)) } catch { /* 通知失败不影响任务流转 */ }
  }

  private snapshotOf(task: SubtitleTask): SubtitleSnapshot {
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
      videoPath: task.videoPath,
      dataId: task.dataId,
      output: task.result?.output || '',
      source: task.result?.source || '',
      translated: !!task.result?.translated,
      segments: task.result?.segments || 0,
    }
  }

  listSubtitleSnapshots(): SubtitleSnapshot[] {
    return [...this.listCurrent(), ...this.listHistory()].map(t => this.snapshotOf(t))
  }

  addTask(task: SubtitleTask): void {
    if (this.exists(task)) return
    task.onProgress = (t) => {
      try { this.onTaskProgress?.(this.snapshotOf(t as SubtitleTask)) } catch { /* ignore */ }
    }
    super.addTask(task)
  }

  /** 提交单条；返回任务 id（重复提交同一影片会被去重跳过，返回空串） */
  start(opts: SubtitleTaskOptions): string {
    if (!opts?.videoPath) return ''
    this.applyConfigConcurrency()
    const task = new SubtitleTask(opts)
    if (this.exists(task)) return ''
    this.addTask(task)
    return task.id
  }

  /** 批量提交（走同一个调度器） */
  startBatch(items: SubtitleTaskOptions[]): string[] {
    this.applyConfigConcurrency()
    const ids: string[] = []
    for (const it of items) {
      const id = this.start(it)
      if (id) ids.push(id)
    }
    return ids
  }

  /** 已有字幕文件批量转中文：入队走任务面板，返回任务 id（已在队列返回空串） */
  startFiles(files: string[]): string {
    const list = (files || []).filter(Boolean)
    if (!list.length) return ''
    this.applyConfigConcurrency()
    const task = new SubtitleFileTask({ files: list })
    if (this.exists(task)) return ''
    this.addTask(task)
    return task.id
  }
}

export const subtitleManager = SubtitleManager.getInstance()

/**
 * 文件翻译任务的实时事件转发到渲染进程。
 * 设置页面板内订阅了 subtitle:fileLog / subtitle:fileLine 来看实时日志与进度，
 * 而 SubtitleFileTask 是在主进程里直接调 translateSubtitleFiles 的，不再经过
 * subtitle:translateFiles 那个 IPC。这里由 ipc 层把 forwarder 绑到 push，
 * 任务里顺手把事件转发出去，面板内的小进度条才不至于空着。
 */
export let forwardFileEvent: ((channel: string, payload: unknown) => void) | null = null
export function setFileEventForwarder(fn: (channel: string, payload: unknown) => void): void {
  forwardFileEvent = fn
}

/** 生成完成后回写「已生成中文字幕」标记（HasSubtitleCn） */
export function markSubtitleGenerated(dataId: number, output: string): void {
  if (!dataId) return
  try {
    const db = DBConnection.getDatasDB()
    db.prepare(`UPDATE metadata SET UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=?`)
      .run(dataId)
    logService.info('Subtitle', `已生成字幕 DataID=${dataId} → ${output}`)
  } catch (e: any) {
    logService.warn('Subtitle', `回写字幕标记失败：${e?.message || e}`)
  }
}
