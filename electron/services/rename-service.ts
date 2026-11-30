/* ============================================================
   RenameService - 影片重命名
   对应 03-核心业务功能.md §B8
   ============================================================ */
export interface RenameConfig {
  RemoveTitleSpace: boolean;
  AddRenameTag: boolean;
  OutSplit: string;      // "[null]" 表示不换分隔符
  InSplit: string;
  FormatString: string;  // "{VID} - {Title}" 等模板
  InfoSep: string;
  GenreActorSep: string;
}

export const DEFAULT_RENAME_CONFIG: RenameConfig = {
  RemoveTitleSpace: false,
  AddRenameTag: false,
  OutSplit: '[null]',
  InSplit: '[null]',
  FormatString: '{VID} - {Title}',
  InfoSep: ' ',
  GenreActorSep: ',',
};

/** 模板变量列表：与 WPF 重命名 Tab 的 14 ToggleButton 对齐 */
export const RENAME_VARIABLES = [
  'Title', 'VID', 'Actor', 'VideoType', 'Year', 'Duration',
  'Country', 'Director', 'Tag', 'Genre', 'Label', 'Studio',
  'Rating', 'ReleaseDate', 'Series',
] as const;

export type RenameVariable = typeof RENAME_VARIABLES[number];

export interface RenameVars {
  Title?: string;
  VID?: string;
  Actor?: string | string[];
  VideoType?: string;
  Year?: number | string;
  Duration?: number | string;
  Country?: string;
  Director?: string;
  Tag?: string | string[];
  Genre?: string | string[];
  Label?: string | string[];
  Studio?: string;
  Rating?: number | string;
  ReleaseDate?: string;
  Series?: string;       // 系列（metadata_video.Series）
  Subsection?: string;   // 分段（-cd1 / -cd2）
}

/**
 * 模板替换：把 FormatString 中的 {Var} 替换为真实值
 * 对应 C#: Video.ToFileName()
 */
export function applyRenameTemplate(cfg: Partial<RenameConfig>, vars: RenameVars): string {
  const conf: RenameConfig = { ...DEFAULT_RENAME_CONFIG, ...cfg };
  const resolved: Record<string, string> = {};
  for (const key of RENAME_VARIABLES) {
    const raw = (vars as any)[key];
    let str = Array.isArray(raw) ? raw.join(conf.GenreActorSep) : String(raw ?? '');
    if (conf.RemoveTitleSpace && key === 'Title') str = str.replace(/\s+/g, '');
    if (conf.InSplit !== '[null]' && conf.OutSplit !== '[null]') {
      str = str.split(conf.InSplit).join(conf.OutSplit);
    }
    resolved[key] = str;
  }
  if (vars.Subsection) resolved['Subsection'] = vars.Subsection;
  let out = conf.FormatString || '';
  out = out.replace(/\{(\w+)\}/g, (_, k) => {
    const v = resolved[k];
    return v == null ? '' : v;
  });
  // 清理非法文件名字符
  out = out.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
  if (conf.AddRenameTag) out = `[Jvedio] ${out}`;
  return out;
}

/** 分段视频处理：把 -/_/hd/whole + 数字 提取为 Subsection */
export function detectSubsection(fileNameNoExt: string): string {
  const m = fileNameNoExt.match(/(-|_|cd|-cd|hd|whole)([0-9]{1,2})$/i);
  return m ? `${m[1].toUpperCase()}${m[2]}` : '';
}
