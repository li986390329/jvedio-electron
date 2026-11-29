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
