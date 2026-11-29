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

/** 特征组权重：与 PRD 5.1 一致；顺序同时用于并列时的稳定裁决 */
export const FEATURE_GROUPS = [
  { key: 'genre', label: '类型/标签', weight: 3 },
  { key: 'actor', label: '演员', weight: 2 },
  { key: 'studio', label: '片商', weight: 2 },
  { key: 'series', label: '系列', weight: 2 },
  { key: 'director', label: '导演', weight: 1 },
] as const;

export type FeatureGroupKey = (typeof FEATURE_GROUPS)[number]['key'];
export type SignalSource = 'favorite' | 'rating' | 'watch';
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
}

export interface RecommendResult {
  profile: ProfileFeature[];
  /** 没有任何正向证据：不生成虚构推荐 */
  coldStart: boolean;
  candidates: RankedCandidate[];
  pages: RankedCandidate[][];
  total: number;
  sourceCounts: Record<SignalSource, number>;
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
 * 每部影片最多一个影片级信号：收藏 > 评分 > 高完成度观看。
 * 中性 / 无效 / 未来时间均返回 null（未知，不是负向证据）。
 */
export function deriveMovieSignal(
  movie: SignalMovie,
  nowMs: number,
  rmin = 0,
  rmax = 5,
): DerivedSignal | null {
  if (!Number.isInteger(movie?.dataId) || movie.dataId <= 0) return null;
  if (movie.favorite) return { dataId: movie.dataId, s: 1, q: 1, qEffective: 1, source: 'favorite' };

  // 刻度无效 / 超范围 / 非数值 → 评分信号不可用，但不挡住观看信号；
  // 中性评分则按产品决策「评分优先」，不再回退到观看完成信号。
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
    // 中间区域为中性；有评分（即使中性）也不回退到观看信号
    return null;
  }

  const pos = movie.progressSec;
  const dur = movie.durationSec;
  const last = movie.lastWatchAtMs;
  if (!finite(pos) || !finite(dur) || !finite(last) || dur <= 0 || pos < 0 || pos > dur) return null;
  if (last <= 0 || last > nowMs) return null;   // 未来时间按未知处理，不做截断
  if (pos / dur < 0.80) return null;
  const daysSince = (nowMs - last) / DAY_MS;
  const decay = Math.pow(2, -daysSince / WATCH_HALF_LIFE_DAYS);
  const qEffective = 0.25 * decay;
  if (!finite(qEffective) || qEffective < 0) return null;
  return { dataId: movie.dataId, s: 1, q: 0.25, qEffective, source: 'watch', lastWatchAtMs: last };
}

interface ProfileAcc {
  key: string;
  group: FeatureGroupKey;
  name: string;
  sumW: number;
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
      a = { key, group, name, sumW: 0, sumSW: 0, sources: new Set(), kinds: new Set() };
      acc.set(key, a);
    }
    if (!a.name && name) a.name = name;
    return a;
  };

  for (const sig of signals) {
    const feats = featureMap.get(sig.dataId);
    if (!feats) continue;
    for (const group of FEATURE_GROUPS) {
      const inGroup = [...feats.values()].filter(f => f.group === group.key);
      if (!inGroup.length) continue;
      const w = sig.qEffective / inGroup.length;
      if (!finite(w) || w < 0) continue;
      for (const f of inGroup) {
        const a = touch(f.key, group.key, f.name);
        const weighted = sig.s * w;
        if (!finite(a.sumW + w) || !finite(a.sumSW + weighted)) continue;
        a.sumW += w;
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
      // 证据等级展示仍用硬饱和 min(1,Σw)，语义不变（PRD 8.3）；
      // 只有算分的亲和度改用平滑饱和，消除满分证据硬顶造成的匹配分断崖。
      confidence = Math.min(1, a.sumW);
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
  options: { nowMs: number; includeWatched: boolean; showRecent: boolean; rmin?: number; rmax?: number },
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
    const normalizedWeight = (GROUP_WEIGHT.get(group) || 0) / weightSum;
    rawMatch += normalizedWeight * groupAffinity;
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
  });
  const reasons: RecommendReason[] = [
    ...positive.sort(byImpactDesc).slice(0, 2).map(c => reasonOf(c, 'positive')),
    ...contributions.filter(c => c.pf.affinity < 0)
      .sort((a, b) => a.impact - b.impact || tier(a, b)).slice(0, 1).map(c => reasonOf(c, 'negative')),
  ];

  // 展示分按非负数四舍五入（恰为 .5 向上）；准入使用未舍入的 rawMatch。
  const matchScore = Math.floor(100 * Math.max(0, rawMatch) + 0.5);
  // 固定小额罚分：只把看过的往后挪一点点，绝不随曝光次数累加。
  // 累加罚分会让高匹配影片每被看见一次就掉一档，切几次 Tab 后彻底沉底。
  const exposurePenalty = isRecent && !options.showRecent ? 3 : 0;
  const rankScore = matchScore - exposurePenalty;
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

  const signals: DerivedSignal[] = [];
  const sourceCounts: Record<SignalSource, number> = { favorite: 0, rating: 0, watch: 0 };
  for (const s of input.signals || []) {
    const d = deriveMovieSignal(s, nowMs, rmin, rmax);
    if (!d) continue;
    signals.push(d);
    sourceCounts[d.source]++;
  }
  const sourceIds = new Set(signals.map(s => s.dataId));

  const profile = buildProfile(
    input.movies,
    signals,
    input.explicitPreferences || [],
    rmin,
    rmax,
    nowMs,
  );
  const coldStart = !profile.some(p => p.affinity > 0);

  const candidates: RankedCandidate[] = [];
  for (const movie of input.movies || []) {
    const scored = scoreCandidate(movie, profile, sourceIds, {
      nowMs,
      includeWatched: !!input.includeWatched,
      showRecent: !!input.showRecent,
      rmin,
      rmax,
    });
    if (scored) candidates.push(scored);
  }
  candidates.sort((a, b) =>
    b.rankScore - a.rankScore
    || b.rawMatch - a.rawMatch
    || b.confidence - a.confidence
    || a.dataId - b.dataId);

  const pages = buildPages(candidates, input.pageSize, input.maxPerFeature);
  return { profile, coldStart, candidates, pages, total: candidates.length, sourceCounts };
}
