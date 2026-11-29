import { describe, expect, it } from 'vitest';
import {
  affinityEvidenceWeight,
  AFFINITY_WEIGHT_SCALE,
  buildPages,
  computeRecommendations,
  DAY_MS,
  deriveMovieSignal,
  makeFeatureKey,
  normalizeFeatureName,
  type CandidateMovie,
  type FeatureGroupKey,
  type MovieFeature,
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
      [g('剧情'), a('演员A', 1), st('片商X')], [g('剧情'), a('演员A', 1)],
      [g('剧情')], [g('剧情'), g('爱情')], [a('演员A', 1)],
      [g('爱情'), a('演员B', 2)], [st('片商X')], [g('剧情'), g('未知')],
      [g('爱情')], [a('演员B', 2), st('片商X')], [g('悬疑'), st('片商Y')],
      [g('悬疑')], [st('片商Y')], [g('剧情'), g('爱情'), a('演员A', 1)],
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

  it('曝光只做固定小额罚分、不硬排除、不随次数累加', () => {
    const exposure = { dataId: 1, lastAtMs: NOW - 10 * DAY_MS, count180d: 3 };
    const movies = [candidate(1, [main])];
    const signals = [signal({ dataId: 2, grade: 5, favorite: true })];
    // 信号来源影片需要带同一特征才能让画像有正向证据
    movies.push(candidate(2, [main]));
    const base = {
      movies: movies.map(m => m.dataId === 1 ? { ...m, exposure } : m),
      signals, explicitPreferences: [], includeWatched: false, nowMs: NOW,
    };
    const hidden = computeRecommendations({ ...base, showRecent: false }).candidates;
    expect(hidden).toHaveLength(1);
    expect(hidden[0].dataId).toBe(1);
    expect(hidden[0].rankScore).toBe(hidden[0].matchScore - 3);
    expect(hidden[0].isRecent).toBe(true);
    // 主动查看免罚
    const shown = computeRecommendations({ ...base, showRecent: true }).candidates;
    expect(shown[0].rankScore).toBe(shown[0].matchScore);
    // 曝光 99 次也不加深罚分：只是切过 Tab 看过，不能越看越沉底
    const many = { ...exposure, count180d: 99 };
    const again = computeRecommendations({
      ...base,
      movies: movies.map(m => m.dataId === 1 ? { ...m, exposure: many } : m),
      showRecent: false,
    }).candidates;
    expect(again[0].rankScore).toBe(hidden[0].rankScore);
    expect(again[0].matchScore).toBe(hidden[0].matchScore);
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
