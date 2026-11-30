/**
 * 猜你喜欢 —— 渲染层可见的最小 DTO（主进程只返回界面真正要显示的字段）
 * 对应 electron/services/recommend/recommend-service.ts 的输出。
 */

export type RecommendGroup = 'genre' | 'actor' | 'studio' | 'series' | 'director';
export type RecommendConfidence = 'high' | 'medium' | 'low';
export type RecommendSignalSource = 'favorite' | 'rating' | 'watch' | 'browse';

export interface RecommendCardRowDTO {
  DataID: number;
  DBId: number;
  Title: string;
  VID: string;
  Genre: string;
  ImageUrls: string;
  Studio: string;
  Series: string;
  Director: string;
  Grade: number;
  FavoriteCount: number;
  Path: string;
  PathExist: number;
  ActorNames: string;
  Label: string;
  /** 与全部视频卡片同源：日期 / 时长 / 刮削评分 / 已看次数 / 不同步 / 标签ID（中字戳） */
  ReleaseDate: string;
  ReleaseYear: number;
  Duration: number;
  Rating: number;
  ViewCount: number;
  HideSync: number;
  TagIDs: string;
}

export interface RecommendReasonDTO {
  type: 'positive' | 'negative';
  group: RecommendGroup;
  key: string;
  name: string;
  /** 已本地化的可解释文案 */
  text: string;
  impact: number;
  explicit: boolean;
  sourceKinds: RecommendSignalSource[];
  sourceCount: number;
  /** 今日主打（每日轮换特征）的展示理由，非画像证据 */
  daily?: boolean;
  /** 来自共现推断特征（无直接观看/评分证据） */
  inferred?: boolean;
}

export interface RecommendItemDTO {
  dataId: number;
  video: RecommendCardRowDTO;
  matchScore: number;
  confidence: RecommendConfidence;
  reasons: RecommendReasonDTO[];
  isRecent: boolean;
  /** 探索位：脚注显示探索文案而非匹配分（edge=拓展口味 / fresh=新片尝鲜） */
  explore?: boolean;
  exploreKind?: 'edge' | 'fresh';
}

export interface RecommendSnapshotDTO {
  snapshotId: string;
  revision: number;
  generatedAt: number;
  /** 输入数据已变化：可继续看当前页，但应提示刷新 */
  stale: boolean;
  coldStart: boolean;
  status: 'ok' | 'cold-start' | 'only-negative' | 'no-candidate' | 'all-cooling';
  dbId: number;
  includeWatched: boolean;
  showRecent: boolean;
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
  items: RecommendItemDTO[];
  message: string;
}

export interface RecommendProfileFeatureDTO {
  key: string;
  group: RecommendGroup;
  label: string;
  name: string;
  affinity: number;
  confidence: number;
  explicit: boolean;
  sourceKinds: RecommendSignalSource[];
  sourceCount: number;
  /** 观看信号的最近观看时间（UTC ms），用于展示时间衰减状态 */
  lastWatchAtMs?: number;
  /** 共现推断特征：无直接证据，由影片库共现自动学得 */
  inferred?: boolean;
}

export interface RecommendFeatureOptionDTO {
  key: string;
  group: RecommendGroup;
  label: string;
  name: string;
  count: number;
  value: 0 | 1 | -1;
  /** 行为派生画像（显式偏好会覆盖它），没有证据时缺省 */
  affinity?: number;
  confidence?: number;
}

export interface RecommendProfileDTO {
  features: RecommendProfileFeatureDTO[];
  options: RecommendFeatureOptionDTO[];
  sourceCounts: Record<RecommendSignalSource, number>;
  dislikedCount: number;
  exposureCount: number;
  /** 算法健康度（v1.8 计数 / v1.9 转化率归因）：只做展示不做强归因 */
  health?: {
    exposureCount30d: number;
    /** 曝光后 7 天内详情打开的影片数（近似 CTR 分子） */
    clickedCount30d: number;
    /** 曝光→详情打开率（0~1，近似） */
    browseRate30d: number;
    dislikedCount: number;
  };
}

export interface RecommendLoadParams {
  dbId: number;
  page?: number;
  snapshotId?: string;
  refresh?: boolean;
  includeWatched?: boolean;
  showRecent?: boolean;
}

export interface RecommendPrefParams {
  dbId: number;
  key: string;
  group: RecommendGroup;
  name: string;
  value: 1 | -1 | 0;
  opId?: string;
}

export interface RecommendDislikeParams {
  dbId: number;
  dataId: number;
  /** set = 不感兴趣；undo = 撤销 */
  action: 'set' | 'undo';
  opId?: string;
}

export interface RecommendExposureParams {
  snapshotId: string;
  dataId: number;
  opId?: string;
}
