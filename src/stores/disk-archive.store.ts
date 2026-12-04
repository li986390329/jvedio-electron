// disk-archive.store.ts —— 磁盘归档：影片清单 / 归档计划 / 执行进度
// 进度订阅放在 store 级（应用生命周期一次），面板反复挂卸不丢事件；
// 目标目录与选项持久化到 localStorage（用户不必每次重选）。
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type {
  ArchiveExecuteResult, ArchiveFilmRow, ArchiveOptions, ArchivePlanDTO, ArchiveProgress,
} from '@/types';

const PREF_KEY = 'diskArchive.pref.v1';

const DEFAULT_OPTIONS: ArchiveOptions = {
  targetDir: '',
  /** 默认按女优归类（本 tab 的核心价值就是「按体系整理」），老配置见下方迁移 */
  dirTemplate: '{Actor}/{VID}',
  nameTemplate: '{VID}',
  includeSubtitles: true,
  includeNfo: true,
  includeImageDirs: true,
  cleanEmptySourceDirs: false,
  migratePlayback: true,
};

/** 持久化键白名单：savePref 会把 groupBy 一起写进同一根键，读回时必须剔除，
 *  否则 options.value 混入 groupBy → archive:plan 的 ALLOWED_OPTIONS 白名单拒绝。 */
const OPTION_KEYS = [
  'targetDir', 'dirTemplate', 'nameTemplate', 'subFolderPerFilm',
  'includeSubtitles', 'includeNfo', 'includeImageDirs',
  'cleanEmptySourceDirs', 'migratePlayback',
] as const;

function loadPref(): Partial<ArchiveOptions> {
  try {
    const raw = JSON.parse(localStorage.getItem(PREF_KEY) || '{}') || {};
    const out: Record<string, any> = {};
    for (const k of OPTION_KEYS) if (raw[k] !== undefined) out[k] = raw[k];
    return out as Partial<ArchiveOptions>;
  } catch { return {}; }
}

/** 旧配置迁移：只有 subFolderPerFilm 没有 dirTemplate 时 → 等价模板（行为不变） */
function migrateOptions(raw: Partial<ArchiveOptions>): Partial<ArchiveOptions> {
  if (raw.dirTemplate === undefined && raw.subFolderPerFilm !== undefined) {
    raw.dirTemplate = raw.subFolderPerFilm ? '{VID}' : '';
  }
  return raw;
}

/** 分组维度（选片视角）：用户按什么实体浏览/勾选 —— 与归档方案（目标结构）联动 */
export type ArchiveGroupBy = 'actor' | 'series' | 'genre' | 'year' | 'letter';

const DIMENSION_PRESETS: Record<ArchiveGroupBy, string> = {
  actor: '{Actor}/{VID}',
  series: '{Series}/{VID}',
  genre: '{Genre}/{VID}',
  year: '{Year}/{VID}',
  letter: '{FirstLetter}/{VID}',
};

/** 选片视角持久化（与归档选项同一根键，分字段存） */
interface GroupPref { groupBy?: ArchiveGroupBy }

function loadGroupPref(): GroupPref {
  try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}') || {}; } catch { return {}; }
}

export const useDiskArchiveStore = defineStore('disk-archive', () => {
  const pref = loadPref();
  const films = ref<ArchiveFilmRow[]>([]);
  const loading = ref(false);
  const error = ref('');
  const planning = ref(false);
  const executing = ref(false);
  const plan = ref<ArchivePlanDTO | null>(null);
  const planError = ref('');
  const progress = ref<ArchiveProgress | null>(null);
  const lastResult = ref<ArchiveExecuteResult | null>(null);
  const lastError = ref('');

  /** 目标目录与选项：localStorage 持久化（上次怎么配，这次还怎么配） */
  const targetDir = ref(String(pref.targetDir || ''));
  const options = ref<ArchiveOptions>({ ...DEFAULT_OPTIONS, ...migrateOptions(pref), targetDir: targetDir.value });
  /** 分组维度：默认按女优（选片视角 = 用户脑子里「我有哪些女优的片子」） */
  const groupPref = loadGroupPref();
  const groupBy = ref<ArchiveGroupBy>(groupPref.groupBy || 'actor');

  function savePref(): void {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({ ...options.value, groupBy: groupBy.value }));
    } catch { /* ignore */ }
  }
  function setTargetDir(dir: string): void {
    targetDir.value = dir;
    options.value = { ...options.value, targetDir: dir };
    savePref();
  }
  function patchOptions(patch: Partial<ArchiveOptions>): void {
    options.value = { ...options.value, ...patch, targetDir: targetDir.value };
    savePref();
  }
  /**
   * 切换选片维度：目标结构自动联动到对应方案
   * （按系列挑 → 默认按系列归，符合「我按什么想，就按什么归」的直觉）。
   */
  function setGroupBy(v: ArchiveGroupBy): void {
    groupBy.value = v;
    const preset = DIMENSION_PRESETS[v];
    if (preset) options.value = { ...options.value, dirTemplate: preset, targetDir: targetDir.value };
    savePref();
  }

  async function load(dbId: number, force = false): Promise<void> {
    if (!hasApi()) return;
    if (!force && films.value.length) return;
    loading.value = true;
    error.value = '';
    const r = await window.api.archive.list({ dbId });
    loading.value = false;
    if (!r.ok || !r.data) { error.value = r.error || '获取影片清单失败'; return; }
    films.value = r.data.films;
  }

  /** 生成归档计划：dataIds 为空 = 全库 */
  async function makePlan(dbId: number, dataIds: number[]): Promise<boolean> {
    if (!hasApi() || !options.value.targetDir) return false;
    planning.value = true;
    planError.value = '';
    const o = options.value;
    // 显式构造白名单字段，杜绝任何非 ArchiveOptions 的键（如 groupBy）漏进 IPC 参数
    const r = await window.api.archive.plan({
      dbId, dataIds,
      options: {
        targetDir: targetDir.value,
        dirTemplate: o.dirTemplate, nameTemplate: o.nameTemplate,
        includeSubtitles: o.includeSubtitles, includeNfo: o.includeNfo,
        includeImageDirs: o.includeImageDirs, cleanEmptySourceDirs: o.cleanEmptySourceDirs,
        migratePlayback: o.migratePlayback,
      },
    });
    planning.value = false;
    if (!r.ok || !r.data) { planError.value = r.error || '生成归档计划失败'; return false; }
    plan.value = r.data;
    return true;
  }

  async function execute(planId: string): Promise<void> {
    if (!hasApi()) return;
    lastError.value = '';
    lastResult.value = null;
    const r = await window.api.archive.execute({ planId });
    if (!r.ok || !r.data) {
      lastError.value = r.error || '启动归档任务失败';
      executing.value = false;
      return;
    }
    // 受理成功立即置执行态：首个进度事件到达前 mode 必须已切走，
    // 否则计划页的「执行归档」按钮可被连点两次（第二次被 isRunning 拒掉且无处显示）
    executing.value = true;
  }

  function resetPlan(): void {
    plan.value = null;
    planError.value = '';
    progress.value = null;
    lastResult.value = null;
    lastError.value = '';
  }

  const running = computed(() => executing.value || (!!progress.value && progress.value.progress < 100));

  // ---- 进度订阅：store 级一次绑定，面板挂卸不影响 ----
  if (hasApi()) {
    window.api.archive.onProgress((p) => {
      progress.value = p;
      if (p.phase === 'move' && p.progress >= 0) executing.value = true;
    });
    window.api.archive.onComplete((r) => {
      executing.value = false;
      progress.value = null;
      if (r.ok && r.result) {
        lastResult.value = r.result;
        // 归档改变了影片路径，但【绝不能在这里清空 films】：
        // 「返回清单」切回 list 时若 films 为空，StateBlock 先渲染空态；
        // 一旦重载稍慢或失败，用户就看到「左侧类别列表没有任何内容」。
        // 保留旧清单兜底，由面板 backToList() 强制 reload 覆盖为最新路径。
      } else {
        lastError.value = r.error || '归档任务异常结束';
      }
    });
  }
  function hasApi(): boolean { return typeof window !== 'undefined' && !!window.api?.archive; }

  return {
    films, loading, error,
    planning, plan, planError,
    executing, progress, lastResult, lastError, running,
    targetDir, options, groupBy, setGroupBy,
    setTargetDir, patchOptions, load, makePlan, execute, resetPlan,
  };
});
