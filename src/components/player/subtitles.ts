/* ============================================================
   subtitles.ts - 内置播放器字幕模块（独立封装）
   ------------------------------------------------------------
   支持：SRT / WebVTT 精确解析；ASS/SSA 尽力解析（取 Dialogue 文本，
   忽略特效标签）。统一输出 { start, end, text } 秒制片段，
   渲染由 VideoPlayer 的 overlay 完成（因此延迟 / 位置 / 字号 / 颜色都可控，
   不受 <track> 原生样式限制）。
   ============================================================ */

export interface SubLine {
  /** 开始秒 */
  start: number;
  /** 结束秒 */
  end: number;
  /** 已并入换行的文本（纯文本，不含标签） */
  text: string;
}

/** `00:01:02,500` / `00:01:02.500` / `0:01:02.5` → 秒 */
function timeToSec(s: string): number {
  const m = s.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/);
  if (!m) return NaN;
  const h = parseInt(m[1] || '0', 10);
  const min = parseInt(m[2], 10);
  const sec = parseInt(m[3], 10);
  const ms = parseInt(m[4].padEnd(3, '0'), 10);
  return h * 3600 + min * 60 + sec + ms / 1000;
}

/** 清理单行文本：去 HTML 标签、ASS 花括号特效、斜杠转义换行 */
function cleanLine(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')          // <i>、<font ...> 等
    .replace(/\{[^}]*\}/g, '')        // ASS {\pos(...)} 特效
    .replace(/\\N|\\n/g, '\n')        // ASS 强制换行
    .replace(/<\/?[^>]*>/g, '')
    .trim();
}

/** SRT：序号行 + `00:00:01,000 --> 00:00:04,000` + 文本 + 空行 */
function parseSrt(content: string): SubLine[] {
  const out: SubLine[] = [];
  const blocks = content.replace(/\r\n/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').filter(l => l.trim() !== '');
    if (!lines.length) continue;
    // 时间行可能不在第一行（有的文件缺序号行），向后找
    const tIdx = lines.findIndex(l => l.includes('-->'));
    if (tIdx < 0) continue;
    const m = lines[tIdx].match(/([0-9:.,]+)\s*-->\s*([0-9:.,]+)/);
    if (!m) continue;
    const start = timeToSec(m[1]);
    const end = timeToSec(m[2]);
    if (isNaN(start) || isNaN(end)) continue;
    const text = lines.slice(tIdx + 1).map(cleanLine).filter(Boolean).join('\n');
    if (text) out.push({ start, end: Math.max(end, start), text });
  }
  return out;
}

/** WebVTT：与 SRT 结构相近，时间用 `.` 分隔毫秒，可能带 cues 设置 */
function parseVtt(content: string): SubLine[] {
  const body = content.replace(/^WEBVTT.*$/m, '');
  return parseSrt(body);
}

/**
 * ASS/SSA 尽力解析：只取 [Events] 的 Dialogue 行。
 * Dialogue 字段序由 Format 行声明，常见为：
 * Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
 */
function parseAss(content: string): SubLine[] {
  const out: SubLine[] = [];
  let fields: string[] = [];
  let textIdx = -1;
  let startIdx = -1;
  let endIdx = -1;
  for (const raw of content.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (/^\[Events\]/i.test(line)) continue;
    const fmt = line.match(/^Format\s*:\s*(.+)$/i);
    if (fmt) {
      fields = fmt[1].split(',').map(s => s.trim());
      startIdx = fields.findIndex(f => /^Start$/i.test(f));
      endIdx = fields.findIndex(f => /^End$/i.test(f));
      textIdx = fields.findIndex(f => /^Text$/i.test(f));
      continue;
    }
    const dlg = line.match(/^Dialogue\s*:\s*(.+)$/i);
    if (!dlg || startIdx < 0 || endIdx < 0 || textIdx < 0) continue;
    // Text 是最后一个字段，本身可能含逗号 → 只按前 n-1 个逗号切
    const parts = dlg[1].split(',');
    if (parts.length <= textIdx) continue;
    const head = parts.slice(0, textIdx);
    const text = parts.slice(textIdx).join(',');
    const start = timeToSec(head[startIdx] || '');
    const end = timeToSec(head[endIdx] || '');
    if (isNaN(start) || isNaN(end)) continue;
    const clean = cleanLine(text);
    if (clean) out.push({ start, end: Math.max(end, start), text: clean });
  }
  return out;
}

/** 按扩展名分发解析；解析失败或无有效行返回 [] */
export function parseSubtitle(content: string, ext: string): SubLine[] {
  const e = (ext || '').toLowerCase().replace(/^\./, '');
  try {
    let list: SubLine[] = [];
    if (e === 'vtt') list = parseVtt(content);
    else if (e === 'ass' || e === 'ssa') list = parseAss(content);
    else list = parseSrt(content); // srt / txt / 未知一律按 SRT 试
    // 按开始时间排序，二分查找更稳
    return list.filter(l => l.text).sort((a, b) => a.start - b.start);
  } catch {
    return [];
  }
}

/** 二分查找当前时间应显示的字幕（无则返回 null） */
export function findSubtitle(list: SubLine[], timeSec: number): SubLine | null {
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = list[mid];
    if (timeSec < s.start) hi = mid - 1;
    else if (timeSec > s.end) lo = mid + 1;
    else return s;
  }
  return null;
}

/** 字幕设置的持久化（localStorage：播放器模块自有键，与其它设置互不干扰） */
export interface SubtitleSettings {
  /** 字幕文件路径（重启后若文件仍在则自动加载） */
  file: string;
  /** 隐藏字幕（加载但不上屏） */
  hide: boolean;
  /** 同步偏移秒：>0 字幕延后，<0 提前 */
  delay: number;
  /** 垂直位置 0(顶部)~100(底部) */
  position: number;
  /** 字号 px */
  fontSize: number;
  /** 字体 CSS family */
  fontFamily: string;
  /** 文字颜色 */
  color: string;
}

export const DEFAULT_SUBTITLE_SETTINGS: SubtitleSettings = {
  file: '',
  hide: false,
  delay: 0,
  position: 88,
  fontSize: 22,
  fontFamily: '默认',
  color: '#ffffff',
};

const LS_KEY = 'jvedio.player.subtitle';

export function loadSubtitleSettings(): SubtitleSettings {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return { ...DEFAULT_SUBTITLE_SETTINGS };
    return { ...DEFAULT_SUBTITLE_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SUBTITLE_SETTINGS };
  }
}

export function saveSubtitleSettings(s: SubtitleSettings): void {
  try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}
