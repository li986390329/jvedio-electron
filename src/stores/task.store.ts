/* ============================================================
   TaskStore - 全局实时任务中心
   ------------------------------------------------------------
   职责：
    1. 汇总「刮削(同步)/扫描/下载/截图」四类任务的快照
    2. 事件驱动实时更新（scrape:progress/done、scan:progress、download:progress）
       + 轮询兜底，保证主进程事件丢失时面板也不会卡住
    3. 提供取消/重试/移除/全部取消/清空已完成/查看日志等操作
    4. 对外暴露分类计数，供 StatusBar 与任务面板复用
   数据源：
    - task:list（下载 + 截图 + 扫描）
    - scrape:list（刮削，含 dataId/vid）
    - task:stats（主进程聚合的统计）
   ============================================================ */
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { useApi } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';

/** 任务类型：scrape=同步/补全，scan=扫描，download=下载，screenshot=截图，actor=演员同步 */
export type TaskKind = 'scrape' | 'scan' | 'download' | 'screenshot' | 'compress' | 'trim' | 'subtitle' | 'import' | 'export' | 'actor';

/** 任务状态：0 等待 1 进行 2 完成 3 失败 4 取消 */
export type TaskStatusCode = 0 | 1 | 2 | 3 | 4;

export interface TaskItem {
  /** 唯一键：`${kind}:${id}` */
  key: string;
  id: string;
  kind: TaskKind;
  name: string;
  progress: number;
  status: TaskStatusCode;
  running: boolean;
  success: boolean;
  message: string;
  elapsedMs: number;
  vid?: string;
  dataId?: number;
  /** 本地字段：加入面板的时间戳（仅在后端无时间字段时兜底） */
  seenAt: number;
  /** 真实创建时间（ms），来自主进程快照；重启后仍稳定 */
  createdAt: number;
  /** 真实结束时间（ms）；未结束为 0 */
  finishedAt: number;
}

/** 单类任务的状态计数桶 */
export interface TaskStatBucket {
  total: number; pending: number; running: number;
  completed: number; failed: number; canceled: number;
}
/** 任务统计（task:stats 返回） */
export interface TaskStats extends TaskStatBucket {
  byKind: Record<'scan' | 'scrape' | 'download' | 'screenshot' | 'compress' | 'trim', TaskStatBucket>;
}

const KIND_ORDER: TaskKind[] = ['scrape', 'scan', 'download', 'screenshot', 'compress', 'trim', 'import', 'export', 'actor'];

function emptyStats(): TaskStats {
  const bucket = () => ({ total: 0, pending: 0, running: 0, completed: 0, failed: 0, canceled: 0 });
  return { ...bucket(), byKind: { scan: bucket(), scrape: bucket(), download: bucket(), screenshot: bucket(), compress: bucket(), trim: bucket() } };
}

function toKind(raw: unknown, fallback: TaskKind): TaskKind {
  const k = String(raw || '').toLowerCase();
  return (KIND_ORDER.includes(k as TaskKind) ? k : fallback) as TaskKind;
}

/** 从任务 id 反推创建时间：id 形如 `task_<毫秒时间戳>_<随机串>` */
function idToTime(id: string): number {
  const m = /^task_(\d+)_/.exec(String(id || ''));
  return m ? Number(m[1]) || 0 : 0;
}

export const useTaskStore = defineStore('task', () => {
  const { api, hasApi } = useApi();

  /** 任务行（新在前：运行中 > 等待 > 已结束） */
  const tasks = ref<TaskItem[]>([]);
  /** 用户手动隐藏的行（"移除"只是从面板隐藏，不杀任务） */
  const hiddenKeys = ref<Set<string>>(new Set());
  const stats = ref<TaskStats>(emptyStats());
  const loading = ref(false);
  const lastError = ref<string | null>(null);
  /** 是否已完成首次加载（用于空状态文案区分） */
  const loaded = ref(false);

  /* ---------- 计算属性 ---------- */
  const visibleTasks = computed(() => tasks.value.filter(t => !hiddenKeys.value.has(t.key)));

  const runningCount = computed(() => tasks.value.filter(t => t.status === 1).length);
  const pendingCount = computed(() => tasks.value.filter(t => t.status === 0).length);
  const finishedCount = computed(() => tasks.value.filter(t => t.status >= 2).length);
  const failedCount = computed(() => tasks.value.filter(t => t.status === 3).length);
  /** 是否"有活儿在干"：用于状态栏闪烁/自动刷新列表 */
  const hasActive = computed(() => runningCount.value + pendingCount.value > 0);

  const countByKind = computed(() => {
    const m: Record<string, number> = {};
    for (const t of tasks.value) {
      m[t.kind] = (m[t.kind] || 0) + 1;
    }
    return m;
  });

  const activeCountByKind = computed(() => {
    const m: Record<string, number> = {};
    for (const t of tasks.value) {
      if (t.status === 0 || t.status === 1) m[t.kind] = (m[t.kind] || 0) + 1;
    }
    return m;
  });

  /* ---------- 快照 → 行 ---------- */
  const seenAtMap = new Map<string, number>();

  function snapToItem(s: any, fallbackKind: TaskKind): TaskItem {
    const kind = toKind(s?.type, fallbackKind);
    const id = String(s?.id ?? '');
    const key = `${kind}:${id}`;
    if (!seenAtMap.has(key)) seenAtMap.set(key, Date.now());
    return {
      key,
      id,
      kind,
      name: s?.title || '(未命名任务)',
      progress: Math.max(0, Math.min(100, Number(s?.progress) || 0)),
      status: (Number(s?.status) || 0) as TaskStatusCode,
      running: !!s?.running,
      success: !!s?.success,
      message: String(s?.message || ''),
      elapsedMs: Number(s?.elapsedMs) || 0,
      vid: s?.vid ? String(s.vid) : undefined,
      dataId: s?.dataId ? Number(s.dataId) : undefined,
      seenAt: seenAtMap.get(key) as number,
      // 真实时间戳：主进程快照优先，缺失时从 id 内嵌的毫秒时间戳反推
      createdAt: Number(s?.createdAt) || idToTime(id) || (seenAtMap.get(key) as number),
      finishedAt: Number(s?.finishedAt) || 0,
    };
  }

  /* ---------- 拉取 ---------- */
  async function refresh(): Promise<void> {
    if (!hasApi || loading.value) return;
    loading.value = true;
    try {
      const [taskResp, scrapeResp, subtitleResp, statsResp] = await Promise.all([
        api.task?.list?.().catch(() => null),
        api.scrape?.list?.().catch(() => null),
        api.subtitle?.list?.().catch(() => null),
        api.task?.stats?.().catch(() => null),
      ]);
      const merged: TaskItem[] = [];
      for (const s of (taskResp?.data || [])) merged.push(snapToItem(s, 'download'));
      for (const s of (scrapeResp?.data || [])) merged.push(snapToItem(s, 'scrape'));
      for (const s of (subtitleResp?.data || [])) merged.push(snapToItem(s, 'subtitle'));
      // 保留客户端产生的任务（演员同步等：主进程无对应列表接口，仅由事件驱动落盘）
      const keepActors = tasks.value.filter(t => t.kind === 'actor');
      const keptKeys = new Set(merged.map(t => t.key));
      for (const t of keepActors) if (!keptKeys.has(t.key)) merged.push(t);
      sortTasks(merged);
      tasks.value = merged;
      if (statsResp?.ok && statsResp.data) stats.value = statsResp.data as TaskStats;
      lastError.value = null;
    } catch (e: any) {
      lastError.value = e?.message || String(e);
    } finally {
      loading.value = false;
      loaded.value = true;
    }
  }

  /**
   * 排序：进行中 → 等待 → 已结束。
   *
   * 【修复】组内此前一律「时间倒序（新的在前）」，导致等待队列的显示顺序
   *       与调度器 FIFO 出队顺序**正好相反**：先入队（优先级高、马上要执行）的
   *       被排到列表最下面，后入队的（例如反复失败被降权、理应最后重试的）
   *       反而显示在最上面 —— 看起来就成了「低优先级的反而在前面、被优先执行」。
   *
   * 现改为：未结束的按创建时间**正序**，列表从上到下就是真实执行顺序；
   * 已结束的仍按完成时间倒序（最新完成的在最前）。
   * 同一毫秒批量入队的靠 Array.sort 的稳定性保持入队顺序（即优先级顺序）。
   */
  function sortTasks(list: TaskItem[]): void {
    const rank = (t: TaskItem) => (t.status === 1 ? 0 : t.status === 0 ? 1 : 2);
    const time = (t: TaskItem) => t.finishedAt || t.createdAt || t.seenAt || 0;
    list.sort((a, b) => {
      const r = rank(a) - rank(b);
      if (r !== 0) return r;
      // 已结束：倒序（新的在前）
      if (rank(a) === 2) return time(b) - time(a);
      // 运行中 / 等待中：正序，与调度器出队顺序一致（上面的是下一个要执行的）
      return (a.createdAt || a.seenAt || 0) - (b.createdAt || b.seenAt || 0);
    });
  }

  /** 事件驱动：把单条快照就地合并进列表（避免整表重排导致进度条闪跳） */
  function upsertFromSnapshot(s: any, fallbackKind: TaskKind): void {
    if (!s) return;
    const item = snapToItem(s, fallbackKind);
    const idx = tasks.value.findIndex(t => t.key === item.key);
    if (idx >= 0) tasks.value[idx] = item;
    // 新出现的任务追加到末尾：它入队最晚、最后才执行，
    // 与 sortTasks「未结束按创建时间正序 = 从上到下即执行顺序」保持一致
    else tasks.value.push(item);
  }

  async function refreshStats(): Promise<void> {
    if (!hasApi || !api?.task?.stats) return;
    try {
      const r = await api.task.stats();
      if (r?.ok && r.data) stats.value = r.data as TaskStats;
    } catch { /* 统计失败不影响任务列表 */ }
  }

  /* ---------- 操作 ---------- */
  async function cancel(taskId: string, kind?: TaskKind): Promise<boolean> {
    if (!hasApi) return false;
    try {
      let r: any;
      if (kind === 'scrape') r = await api.scrape?.cancel?.({ taskId });
      else if (kind === 'actor') r = await api.actor?.cancel?.();
      else if (kind === 'subtitle') r = await api.subtitle?.cancel?.({ taskId });
      else r = await api.task?.cancel?.(taskId);
      if (r?.ok) { void refresh(); return true; }
      // 刮削任务可能已被 task:cancel 处理，这里再试一次
      if (kind === 'scrape') {
        const r2: any = await api.task?.cancel?.(taskId);
        if (r2?.ok) { void refresh(); return true; }
      }
      lastError.value = r?.error || '任务可能已结束';
      return false;
    } catch (e: any) {
      lastError.value = e?.message || String(e);
      return false;
    }
  }

  async function cancelAll(): Promise<boolean> {
    if (!hasApi || !api?.task?.cancelAll) return false;
    const r = await runAction(() => api.task.cancelAll(), {
      silent: true,
      onError: (msg) => { lastError.value = msg; },
    });
    // 刮削队列走独立管理器，单独再取消一次；演员同步为客户端可取消的后端循环
    try { await api.scrape?.cancel?.({ all: true }); } catch { /* ignore */ }
    try { await api.actor?.cancel?.(); } catch { /* ignore */ }
    void refresh();
    return r.ok;
  }

  async function retry(item: TaskItem): Promise<boolean> {
    if (!hasApi) return false;
    try {
      let r: any;
      if (item.kind === 'scrape') {
        if (!item.dataId) { lastError.value = '该任务缺少 DataID，无法重试'; return false; }
        r = await api.scrape?.start?.({ dataId: item.dataId, vid: item.vid });
      } else {
        r = await api.task?.restart?.(item.id);
      }
      if (r?.ok) {
        hiddenKeys.value.delete(item.key);
        void refresh();
        return true;
      }
      lastError.value = r?.error || '重试失败';
      return false;
    } catch (e: any) {
      lastError.value = e?.message || String(e);
      return false;
    }
  }

  /** 继续任务（断点续传 / 重新执行）：从历史里重建并重新入队 */
  async function resume(item: TaskItem): Promise<boolean> {
    if (!hasApi || !api?.task?.resume) return false;
    try {
      const r: any = await api.task.resume(item.kind, item.id);
      if (r?.ok) {
        hiddenKeys.value.delete(item.key);
        void refresh();
        return true;
      }
      lastError.value = r?.error || '继续失败';
      return false;
    } catch (e: any) {
      lastError.value = e?.message || String(e);
      return false;
    }
  }

  async function clearFinished(): Promise<number> {
    if (!hasApi || !api?.task?.clearFinished) return 0;
    try {
      const r: any = await api.task.clearFinished();
      // 已结束的刮削/演员同步行仅前端隐藏（演员同步无主进程列表，需本地清理）
      for (const t of tasks.value) {
        if ((t.kind === 'scrape' || t.kind === 'actor') && t.status >= 2) hiddenKeys.value.add(t.key);
      }
      void refresh();
      return Number(r?.data?.cleared) || 0;
    } catch (e: any) {
      lastError.value = e?.message || String(e);
      return 0;
    }
  }

  function remove(key: string): void {
    hiddenKeys.value.add(key);
  }
  function restoreHidden(): void {
    hiddenKeys.value.clear();
  }

  /** 批量删除任务（按 id）。后端从各管理器移除；客户端生成的「演员同步」任务直接本地删除 */
  async function removeTasks(ids: string[]): Promise<number> {
    if (!ids.length) return 0
    if (hasApi && api?.task?.remove) {
      try {
        const r: any = await api.task.remove(ids)
        void refresh()
        return Number(r?.data?.removed) || 0
      } catch (e: any) {
        lastError.value = e?.message || String(e)
      }
    }
    // 兜底：无后端时本地隐藏（含演员同步任务直接移除）
    for (const id of ids) {
      const idx = tasks.value.findIndex(t => t.id === id)
      if (idx >= 0) {
        if (tasks.value[idx].kind === 'actor') tasks.value.splice(idx, 1)
        else hiddenKeys.value.add(tasks.value[idx].key)
      }
    }
    return ids.length
  }

  /** 批量恢复（重新入队）失败任务：按任务类型走对应的重启/续传/重新刮削通道 */
  async function recoverTasks(items: TaskItem[]): Promise<number> {
    if (!hasApi) return 0
    let ok = 0
    for (const it of items) {
      try {
        let r: any
        if (it.kind === 'scrape') {
          if (!it.dataId) continue
          r = await api.scrape?.start?.({ dataId: it.dataId, vid: it.vid })
        } else if (it.kind === 'download') {
          r = await api.task?.restart?.(it.id)
        } else {
          r = await api.task?.resume?.(it.kind, it.id)
        }
        if (r?.ok) { hiddenKeys.value.delete(it.key); ok++ }
      } catch { /* 单条失败继续 */ }
    }
    void refresh()
    return ok
  }

  async function logsOf(taskId: string): Promise<string[]> {
    if (!hasApi || !api?.task?.logs) return [];
    try {
      const r: any = await api.task.logs(taskId);
      return (r?.data as string[]) || [];
    } catch {
      return [];
    }
  }

  /* ---------- 实时订阅 ---------- */
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  const unsubs: Array<() => void> = [];
  let evtTimer: ReturnType<typeof setTimeout> | null = null;
  let refCount = 0;
  /** 演员同步每次运行分配一个稳定 runId，使同一次同步的多条进度事件合并为面板里的一行任务 */
  let actorRunId = 'actor-0';

  /** 事件抖动合并：主进程高频推进度时，最多每 300ms 全量刷新一次 */
  function scheduleRefresh(delay = 300): void {
    if (evtTimer) return;
    evtTimer = setTimeout(() => { evtTimer = null; void refresh(); }, delay);
  }

  /**
   * 启动实时订阅。采用引用计数：任务面板/状态栏等任意组件挂载即 +1，
   * 全部卸载后才真正断开，避免面板切换时反复解绑重绑。
   */
  function start(): () => void {
    refCount++;
    if (refCount === 1) {
      void refresh();
      // 轮询兜底：仅在存在活跃任务时才定时刷新（避免主窗口常驻期间无任务也每 1.5s 打一次 IPC，
      // 造成不必要的 CPU/IPC 占用，叠加其它负载时加剧整体卡顿）。
      // 空闲时跨窗口事件（如播放器提交截断任务）已由下方事件订阅的 scheduleRefresh 兜底。
      pollTimer = setInterval(() => {
        if (hasActive.value) void refresh();
      }, 1500);
      if (hasApi) {
        try {
          // 刮削（同步）任务：进度事件先就地合并，再抖动刷新补齐统计
          if (typeof api.scrape?.onProgress === 'function') {
            unsubs.push(api.scrape.onProgress((s: any) => {
              upsertFromSnapshot(s, 'scrape');
              scheduleRefresh(600);
            }));
          }
          if (typeof api.scrape?.onDone === 'function') unsubs.push(api.scrape.onDone(() => scheduleRefresh(0)));
          if (typeof api.scan?.onProgress === 'function') unsubs.push(api.scan.onProgress(() => scheduleRefresh(500)));
          if (typeof api.scan?.onComplete === 'function') unsubs.push(api.scan.onComplete(() => scheduleRefresh(0)));
          if (typeof api.download?.onProgress === 'function') unsubs.push(api.download.onProgress(() => scheduleRefresh(600)));
          // 字幕生成：主进程通过 subtitle:progress / subtitle:done 推送
          if (typeof api.subtitle?.onProgress === 'function') {
            unsubs.push(api.subtitle.onProgress((s: any) => {
              upsertFromSnapshot(s, 'subtitle');
              scheduleRefresh(400);
            }));
          }
          if (typeof api.subtitle?.onDone === 'function') unsubs.push(api.subtitle.onDone(() => scheduleRefresh(0)));
          // 演员同步：主进程通过 actor:syncProgress 推送，事件驱动合并为面板里的一行任务
          if (typeof api.actor?.onSyncProgress === 'function') {
            unsubs.push(api.actor.onSyncProgress((e: any) => {
              if (!e || !e.phase) return;
              if (e.phase === 'start') actorRunId = `actor-${Date.now()}`;
              const phase = e.phase as string;
              const isEnd = phase === 'done' || phase === 'error' || phase === 'canceled';
              const progress = e.total
                ? Math.round((Number(e.current) || 0) / Number(e.total) * 100)
                : (phase === 'done' || phase === 'canceled' ? 100 : 0);
              upsertFromSnapshot({
                id: actorRunId,
                type: 'actor',
                title: phase === 'start' ? `同步演员信息（${e.total ?? 0} 位）` : '同步演员信息',
                progress: Math.max(0, Math.min(100, progress)),
                status: phase === 'done' ? 2 : phase === 'error' ? 3 : phase === 'canceled' ? 4 : 1,
                running: !isEnd,
                success: phase === 'done',
                message: [e.name ? `「${e.name}」` : '', e.message || ''].filter(Boolean).join('') || '',
                elapsedMs: 0,
              }, 'actor');
              scheduleRefresh(600);
            }));
          }
        } catch { /* 事件缺失时仅靠轮询 */ }
      }
    }
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      refCount--;
      if (refCount > 0) return;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (evtTimer) { clearTimeout(evtTimer); evtTimer = null; }
      for (const off of unsubs) { try { off(); } catch { /* ignore */ } }
      unsubs.length = 0;
    };
  }

  async function loadTasks(): Promise<void> {
    await refresh();
  }

  return {
    // state
    tasks, hiddenKeys, stats, loading, lastError, loaded,
    // computed
    visibleTasks, runningCount, pendingCount, finishedCount, failedCount,
    hasActive, countByKind, activeCountByKind,
    // actions
    refresh, refreshStats, start, cancel, cancelAll, retry, resume,
    clearFinished, remove, restoreHidden, logsOf, loadTasks,
    removeTasks, recoverTasks,
  };
});
