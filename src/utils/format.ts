// format.ts：展示层格式化的唯一真源。
//
// 背景：扫描前 `formatSize` / `formatDate` / 秒→时分秒 / basename 在 12 个组件里
// 各写了一份，且行为有细微差异（同一个体积在不同页面会出现「500 MB」和
// 「500.0 MB」；同一段时长出现「66 分 40 秒」和「1 时 6 分」）。
// 这里把它们收口成一组纯函数，调用方通过 options 显式表达差异，而不是各自复制一份。
//
// 约定：全部为纯函数，不依赖 Vue / DOM / IPC，可直接单测。

const KiB = 1024;
const MiB = 1024 * 1024;
const GiB = 1024 * 1024 * 1024;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 当前时间的 HH:MM:SS（用于面板里的日志时间戳） */
export function nowClock(d: Date = new Date()): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/* ---------------- 体积 ---------------- */

export interface BytesOptions {
  /** 空值 / 0 时显示什么，默认 '—' */
  fallback?: string;
  /** MB 档的小数位，默认 1（压缩面板历来用 0，保留该差异靠这个参数） */
  mbDigits?: 0 | 1 | 2;
}

/**
 * 字节 → 人类可读。
 * 分档：B → KB（0 位）→ MB（mbDigits 位）→ GB（2 位）。
 * 上界不封顶到 TB：单部影片与目录体积实际不会到那个量级，加了也只会让阈值判断变复杂。
 */
export function formatBytes(b?: number | null, opts: BytesOptions = {}): string {
  const fallback = opts.fallback ?? '—';
  const n = Number(b || 0);
  if (!n || !Number.isFinite(n) || n < 0) return fallback;
  if (n < KiB) return `${n} B`;
  if (n < MiB) return `${(n / KiB).toFixed(0)} KB`;
  if (n < GiB) return `${(n / MiB).toFixed(opts.mbDigits ?? 1)} MB`;
  return `${(n / GiB).toFixed(2)} GB`;
}

/* ---------------- 时长（秒 → 时钟） ---------------- */

/**
 * auto   —— 有小时才带：`1:02:03` / `02:03`
 * always —— 恒 `01:02:03`（时间轴刻度用，宽度必须固定否则会左右跳动）
 * never  —— 恒 `62:03`，不进位到小时（卡片续播提示沿用旧行为）
 */
export type ClockMode = 'auto' | 'always' | 'never';

export function formatClock(sec?: number | null, mode: ClockMode = 'auto'): string {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (mode === 'never') return `${pad2(m + h * 60)}:${pad2(ss)}`;
  if (mode === 'always') return `${pad2(h)}:${pad2(m)}:${pad2(ss)}`;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(ss)}` : `${pad2(m)}:${pad2(ss)}`;
}

export interface ElapsedOptions {
  /** cn：`3 秒` / `2 分 5 秒` / `1 时 6 分`；compact：`12s` / `3m20s` */
  style?: 'cn' | 'compact';
  /** 是否升到「时」档，默认 true；传 false 则最长只到「分」 */
  hours?: boolean;
}

/** 秒 → 经过时长文本（不是时钟刻度，是「耗时/时长」语义） */
export function formatElapsed(sec?: number | null, opts: ElapsedOptions = {}): string {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (opts.style === 'compact') {
    if (s < 60) return `${s}s`;
    return `${Math.floor(s / 60)}m${s % 60}s`;
  }
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (opts.hours === false || m < 60) return `${m} 分 ${rs} 秒`;
  return `${Math.floor(m / 60)} 时 ${m % 60} 分`;
}

/* ---------------- 日期 ---------------- */

/**
 * 库里日期有三种形态：8 位数字（20240101）、毫秒时间戳、ISO/「YYYY-MM-DD HH:mm:ss」串。
 * 统一输出 YYYY-MM-DD；无法解析时退回原串前 10 位（至少不会展示出 `1704067200` 这种脏值）。
 */
export function formatDate(v?: number | string | null): string {
  if (v == null) return '';
  const s = String(v).trim();
  if (!s) return '';
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const dt = new Date(Number(v));
  if (!Number.isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  return s.slice(0, 10);
}

/** 完整时间 → `MM-DD HH:mm`（分组标签已经承担了年份，行内不重复） */
export function formatDateTime(v?: string | null): string {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (s.length >= 16 && !s.includes('T')) return s.slice(5, 16);
  const dt = new Date(s);
  if (Number.isNaN(dt.getTime())) return s.slice(0, 16);
  return `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

/**
 * 内容获取时间 → 紧凑可读（发现栏目「获取于 …」统一用它）。
 * 规则：
 *  - 秒对「数据几号抓的」没有意义，砍掉，只到分钟；
 *  - 本年度省略年份（顶部本就处在同一年上下文里），跨年才补 `YYYY-` 避免歧义；
 *  - 接受 epoch ms（payload.fetchedAt）或主进程的可读串 `YYYY-MM-DD HH:mm:ss`，
 *    兼容两种数据源，省去各调用点自己判断类型。
 */
export function formatFetchAt(v?: number | string | null): string {
  if (v == null || v === '') return '';
  let dt: Date;
  if (typeof v === 'number') {
    dt = new Date(v);
  } else {
    const s = String(v).trim();
    if (!s) return '';
    // 主进程可读串 'YYYY-MM-DD HH:mm:ss'：解析成本地时间，避免 new Date('YYYY-MM-DD HH:mm:ss') 的浏览器差异
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (m) {
      dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
    } else {
      dt = new Date(s);
    }
  }
  if (Number.isNaN(dt.getTime())) return '';
  const md = `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  return dt.getFullYear() === new Date().getFullYear() ? md : `${dt.getFullYear()}-${md}`;
}

/** 播放记录分组标签：今天 / 昨天 / 最近 7 天 / M 月 / YYYY 年 */
export function formatDayGroup(d?: string | null): string {
  const day = String(d ?? '').slice(0, 10);
  if (!day) return '未知时间';
  const ymd = (dt: Date): string =>
    `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  const now = new Date();
  if (day === ymd(now)) return '今天';
  if (day === ymd(new Date(now.getTime() - 86400000))) return '昨天';
  if (day > ymd(new Date(now.getTime() - 7 * 86400000))) return '最近 7 天';
  if (day.slice(0, 4) === String(now.getFullYear())) return `${Number(day.slice(5, 7))} 月`;
  return `${day.slice(0, 4)} 年`;
}

/* ---------------- 路径与名字 ---------------- */

/** 路径 → 文件名（Windows 与 POSIX 分隔符都认） */
export function basename(p?: string | null): string {
  return String(p ?? '').split(/[\\/]/).pop() || '';
}

/** 路径 → 文件名去掉扩展名（未刮削影片用它兜底当标题） */
export function fileStem(p?: string | null): string {
  return basename(p).replace(/\.[^.]+$/, '');
}

/** 首字占位。用 Array.from 而非 [0]，否则日文 / emoji 的代理对会被切成半个字符 */
export function initials(name?: string | null): string {
  const t = String(name ?? '').trim();
  if (!t) return '?';
  return String(Array.from(t)[0] || '?').toUpperCase();
}
