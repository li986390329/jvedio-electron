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
  | 'GeoTask'        // 任务
  | 'GeoDiscover';   // 发现（在线榜单：演员排行榜/高评价/新发行）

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
     | 'Genre' | 'Series' | 'Studio' | 'Director'
     | 'ActorRank' | 'BestRated' | 'NewRelease' | 'JavDb'
     /** 自定义清单：tag 形如 List:{清单名}（清单是用户随时增删的动态分组） */
     | (string & {});
  label: string;         // 显示文本（AllVideo/Favorites/...）
  icon: string;          // element-plus 图标名（VideoStar/Star/Clock/User/CollectionTag等）
  countKey?: string;     // 计数绑定（AllVideoCount/FavoriteVideoCount...）
  group: 'default' | 'classify' | 'discover' | 'list';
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
  /** 用户评分区间：'0-2' 形式；'0' = 未评分；null = 全部 */
  rating: string | null; // e.g. "4-5"
  actorId: number | null;
  favoriteOnly: boolean;
  /** 视频类型：1=无码 2=有码 3=欧美；null=全部 */
  videoType: number | null;
  /** 发行年份区间（含边界） */
  yearFrom: number | null;
  yearTo: number | null;
  /**
   * 发行月份（配合 yearFrom/yearTo 使用，1~12；null = 该端不限制到月）。
   * 「不限月」时下界按 1 月、上界按 12 月参与比较，于是只填年份仍是整年筛选。
   */
  monthFrom: number | null;
  monthTo: number | null;
  /** 时长区间（分钟，含边界） */
  durationFrom: number | null;
  durationTo: number | null;
  /** 文件大小区间（MB，含边界） */
  sizeFrom: number | null;
  sizeTo: number | null;
  // 分类筛选（类型/系列/工作室/导演/标签）
  classify: string | null;
  classifyValue: string | null;
  /** 自定义清单名（custom_list.ListName）：侧栏「我的清单」点进来时的筛选 */
  listName: string | null;
  // 刮削信息筛选：'scraped'=有刮削信息 / 'unscraped'=无刮削信息 / 'all' 或 null=全部
  scraped: 'all' | 'scraped' | 'unscraped' | null;
  page: number;
  pageSize: number;
}

/* ============================================================
   发现栏目（侧栏「发现」→ 演员排行榜 / 高评价 / 新发行）
   数据来自 JavLibrary 榜单页，由主进程 discovery-service 抓取+解析
   ============================================================ */

/** 发现栏目子栏目：演员排行榜 / 高评价 / 新发行 / JavDB（内嵌网页） */
export type DiscoverKind = 'actorRanking' | 'bestRated' | 'newRelease' | 'javdb';

/** 榜单条目通用返回结构 */
export interface DiscoveryPayload<T> {
  /** 榜单标题（页面 .boxtitle，如「最受欢迎演员」） */
  title: string;
  /** 数据来源页地址 */
  sourceUrl: string;
  /** 内容获取时间（epoch ms） */
  fetchedAt: number;
  /** 内容获取时间（可读文本 YYYY-MM-DD HH:mm:ss） */
  fetchedAtText: string;
  /** true=来自缓存/降级；false=本次实时抓取 */
  fromCache: boolean;
  /** 网络失败降级给出旧数据 */
  stale?: boolean;
  /** 降级原因 */
  error?: string;
  list: T[];
  /** 影片榜单：当前筛选模式（上个月 / 全部） */
  mode?: 'month' | 'all';
  /** 影片榜单：模式显示名（页面 select 文本） */
  modeLabel?: string;
  /** 影片榜单：可选模式 */
  modes?: { value: 'month' | 'all'; label: string }[];
  /** 影片榜单：当前页码 / 总页数 */
  page?: number;
  pageCount?: number;
}

/** 影片榜单条目（高评价 / 新发行通用） */
export interface VideoRankItem {
  /** 名次（跨页累计） */
  rank: number;
  /** 站内影片 ID（详情页文件名） */
  videoId: string;
  /** 番号 */
  vid: string;
  /** 标题 */
  title: string;
  /** 封面远程地址 */
  coverUrl: string;
  /** 封面备用地址（img@onerror 的镜像，主图被墙时兜底） */
  coverFallbackUrl: string;
  /** 详情页地址 */
  detailUrl: string;
  /** 本地库中是否已存在 */
  inLibrary?: boolean;
  /** 命中本地库时的 DataID */
  dataId?: number;
  /** 本地封面路径（已入库且本地有图时回填） */
  localCoverPath?: string;
}

/* ========== 影片详情（应用内查看，替代跳转浏览器） ==========
   由主进程 discovery-service 抓取 /cn/<videoid>.html 后解析 */

/** 预览图：thumb=列表缩略图，full=点击后的大图 */
export interface VideoDetailThumb {
  thumb: string;
  full: string;
}

/** 演员条目 */
export interface VideoDetailCast {
  name: string;
  /** JavLibrary 星级 ID */
  starId: string;
  /** 演员详情页地址 */
  starUrl: string;
  /** 本地头像绝对路径（本地库优先） */
  localAvatarPath?: string;
  /** 本地库演员 ID（不在库中为 0） */
  actorId?: number;
  /** 是否已存在于本地演员库 */
  inLibrary?: boolean;
}

/** 从评论区抽出的链接（下载 / 在线预览 / 磁力） */
export interface VideoDetailLink {
  /** 真实地址（redirect.php 已解包） */
  url: string;
  /** 页面上原始的 href */
  rawUrl: string;
  /** 链接标题（锚文本，过长截断） */
  title: string;
  /** 域名（去 www） */
  host: string;
  /** download=网盘/下载页 / preview=在线预览视频 / magnet=磁力链 */
  kind: 'download' | 'preview' | 'magnet';
  /** 出自哪条评论（作者名） */
  from?: string;
  /** 评论时间 */
  date?: string;
}

/**
 * 评论正文片段
 * 评论原文是 bbcode（[url=https://…]點擊進入下載[/url]），
 * 拆成片段后「點擊進入下載」才是可点链接，而不是被洗掉标签的一句纯文字。
 */
export interface VideoDetailCommentSegment {
  /** text=普通文字 / link=可点击链接 */
  type: 'text' | 'link';
  /** 显示文字（link 时为锚文本） */
  text: string;
  /** link 片段的真实地址（redirect.php 已解包） */
  url?: string;
}

/** 用户评论 */
export interface VideoDetailComment {
  id: string;
  user: string;
  /** 评分 0~10（0=未评分） */
  rating: number;
  /** 纯文本（兼容用；渲染请用 segments） */
  text: string;
  /** 正文片段（含可点击链接） */
  segments: VideoDetailCommentSegment[];
  date: string;
  scoreUp: number;
  scoreDown: number;
}

/** 影片详情 */
export interface VideoDetail {
  /** 站内影片 ID（详情页文件名） */
  videoId: string;
  /** 番号 */
  vid: string;
  /** 标题（已剥离番号前缀） */
  title: string;
  /** 封面主图 */
  coverUrl: string;
  /** 封面兜底图（镜像） */
  coverFallbackUrl: string;
  /** 发行日期 YYYY-MM-DD */
  releaseDate: string;
  /** 时长（分钟，0=未知） */
  duration: number;
  director: string;
  /** 制作商 */
  maker: string;
  /** 发行商 */
  label: string;
  /** 评分 0~10 */
  rating: number;
  genres: string[];
  cast: VideoDetailCast[];
  /** 预览图（样本截图） */
  thumbs: VideoDetailThumb[];
  /** 下载 / 预览链接 */
  links: VideoDetailLink[];
  comments: VideoDetailComment[];
  /** 想要 / 看过 / 拥有 人数 */
  wanted: number;
  watched: number;
  owned: number;
  /** 详情页地址 */
  sourceUrl: string;
  /** 本地库中是否已存在该番号 */
  inLibrary?: boolean;
  /** 命中本地库时的 DataID */
  dataId?: number;
  /** 本地封面路径 */
  localCoverPath?: string;
}

/** 详情返回结构（与榜单一致的「获取时间 / 缓存 / 降级」标记） */
export interface VideoDetailPayload {
  detail: VideoDetail;
  /** 内容获取时间（epoch ms） */
  fetchedAt: number;
  /** 内容获取时间（可读文本） */
  fetchedAtText: string;
  /** true=来自缓存/降级；false=本次实时抓取 */
  fromCache: boolean;
  /** 网络失败后降级给出旧数据 */
  stale?: boolean;
  /** 降级原因 */
  error?: string;
}

/* ========== 演员作品页（/cn/vl_star.php?s=xxxx） ==========
   榜单卡片点「全部作品」后在应用内展示；点击作品走影片详情面板 */

/** 作品页筛选：comments=有评论的影片（站点默认） / all=所有的影片 */
export type ActorWorksMode = 'comments' | 'all';

export interface ActorWorksPayload {
  /** 页面标题（如「林芽依 所演出的影片」） */
  title: string;
  /** 来源页地址 */
  sourceUrl: string;
  fetchedAt: number;
  fetchedAtText: string;
  /** true=来自缓存/降级 */
  fromCache: boolean;
  /** 网络失败后降级给出旧数据 */
  stale?: boolean;
  /** 降级原因 */
  error?: string;
  mode: ActorWorksMode;
  modeLabel: string;
  modes: { value: ActorWorksMode; label: string }[];
  /** 当前页码 / 总页数 */
  page: number;
  pageCount: number;
  /** 演员名 */
  actorName: string;
  /** JavLibrary 星级 ID */
  starId: string;
  /** 作品列表（与影片榜单同构） */
  list: VideoRankItem[];
}

/** 演员排行榜条目（/cn/star_mostfav.php） */
export interface ActorRankItem {
  /** 名次，1 起 */
  rank: number;
  /** JavLibrary 星级 ID（vl_star.php?s=xxxx） */
  starId: string;
  /** 演员名 */
  name: string;
  /** 头像绝对地址 */
  avatarUrl: string;
  /** 该演员的 JavLibrary 详情页 */
  starUrl: string;
  /** 排名趋势：up=上升 / down=下降 / flat=持平 */
  trend: 'up' | 'down' | 'flat';
  /** 本地头像绝对路径（本地库 ImagePath 或已缓存文件）；为空表示本地没有 */
  localAvatarPath?: string;
  /** 本地库演员 ID（不在库中为 0） */
  actorId?: number;
  /** 是否已存在于本地演员库 */
  inLibrary?: boolean;
}

