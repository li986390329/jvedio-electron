/**
 * 猜你喜欢 —— 纯推荐逻辑（对照 20261124.txt v1.4 第 5–10 节）
 *
 * 硬约束：
 *   - 不访问 Electron / DB / 网络 / 文件 / Date.now / 随机数；时间一律由调用方传入 nowMs。
 *   - 只做确定性、可解释的特征加权；相同输入必须产生相同画像、候选、理由和顺序。
 *   - 所有中间量必须有限；NaN / Infinity 一律视为无效证据，不产生分数或理由。
 *
 * 字段语义映射（来自源码盘点，不臆造）：
 *   - 评分：metadata.Grade，用户评分 0–5；0 = 未评分（DB 默认值），只有 >0 才作为评分信号。
 *     刮削分 metadata.Rating(0–10) 按 PRD 要求不参与画像，也不合并刻度。
 *   - 观看：common_playback_progress.PositionSec / DurationSec 单位是秒，此处换算为毫秒。
 *   - 最后观看时间：UpdateDate 本地时间串由持久层转成 UTC epoch 毫秒后传入。
 */

export const DAY_MS = 86_400_000;
export const WATCH_HALF_LIFE_DAYS = 180;
export const EXPOSURE_COOLDOWN_DAYS = 30;
export const EXPOSURE_WINDOW_DAYS = 180;
export const DEFAULT_PAGE_SIZE = 20;
export const DEFAULT_MAX_PER_FEATURE = 4;

/**
 * 观看证据细分（v1.6）：原来只有「完成 ≥80% → q=0.25」一档，
 * 放弃观看（最强隐式负信号）和中途停滞完全无信号。
 * 细分三档，全部按 180 天半衰期衰减（旧证据自然淡出，兴趣漂移可跟随）：
 *   - 完成 ≥80%                    → 正证据（中性评分回退时降为 0.15，见 deriveMovieSignal）
 *   - 7 天内仍在观看（含未完成）    → 静默期，无信号（正在追的片子不该立刻下结论）
 *   - 停滞 ≥7 天 且 完成 <35%      → 负证据：越早弃负得越强
 *   - 停滞 ≥7 天 且 完成 35%~80%  → 弱正证据（看过一些，中性偏正）
 */
export const WATCH_COMPLETE_RATIO = 0.80;
export const WATCH_ABANDON_RATIO = 0.35;
export const WATCH_STALL_DAYS = 7;
export const WATCH_COMPLETE_Q = 0.25;
export const WATCH_NEUTRAL_COMPLETE_Q = 0.15;
export const WATCH_STALLED_Q = 0.1;
export const WATCH_ABANDON_Q = 0.3;

/**
 * 曝光阶梯罚分（v1.6）：同影片 180 天窗口内第 1/2/≥3 次被曝光分别罚 3/8/15 分。
 * 「被反复看见却从未被点开」是跳过信号；封顶 15 不硬排除，showRecent 仍全免罚。
 */
export const EXPOSURE_PENALTY_STEPS = [3, 8, 15] as const;

/**
 * 每日变化（v1.6）：日期种子由服务层按本地日生成后传入（core 不读时钟）。
 *   - 排序抖动：rankScore ±2 内的确定性扰动，只影响顺序不影响展示分；
 *     高分段基本保持，中低分段每天洗牌。
 *   - 今日主打：从正向画像特征按天轮换 2 个，命中者 +4 排序加成（叙事性换新）。
 * 两者都只在显式传入 dailySeed 时启用；不传则保持 v1.5 完全确定行为（旧测试基线）。
 */
export const DAILY_JITTER_HALF_SPAN = 2;
export const DAILY_HIGHLIGHT_BONUS = 4;
export const DAILY_HIGHLIGHT_COUNT = 2;

/**
 * 画像时间加权（v1.7 P1）：证据聚合时按新鲜度加权，让兴趣漂移在 1~2 周内反映到推荐。
 *   - 近 30 天 ×2（当前兴趣，强调）、31~90 天 ×1（基线）、90 天前 ×0.5（旧口味淡出）。
 *   - 只对携带 lastWatchAtMs 的信号生效（目前只有观看信号有时间戳）；
 *     收藏/评分的时间在 metadata 里不可区分（UpdateDate 会被任意资料编辑刷新），
 *     如实按 1 处理——不臆造时间。
 *   - 与观看信号的 180 天半衰期叠加：半衰期管证据强度，本加权管聚合权重。
 */
export const RECENCY_RECENT_DAYS = 30;
export const RECENCY_STALE_DAYS = 90;
export const RECENCY_RECENT_WEIGHT = 2;
export const RECENCY_STALE_WEIGHT = 0.5;

/**
 * 多命中加成（v1.7 P1）：组内正向命中 n 条时，组亲和度按
 * 平均 × (1 + 0.15×(n-1)) 提升，封顶 +45%（n=4 及以上）。
 * 「同时命中喜欢的演员+系列+标签」的影片应显著高于单命中，
 * 纯平均会把多命中优势平均掉。
 */
export const MULTI_HIT_STEP = 0.15;
export const MULTI_HIT_MAX_STEPS = 3;

/**
 * 共现推断（v1.7 P1，本地 item-item CF）：从影片库特征共现里发现用户
 * 没直接接触过、但与喜好高度绑定的特征。推断特征以 inferred 标记入画像：
 * 亲和度按支持度加权平均后 ×0.5 减半，置信度封顶 0.6（展示「依据有限/一般」），
 * 有直接证据（画像里已存在）或显式偏好的特征绝不推断——直接证据永远优先。
 */
export const CO_INFERENCE_MIN_FILMS = 3;
export const CO_INFERENCE_MIN_SUPPORT = 0.5;
export const CO_INFERENCE_MAX_FEATURES = 12;
export const CO_INFERENCE_AFFINITY_SCALE = 0.5;
export const CO_INFERENCE_MAX_LIKED = 60;   // 参与推断的正向特征上限，防热门标签撑爆计算量

/**
 * 重看信号（v1.9 P3a）：metadata.ViewCount 是真实观看次数（mpv realPos>0 才计、
 * 每会话防重，watch-state.service 明载）——重看是隐式信号里最强的一档，比
 * 单次完成观看更能代表真实偏好，此前完全闲置。
 *   - ViewCount ≥2 且非放弃形态 → s=+1，q = 0.25 + 0.125×(min(次数,3)-1)，
 *     即重看 2 次=0.375、3 次及以上=0.5（封顶不越过评分正向最低档）。
 *   - 放弃形态（<35% 且停滞 ≥7 天）优先：反复重看开头 ≠ 喜欢全片，保守取负。
 *   - 静默期（7 天内仍在中途观看）不下结论，重看也不例外。
 *   - 无有效进度（看完重置/进度被清）只要有重看次数照样给信号。
 *   - 仍归入 watch 来源（同为观看证据）；中性评分折扣只作用于单次完成档，
 *     不打折重看（行为证据优先于态度暧昧的评分）。
 */
export const REWATCH_MIN_PLAYS = 2;
export const REWATCH_BONUS_STEP = 0.125;
export const REWATCH_MAX_Q = 0.5;

/**
 * 详情浏览信号（v1.8 P2）：14 天内打开过影片详情且无更强信号（收藏/评分/观看）
 * → 弱正证据 q=0.08。影片本身进信号源排除集（刚看过详情不必再推），
 * 价值在特征层画像学习；进度表静止期（<7 天仍在中途观看）期间不叠加浏览信号。
 */
export const BROWSE_WINDOW_DAYS = 14;
export const BROWSE_Q = 0.08;

/**
 * 探索位（v1.8 P2，ε-greedy）：每页穿插 1~2 个画像边界/新领域影片，防信息茧房。
 *   - edge（拓展口味）：有正向特征命中但被轻度负向证据压住（rawMatch ≤ 0）的影片，
 *     负向拉力超过上限的不探索（用户明确讨厌的领域不硬塞）。
 *   - fresh（新片尝鲜）：与画像零交集的影片，按新片优先 + 日期种子轮换选取。
 * 探索项 rankScore 固定梯度交错进列表；被曝光又从未点开的（30 天内曝光过
 * 或 180 天曝光 ≥3 次）不再入选——跳过信号同样压制探索位。
 * 冷启动（无正向画像）不探索：PRD「无证据不虚构推荐」。
 */
export const EXPLORATION_RANK_BASE = 58;
export const EXPLORATION_RANK_STEP = 11;
export const EXPLORATION_MAX_ITEMS = 6;
export const EXPLORATION_MAX_NEG_PULL = 0.45;
export const EXPLORATION_FRESH_WINDOW = 24;
/**
 * 亲和度证据权重平滑系数（PRD v1.5）：
 * 原 min(1,Σw) 是硬饱和——单条满分证据（收藏/5 分，Σw=1）就把权重钉死在 1，
 * 使 affinity 只剩 1 / 0.667 / 0.25 几个离散值，匹配分聚成少数几簇（100→80 断崖）。
 * 改为 1-exp(-Σw/SCALE)：证据越多亲和度越高、单调趋近但永不硬顶，
 * 相邻证据量的分数连续。SCALE 越小越接近硬饱和；0.4 实测最大断层从 13 分降到 4 分，
 * 高分端仍可达 99。注意：此处只改「算分的证据权重」，
 * confidence(f)=min(1,Σw) 仍原样保留用于证据等级展示（PRD 8.3），语义不变。
 */
export const AFFINITY_WEIGHT_SCALE = 0.4;

/** 平滑饱和证据权重：Σw 单调映射到 (0,1)，无硬拐点 */
export function affinityEvidenceWeight(sumW: number, scale = AFFINITY_WEIGHT_SCALE): number {
  if (!finite(sumW) || sumW <= 0 || !finite(scale) || scale <= 0) return 0;
  return 1 - Math.exp(-sumW / scale);
}

/** FNV-1a 混合（确定性散列，无随机数——同输入永远同输出，满足 core 契约） */
function mixHash(seedValue: number, dataValue: number): number {
  let h = 0x811c9dc5;
  h ^= seedValue | 0;
  h = Math.imul(h, 0x01000193);
  h ^= dataValue | 0;
  h = Math.imul(h, 0x01000193);
  h ^= h >>> 15;
  h = Math.imul(h, 0x01000193);
  return h | 0;
}

/** 每日排序抖动：[-DAILY_JITTER_HALF_SPAN, +DAILY_JITTER_HALF_SPAN] 内的确定性整数 */
export function dailyJitter(dataId: number, dailySeed: number): number {
  if (!Number.isInteger(dataId) || !Number.isInteger(dailySeed)) return 0;
  const span = DAILY_JITTER_HALF_SPAN * 2 + 1;
  return (Math.abs(mixHash(dailySeed, dataId)) % span) - DAILY_JITTER_HALF_SPAN;
}

/** 曝光阶梯罚分：第 1/2/≥3 次（180 天窗口）分别 3/8/15 分，封顶不硬排除 */
export function exposurePenaltyFor(count180d: number): number {
  if (!finite(count180d) || count180d <= 0) return 0;
  const idx = Math.min(EXPOSURE_PENALTY_STEPS.length, Math.floor(count180d)) - 1;
  return EXPOSURE_PENALTY_STEPS[Math.max(0, idx)];
}

/**
 * 今日主打特征：把正向画像特征按 key 稳定排序后，按日期种子轮换一个窗口。
 * 相邻日期窗口滑动 1 位 → N 天内覆盖全部特征；同日恒定、跨日变化。
 */
export function dailyHighlightFeatures(
  profile: ProfileFeature[],
  dailySeed: number,
  count = DAILY_HIGHLIGHT_COUNT,
): ProfileFeature[] {
  if (!Number.isInteger(dailySeed) || count <= 0) return [];
  const positive = profile.filter(p => finite(p.affinity) && p.affinity > 0)
    .sort((a, b) => a.key.localeCompare(b.key));
  if (!positive.length) return [];
  const offset = ((dailySeed % positive.length) + positive.length) % positive.length;
  const out: ProfileFeature[] = [];
  for (let i = 0; i < Math.min(count, positive.length); i++) {
    out.push(positive[(offset + i) % positive.length]);
  }
  return out;
}

/** 画像聚合的时间加权：近 30 天 ×2、31~90 天 ×1、90 天前 ×0.5；无时间戳（收藏/评分）按 1 */
export function recencyWeight(lastMs: number | undefined, nowMs: number): number {
  if (!finite(lastMs) || lastMs <= 0 || lastMs > nowMs) return 1;
  const days = (nowMs - lastMs) / DAY_MS;
  if (!finite(days)) return 1;
  if (days <= RECENCY_RECENT_DAYS) return RECENCY_RECENT_WEIGHT;
  if (days <= RECENCY_STALE_DAYS) return 1;
  return RECENCY_STALE_WEIGHT;
}

/** 特征组权重：与 PRD 5.1 一致；顺序同时用于并列时的稳定裁决 */
export const FEATURE_GROUPS = [
  { key: 'genre', label: '类型/标签', weight: 3 },
  { key: 'actor', label: '演员', weight: 2 },
  { key: 'studio', label: '片商', weight: 2 },
  { key: 'series', label: '系列', weight: 2 },
  { key: 'director', label: '导演', weight: 1 },
] as const;

export type FeatureGroupKey = (typeof FEATURE_GROUPS)[number]['key'];
export type SignalSource = 'favorite' | 'rating' | 'watch' | 'browse';
export type ConfidenceLevel = 'high' | 'medium' | 'low';
export type WatchState = 'unwatched' | 'watched' | 'inProgress' | 'unknown';

export interface MovieFeature {
  group: FeatureGroupKey;
  /** 稳定实体键：actor:id:N，其余为 group:name:规范化名称 */
  key: string;
  /** 展示名（原文，不做规范化） */
  name: string;
}

export interface RecommendMovie {
  dataId: number;
  features: MovieFeature[];
}

export interface SignalMovie {
  dataId: number;
  /** metadata.FavoriteCount > 0 */
  favorite: boolean;
  /** metadata.Grade；null / 非有限 / <=0 均视为未评分 */
  grade: number | null;
  progressSec: number | null;
  durationSec: number | null;
  /** UTC epoch 毫秒；未来时间视为未知 */
  lastWatchAtMs: number | null;
  /** metadata.ViewCount：真实观看次数（mpv realPos>0 每会话 +1）；≥2 触发重看信号（v1.9） */
  viewCount?: number;
  /** 14 天窗口内的详情浏览次数（recommend_event）；0/缺省 = 无 */
  browseCount14d?: number;
}

export interface ExplicitPreference {
  key: string;
  value: 1 | -1;
  /** 持久化时保留的展示名；没有派生证据时用它显示 */
  name?: string;
  group?: FeatureGroupKey;
}

export interface ExposureRecord {
  dataId: number;
  lastAtMs: number;
  count180d: number;
}

export interface CandidateMovie extends RecommendMovie {
  /** VALID_VIDEO_SQL（DataType=0 + 有路径 + 磁盘在线）；PathExist 仅作提示，见交付说明 */
  available: boolean;
  watchState: WatchState;
  disliked: boolean;
  exposure?: ExposureRecord;
  /** 发行年份（探索位 fresh 池「新片扶持」排序用；缺省按 0） */
  releaseYear?: number;
}

export interface DerivedSignal {
  dataId: number;
  s: 1 | -1;
  q: number;
  qEffective: number;
  source: SignalSource;
  /** 观看信号的最近观看时间（UTC ms）；仅用于画像可见性展示，不参与排序 */
  lastWatchAtMs?: number;
}

export interface ProfileFeature {
  key: string;
  group: FeatureGroupKey;
  name: string;
  /** [-1, +1]，未知特征不出现在画像里 */
  affinity: number;
  confidence: number;
  /** 显式设置覆盖行为派生值；不随时间衰减 */
  explicit: boolean;
  sourceKinds: SignalSource[];
  sourceCount: number;
  /** 画像可见性：观看信号的最近观看时间（UTC ms），用于显示衰减状态 */
  lastWatchAtMs?: number;
  /** 共现推断特征：无直接证据，亲和度减半、置信度封顶 0.6（v1.7 P1） */
  inferred?: boolean;
}

export interface RecommendReason {
  type: 'positive' | 'negative';
  group: FeatureGroupKey;
  key: string;
  name: string;
  affinity: number;
  /** PRD 8.4/8.5 排序用：特征组权重 × affinity */
  impact: number;
  explicit: boolean;
  sourceKinds: SignalSource[];
  sourceCount: number;
  /** 来自共现推断特征（无直接观看/评分证据） */
  inferred?: boolean;
}

export interface RankedCandidate {
  dataId: number;
  rawMatch: number;
  matchScore: number;
  rankScore: number;
  confidence: number;
  confidenceLevel: ConfidenceLevel;
  /** 主匹配特征：决定每页 4 条多样性上限 */
  mainFeatureKey: string;
  reasons: RecommendReason[];
  isRecent: boolean;
  /** 命中「今日主打」特征时的特征键；服务层据此附加展示理由 */
  dailyHitKey?: string;
  /** 探索位：不参与画像匹配展示，卡片脚注显示探索文案 */
  explore?: boolean;
  /** edge=拓展口味（有轻度正向命中）；fresh=新片尝鲜（画像零交集） */
  exploreKind?: 'edge' | 'fresh';
}

export interface RecommendInput {
  movies: CandidateMovie[];
  signals: SignalMovie[];
  explicitPreferences: ExplicitPreference[];
  includeWatched: boolean;
  showRecent: boolean;
  nowMs: number;
  rmin?: number;
  rmax?: number;
  pageSize?: number;
  maxPerFeature?: number;
  /** 本地日期种子（如 20261129）。传入时启用每日抖动与今日主打；不传保持完全确定 */
  dailySeed?: number;
}

export interface RecommendResult {
  profile: ProfileFeature[];
  /** 没有任何正向证据：不生成虚构推荐 */
  coldStart: boolean;
  candidates: RankedCandidate[];
  pages: RankedCandidate[][];
  total: number;
  sourceCounts: Record<SignalSource, number>;
  /** 今日主打特征（未传 dailySeed 时为空数组） */
  dailyHighlights: ProfileFeature[];
}

const GROUP_INDEX = new Map<FeatureGroupKey, number>(FEATURE_GROUPS.map((g, i) => [g.key, i]));
const GROUP_WEIGHT = new Map<FeatureGroupKey, number>(FEATURE_GROUPS.map(g => [g.key, g.weight]));
const GROUP_LABEL = new Map<FeatureGroupKey, string>(FEATURE_GROUPS.map(g => [g.key, g.label]));

export function groupLabel(group: FeatureGroupKey): string {
  return GROUP_LABEL.get(group) || String(group);
}

/** NFC + 连续空白合并 + 首尾裁剪 + 与区域设置无关的大小写比较 */
export function normalizeFeatureName(value: string | null | undefined): string {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
}

/** 实体 ID 优先；没有 ID 时用「特征组 + 规范化完整名称」 */
export function makeFeatureKey(group: FeatureGroupKey, name: string, entityId?: number | string | null): string {
  const normalized = normalizeFeatureName(name);
  if (!normalized) return '';
  const id = entityId === null || entityId === undefined ? '' : String(entityId).trim();
  return id ? `${group}:id:${id}` : `${group}:n:${normalized}`;
}

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * 每部影片最多一个影片级信号：收藏 > 评分 > 观看细分证据。
 * 中性 / 无效 / 未来时间均返回 null（未知，不是负向证据）。
 * v1.6：中性评分（rmin+0.4span ~ rmin+0.7span 之间）不再丢弃——降级回退到观看
 * 证据，且高完成度档位降为 WATCH_NEUTRAL_COMPLETE_Q（用户态度暧昧，证据打折）。
 */
export function deriveMovieSignal(
  movie: SignalMovie,
  nowMs: number,
  rmin = 0,
  rmax = 5,
): DerivedSignal | null {
  if (!Number.isInteger(movie?.dataId) || movie.dataId <= 0) return null;
  if (movie.favorite) return { dataId: movie.dataId, s: 1, q: 1, qEffective: 1, source: 'favorite' };

  // 刻度无效 / 超范围 / 非数值 → 评分信号不可用，但不挡住观看信号（完整权重回退）；
  // 刻度内的中性评分则降级回退（高完成度档打折），见下方 neutralRated。
  let neutralRated = false;
  if (finite(rmin) && finite(rmax) && rmax > rmin
      && finite(movie.grade) && movie.grade > rmin && movie.grade <= rmax) {
    const span = rmax - rmin;
    const tPositive = rmin + 0.70 * span;
    const tNegative = rmin + 0.40 * span;
    if (movie.grade >= tPositive) {
      const denom = rmax - tPositive;
      if (finite(denom) && denom > 0) {
        const q = 0.5 + 0.5 * ((movie.grade - tPositive) / denom);
        if (finite(q) && q >= 0 && q <= 1) {
          return { dataId: movie.dataId, s: 1, q, qEffective: q, source: 'rating' };
        }
      }
    } else if (movie.grade <= tNegative) {
      const denom = tNegative - rmin;
      if (finite(denom) && denom > 0) {
        const q = 0.5 + 0.5 * ((tNegative - movie.grade) / denom);
        if (finite(q) && q >= 0 && q <= 1) {
          return { dataId: movie.dataId, s: -1, q, qEffective: q, source: 'rating' };
        }
      }
    }
    neutralRated = true;   // 中间区域：不产生评分信号，但观看证据降级可用
  }

  const pos = movie.progressSec;
  const dur = movie.durationSec;
  const last = movie.lastWatchAtMs;
  const browseCount = finite(movie.browseCount14d) ? (movie.browseCount14d as number) : 0;
  const plays = finite(movie.viewCount) ? Math.max(0, Math.floor(movie.viewCount)) : 0;
  // 重看信号（v1.9）：真实观看 ≥2 次的行为证据强于单次观看
  const rewatchQ = plays >= REWATCH_MIN_PLAYS
    ? Math.min(REWATCH_MAX_Q, WATCH_COMPLETE_Q + REWATCH_BONUS_STEP * (Math.min(plays, 3) - 1))
    : null;
  // 详情浏览兜底（v1.8 P2）：无更强信号时 14 天内浏览过详情 → 弱正证据
  const browseFallback = (): DerivedSignal | null => browseCount >= 1
    ? { dataId: movie.dataId, s: 1, q: BROWSE_Q, qEffective: BROWSE_Q, source: 'browse' }
    : null;

  // pos<=0 视为无观看信号：进度表存在 PositionSec=0 的真实行（打开播放器未播放、
  // 看完后重置再关闭，playback-store getProgressMap 注释明载）。这类行没有
  // 「看过什么」的信息，绝不能当作「0% 放弃」派生最强负证据——若放行，
  // 从没看过的影片会拿到 q=0.3 的满额负分，把它的演员/片商/标签全部拉黑。
  const hasProgress = finite(pos) && finite(dur) && finite(last)
    && dur > 0 && pos > 0 && pos <= dur && last > 0 && last <= nowMs;
  if (!hasProgress) {
    // 无有效进度（看完重置/进度被清）：重看次数照样给信号（无时间戳，不衰减），其次浏览兜底
    if (rewatchQ !== null) {
      return { dataId: movie.dataId, s: 1, q: rewatchQ, qEffective: rewatchQ, source: 'watch' };
    }
    return browseFallback();
  }

  const ratio = pos / dur;
  const daysSince = (nowMs - last) / DAY_MS;
  const decay = Math.pow(2, -daysSince / WATCH_HALF_LIFE_DAYS);
  if (!finite(decay) || decay < 0) return browseFallback();

  if (ratio >= WATCH_COMPLETE_RATIO) {
    // 完成：重看次数抬升档位；中性评分折扣只作用于单次完成档
    const q = rewatchQ ?? (neutralRated ? WATCH_NEUTRAL_COMPLETE_Q : WATCH_COMPLETE_Q);
    const qEffective = q * decay;
    if (!finite(qEffective) || qEffective < 0) return null;
    return { dataId: movie.dataId, s: 1, q, qEffective, source: 'watch', lastWatchAtMs: last };
  }

  // 未完成：7 天内还在观看 → 静默期（正在追，不下结论，重看也不例外，也不叠加浏览信号）
  if (!finite(daysSince) || daysSince < WATCH_STALL_DAYS) return null;

  if (ratio < WATCH_ABANDON_RATIO) {
    // 早期放弃 = 负证据：越早弃负得越强；放弃形态优先于重看次数（反复重看开头 ≠ 喜欢全片），
    // 同样随时间衰减（用户口味会变）
    const q = WATCH_ABANDON_Q * (1 - ratio);
    const qEffective = q * decay;
    if (!finite(qEffective) || qEffective < 0) return null;
    return { dataId: movie.dataId, s: -1, q, qEffective, source: 'watch', lastWatchAtMs: last };
  }

  // 中途停滞（35%~80%）：重看次数抬升档位（看过一些还重看 = 兴趣明确），否则弱正证据
  const q = rewatchQ ?? WATCH_STALLED_Q;
  const qEffective = q * decay;
  return { dataId: movie.dataId, s: 1, q, qEffective, source: 'watch', lastWatchAtMs: last };
}

interface ProfileAcc {
  key: string;
  group: FeatureGroupKey;
  name: string;
  sumW: number;
  /** 未加权证据量：confidence 展示分档只看证据广度（几部影片），
   *  不吃时间加权——一次近期观看不应因新鲜就显示成「依据一般」（v1.7 审计修复） */
  sumWRaw: number;
  sumSW: number;
  sources: Set<number>;
  kinds: Set<SignalSource>;
  explicit?: 1 | -1;
  lastWatchAtMs?: number;
}

/** 行为证据 → 画像；显式偏好只覆盖对应特征，不衰减、不影响其它特征 */
export function buildProfile(
  movies: RecommendMovie[],
  signals: DerivedSignal[],
  explicitPreferences: ExplicitPreference[],
  rmin = 0,
  rmax = 5,
  nowMs = Date.now(),
): ProfileFeature[] {
  const featureMap = new Map<number, Map<string, MovieFeature>>();
  for (const m of movies) {
    const unique = new Map<string, MovieFeature>();
    for (const f of m.features || []) if (f.key) unique.set(f.key, f);
    featureMap.set(m.dataId, unique);
  }

  const acc = new Map<string, ProfileAcc>();
  const touch = (key: string, group: FeatureGroupKey, name: string): ProfileAcc => {
    let a = acc.get(key);
    if (!a) {
      a = { key, group, name, sumW: 0, sumWRaw: 0, sumSW: 0, sources: new Set(), kinds: new Set() };
      acc.set(key, a);
    }
    if (!a.name && name) a.name = name;
    return a;
  };

  for (const sig of signals) {
    const feats = featureMap.get(sig.dataId);
    if (!feats) continue;
    // 时间加权（v1.7 P1）：近期证据在聚合中占比更高（兴趣漂移跟随）。
    // 只对携带时间戳的信号生效；收藏/评分时间不可知，如实按 1。
    const recency = recencyWeight(sig.lastWatchAtMs, nowMs);
    if (!finite(recency) || recency <= 0) continue;
    for (const group of FEATURE_GROUPS) {
      const inGroup = [...feats.values()].filter(f => f.group === group.key);
      if (!inGroup.length) continue;
      const wRaw = sig.qEffective / inGroup.length;
      const w = wRaw * recency;
      if (!finite(w) || w < 0) continue;
      for (const f of inGroup) {
        const a = touch(f.key, group.key, f.name);
        const weighted = sig.s * w;
        if (!finite(a.sumW + w) || !finite(a.sumSW + weighted)) continue;
        a.sumW += w;
        a.sumWRaw += wRaw;
        a.sumSW += weighted;
        a.sources.add(sig.dataId);
        a.kinds.add(sig.source);
        if (sig.source === 'watch' && finite(sig.lastWatchAtMs)
            && (!finite(a.lastWatchAtMs) || (sig.lastWatchAtMs as number) > (a.lastWatchAtMs as number))) {
          a.lastWatchAtMs = sig.lastWatchAtMs;
        }
      }
    }
  }

  for (const pref of explicitPreferences || []) {
    if (!pref?.key || (pref.value !== 1 && pref.value !== -1)) continue;
    const group = pref.group || (pref.key.split(':')[0] as FeatureGroupKey);
    const a = touch(pref.key, group, pref.name || '');
    a.explicit = pref.value;
  }

  const out: ProfileFeature[] = [];
  for (const a of acc.values()) {
    let affinity: number;
    let confidence: number;
    if (a.explicit !== undefined) {
      affinity = a.explicit;
      confidence = 1;
    } else if (a.sumW > 0 && finite(a.sumW) && finite(a.sumSW)) {
      const raw = a.sumSW / a.sumW;
      // 证据等级展示（PRD 8.3）用未加权的证据量：分档反映「见过几部」而非新鲜度；
      // 时间加权只影响算分（sumW → 平滑饱和亲和度），不虚增证据广度。
      confidence = Math.min(1, a.sumWRaw);
      affinity = raw * affinityEvidenceWeight(a.sumW);
    } else {
      continue;   // 未知特征：不是 0 分，也不是负向偏好
    }
    if (!finite(affinity) || !finite(confidence)) continue;
    out.push({
      key: a.key,
      group: a.group,
      name: a.name || a.key,
      affinity: Math.max(-1, Math.min(1, affinity)),
      confidence: Math.max(0, Math.min(1, confidence)),
      explicit: a.explicit !== undefined,
      sourceKinds: [...a.kinds].sort(),
      sourceCount: a.sources.size,
      ...(finite(a.lastWatchAtMs) ? { lastWatchAtMs: a.lastWatchAtMs } : {}),
    });
  }
  return out;
}

/**
 * 共现推断画像（v1.7 P1 / v1.8 P2 扩展负向，本地 item-item CF）：
 * 种子特征 P（sign=positive 取正向画像特征，sign=negative 取负向画像特征）
 * 与库内特征 F 在「含 P 的影片」中高频同时出现
 * （共现 ≥minFilms 部且支持度 ≥minSupport）时，把 F 以 inferred 特征加入画像。
 * 亲和度 = 0.5 × Σ(affinity(P)×support(P,F)) / 合格对数 —— 逐对取均值，
 * 支持度既做门槛也做强度（负向传播出负亲和度）；置信度 = min(0.6, 0.2×合格对数)，
 * 永远低于直接证据的置信度上限。已有直接画像证据或其他推断的特征
 * 绝不覆盖（正推断先跑、负推断后跑，负向调用看到的 profile 含正推断键）。
 * 纯确定性：同输入同输出；候选打分按 feature key 自然命中推断特征。
 */
export function inferCooccurrenceProfile(
  movies: RecommendMovie[],
  profile: ProfileFeature[],
  options: {
    minFilms?: number;
    minSupport?: number;
    maxFeatures?: number;
    affinityScale?: number;
    maxLiked?: number;
    sign?: 'positive' | 'negative';
  } = {},
): ProfileFeature[] {
  const minFilms = finite(options.minFilms) ? options.minFilms as number : CO_INFERENCE_MIN_FILMS;
  const minSupport = finite(options.minSupport) ? options.minSupport as number : CO_INFERENCE_MIN_SUPPORT;
  const maxFeatures = finite(options.maxFeatures) ? options.maxFeatures as number : CO_INFERENCE_MAX_FEATURES;
  const scale = finite(options.affinityScale) ? options.affinityScale as number : CO_INFERENCE_AFFINITY_SCALE;
  const maxLiked = finite(options.maxLiked) ? options.maxLiked as number : CO_INFERENCE_MAX_LIKED;
  const negative = options.sign === 'negative';
  if (!(minFilms >= 1) || !(minSupport > 0) || !(maxFeatures >= 1) || !(scale > 0)) return [];

  // 参与推断的种子特征：按 |affinity|×confidence 取最强若干（热门标签限流）
  const liked = profile
    .filter(p => !p.inferred && (negative ? p.affinity < 0 : p.affinity > 0))
    .sort((a, b) => Math.abs(b.affinity) * b.confidence - Math.abs(a.affinity) * a.confidence
      || a.key.localeCompare(b.key))
    .slice(0, maxLiked);
  if (!liked.length) return [];
  const likedByKey = new Map(liked.map(p => [p.key, p]));

  // 已有直接画像证据或其他推断（含负向/显式）的特征键：绝不推断覆盖
  const directKeys = new Set(profile.map(p => p.key));

  // 库内特征元信息索引 + 喜爱特征的倒排影片表
  const filmFeatures = new Map<number, Map<string, MovieFeature>>();
  const featureMeta = new Map<string, MovieFeature>();
  const filmsByLiked = new Map<string, RecommendMovie[]>();
  for (const m of movies || []) {
    const unique = new Map<string, MovieFeature>();
    for (const f of m.features || []) if (f.key) unique.set(f.key, f);
    if (!unique.size) continue;
    filmFeatures.set(m.dataId, unique);
    for (const [key, f] of unique) {
      if (!featureMeta.has(key)) featureMeta.set(key, f);
    }
    for (const p of liked) {
      if (unique.has(p.key)) {
        const list = filmsByLiked.get(p.key) || [];
        list.push(m);
        filmsByLiked.set(p.key, list);
      }
    }
  }

  // 共现统计：per (likedP, candidateF)；支持度 = 共现数 / 含 P 的影片总数（即 films.length）
  interface PairStat { co: number; support: number; }
  const pairs = new Map<string, PairStat>();
  for (const [likedKey, films] of filmsByLiked) {
    const likedTotal = films.length;
    if (likedTotal <= 0) continue;
    for (const m of films) {
      for (const key of filmFeatures.get(m.dataId)!.keys()) {
        if (key === likedKey || directKeys.has(key) || likedByKey.has(key)) continue;
        const pairKey = `${likedKey}\u0000${key}`;
        if (!pairs.has(pairKey)) pairs.set(pairKey, { co: 0, support: 0 });
        const stat = pairs.get(pairKey)!;
        stat.co += 1;
        stat.support = stat.co / likedTotal;
      }
    }
  }

  // 汇总每个候选特征的合格支持对 → 命对均值：affinity = scale × Σ(affinity(P)×support) / 对数。
  // 支持度既做门槛也做强度：支持度越高、关联的喜爱特征越强，推断亲和度越高。
  interface Agg { affinitySum: number; pairs: number; group: FeatureGroupKey; name: string; }
  const agg = new Map<string, Agg>();
  for (const [pairKey, stat] of pairs) {
    if (stat.co < minFilms || stat.support < minSupport) continue;
    const [likedKey, featureKey] = pairKey.split('\u0000');
    const p = likedByKey.get(likedKey);
    const meta0 = featureMeta.get(featureKey);
    if (!p || !meta0) continue;
    let meta = agg.get(featureKey);
    if (!meta) {
      meta = { affinitySum: 0, pairs: 0, group: meta0.group, name: meta0.name };
      agg.set(featureKey, meta);
    }
    meta.affinitySum += p.affinity * stat.support;
    meta.pairs += 1;
  }

  const out: ProfileFeature[] = [];
  for (const [key, a] of agg) {
    if (a.pairs <= 0) continue;
    const affinity = scale * a.affinitySum / a.pairs;
    const confidence = Math.min(0.6, 0.2 * a.pairs);
    if (!finite(affinity) || affinity === 0 || !finite(confidence)) continue;
    out.push({
      key,
      group: a.group,
      name: a.name,
      affinity: Math.max(-1, Math.min(1, affinity)),
      confidence,
      explicit: false,
      sourceKinds: [],
      sourceCount: 0,
      inferred: true,
    });
  }
  out.sort((x, y) => y.affinity - x.affinity || x.key.localeCompare(y.key));
  return out.slice(0, maxFeatures);
}

/**
 * 探索位选池（v1.8 P2，ε-greedy）：从「常规排序没呈现」的影片里挑画像边界与新领域影片，
 * 以固定梯度 rankScore 交错进列表（base 58 起，步长 11 → 每页约 1 个）。
 *
 * edge（拓展口味）：有正向特征命中、负向拉力 mild（> -EXPLORATION_MAX_NEG_PULL）；
 *   被显式 -1 或强负证据压住的影片不探索。
 * fresh（新片尝鲜）：与画像零交集，按新片优先 + 日期种子在窗口内轮换。
 *
 * 准入门槛（两类都要求）：available / 未标不感兴趣 / 完全未观看（watchState=unwatched）/
 *   不在常规候选与信号源集合 / 30 天内未被曝光过 / 180 天曝光 <3 次（跳过信号压制探索位）。
 * 冷启动（无正向画像）返回空——PRD「无证据不虚构推荐」。
 * 探索项 matchScore/rawMatch=0、confidence=0.15（low）；edge 带一条正向理由供脚注展示。
 */
export function pickExplorationSlots(
  movies: CandidateMovie[],
  profile: ProfileFeature[],
  excludeIds: ReadonlySet<number>,
  options: { nowMs: number; dailySeed?: number; maxItems?: number } = { nowMs: 0 },
): RankedCandidate[] {
  if (!profile.some(p => finite(p.affinity) && p.affinity > 0)) return [];
  const maxItems = finite(options.maxItems) && (options.maxItems as number) >= 0
    ? Math.floor(options.maxItems as number)
    : EXPLORATION_MAX_ITEMS;
  if (maxItems <= 0) return [];
  const nowMs = finite(options.nowMs) ? options.nowMs as number : 0;
  const seed = Number.isInteger(options.dailySeed) ? options.dailySeed as number : null;
  const jitterOf = (id: number): number => (seed === null ? 0 : dailyJitter(id, seed));

  const positiveByKey = new Map(profile.filter(p => p.affinity > 0).map(p => [p.key, p]));
  const negativeByKey = new Map(profile.filter(p => p.affinity < 0).map(p => [p.key, p]));

  interface PoolItem { dataId: number; pull: number; feature?: MovieFeature; }
  const edge: PoolItem[] = [];
  const fresh: number[] = [];
  for (const m of movies || []) {
    if (!m.available || m.disliked || m.watchState !== 'unwatched') continue;
    if (excludeIds.has(m.dataId)) continue;
    const exp = m.exposure;
    if (exp && (nowMs - exp.lastAtMs < EXPOSURE_COOLDOWN_DAYS * DAY_MS || exp.count180d >= 3)) continue;

    let posPull = 0;
    let negPull = 0;
    let best: { pull: number; feature: MovieFeature } | null = null;
    const seen = new Set<string>();
    for (const f of m.features || []) {
      if (!f.key || seen.has(f.key)) continue;
      seen.add(f.key);
      const pfPos = positiveByKey.get(f.key);
      if (pfPos) {
        const pull = (GROUP_WEIGHT.get(pfPos.group) || 0) * pfPos.affinity;
        if (finite(pull) && pull > 0) {
          posPull += pull;
          if (!best || pull > best.pull) best = { pull, feature: f };
        }
      }
      const pfNeg = negativeByKey.get(f.key);
      if (pfNeg) {
        const pull = (GROUP_WEIGHT.get(pfNeg.group) || 0) * pfNeg.affinity;
        if (finite(pull)) negPull += pull;
      }
    }
    if (posPull > 0) {
      if (negPull > -EXPLORATION_MAX_NEG_PULL && best) edge.push({ dataId: m.dataId, pull: posPull, feature: best.feature });
    } else if (negPull === 0) {
      fresh.push(m.dataId);
    }
  }

  const yearById = new Map((movies || []).map(m => [m.dataId, m.releaseYear ?? 0]));
  edge.sort((a, b) => b.pull - a.pull || jitterOf(b.dataId) - jitterOf(a.dataId) || a.dataId - b.dataId);
  // fresh：新片优先；有种子时在窗口内按日期轮换（每日不同）
  const freshSorted = fresh.slice().sort((a, b) => {
    const ya = yearById.get(a) ?? 0;
    const yb = yearById.get(b) ?? 0;
    return yb - ya || jitterOf(b) - jitterOf(a) || a - b;
  });
  const window = freshSorted.slice(0, EXPLORATION_FRESH_WINDOW);
  const offset = seed === null || !window.length
    ? 0
    : ((seed % window.length) + window.length) % window.length;
  const freshPicked: number[] = [];
  for (let i = 0; i < window.length && freshPicked.length < maxItems; i++) {
    freshPicked.push(window[(offset + i) % window.length]);
  }

  // 交错分配槽位：edge[0], fresh[0], edge[1], fresh[1] …，rankScore 按梯度递减
  const slots: RankedCandidate[] = [];
  let ei = 0;
  let fi = 0;
  for (let i = 0; slots.length < maxItems && (ei < edge.length || fi < freshPicked.length); i++) {
    const useEdge = i % 2 === 0 ? ei < edge.length : fi >= freshPicked.length;
    if (useEdge) {
      const item = edge[ei++];
      slots.push({
        dataId: item.dataId,
        rawMatch: 0,
        matchScore: 0,
        rankScore: EXPLORATION_RANK_BASE - slots.length * EXPLORATION_RANK_STEP,
        confidence: 0.15,
        confidenceLevel: 'low',
        mainFeatureKey: item.feature!.key,
        reasons: [{
          type: 'positive',
          group: item.feature!.group,
          key: item.feature!.key,
          name: item.feature!.name,
          affinity: positiveByKey.get(item.feature!.key)!.affinity,
          impact: 0,
          explicit: positiveByKey.get(item.feature!.key)!.explicit,
          sourceKinds: positiveByKey.get(item.feature!.key)!.sourceKinds,
          sourceCount: positiveByKey.get(item.feature!.key)!.sourceCount,
        }],
        isRecent: false,
        explore: true,
        exploreKind: 'edge',
      });
    } else if (fi < freshPicked.length) {
      const id = freshPicked[fi++];
      slots.push({
        dataId: id,
        rawMatch: 0,
        matchScore: 0,
        rankScore: EXPLORATION_RANK_BASE - slots.length * EXPLORATION_RANK_STEP,
        confidence: 0.15,
        confidenceLevel: 'low',
        mainFeatureKey: `explore:fresh:${id}`,
        reasons: [],
        isRecent: false,
        explore: true,
        exploreKind: 'fresh',
      });
    }
  }
  return slots;
}

function confidenceLevel(confidence: number): ConfidenceLevel {
  if (confidence >= 0.75) return 'high';
  if (confidence >= 0.40) return 'medium';
  return 'low';
}

interface Contribution {
  pf: ProfileFeature;
  feature: MovieFeature;
  group: FeatureGroupKey;
  groupAffinity: number;
  groupConfidence: number;
  impact: number;
}

/** 单候选打分；不满足准入条件时返回 null */
export function scoreCandidate(
  candidate: CandidateMovie,
  profile: ProfileFeature[],
  sourceIds: Set<number>,
  options: {
    nowMs: number;
    includeWatched: boolean;
    showRecent: boolean;
    rmin?: number;
    rmax?: number;
    /** 传入时启用每日抖动与今日主打加成 */
    dailySeed?: number;
    highlightKeys?: ReadonlySet<string>;
  },
): RankedCandidate | null {
  if (!candidate.available || candidate.disliked || sourceIds.has(candidate.dataId)) return null;
  if (candidate.watchState === 'inProgress' || candidate.watchState === 'unknown') return null;
  if (candidate.watchState === 'watched' && !options.includeWatched) return null;

  const exposure = candidate.exposure;
  const isRecent = !!exposure
    && options.nowMs - exposure.lastAtMs < EXPOSURE_COOLDOWN_DAYS * DAY_MS;
  // 近期曝光只降名次，不做硬排除。
  // 原设计把曝光过的影片 30 天内直接剔除：用户只是切到本 Tab 看了一眼，
  // 下次打开就少一批高匹配影片，反复几次后列表只剩低分残留——这明显不合理。
  // 被动曝光不等于「看过/不感兴趣」，不能消耗候选资格。

  const profileByKey = new Map(profile.map(p => [p.key, p]));
  const groups = new Map<FeatureGroupKey, Contribution[]>();
  const uniqueFeatures = new Map<string, MovieFeature>();
  for (const f of candidate.features || []) if (f.key) uniqueFeatures.set(f.key, f);
  for (const f of uniqueFeatures.values()) {
    const pf = profileByKey.get(f.key);
    if (!pf || pf.group !== f.group) continue;
    const list = groups.get(f.group) || [];
    list.push({
      pf,
      feature: f,
      group: f.group,
      groupAffinity: 0,
      groupConfidence: 0,
      impact: (GROUP_WEIGHT.get(f.group) || 0) * pf.affinity,
    });
    groups.set(f.group, list);
  }
  if (!groups.size) return null;

  let weightSum = 0;
  for (const g of groups.keys()) weightSum += GROUP_WEIGHT.get(g) || 0;
  if (!(weightSum > 0) || !finite(weightSum)) return null;

  const contributions: Contribution[] = [];
  let rawMatch = 0;
  let candidateConfidence = 0;
  for (const [group, list] of groups) {
    const groupAffinity = list.reduce((s, c) => s + c.pf.affinity, 0) / list.length;
    const groupConfidence = list.reduce((s, c) => s + c.pf.confidence, 0) / list.length;
    if (!finite(groupAffinity) || !finite(groupConfidence)) continue;
    // 多命中加成（v1.7 P1）：组内正向命中 n 条 → 组亲和度 ×(1+0.15×(n-1))，封顶 +45%。
    // 只提升正向组；负向组（命中 0 条正向）保持原值，不软化负向证据。
    const positiveHits = list.reduce((n, c) => n + (c.pf.affinity > 0 ? 1 : 0), 0);
    const boostedAffinity = groupAffinity > 0 && positiveHits > 1
      ? groupAffinity * (1 + MULTI_HIT_STEP * Math.min(positiveHits - 1, MULTI_HIT_MAX_STEPS))
      : groupAffinity;
    const normalizedWeight = (GROUP_WEIGHT.get(group) || 0) / weightSum;
    rawMatch += normalizedWeight * boostedAffinity;
    candidateConfidence += normalizedWeight * groupConfidence;
    for (const c of list) {
      c.groupAffinity = groupAffinity;
      c.groupConfidence = groupConfidence;
      contributions.push(c);
    }
  }
  if (!finite(rawMatch) || rawMatch <= 0) return null;

  const positive = contributions.filter(c => c.pf.affinity > 0);
  if (!positive.length) return null;   // 必须至少精确命中一个正向偏好特征

  const tier = (a: Contribution, b: Contribution): number => {
    const ga = GROUP_INDEX.get(a.group) ?? 99;
    const gb = GROUP_INDEX.get(b.group) ?? 99;
    return ga - gb || a.feature.key.localeCompare(b.feature.key);
  };
  const byImpactDesc = (a: Contribution, b: Contribution): number => b.impact - a.impact || tier(a, b);
  const main = [...positive].sort(byImpactDesc)[0];

  const reasonOf = (c: Contribution, type: 'positive' | 'negative'): RecommendReason => ({
    type,
    group: c.group,
    key: c.feature.key,
    name: c.feature.name,
    affinity: c.pf.affinity,
    impact: c.impact,
    explicit: c.pf.explicit,
    sourceKinds: c.pf.sourceKinds,
    sourceCount: c.pf.sourceCount,
    ...(c.pf.inferred ? { inferred: true } : {}),
  });
  const reasons: RecommendReason[] = [
    ...positive.sort(byImpactDesc).slice(0, 2).map(c => reasonOf(c, 'positive')),
    ...contributions.filter(c => c.pf.affinity < 0)
      .sort((a, b) => a.impact - b.impact || tier(a, b)).slice(0, 1).map(c => reasonOf(c, 'negative')),
  ];

  // 展示分按非负数四舍五入（恰为 .5 向上）；准入使用未舍入的 rawMatch。
  const matchScore = Math.floor(100 * Math.max(0, rawMatch) + 0.5);
  // 阶梯罚分（v1.6）：180 天窗口内第 1/2/≥3 次被曝光分别罚 3/8/15 分。
  // 「被动曝光一次」仍然只是小额降名次；但被反复看见却从未被点开的影片
  // （跳过信号）会逐步沉底，给新候选让位。封顶 15 绝不硬排除；
  // showRecent（主动查看近推）仍然全免罚。
  const exposurePenalty = isRecent && !options.showRecent
    ? exposurePenaltyFor(candidate.exposure?.count180d ?? 0)
    : 0;
  // 今日主打（v1.6）：命中当日轮换特征的候选获得固定排序加成。
  const dailyHitKey = options.highlightKeys
    ? [...uniqueFeatures.keys()].find(k => options.highlightKeys!.has(k))
    : undefined;
  const highlightBonus = dailyHitKey ? DAILY_HIGHLIGHT_BONUS : 0;
  // 每日抖动（v1.6）：±2 内的确定性扰动，只影响顺序不影响展示分。
  // 高分段基本保持，中低分段每天洗牌；同日恒定（种子=日期），跨日变化。
  const jitter = Number.isInteger(options.dailySeed)
    ? dailyJitter(candidate.dataId, options.dailySeed as number)
    : 0;
  const rankScore = matchScore - exposurePenalty + highlightBonus + jitter;
  const confidence = Math.max(0, Math.min(1, candidateConfidence));

  return {
    dataId: candidate.dataId,
    rawMatch,
    matchScore,
    rankScore: finite(rankScore) ? rankScore : matchScore,
    confidence,
    confidenceLevel: confidenceLevel(confidence),
    mainFeatureKey: main.feature.key,
    reasons,
    isRecent,
    ...(dailyHitKey ? { dailyHitKey } : {}),
  };
}

/**
 * 页级多样性：优先让同一主特征最多出现 4 条，再把页填满。
 *
 * 原实现把超出上限的候选一律延后到下一页，若候选集中在少数特征上，
 * 第一页就只有 4 条、其余全部堆到后面——屏幕上大片空白，用户看到的就是
 * 「一页只展示四个」。这里改为两遍：第一遍按多样性配额挑，页仍有空位时
 * 第二遍用被延后的候选补足（仍按 rankScore 排序），候选总数与顺序不变。
 */
export function buildPages(
  candidates: RankedCandidate[],
  pageSize = DEFAULT_PAGE_SIZE,
  maxPerFeature = DEFAULT_MAX_PER_FEATURE,
): RankedCandidate[][] {
  const size = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : DEFAULT_PAGE_SIZE;
  const max = Number.isInteger(maxPerFeature) && maxPerFeature > 0 ? maxPerFeature : DEFAULT_MAX_PER_FEATURE;
  const byScore = (a: RankedCandidate, b: RankedCandidate): number =>
    b.rankScore - a.rankScore
    || b.rawMatch - a.rawMatch
    || b.confidence - a.confidence
    || a.dataId - b.dataId;
  const pages: RankedCandidate[][] = [];
  let queue = candidates;
  while (queue.length) {
    const page: RankedCandidate[] = [];
    const deferred: RankedCandidate[] = [];
    const used = new Map<string, number>();
    for (const c of queue) {
      const n = used.get(c.mainFeatureKey) || 0;
      if (page.length < size && n < max) {
        page.push(c);
        used.set(c.mainFeatureKey, n + 1);
      } else {
        deferred.push(c);
      }
    }
    if (!page.length) break;   // 防御：理论上不会发生，避免死循环
    if (page.length < size && deferred.length) {
      page.push(...deferred.splice(0, size - page.length));
      page.sort(byScore);
    }
    pages.push(page);
    queue = deferred;
  }
  return pages;
}

/** 一次计算：画像 → 候选 → 排序 → 分页。所有时间显式传入，无隐式依赖。 */
export function computeRecommendations(input: RecommendInput): RecommendResult {
  const nowMs = finite(input.nowMs) ? input.nowMs : 0;
  const rmin = finite(input.rmin) ? input.rmin as number : 0;
  const rmax = finite(input.rmax) ? input.rmax as number : 5;
  // 每日变化（v1.6）只在显式传入种子时启用：服务层按本地日期生成，
  // 不传则保持完全确定行为（相同输入 → 相同输出与顺序，旧测试基线不变）。
  const dailySeed = Number.isInteger(input.dailySeed) ? input.dailySeed as number : null;

  const signals: DerivedSignal[] = [];
  const sourceCounts: Record<SignalSource, number> = { favorite: 0, rating: 0, watch: 0, browse: 0 };
  for (const s of input.signals || []) {
    const d = deriveMovieSignal(s, nowMs, rmin, rmax);
    if (!d) continue;
    signals.push(d);
    sourceCounts[d.source]++;
  }
  const sourceIds = new Set(signals.map(s => s.dataId));

  const directProfile = buildProfile(
    input.movies,
    signals,
    input.explicitPreferences || [],
    rmin,
    rmax,
    nowMs,
  );
  // 共现推断（v1.7 P1 正向 / v1.8 P2 负向）：库内特征共现 → 无直接证据的关联特征
  // 入画像（亲和度减半）。正向先跑、负向后跑——负向调用看到的 profile 含正向推断键，
  // directKeys 保证两者绝不互相覆盖。直接画像为空时推断返回空，冷启动语义不变。
  const posInferred = inferCooccurrenceProfile(input.movies || [], directProfile, { sign: 'positive' });
  const mergedProfile = [...directProfile, ...posInferred];
  const negInferred = inferCooccurrenceProfile(input.movies || [], mergedProfile, { sign: 'negative' });
  const profile = [...mergedProfile, ...negInferred];
  const coldStart = !profile.some(p => p.affinity > 0);
  const dailyHighlights = dailySeed === null ? [] : dailyHighlightFeatures(profile, dailySeed);
  const highlightKeys = new Set(dailyHighlights.map(h => h.key));

  const candidates: RankedCandidate[] = [];
  for (const movie of input.movies || []) {
    const scored = scoreCandidate(movie, profile, sourceIds, {
      nowMs,
      includeWatched: !!input.includeWatched,
      showRecent: !!input.showRecent,
      rmin,
      rmax,
      ...(dailySeed !== null ? { dailySeed, highlightKeys } : {}),
    });
    if (scored) candidates.push(scored);
  }
  // 探索位（v1.8 P2）：常规候选之外的画像边界（edge）与新领域（fresh）影片，
  // 以固定梯度 rankScore 交错进列表——每页约 1 个，防信息茧房。
  // 冷启动时函数内部返回空（无证据不虚构推荐）。
  if (candidates.length || profile.some(p => p.affinity > 0)) {
    const excludeIds = new Set<number>(sourceIds);
    for (const c of candidates) excludeIds.add(c.dataId);
    candidates.push(...pickExplorationSlots(input.movies || [], profile, excludeIds, {
      nowMs,
      ...(dailySeed !== null ? { dailySeed } : {}),
    }));
  }
  candidates.sort((a, b) =>
    b.rankScore - a.rankScore
    || b.rawMatch - a.rawMatch
    || b.confidence - a.confidence
    || a.dataId - b.dataId);

  const pages = buildPages(candidates, input.pageSize, input.maxPerFeature);
  return { profile, coldStart, candidates, pages, total: candidates.length, sourceCounts, dailyHighlights };
}
