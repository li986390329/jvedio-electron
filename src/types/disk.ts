/**
 * 磁盘分析 DTO
 *
 * 数据口径：主进程按 metadata.Path / metadata_video.SubSection 逐个 fs.stat，
 * 得到「当前真实占用」；metadata.Size 仅作为入库快照保留，用来提示统计漂移。
 * 评分沿用全应用统一口径：Rating(0~10) >5 折半，否则回退 Grade(0~5)。
 */

export interface DiskAnalyzeParams {
  dbId: number;
  /** 并发刷新时用于淘汰旧请求；旧请求在主进程也会被中止 */
  requestId?: string;
}

export type DiskRatingSource = 'rating' | 'grade' | 'none';

export interface DiskAnalyzeItem {
  dataId: number;
  title: string;
  vid: string;
  /** 首选路径（metadata.Path），分段影片为第一段 */
  path: string;
  /** 参与统计与删除的全部文件（含分段） */
  paths: string[];
  /** 实际存在的文件总字节数；缺失文件计 0 */
  size: number;
  /** 入库时记录的 Size 快照 */
  dbSize: number;
  /** 统一后的 0~5 星评分 */
  rating: number;
  ratingRaw: number;
  gradeRaw: number;
  ratingSource: DiskRatingSource;
  favorite: boolean;
  duration: number;
  releaseDate: string;
  /** ImageUrls JSON 原文，渲染层用 parseImageUrls/thumbUrl 取缩略图 */
  imageUrls: string;
  /** 主路径不存在 */
  missing: boolean;
  /** 分段文件里有缺失项 */
  partialMissing: boolean;
  fileCount: number;
  isSubSection: boolean;
  /** 体积 × 低分权重：用于「可释放优先」排序，缺失文件为 0 */
  wasteScore: number;
}

export interface DiskBucket {
  key: string;
  label: string;
  bytes: number;
  count: number;
}

export interface DiskDirStat {
  dir: string;
  bytes: number;
  count: number;
}

export interface DiskAnalyzeSummary {
  /** 实际存在的影片文件总字节数 */
  totalBytes: number;
  /** 缺失文件按入库快照估算的字节数（提醒重新扫描，不计入 totalBytes） */
  missingBytes: number;
  /** metadata.Size 快照总和，用于对比 */
  dbBytes: number;
  fileCount: number;
  movieCount: number;
  missingCount: number;
  staleCount: number;
  /** 评分 ≤2 或未评分的影片数 / 占用 */
  lowRatedCount: number;
  lowRatedBytes: number;
  /** 单部 ≥10GB 的影片数 */
  hugeCount: number;
  averageBytes: number;
  largestBytes: number;
  sizeBuckets: DiskBucket[];
  ratingBuckets: DiskBucket[];
  topDirs: DiskDirStat[];
}

export interface DiskAnalyzeDTO {
  dbId: number;
  /** YYYY-MM-DD HH:mm:ss（本地时间） */
  generatedAt: string;
  items: DiskAnalyzeItem[];
  summary: DiskAnalyzeSummary;
  /** 超过主进程返回上限时截断，前端需提示 */
  truncated: boolean;
}

export interface DiskDeleteParams {
  dbId: number;
  /** 只传 DataID，路径由主进程从数据库重新读取，不信任渲染层提交的路径 */
  dataIds: number[];
}

export interface DiskDeleteDetail {
  dataId: number;
  ok: boolean;
  freedBytes: number;
  error?: string;
}

export interface DiskDeleteResult {
  deleted: number;
  failed: number;
  freedBytes: number;
  details: DiskDeleteDetail[];
}

// ==================== 磁盘归档 ====================
// 把散落各处的影片（含字幕/nfo/随片图片）集中搬到统一目录、按番号规范化命名，
// 并在主进程单条管线内完成「移动 → DB 回写 → 播放进度迁移」的全链一致性。

export interface ArchiveOptions {
  /** 归档目标根目录 */
  targetDir: string;
  /** 归档结构模板（相对 targetDir 的子路径），决定「按什么体系归类」：
   *  {Actor}/{VID}=按女优、{Genre}/{VID}=按类型、{Year}/{VID}=按年份、
   *  {FirstLetter}/{VID}=按番号首字母、{VID}=每片一夹、''=全部平铺。
   *  空变量段（如无女优）渲染为「未分类」。 */
  dirTemplate?: string;
  /** 文件名模板，默认 '{VID}'（番号）；支持 rename 模板变量 {Title}/{Date} 等 */
  nameTemplate?: string;
  /** @deprecated 被 dirTemplate 取代（'{VID}' / ''）。保留仅为兼容旧持久化配置 */
  subFolderPerFilm?: boolean;
  /** 随迁同名字幕（含 .zh/.ja 变体） */
  includeSubtitles: boolean;
  /** 随迁同名 .nfo */
  includeNfo: boolean;
  /** 随迁随片图片目录（./fanart ./poster ./.preview ./.screenshot 等） */
  includeImageDirs: boolean;
  /** 移动后删除变空的源目录 */
  cleanEmptySourceDirs: boolean;
  /** 迁移播放进度/历史（common_playback_progress/history 的 Path 迁移） */
  migratePlayback: boolean;
}

export interface ArchiveFileMove {
  from: string;
  to: string;
  kind: 'video' | 'subtitle' | 'nfo' | 'imagedir';
  /** 视频主文件（metadata.Path 指向的那一段） */
  primary?: boolean;
}

export interface ArchivePlanItem {
  dataId: number;
  dbId: number;
  vid: string;
  title: string;
  /** 全部分段实际存在字节数（缺失计 0） */
  size: number;
  sourceDir: string;
  originalName: string;
  /** 规范化后的新基名（不含扩展名/分段后缀） */
  newBaseName: string;
  /** 目标影片文件夹（subFolderPerFilm 时 = targetDir/{基名}） */
  targetFilmDir: string;
  /** 本片涉及的全部移动（视频分段+字幕+nfo+图片目录） */
  files: ArchiveFileMove[];
  /** 目标已存在的路径（冲突，执行时自动加 _1 后缀） */
  conflicts: string[];
  /** 警告（无番号按原名归档 / 源文件缺失等） */
  warnings: string[];
  /** 任一文件跨盘（copy+unlink，慢） */
  crossDrive: boolean;
  /** 只读文件/目录数（执行前 chmod 清除） */
  readOnlyCount: number;
  /** 源文件全部缺失 → 不可归档 */
  status: 'ok' | 'conflict' | 'warn' | 'error';
}

export interface ArchivePlanSummary {
  total: number;
  ok: number;
  conflict: number;
  warn: number;
  error: number;
  fileCount: number;
  totalBytes: number;
}

export interface ArchivePlanDTO {
  planId: string;
  dbId: number;
  targetDir: string;
  createdAt: number;
  items: ArchivePlanItem[];
  summary: ArchivePlanSummary;
}

export interface ArchiveFilmRow {
  dataId: number;
  title: string;
  vid: string;
  /** 系列（metadata_video.Series），归档方案/实体目录用 */
  series: string;
  /** 首选路径；渲染层按 path.dirname 分组展示 */
  path: string;
  /** 全部分段路径 */
  paths: string[];
  size: number;
  rating: number;
  duration: number;
  releaseDate: string;
  isSubSection: boolean;
  /** 主女优（入库序第一位），归档方案预览/展示用 */
  actor: string;
  /** 首个类型，归档模板 {Genre} 用（一部影片只能落一个物理目录） */
  genre: string;
  /** 全部女优：左侧「女优」实体分组用，多女优影片会出现在多个组 */
  actors: string[];
  /** 全部类型：左侧「类型」实体分组用，与侧栏 AllGenreCount 同口径（splitMultiValue） */
  genres: string[];
  /** 最近一次成功归档的本地时间；空串 = 从未归档（用于列表「已归档」标识） */
  archivedAt: string;
}

export interface ArchiveListDTO {
  dbId: number;
  films: ArchiveFilmRow[];
}

export interface ArchivePlanParams {
  dbId: number;
  dataIds: number[];
  options: ArchiveOptions;
}

export interface ArchiveExecuteParams {
  /** planArchive 返回的计划 ID（主进程缓存 30 分钟，防渲染层回传篡改） */
  planId: string;
}

export interface ArchiveProgress {
  phase: 'move' | 'db' | 'cleanup' | 'done';
  /** 0-100 */
  progress: number;
  message: string;
  /** 当前处理到第几部（1-based） */
  current?: number;
  total?: number;
  /** 已成功影片数 */
  moved?: number;
  /** 已失败影片数 */
  failed?: number;
  taskId?: string;
}

export interface ArchiveFailedItem {
  dataId: number;
  vid: string;
  error: string;
}

export interface ArchiveExecuteResult {
  dbId: number;
  moved: number;
  failed: ArchiveFailedItem[];
  /** 移动的文件总数（含分段/字幕/图片目录） */
  fileCount: number;
  durationMs: number;
  /** 清理掉的空源目录数 */
  cleanedDirs: number;
  /** 迁移的播放进度/历史条数 */
  migratedPlayback: number;
}

export interface ArchiveExecuteAccepted {
  taskId: string;
}
