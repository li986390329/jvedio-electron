// 通用 UI 类型（阶段3新增）

export * from './video';
export * from './database';
export * from './actor';
export * from './common';
export * from './enums';

/* ============================================================
   Tab 系统类型（TabItemManager / TabItemEx）
   02-主界面重构.md §B3
   ============================================================ */

export type TabType =
  | 'GeoVideo'       // 全部视频
  | 'GeoStar'        // 收藏（Grade>0）
  | 'GeoRecentPlay'  // 最近观看
  | 'GeoAsso'        // 关联
  | 'GeoActor'       // 演员
  | 'GeoLabel'       // 标签/类型/系列/工作室/导演
  | 'GeoTask';       // 任务

export interface TabItem {
  id: string;            // 唯一id
  type: TabType;
  name: string;          // 显示名称
  icon?: string;         // 图标标识（几何名）
  selected?: boolean;
  pinned?: boolean;
  loading?: boolean;
  geometry?: string;     // SVG path
  /** 附加数据：GeoStar=收藏条件, GeoRecentPlay=最近, GeoLabel=分类(type+value), GeoActor=actorId */
  payload?: Record<string, any>;
  createAt?: number;
}

/* ============================================================
   侧边栏菜单项（VideoSideMenu.xaml）
   02-主界面重构.md §B2
   ============================================================ */

export interface SideNavItem {
  tag: 'All' | 'Favorite' | 'RecentWatch' | 'Actor' | 'Label'
     | 'Genre' | 'Series' | 'Studio' | 'Director';
  label: string;         // 显示文本（AllVideo/Favorites/...）
  icon: string;          // element-plus 图标名（VideoStar/Star/Clock/User/CollectionTag等）
  countKey?: string;     // 计数绑定（AllVideoCount/FavoriteVideoCount...）
  group: 'default' | 'classify';
  /** 点击后打开的 Tab 类型 */
  openTab: TabType;
  /** 额外Tab payload */
  tabPayload?: Record<string, any>;
}

/* ============================================================
   搜索字段（VieModel_VideoList.cs）
   两种形式同时存在：
   - SearchFieldKey：字符串枚举键（路由/IPC 用）
   - SearchField：{key,label,hint,icon} 对象数组（UI 组件用）
   ============================================================ */
export type SearchFieldKey =
  | 'code' | 'title' | 'actor' | 'director' | 'studio'
  | 'publisher' | 'label' | 'series' | 'plot' | 'path';

export interface SearchField {
  key: SearchFieldKey | string;
  label: string;
  /** 搜索框占位提示 */
  hint?: string;
  /** element-plus 图标名 */
  icon?: string;
}

export const SEARCH_FIELDS: SearchField[] = [
  { key: 'code',      label: '番号 / VID',  hint: 'SSNI-001',   icon: 'CreditCard' },
  { key: 'title',     label: '标题',        hint: '中日英匹配', icon: 'Document' },
  { key: 'actor',     label: '演员',        hint: '演员名模糊', icon: 'User' },
  { key: 'director',  label: '导演',        hint: '导演名',     icon: 'EditPen' },
  { key: 'studio',    label: '制作组',      hint: '制作公司',   icon: 'OfficeBuilding' },
  { key: 'publisher', label: '发行商',      hint: '发行公司',   icon: 'Briefcase' },
  { key: 'label',     label: '标签',        hint: '自定义标签', icon: 'CollectionTag' },
  { key: 'series',    label: '系列',        hint: '所属系列',   icon: 'Link' },
  { key: 'plot',      label: '剧情简介',    hint: '全文搜索',   icon: 'Reading' },
  { key: 'path',      label: '文件路径',    hint: '路径包含',   icon: 'FolderOpened' },
];

/* ============================================================
   排序字段（VieModel_VideoList.cs SortDict + 扩展）
   ============================================================ */
export type SortFieldKey =
  | 'default' | 'release' | 'id' | 'rating' | 'hits' | 'duration'
  | 'filesize' | 'actorCount' | 'title' | 'random'
  | 'VID' | 'Grade' | 'Size' | 'LastScanDate' | 'FirstScanDate'
  | 'ViewCount' | 'ReleaseDate';

export interface SortField {
  key: SortFieldKey | string;
  label: string;
  /** 可选：对应数据库排序字段（IPC 直接下发） */
  sqlField?: string;
}

export const SORT_FIELDS: SortField[] = [
  { key: 'default',    label: '默认排序（番号）',  sqlField: 'v.VID DESC' },
  { key: 'release',    label: '发行日期（倒序）',  sqlField: 'm.ReleaseDate DESC' },
  { key: 'id',         label: '录入 ID',           sqlField: 'm.DataID' },
  { key: 'rating',     label: '评分（高→低）',     sqlField: 'm.Rating DESC' },
  { key: 'hits',       label: '热度/观看数',       sqlField: 'm.ViewCount DESC' },
  { key: 'duration',   label: '时长',              sqlField: 'm.Duration' },
  { key: 'filesize',   label: '文件大小',          sqlField: 'm.Size DESC' },
  { key: 'actorCount', label: '演员数量',          sqlField: 'm.DataID' },
  { key: 'title',      label: '标题（拼音/字母）', sqlField: 'm.Title' },
  { key: 'random',     label: '随机排序',          sqlField: 'RANDOM()' },
];

/* ============================================================
   视图模式：4 种（对齐 VideoToolbar.vue）
   ============================================================ */
export type VideoViewMode = 'grid' | 'compact-grid' | 'list' | 'timeline';
export const VIDEO_VIEW_MODES: { key: VideoViewMode; label: string; icon: string }[] = [
  { key: 'grid',         label: '网格视图',   icon: 'Grid' },
  { key: 'compact-grid', label: '紧凑网格',   icon: 'Menu' },
  { key: 'list',         label: '列表视图',   icon: 'Tickets' },
  { key: 'timeline',     label: '时间线',     icon: 'Clock' },
];

export type ShowImageMode = 1 | 2 | 3 | 4;  // 向后兼容
export const VIEW_MODES: { key: ShowImageMode; label: string; icon: string }[] = [
  { key: 1, label: '海报视图',   icon: 'Grid' },
  { key: 2, label: '缩略图视图', icon: 'Picture' },
  { key: 3, label: '表格视图',   icon: 'List' },
  { key: 4, label: 'GIF视图',    icon: 'Film' },
];

/* ============================================================
   StatusChip 主题色
   ============================================================ */
export type StatusChipColor = 'default' | 'primary' | 'success' | 'warning' | 'info' | 'danger';

/* ============================================================
   VideoItemDetail：UI 展平后的视频卡片/列表视图模型（简化别名）
   兼容 Video.ts Video/MetadataVideo 字段 + 运行时增强
   ============================================================ */
export interface VideoItemDetail {
  /** 唯一 ID（= metadata.DataID） */
  Id: number;
  DataID?: number;
  /** 番号（旧 VID） */
  Code?: string;
  VID?: string;
  Title?: string;
  Title2?: string;
  /** 大缩略图 URL（海报 3:4） */
  BigPicUrl?: string;
  /** 小缩略图 URL（列表 52x70） */
  SmallPicUrl?: string;
  /** 演员姓名数组 */
  ActorList: string[];
  /** 导演 */
  Director?: string;
  /** 工作室/制作公司 */
  Studio?: string;
  /** 发行商 */
  Publisher?: string;
  /** 类型/流派 */
  GenreList: string[];
  /** 系列 */
  Series?: string;
  /** 标签（tagstamp 名称） */
  LabelList?: string[];
  /** 刮削评分 0~10 */
  Rating?: number;
  /** 用户评分 0~5 */
  Grade?: number;
  /** 用户是否收藏（本地） */
  IsFavorite?: boolean;
  /** 是否已观看 */
  Watched?: boolean;
  /** 播放进度 % */
  Progress?: number;
  /** 文件大小 (字节) */
  Size?: number;
  /** 时长 (分钟) */
  Duration?: number;
  /** 发行日期（YYYYMMDD 数字 或 YYYY-MM-DD 串 或 unix ms） */
  ReleaseDate?: number | string;
  ReleaseYear?: number;
  /** 本地播放路径（可选） */
  Path?: string;
  /** 子类型（0=有码/1=无码/...） */
  VideoType?: number;
  /** 中文字幕标记（标签 TAG_ID_TRANSLATED 存在即 true） */
  HasSubtitleCn?: boolean;
  /** HD 标记 */
  IsHD?: boolean;
  ViewCount?: number;
  CreateDate?: string;
  /** 磁链数（用于"带磁链"戳） */
  MagnetCount?: number;
  /** 是否标记为「不需要同步」（扫描新增会跳过 HideSync=1 的影片） */
  HideSync?: number;
  /** 原始行数据（便于回传 IPC） */
  raw?: Record<string, any>;
}

/** 视频筛选条件（VieModel_VideoList + VideoToolbar 导出） */
export interface VideoFilterState {
  keyword: string;
  searchField: SearchFieldKey;
  sort: SortFieldKey;
  asc: boolean;
  watched: 'all' | 'watched' | 'unwatched' | null;
  fav: 'all' | 'only' | 'not' | null;
  rating: string | null; // e.g. "7-9"
  actorId: number | null;
  favoriteOnly: boolean;
  // 分类筛选（类型/系列/工作室/导演/标签）
  classify: string | null;
  classifyValue: string | null;
  // 刮削信息筛选：'scraped'=有刮削信息 / 'unscraped'=无刮削信息 / 'all' 或 null=全部
  scraped: 'all' | 'scraped' | 'unscraped' | null;
  page: number;
  pageSize: number;
}

