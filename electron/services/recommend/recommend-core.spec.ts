import { describe, expect, it } from 'vitest';
import {
  affinityEvidenceWeight,
  AFFINITY_WEIGHT_SCALE,
  buildPages,
  computeRecommendations,
  dailyHighlightFeatures,
  DAY_MS,
  deriveMovieSignal,
  makeFeatureKey,
  normalizeFeatureName,
  recencyWeight,
  scoreCandidate,
  type CandidateMovie,
  type FeatureGroupKey,
  type MovieFeature,
  type ProfileFeature,
  type RankedCandidate,
  type SignalMovie,
} from './recommend-core';

const NOW = Date.UTC(2026, 10, 24);

function feat(group: FeatureGroupKey, name: string, id?: number): MovieFeature {
  return { group, name, key: makeFeatureKey(group, name, id) };
}
function signal(over: Partial<SignalMovie> & { dataId: number }): SignalMovie {
  return { favorite: false, grade: null, progressSec: null, durationSec: null, lastWatchAtMs: null, ...over };
}
function candidate(
  dataId: number,
  features: MovieFeature[],
  over: Partial<CandidateMovie> = {},
): CandidateMovie {
  return {
    dataId,
    features,
    available: true,
    watchState: 'unwatched',
    disliked: false,
    ...over,
  };
}

describe('特征键规范化', () => {
  it('NFC + 空白合并 + 大小写归一', () => {
    expect(normalizeFeatureName('  ＡＢＣ　  Ｄｅｆ  ')).toBe('ａｂｃ ｄｅｆ');
    expect(normalizeFeatureName('A\u0301  B')).toBe(normalizeFeatureName('Á B'));
  });
  it('实体 ID 优先，没有 ID 用规范化名称', () => {
    expect(makeFeatureKey('actor', '小明', 42)).toBe('actor:id:42');
    expect(makeFeatureKey('genre', '  剧情  ')).toBe('genre:n:剧情');
    expect(makeFeatureKey('genre', '  ')).toBe('');
  });
});

describe('影片级信号（收藏 > 评分 > 高完成度观看）', () => {
  it('收藏覆盖低评分与观看信号', () => {
    const s = deriveMovieSignal(
      signal({ dataId: 1, favorite: true, grade: 0.2, progressSec: 100, durationSec: 100, lastWatchAtMs: NOW - 100 }),
      NOW,
    );
    expect(s).toMatchObject({ s: 1, q: 1, qEffective: 1, source: 'favorite' });
  });
  it('评分阈值边界与归一化', () => {
    expect(deriveMovieSignal(signal({ dataId: 2, grade: 5 }), NOW)).toMatchObject({ s: 1, q: 1 });
    expect(deriveMovieSignal(signal({ dataId: 3, grade: 3.5 }), NOW)).toMatchObject({ s: 1, q: 0.5 });
    expect(deriveMovieSignal(signal({ dataId: 4, grade: 2 }), NOW)).toMatchObject({ s: -1, q: 0.5 });
    expect(deriveMovieSignal(signal({ dataId: 5, grade: 0.1 }), NOW)).toMatchObject({ s: -1, q: 0.975 });
    expect(deriveMovieSignal(signal({ dataId: 6, grade: 2.5 }), NOW)).toBeNull();
  });
  it('无效刻度 / 超范围评分不静默截断，且不挡住观看信号', () => {
    const s = signal({
      dataId: 7, grade: 99, progressSec: 90, durationSec: 100, lastWatchAtMs: NOW - 1000,
    });
    expect(deriveMovieSignal(s, NOW)).toMatchObject({ source: 'watch', q: 0.25 });
    expect(deriveMovieSignal(s, NOW, 5, 0)).toMatchObject({ source: 'watch' });
  });
  it('观看完成度边界、未来时间与 180 天半衰期', () => {
    const base = { dataId: 8, progressSec: 80, durationSec: 100 };
    expect(deriveMovieSignal(signal({ ...base, lastWatchAtMs: NOW }), NOW)?.qEffective).toBeCloseTo(0.25);
    expect(deriveMovieSignal(signal({ ...base, progressSec: 79.9, lastWatchAtMs: NOW }), NOW)).toBeNull();
    expect(deriveMovieSignal(signal({ ...base, lastWatchAtMs: NOW + 1 }), NOW)).toBeNull();
    const half = deriveMovieSignal(signal({ ...base, lastWatchAtMs: NOW - 180 * DAY_MS }), NOW);
    expect(half?.qEffective).toBeCloseTo(0.125);
    expect(deriveMovieSignal(signal({ dataId: 9, progressSec: 90, durationSec: 100, lastWatchAtMs: NaN }), NOW)).toBeNull();
    expect(deriveMovieSignal(signal({ ...base, lastWatchAtMs: NOW - 10 * DAY_MS }), NOW)?.lastWatchAtMs)
      .toBe(NOW - 10 * DAY_MS);
  });
  it('未评分为 0 的影片仍可由高完成度观看产生信号', () => {
    expect(deriveMovieSignal(signal({
      dataId: 10, grade: 0, progressSec: 95, durationSec: 100, lastWatchAtMs: NOW,
    }), NOW)?.source).toBe('watch');
  });
});

describe('画像与打分', () => {
  const genre = feat('genre', '剧情');
  const actor = feat('actor', '演员A', 1);

  it('画像可见性携带最近观看时间与来源类别（PRD 6.3）', () => {
    const r = computeRecommendations({
      movies: [candidate(1, [genre])],
      signals: [signal({
        dataId: 1, grade: 0, progressSec: 95, durationSec: 100, lastWatchAtMs: NOW - 5 * DAY_MS,
      })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(r.profile[0].lastWatchAtMs).toBe(NOW - 5 * DAY_MS);
    expect(r.profile[0].sourceKinds).toContain('watch');
    expect(r.profile[0].sourceCount).toBe(1);
  });
  it('相反信号相抵、未知特征不产生负分', () => {
    const r = computeRecommendations({
      movies: [candidate(1, [genre]), candidate(2, [genre]), candidate(3, [feat('genre', '未知类型')])],
      signals: [signal({ dataId: 1, grade: 3.5 }), signal({ dataId: 2, grade: 2 })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const p = r.profile.find(x => x.key === genre.key);
    expect(p?.affinity).toBeCloseTo(0);
    expect(r.candidates).toHaveLength(0);
    expect(r.coldStart).toBe(true);
  });

  it('显式偏好覆盖派生值且不衰减', () => {
    const r = computeRecommendations({
      movies: [candidate(1, [genre]), candidate(2, [genre])],
      signals: [signal({ dataId: 1, grade: 5 })],
      explicitPreferences: [{ key: genre.key, value: -1, name: genre.name, group: 'genre' }],
      includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const p = r.profile.find(x => x.key === genre.key);
    expect(p).toMatchObject({ affinity: -1, confidence: 1, explicit: true });
    expect(r.candidates).toHaveLength(0);
  });

  it('rawMatch 小正数仍入选但展示分可以是 0', () => {
    // 极旧的弱观看信号（q=0.25×2^-40）产生极小正亲和度
    const r = computeRecommendations({
      movies: [candidate(1, [genre]), candidate(2, [genre])],
      signals: [signal({
        dataId: 2, progressSec: 100, durationSec: 100,
        lastWatchAtMs: NOW - 40 * 180 * DAY_MS,
      })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].rawMatch).toBeGreaterThan(0);
    expect(r.candidates[0].matchScore).toBe(0);
  });

  it('证据权重平滑饱和：单条满分不再硬顶到 1（v1.5 断崖修复）', () => {
    expect(AFFINITY_WEIGHT_SCALE).toBe(0.4);
    // 旧公式 min(1,Σw)：Σw=1 就是 1，之后完全饱和 → affinity 只有离散几档
    // 新公式：单调趋近 1 但永不硬顶，且相邻证据量的增量递减（凹函数）
    const w1 = affinityEvidenceWeight(1);
    const w2 = affinityEvidenceWeight(2);
    const w4 = affinityEvidenceWeight(4);
    expect(w1).toBeLessThan(1);
    expect(w1).toBeGreaterThan(0.9);      // 高分端仍保留
    expect(w2).toBeGreaterThan(w1);
    expect(w4).toBeGreaterThan(w2);
    expect(w2 - w1).toBeGreaterThan(w4 - w2);  // 增量递减 = 平滑饱和
    expect(affinityEvidenceWeight(0)).toBe(0);
    expect(affinityEvidenceWeight(NaN)).toBe(0);
    // 证据量极小（极旧观看信号）仍返回极小正数，准入判断不受影响
    expect(affinityEvidenceWeight(1e-12)).toBeGreaterThan(0);
  });

  it('多档证据量的匹配分连续，不再出现 100→80 断崖（v1.5）', () => {
    const g = (n: string) => feat('genre', n);
    const a = (n: string, id: number) => feat('actor', n, id);
    const st = (n: string) => feat('studio', n);
    const sources = [
      { feats: [g('剧情'), a('演员A', 1), st('片商X')], grade: 5 },
      { feats: [g('剧情'), a('演员B', 2), st('片商X')], grade: 5 },
      { feats: [g('爱情'), a('演员A', 1)], grade: 4 },
      { feats: [g('悬疑'), st('片商Y')], grade: 4 },
    ];
    const movies = sources.map((s, i) => candidate(100 + i, s.feats));
    const signals = sources.map((s, i) => signal({ dataId: 100 + i, grade: s.grade }));
    const combos = [
      // v1.7 起组内多正向命中会获得加成（×1.15 起），本测试考察的是
      // 「证据量 → 分数」的连续性，所有组合限定每组最多 1 条正向命中
      [g('剧情'), a('演员A', 1), st('片商X')], [g('剧情'), a('演员A', 1)],
      [g('剧情')], [g('悬疑'), a('演员A', 1)], [a('演员A', 1)],
      [g('爱情'), a('演员B', 2)], [st('片商X')], [g('剧情'), g('未知')],
      [g('爱情')], [a('演员B', 2), st('片商X')], [g('悬疑'), st('片商Y')],
      [g('悬疑')], [st('片商Y')], [g('剧情'), st('片商Y')],
    ];
    combos.forEach((f, i) => movies.push(candidate(i + 1, f)));
    const r = computeRecommendations({
      movies, signals, explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const scores = [...new Set(r.candidates.map(c => c.matchScore))].sort((x, y) => y - x);
    // 旧公式同场景档位稀疏（例：100/90/83/80/67，最大断层 13 分）
    // 新公式相邻档位差应显著收窄
    const gaps = scores.slice(1).map((v, i) => scores[i] - v);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(6);
    expect(scores.length).toBeGreaterThanOrEqual(6);   // 档位足够多 = 曲线而非几簇
    expect(scores[0]).toBeGreaterThanOrEqual(90);      // 高分端保留
  });

  it('负向亲和度降低 rawMatch，已观看与信号来源影片被排除', () => {
    const r = computeRecommendations({
      movies: [
        candidate(1, [genre]),
        candidate(2, [genre], { watchState: 'watched' }),
        candidate(3, [genre], { watchState: 'inProgress' }),
        candidate(4, [genre], { disliked: true }),
        candidate(5, [genre], { available: false }),
      ],
      signals: [signal({ dataId: 1, grade: 5 })],
      explicitPreferences: [], includeWatched: true, showRecent: false, nowMs: NOW,
    });
    expect(r.candidates.map(c => c.dataId)).toEqual([2]);  // 1 是信号来源，3/4/5 被资格规则排除；2 已看但开关打开
  });
});

describe('曝光、分页与多样性', () => {
  const main = feat('genre', '主类型');

  it('曝光阶梯罚分：1/2/≥3 次 → 3/8/15 分封顶，不硬排除，展示分不变', () => {
    const movies = [candidate(1, [main]), candidate(2, [main])];
    const signals = [signal({ dataId: 2, grade: 5, favorite: true })];
    // 信号来源影片需要带同一特征才能让画像有正向证据
    const base = {
      movies,
      signals, explicitPreferences: [], includeWatched: false, nowMs: NOW,
    };
    const run = (count180d: number, showRecent = false): RankedCandidate =>
      computeRecommendations({
        ...base,
        movies: movies.map(m => m.dataId === 1
          ? { ...m, exposure: { dataId: 1, lastAtMs: NOW - 10 * DAY_MS, count180d } }
          : m),
        showRecent,
      }).candidates[0];

    const first = run(1);
    expect(first.isRecent).toBe(true);
    expect(first.rankScore).toBe(first.matchScore - 3);
    expect(run(2).rankScore).toBe(first.matchScore - 8);
    // 曝光 99 次封顶 15 分：跳过信号逐步沉底，但绝不硬排除
    const many = run(99);
    expect(many.rankScore).toBe(first.matchScore - 15);
    expect(many.matchScore).toBe(first.matchScore);
    // 主动查看免罚；曝光窗口外（count=0）不罚
    expect(run(1, true).rankScore).toBe(run(1, true).matchScore);
    expect(run(0).rankScore).toBe(run(0).matchScore);
  });

  it('同特征先按 4 条配额分散，页未满时用剩余候选填满', () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => ({
      dataId: i + 1, rawMatch: 1, matchScore: 100, rankScore: 100 - i,
      confidence: 1, confidenceLevel: 'high' as const,
      mainFeatureKey: 'genre:n:a', reasons: [], isRecent: false,
    }));
    const small = buildPages(make(9));
    expect(small.map(p => p.length)).toEqual([9]);
    expect(small.flat().map(c => c.dataId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const large = buildPages(make(25));
    expect(large.map(p => p.length)).toEqual([20, 5]);
    expect(large.flat().map(c => c.dataId)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });

  it('相同输入产生完全相同结果', () => {
    const input = {
      movies: [candidate(1, [main]), candidate(2, [feat('actor', '演员A', 1)])],
      signals: [signal({ dataId: 3, grade: 4, favorite: true })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    };
    input.movies.push(candidate(3, [main]));
    const a = computeRecommendations(input);
    const b = computeRecommendations(input);
    expect(a).toEqual(b);
  });
});

describe('观看证据细分：放弃/停滞/中性回退（v1.6）', () => {
  const genre = feat('genre', '剧情');
  const TEN_D = NOW - 10 * DAY_MS;

  it('早期放弃（<35% 且停滞 ≥7 天）= 负证据，越早弃越强，随半衰期衰减', () => {
    const early = deriveMovieSignal(signal({ dataId: 1, progressSec: 5, durationSec: 100, lastWatchAtMs: TEN_D }), NOW);
    expect(early).toMatchObject({ s: -1, source: 'watch' });
    expect(early!.q).toBeCloseTo(0.3 * 0.95);
    const later = deriveMovieSignal(signal({ dataId: 2, progressSec: 30, durationSec: 100, lastWatchAtMs: TEN_D }), NOW);
    expect(later!.q).toBeCloseTo(0.3 * 0.7);
    expect(later!.q).toBeLessThan(early!.q);
    // 半年前放弃：证据减半（180 天半衰期同样作用于负向）
    const old = deriveMovieSignal(signal({ dataId: 3, progressSec: 5, durationSec: 100, lastWatchAtMs: NOW - 180 * DAY_MS }), NOW);
    expect(old!.qEffective).toBeCloseTo(0.3 * 0.95 * 0.5);
  });

  it('7 天内仍在观看不下结论（静默期），≥7 天的中途停滞是弱正证据', () => {
    expect(deriveMovieSignal(signal({ dataId: 1, progressSec: 5, durationSec: 100, lastWatchAtMs: NOW - 6 * DAY_MS }), NOW)).toBeNull();
    const stalled = deriveMovieSignal(signal({ dataId: 2, progressSec: 50, durationSec: 100, lastWatchAtMs: NOW - 7 * DAY_MS }), NOW);
    expect(stalled).toMatchObject({ s: 1, q: 0.1, source: 'watch' });
  });

  it('中性评分回退观看证据：高完成度降为 0.15，无观看进度仍为 null', () => {
    // 2.5 ∈ (0+2, 0+3.5) 中性区
    expect(deriveMovieSignal(signal({ dataId: 1, grade: 2.5, progressSec: 95, durationSec: 100, lastWatchAtMs: NOW }), NOW))
      .toMatchObject({ s: 1, q: 0.15, source: 'watch' });
    expect(deriveMovieSignal(signal({ dataId: 2, grade: 2.5 }), NOW)).toBeNull();
    // 超范围评分（刻度无效）不视为中性：观看证据保留完整 0.25 权重
    expect(deriveMovieSignal(signal({ dataId: 3, grade: 99, progressSec: 95, durationSec: 100, lastWatchAtMs: NOW }), NOW)?.q).toBe(0.25);
  });

  it('放弃影片的特征成为负画像，同类候选被压出列表', () => {
    const r = computeRecommendations({
      movies: [candidate(1, [genre]), candidate(2, [genre])],
      signals: [signal({ dataId: 1, progressSec: 5, durationSec: 100, lastWatchAtMs: TEN_D })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const p = r.profile.find(x => x.key === genre.key);
    expect(p?.affinity).toBeLessThan(0);
    // 候选 2 特征亲和度为负 → rawMatch ≤ 0 不准入；候选 1 是信号来源被排除
    expect(r.candidates).toHaveLength(0);
    expect(r.sourceCounts.watch).toBe(1);
  });

  it('PositionSec=0 的进度行（打开未播放/看完重置）不产生信号，影片不被误伤', () => {
    // playback-store 明载 PositionSec 可为 0：这类行没有观看信息，绝不能当 0% 放弃派生满额负分
    expect(deriveMovieSignal(signal({ dataId: 1, progressSec: 0, durationSec: 100, lastWatchAtMs: TEN_D }), NOW)).toBeNull();
    const r = computeRecommendations({
      movies: [candidate(1, [genre]), candidate(2, [genre])],
      signals: [
        signal({ dataId: 2, grade: 5, favorite: true }),
        signal({ dataId: 1, progressSec: 0, durationSec: 100, lastWatchAtMs: TEN_D }),
      ],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    // pos=0 影片不是负证据来源，画像只来自收藏，影片正常入候选（film 2 是信号源被排除）
    expect(r.candidates.map(c => c.dataId)).toEqual([1]);
    expect(r.profile.find(p => p.key === genre.key)?.affinity).toBeGreaterThan(0);
    expect(r.sourceCounts.watch).toBe(0);
  });
});

describe('每日变化：种子抖动与今日主打（v1.6）', () => {
  function fixture() {
    const movies = [1, 2, 3, 4, 5, 6].map(i => candidate(i, [feat('genre', '剧情')]));
    movies.push(candidate(7, [feat('genre', '剧情')]));
    return { movies, signals: [signal({ dataId: 7, grade: 5, favorite: true })] };
  }

  it('不传 dailySeed 保持 v1.5 完全确定行为（无抖动、无主打）', () => {
    const { movies, signals } = fixture();
    const input = { movies, signals, explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW };
    const a = computeRecommendations(input);
    const b = computeRecommendations(input);
    expect(a.candidates.map(c => c.rankScore)).toEqual(b.candidates.map(c => c.rankScore));
    for (const c of a.candidates) expect(c.rankScore).toBe(c.matchScore);
    expect(a.dailyHighlights).toEqual([]);
  });

  it('同种子完全可复现；未命主打时抖动在 ±2 内且跨种子改变顺序', () => {
    const { movies, signals } = fixture();
    const base = { movies, signals, explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW };
    const a = computeRecommendations({ ...base, dailySeed: 20261129 });
    expect(a.candidates).toEqual(computeRecommendations({ ...base, dailySeed: 20261129 }).candidates);
    // 单正向特征 → 所有候选都命中当日主打（+4），差值 = 4 + jitter ∈ [2, 6]
    for (const c of a.candidates) {
      const d = c.rankScore - c.matchScore;
      expect(d).toBeGreaterThanOrEqual(2);
      expect(d).toBeLessThanOrEqual(6);
      expect(c.dailyHitKey).toBe('genre:n:剧情');
    }
    // 纯抖动单测：不经主打加成，差值即抖动本身
    const profile: ProfileFeature[] = [{
      key: 'genre:n:剧情', group: 'genre', name: '剧情', affinity: 1, confidence: 1,
      explicit: false, sourceKinds: ['favorite'], sourceCount: 1,
    }];
    const c = candidate(123, [feat('genre', '剧情')]);
    const opt = { nowMs: NOW, includeWatched: false, showRecent: false, dailySeed: 20261129 };
    const s1 = scoreCandidate(c, profile, new Set(), opt)!;
    const s2 = scoreCandidate(c, profile, new Set(), opt)!;
    expect(s1.rankScore).toBe(s2.rankScore);
    expect(Math.abs(s1.rankScore - s1.matchScore)).toBeLessThanOrEqual(2);
    const noSeed = scoreCandidate(c, profile, new Set(), { nowMs: NOW, includeWatched: false, showRecent: false })!;
    expect(noSeed.rankScore).toBe(noSeed.matchScore);
    // 不同种子至少改变一次顺序（6 个同分候选的抖动重排）
    const o1 = computeRecommendations({ ...base, dailySeed: 1 }).candidates.map(x => x.dataId);
    const o2 = computeRecommendations({ ...base, dailySeed: 2 }).candidates.map(x => x.dataId);
    expect(o1).not.toEqual(o2);
  });

  it('今日主打：命中者 +4 排序加成并带 dailyHitKey，未命中者不加成', () => {
    // 信号源影片带 3 个正向类型 → 画像 3 特征；拼音序 [爱情, 剧情, 悬疑]，
    // 种子 20261130（offset=0）的主打窗口 = [爱情, 剧情]。
    // 候选 1（剧情）命中，候选 2（悬疑）未命中；同分下命中者排前。
    const src = feat('genre', '剧情');
    const movies = [
      candidate(100, [src, feat('genre', '爱情'), feat('genre', '悬疑')]),
      candidate(1, [src]),
      candidate(2, [feat('genre', '悬疑')]),
    ];
    const r = computeRecommendations({
      movies,
      signals: [signal({ dataId: 100, grade: 5, favorite: true })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW, dailySeed: 20261130,
    });
    expect(r.dailyHighlights.map(h => h.key)).toEqual(['genre:n:爱情', 'genre:n:剧情']);
    expect(r.candidates[0].dataId).toBe(1);
    expect(r.candidates[0].dailyHitKey).toBe('genre:n:剧情');
    expect(r.candidates[0].rankScore - r.candidates[0].matchScore).toBeGreaterThanOrEqual(2);
    const other = r.candidates.find(c => c.dataId === 2)!;
    expect(other.dailyHitKey).toBeUndefined();
    expect(Math.abs(other.rankScore - other.matchScore)).toBeLessThanOrEqual(2);
  });

  it('今日主打按天轮换：连续多天覆盖全部正向特征，同日恒定，负向不参与', () => {
    const pf = (key: string, name: string, affinity = 0.8): ProfileFeature => ({
      key, group: 'genre', name, affinity, confidence: 1, explicit: false,
      sourceKinds: ['favorite'], sourceCount: 2,
    });
    const profile = [pf('genre:n:a', 'A'), pf('genre:n:b', 'B'), pf('genre:n:c', 'C')];
    expect(dailyHighlightFeatures(profile, 100)).toEqual(dailyHighlightFeatures(profile, 100));
    const covered = new Set([
      ...dailyHighlightFeatures(profile, 100),
      ...dailyHighlightFeatures(profile, 101),
      ...dailyHighlightFeatures(profile, 102),
    ].map(f => f.key));
    expect(covered).toEqual(new Set(['genre:n:a', 'genre:n:b', 'genre:n:c']));
    expect(dailyHighlightFeatures([], 100)).toEqual([]);
    expect(dailyHighlightFeatures([pf('genre:n:d', 'D', -0.5)], 100)).toEqual([]);
  });
});

describe('共现推断画像（v1.7 P1）', () => {
  function coFixture() {
    // 库：film 10 = 演员1+标签X（收藏信号源）；film 11-13 = 演员1+标签Y；film 20 = 只含标签Y
    const actor1 = feat('actor', '演员一', 1);
    const tagX = feat('genre', '标签X');
    const tagY = feat('genre', '标签Y');
    const movies = [
      candidate(10, [actor1, tagX]),
      candidate(11, [actor1, tagY]),
      candidate(12, [actor1, tagY]),
      candidate(13, [actor1, tagY]),
      candidate(20, [tagY]),
    ];
    return { actor1, tagX, tagY, movies, signals: [signal({ dataId: 10, favorite: true })] };
  }

  it('与喜爱特征高频共现的库内特征被推断（支持度门槛+强度），并参与候选打分', () => {
    const { tagY, movies, signals } = coFixture();
    const r = computeRecommendations({
      movies, signals, explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const inf = r.profile.find(p => p.key === tagY.key);
    expect(inf?.inferred).toBe(true);
    // affinity = 0.5 × affinity(演员1) × support(3/4)；演员1 = 1×(1-exp(-1/0.4))
    const expected = 0.5 * affinityEvidenceWeight(1) * 0.75;
    expect(inf?.affinity).toBeCloseTo(expected, 4);
    expect(inf?.confidence).toBeCloseTo(0.2);
    // 推断特征自然命中候选：只含标签Y的影片获得正向匹配，理由带 inferred 标记
    const c = r.candidates.find(x => x.dataId === 20);
    expect(c).toBeDefined();
    expect(c!.matchScore).toBeGreaterThan(0);
    expect(c!.reasons.some(rr => rr.inferred === true)).toBe(true);
    // 直接证据特征（标签X 来自信号影片）不被推断
    expect(r.profile.find(p => p.key === 'genre:n:标签X')?.inferred).toBeUndefined();
  });

  it('有直接画像证据（含显式负偏好）的特征不被推断覆盖', () => {
    const { tagY, movies, signals } = coFixture();
    const sigs = [...signals, signal({ dataId: 13, favorite: true })];
    const r = computeRecommendations({
      movies, signals: sigs, explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(r.profile.find(p => p.key === tagY.key)?.inferred).toBeUndefined();
    const r2 = computeRecommendations({
      movies, signals, explicitPreferences: [{ key: tagY.key, value: -1, name: '标签Y', group: 'genre' }],
      includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const p2 = r2.profile.find(x => x.key === tagY.key);
    expect(p2?.explicit).toBe(true);
    expect(r2.profile.filter(x => x.inferred && x.key === tagY.key)).toHaveLength(0);
  });

  it('共现不足 3 部不推断；无正向直接画像时不推断（冷启动语义不变）', () => {
    const { actor1, tagY } = coFixture();
    const few = computeRecommendations({
      movies: [candidate(10, [actor1, feat('genre', '标签X')]), candidate(11, [actor1, tagY]), candidate(12, [actor1, tagY])],
      signals: [signal({ dataId: 10, favorite: true })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(few.profile.find(p => p.key === tagY.key)).toBeUndefined();
    const { movies } = coFixture();
    const cold = computeRecommendations({
      movies, signals: [], explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(cold.profile.filter(p => p.inferred)).toHaveLength(0);
    expect(cold.coldStart).toBe(true);
  });

  it('多喜爱特征共同支持同一目标时按对取均值（支持度高的对贡献更大）', () => {
    const a1 = feat('actor', '演员甲', 1);
    const a2 = feat('actor', '演员乙', 2);
    const tag = feat('genre', '共同标签');
    // 库：演员甲 4 部片全带共同标签（support 1.0）；演员乙 4 部片 3 部带（support 0.75）
    const movies = [
      candidate(10, [a1, tag]), candidate(11, [a1, tag]), candidate(12, [a1, tag]), candidate(13, [a1, tag]),
      candidate(20, [a2, tag]), candidate(21, [a2, tag]), candidate(22, [a2, tag]), candidate(23, [a2]),
      candidate(30, [feat('genre', '无关')]),
    ];
    // 演员甲收藏（affinity 强），演员乙无证据——只有甲参与推断
    const r = computeRecommendations({
      movies, signals: [signal({ dataId: 10, favorite: true })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const inf = r.profile.find(p => p.key === tag.key);
    // 信号片 10 自带 tag（直接证据）→ 不推断；改用乙收藏验证多对聚合
    const r2 = computeRecommendations({
      movies, signals: [signal({ dataId: 20, favorite: true })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const inf2 = r2.profile.find(p => p.key === tag.key);
    // 乙的 signal 片 20 自带 tag → 直接证据 → 不推断。构造两演员都推断的场景：
    // 甲乙都收藏但收藏片不带 tag
    const movies2 = [
      candidate(40, [a1]), candidate(41, [a1, tag]), candidate(42, [a1, tag]), candidate(43, [a1, tag]), candidate(44, [a1, tag]),
      candidate(50, [a2]), candidate(51, [a2, tag]), candidate(52, [a2, tag]), candidate(53, [a2, tag]),
    ];
    const r3 = computeRecommendations({
      movies: movies2, signals: [signal({ dataId: 40, favorite: true }), signal({ dataId: 50, favorite: true })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const inf3 = r3.profile.find(p => p.key === tag.key);
    expect(inf3?.inferred).toBe(true);
    // 甲：support 4/5=0.8（44 部片里 4 部带 tag）；乙：support 3/4=0.75
    // affinity = 0.5 × (aff(甲)×0.8 + aff(乙)×0.75) / 2
    const w1 = affinityEvidenceWeight(1);
    const expected3 = 0.5 * (w1 * 0.8 + w1 * 0.75) / 2;
    expect(inf3?.affinity).toBeCloseTo(expected3, 4);
    expect(inf3?.confidence).toBeCloseTo(0.4);   // 2 对 → 0.2×2
    // 信号片自带 tag 时 tag 是直接证据（存在但不带推断标记）
    expect(inf?.inferred).toBeUndefined();
    expect(inf2?.inferred).toBeUndefined();
  });
});

describe('时间加权与多命中（v1.7 P1）', () => {
  it('recencyWeight 边界：≤30 天 ×2、31~90 天 ×1、>90 天 ×0.5、无时间 ×1', () => {
    expect(recencyWeight(NOW - 10 * DAY_MS, NOW)).toBe(2);
    expect(recencyWeight(NOW - 30 * DAY_MS, NOW)).toBe(2);
    expect(recencyWeight(NOW - 31 * DAY_MS, NOW)).toBe(1);
    expect(recencyWeight(NOW - 90 * DAY_MS, NOW)).toBe(1);
    expect(recencyWeight(NOW - 91 * DAY_MS, NOW)).toBe(0.5);
    expect(recencyWeight(undefined, NOW)).toBe(1);
    expect(recencyWeight(0, NOW)).toBe(1);
    expect(recencyWeight(NOW + DAY_MS, NOW)).toBe(1);
  });

  it('近期观看证据的画像亲和度高于陈旧证据（兴趣漂移跟随）', () => {
    const recent = feat('genre', '近期口味');
    const stale = feat('genre', '陈年口味');
    const r = computeRecommendations({
      movies: [candidate(1, [recent]), candidate(2, [stale])],
      signals: [
        signal({ dataId: 1, progressSec: 100, durationSec: 100, lastWatchAtMs: NOW - 10 * DAY_MS }),
        signal({ dataId: 2, progressSec: 100, durationSec: 100, lastWatchAtMs: NOW - 120 * DAY_MS }),
      ],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const aRecent = r.profile.find(p => p.key === recent.key)!.affinity;
    const aStale = r.profile.find(p => p.key === stale.key)!.affinity;
    expect(aRecent).toBeGreaterThan(aStale);
  });

  it('时间加权不虚增证据等级：单次近期观看 confidence 仍按证据量分档（v1.7 审计修复）', () => {
    const g = feat('genre', '剧情');
    const r = computeRecommendations({
      movies: [candidate(1, [g])],
      signals: [signal({ dataId: 1, progressSec: 100, durationSec: 100, lastWatchAtMs: NOW - 5 * DAY_MS })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const p = r.profile.find(x => x.key === g.key)!;
    // affinity 吃加权（近 30 天 ×2），但 confidence 只看证据广度：1 部影片 = 0.25（low）
    expect(p.affinity).toBeGreaterThan(0.25 * affinityEvidenceWeight(0.25));
    expect(p.confidence).toBeCloseTo(0.25);
  });

  it('组内多正向命中获得加成（×1.15 起），负向组不加成', () => {
    const g1 = feat('genre', '剧情');
    const g2 = feat('genre', '爱情');
    const movies = [
      candidate(100, [g1]),   // 信号源
      candidate(101, [g2]),   // 信号源
      candidate(1, [g1, g2]), // 双正向命中候选
      candidate(2, [g1]),     // 单命中参照（非信号源）
    ];
    const r = computeRecommendations({
      movies, signals: [signal({ dataId: 100, favorite: true }), signal({ dataId: 101, favorite: true })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const single = r.candidates.find(c => c.dataId === 2)!;
    const multi = r.candidates.find(c => c.dataId === 1)!;
    expect(multi.matchScore).toBe(Math.floor(single.matchScore * 1.15 + 0.5));
    expect(r.candidates[0].dataId).toBe(1);
    // 负向组（0 条正向命中）不加成也不软化：显式负偏好候选照旧被 rawMatch ≤ 0 拦下
    const neg = computeRecommendations({
      movies: [candidate(100, [g1]), candidate(5, [g1])],
      signals: [signal({ dataId: 100, favorite: true })],
      explicitPreferences: [{ key: g1.key, value: -1, name: '剧情', group: 'genre' }],
      includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(neg.candidates).toHaveLength(0);
  });
});

describe('详情浏览信号（v1.8 P2）', () => {
  it('无更强信号时 14 天内浏览过详情 → 弱正 browse 信号', () => {
    expect(deriveMovieSignal(signal({ dataId: 1, browseCount14d: 2 }), NOW))
      .toMatchObject({ s: 1, q: 0.08, source: 'browse' });
    // 静默期（7 天内仍在中途观看）不下结论，也不叠加浏览信号
    expect(deriveMovieSignal(signal({
      dataId: 2, progressSec: 50, durationSec: 100, lastWatchAtMs: NOW - 3 * DAY_MS, browseCount14d: 1,
    }), NOW)).toBeNull();
    // 放弃信号优先于浏览信号
    expect(deriveMovieSignal(signal({
      dataId: 3, progressSec: 5, durationSec: 100, lastWatchAtMs: NOW - 10 * DAY_MS, browseCount14d: 1,
    }), NOW)).toMatchObject({ s: -1, source: 'watch' });
    // 浏览信号喂画像：影片本身进信号源排除集（刚看过详情不必再推），同类候选获得正向匹配
    const g = feat('genre', '浏览类型');
    const r = computeRecommendations({
      movies: [candidate(1, [g]), candidate(3, [g])],
      signals: [signal({ dataId: 1, browseCount14d: 1 })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(r.sourceCounts.browse).toBe(1);
    expect(r.coldStart).toBe(false);
    expect(r.candidates.map(c => c.dataId)).toEqual([3]);
  });
});

describe('负向共现推断（v1.8 P2）', () => {
  it('与被弃特征高频共现的库内特征被推断为负，相关候选被压出列表', () => {
    const b = feat('actor', '演员被弃', 9);
    const w = feat('genre', '被弃标签');
    const movies = [
      candidate(30, [b]),               // 放弃信号源 ×3
      candidate(31, [b]),
      candidate(32, [b]),
      candidate(33, [b, w]),            // 库内 b+w 共现 ×3（support 3/6=0.5）
      candidate(34, [b, w]),
      candidate(35, [b, w]),
      candidate(40, [w]),               // 只含 w 的候选
    ];
    const r = computeRecommendations({
      movies,
      signals: [30, 31, 32].map(id => signal({
        dataId: id, progressSec: 5, durationSec: 100, lastWatchAtMs: NOW - 10 * DAY_MS,
      })),
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const inf = r.profile.find(p => p.key === w.key);
    expect(inf?.inferred).toBe(true);
    expect(inf?.affinity).toBeLessThan(0);
    // 只含 w 的影片 rawMatch ≤ 0 → 不准入
    expect(r.candidates.find(c => c.dataId === 40)).toBeUndefined();
  });

  it('正向推断先跑：已推断为正的特征不被负向推断翻转', () => {
    const liked = feat('actor', '喜爱演员', 1);
    const disliked = feat('actor', '讨厌演员', 2);
    const both = feat('genre', '夹缝标签');
    const movies = [
      candidate(50, [liked]),           // 收藏
      candidate(51, [liked, both]), candidate(52, [liked, both]), candidate(53, [liked, both]),
      candidate(60, [disliked]),        // 放弃（弱负证据）
      candidate(61, [disliked, both]), candidate(62, [disliked, both]),
    ];
    const r = computeRecommendations({
      movies,
      signals: [
        signal({ dataId: 50, favorite: true }),
        signal({ dataId: 60, progressSec: 5, durationSec: 100, lastWatchAtMs: NOW - 10 * DAY_MS }),
      ],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    const p = r.profile.find(x => x.key === both.key);
    expect(p?.inferred).toBe(true);
    expect(p?.affinity).toBeGreaterThan(0);
  });
});

describe('重看信号（v1.9 P3a）', () => {
  it('ViewCount≥2 且无有效进度 → 重看正信号（无时间戳不衰减），3 次封顶 0.5', () => {
    expect(deriveMovieSignal(signal({ dataId: 1, viewCount: 2 }), NOW))
      .toMatchObject({ s: 1, q: 0.375, qEffective: 0.375, source: 'watch' });
    expect(deriveMovieSignal(signal({ dataId: 2, viewCount: 5 }), NOW)?.q).toBe(0.5);
    expect(deriveMovieSignal(signal({ dataId: 3, viewCount: 1 }), NOW)).toBeNull();   // 单次无进度无信号
  });

  it('完成/停滞形态下重看次数抬升档位；中性评分折扣不作用于重看', () => {
    // 完成 + 重看 2 次：0.375 而非 0.25
    expect(deriveMovieSignal(signal({
      dataId: 1, viewCount: 2, progressSec: 100, durationSec: 100, lastWatchAtMs: NOW,
    }), NOW)?.q).toBe(0.375);
    // 中性评分 + 完成 + 重看：行为证据优先，不打 0.15 折
    expect(deriveMovieSignal(signal({
      dataId: 2, grade: 2.5, viewCount: 2, progressSec: 100, durationSec: 100, lastWatchAtMs: NOW,
    }), NOW)?.q).toBe(0.375);
    // 中性评分 + 完成 + 单次：保持 0.15 折扣
    expect(deriveMovieSignal(signal({
      dataId: 3, grade: 2.5, progressSec: 100, durationSec: 100, lastWatchAtMs: NOW,
    }), NOW)?.q).toBe(0.15);
    // 停滞 + 重看：0.375 而非 0.1
    expect(deriveMovieSignal(signal({
      dataId: 4, viewCount: 2, progressSec: 50, durationSec: 100, lastWatchAtMs: NOW - 10 * DAY_MS,
    }), NOW)?.q).toBe(0.375);
    // 单次完成保持 0.25
    expect(deriveMovieSignal(signal({
      dataId: 5, progressSec: 100, durationSec: 100, lastWatchAtMs: NOW,
    }), NOW)?.q).toBe(0.25);
  });

  it('矛盾数据保守处理：放弃形态优先于重看；静默期重看也不下结论', () => {
    // 反复重看开头（<35% 且停滞 ≥7 天）→ 仍然负证据
    expect(deriveMovieSignal(signal({
      dataId: 1, viewCount: 3, progressSec: 5, durationSec: 100, lastWatchAtMs: NOW - 10 * DAY_MS,
    }), NOW)).toMatchObject({ s: -1, source: 'watch' });
    // 7 天内仍在观看（静默期）→ 不下结论
    expect(deriveMovieSignal(signal({
      dataId: 2, viewCount: 2, progressSec: 50, durationSec: 100, lastWatchAtMs: NOW - 3 * DAY_MS,
    }), NOW)).toBeNull();
  });

  it('重看信号优先于浏览兜底；浏览信号影片照旧被排除出候选但喂画像', () => {
    expect(deriveMovieSignal(signal({ dataId: 1, viewCount: 2, browseCount14d: 1 }), NOW)?.q).toBe(0.375);
    const g = feat('genre', '重看类型');
    const r = computeRecommendations({
      movies: [candidate(1, [g]), candidate(3, [g])],
      signals: [signal({ dataId: 1, viewCount: 2 })],
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(r.sourceCounts.watch).toBe(1);
    expect(r.coldStart).toBe(false);
    expect(r.candidates.map(c => c.dataId)).toEqual([3]);   // 重看影片是信号源被排除，同类候选获得更强画像
  });
});

describe('探索位（v1.8 P2）', () => {
  const gLoved = feat('genre', '爱看类型');
  const gFresh = feat('genre', '全新领域');

  function exploreFixture() {
    const movies = [
      candidate(100, [gLoved]),                        // 信号源
      candidate(101, [gLoved]),                        // 常规候选
      candidate(102, [gFresh], { releaseYear: 2024 }), // fresh 池
      candidate(103, [gFresh], { releaseYear: 2020 }), // fresh 池
      candidate(104, [gFresh], { releaseYear: 2026 }), // fresh 池（最新）
    ];
    return { movies, signals: [signal({ dataId: 100, favorite: true })] };
  }

  it('与画像零交集的影片进入 fresh 探索位：无种子新片优先，有种子按日轮换', () => {
    const { movies, signals } = exploreFixture();
    const base = {
      movies, signals, explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    };
    const noSeed = computeRecommendations(base);
    const fresh0 = noSeed.candidates.filter(c => c.explore && c.exploreKind === 'fresh');
    expect(fresh0.length).toBeGreaterThanOrEqual(2);
    expect(fresh0[0].dataId).toBe(104);   // 新片优先
    expect(fresh0.every(c => c.matchScore === 0 && c.confidenceLevel === 'low')).toBe(true);
    // 探索项交错进列表：常规候选仍在前
    expect(noSeed.candidates[0].dataId).toBe(101);
    // 种子轮换：窗口起点随日期滑动
    const seeded = computeRecommendations({ ...base, dailySeed: 7 });
    const freshSeeded = seeded.candidates.filter(c => c.explore && c.exploreKind === 'fresh');
    expect(freshSeeded[0].dataId).toBe(102);
  });

  it('冷启动不探索；被显式负偏好压住的邻域不进探索池', () => {
    const { movies, signals } = exploreFixture();
    const cold = computeRecommendations({
      movies, signals: [], explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(cold.candidates.filter(c => c.explore)).toHaveLength(0);
    const neg = computeRecommendations({
      movies, signals,
      explicitPreferences: [{ key: gFresh.key, value: -1, name: '全新领域', group: 'genre' }],
      includeWatched: false, showRecent: false, nowMs: NOW,
    });
    expect(neg.candidates.filter(c => c.explore && c.exploreKind === 'fresh')).toHaveLength(0);
  });

  it('近期曝光过的影片不再进入探索位（跳过信号同样压制探索）', () => {
    const { movies, signals } = exploreFixture();
    const exposed = movies.map(m => m.dataId === 104
      ? { ...m, exposure: { dataId: 104, lastAtMs: NOW - 5 * DAY_MS, count180d: 1 } }
      : m);
    const r = computeRecommendations({
      movies: exposed, signals,
      explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: NOW, dailySeed: 7,
    });
    expect(r.candidates.find(c => c.dataId === 104 && c.explore)).toBeUndefined();
    const fresh = r.candidates.filter(c => c.explore && c.exploreKind === 'fresh');
    expect(fresh[0].dataId).toBe(103);
  });
});
