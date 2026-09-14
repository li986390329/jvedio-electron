/* ============================================================
   主题（深浅模式 + 主题色）工具
   ------------------------------------------------------------
   - 主题色通过 <html data-accent="..."> 生效，配色见 src/styles/theme.css
   - 选择结果存 localStorage，并**同步**在挂载前应用，避免首屏闪一下默认深色
   ============================================================ */

export type ThemeMode = 'dark' | 'light';
export type ThemeAccent = 'blue' | 'green' | 'purple' | 'orange' | 'cyan' | 'rose';

export interface AccentOption {
  key: ThemeAccent;
  label: string;
  /** 主题色原色（用于色板小圆点展示） */
  color: string;
}

export const THEME_ACCENTS: AccentOption[] = [
  { key: 'blue',   label: '经典蓝', color: '#409EFF' },
  { key: 'green',  label: '青翠绿', color: '#22A06B' },
  { key: 'purple', label: '优雅紫', color: '#9B5DE5' },
  { key: 'orange', label: '活力橙', color: '#E07C4A' },
  { key: 'cyan',   label: '碧海青', color: '#00A3C4' },
  { key: 'rose',   label: '玫瑰粉', color: '#E8547C' },
];

const ACCENT_KEYS: ThemeAccent[] = THEME_ACCENTS.map(a => a.key);
const STORAGE_KEY = 'jvedio.theme';

export function isAccent(v: unknown): v is ThemeAccent {
  return typeof v === 'string' && (ACCENT_KEYS as string[]).includes(v);
}

export interface StoredTheme {
  dark: boolean;
  accent: ThemeAccent;
}

/** 读取已保存主题（无记录时返回默认：深色 + 经典蓝） */
export function readStoredTheme(): StoredTheme {
  const fallback: StoredTheme = { dark: true, accent: 'blue' };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw);
    return {
      dark: typeof p?.dark === 'boolean' ? p.dark : fallback.dark,
      accent: isAccent(p?.accent) ? p.accent : fallback.accent,
    };
  } catch {
    return fallback;
  }
}

export function writeStoredTheme(dark: boolean, accent: ThemeAccent): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ dark, accent }));
  } catch { /* 隐私模式等场景忽略 */ }
}

/** 把主题写到 <html> 上：dark 类 + data-accent 属性，并同步原生标题栏配色 */
export function applyThemeToDom(dark: boolean, accent: ThemeAccent): void {
  const root = document.documentElement;
  root.classList.toggle('dark', dark);
  root.setAttribute('data-accent', accent);
  try {
    window.api?.window?.setTitleBarOverlay?.(dark);
  } catch { /* ignore */ }
}
