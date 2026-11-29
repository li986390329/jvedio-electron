/**
 * 猜你喜欢 —— 主进程用例协调层
 *
 * 职责：参数校验 → 批量读取本地快照 → 调纯逻辑 → 会话/分页/反馈/曝光编排。
 * 不做：网络请求、媒体文件读取、修改影片资料/评分/收藏/观看记录。
 * 一切写操作先持久化成功，再更新内存会话；失败不产生乐观假成功。
 */
import { DBConnection } from '../../db/connection'
import { RecommendRepo, type RecommendSnapshotData } from '../../db/repositories/recommend.repo'
import {
  computeRecommendations,
  FEATURE_GROUPS,
  groupLabel,
  type FeatureGroupKey,
  type ProfileFeature,
  type RecommendReason,
  type RecommendResult,
  type SignalSource,
} from './recommend-core'
import type {
  RecommendDislikeParams,
  RecommendExposureParams,
  RecommendFeatureOptionDTO,
  RecommendItemDTO,
  RecommendLoadParams,
  RecommendPrefParams,
  RecommendProfileDTO,
  RecommendReasonDTO,
  RecommendSnapshotDTO,
} from '../../../src/types/recommend'

export class RecommendError extends Error {
  constructor(public readonly code: string) { super(code) }
}

interface Session {
  dbId: number;
  snapshotId: string;
  revision: number;
  generatedAt: number;
  includeWatched: boolean;
  showRecent: boolean;
  data: RecommendSnapshotData;
  result: RecommendResult;
  exposed: Set<number>;
}

const GROUP_KEYS = new Set<string>(FEATURE_GROUPS.map(g => g.key));
const SOURCE_LABEL: Record<SignalSource, string> = {
  favorite: '收藏',
  rating: '评分',
  watch: '高完成度观看',
};
const STATUS_TEXT: Record<RecommendSnapshotDTO['status'], string> = {
  ok: '',
  'cold-start': '暂无足够偏好生成推荐。可设置偏好，或先给影片评分、收藏、完整观看。',
  'only-negative': '当前只有减少类偏好，请至少设置一个正向偏好。',
  'no-candidate': '当前影片库没有符合偏好的可用影片。',
  'all-cooling': '近期推荐过的影片都在冷却期，可主动查看近期推荐。',
};

function asInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}
function validKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && key.length <= 240;
}
function validName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 240;
}
function yieldToUi(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

export class RecommendService {
  private readonly repo = new RecommendRepo(DBConnection.getDatasDB(), DBConnection.getConfigDB());
  private sessions = new Map<number, Session>();
  private requestSeq = 0;
  private snapshotSeq = 0;

  /**
   * PRD 14.3/13.4：相同 opId 的写请求幂等。
   * 主进程是单一本地用户上下文，写操作同步串行；缓存结果避免重复写与重复修订号。
   * 写入前如有同 opId 不同种类请求，判为参数错误，防止操作 ID 串用。
   */
  private replayOp<T>(opId: string | undefined, kind: string, action: () => T): T {
    const id = typeof opId === 'string' && opId.trim() ? opId.trim() : '';
    if (id) {
      const cached = this.repo.getOperation(id);
      if (cached) {
        if (cached.kind !== kind) throw new RecommendError('invalid-argument');
        return JSON.parse(cached.result) as T;
      }
    }
    try {
      const result = action();
      if (id) this.repo.saveOperation(id, kind, JSON.stringify(result), Date.now());
      return result;
    } catch (e) {
      if (id) {
        try { this.repo.deleteOperation(id); } catch { /* 不掩盖原始错误 */ }
      }
      throw e;
    }
  }

  private newSnapshotId(): string {
    this.snapshotSeq += 1;
    return `rec-${Date.now().toString(36)}-${this.snapshotSeq.toString(36)}`;
  }

  private createSession(dbId: number, includeWatched: boolean, showRecent: boolean, data: RecommendSnapshotData, keepId?: string): Session {
    const result = computeRecommendations({
      movies: data.movies,
      signals: data.signals,
      explicitPreferences: data.explicitPreferences,
      includeWatched,
      showRecent,
      nowMs: Date.now(),
    });
    const prev = keepId ? this.sessions.get(dbId) : undefined;
    const session: Session = {
      dbId,
      snapshotId: keepId || this.newSnapshotId(),
      revision: prev && prev.snapshotId === keepId ? prev.revision + 1 : 1,
      generatedAt: Date.now(),
      includeWatched,
      showRecent,
      data,
      result,
      exposed: new Set(),
    };
    this.sessions.set(dbId, session);
    return session;
  }

  /** 反馈成功后：沿用 snapshotId，递增 revision，按同一批新数据重算 */
  private recompute(session: Session): Session {
    const data = this.repo.loadSnapshot(session.dbId, Date.now());
    return this.createSession(session.dbId, session.includeWatched, session.showRecent, data, session.snapshotId);
  }

  private reasonText(r: RecommendReason): string {
    const label = groupLabel(r.group);
    if (r.type === 'negative') return `与负向偏好特征「${r.name}」相符，匹配分已降低（${label}）`;
    if (r.explicit) return `你明确喜欢此${label}：${r.name}`;
    const kinds = r.sourceKinds.map(k => SOURCE_LABEL[k] || k).join('、') || '本地影片';
    return `${label}「${r.name}」来自${kinds}的 ${r.sourceCount} 部影片`;
  }

  private toReasonDTO(r: RecommendReason): RecommendReasonDTO {
    return {
      type: r.type,
      group: r.group,
      key: r.key,
      name: r.name,
      text: this.reasonText(r),
      impact: r.impact,
      explicit: r.explicit,
      sourceKinds: r.sourceKinds,
      sourceCount: r.sourceCount,
    };
  }

  private buildSnapshot(session: Session, page: number, stale: boolean): RecommendSnapshotDTO {
    const pages = session.result.pages;
    const pageCount = Math.max(1, pages.length);
    const current = Math.max(1, Math.min(page, pageCount));
    const rows = pages[current - 1] || [];
    const cardById = new Map(session.data.cards.map(c => [c.DataID, c]));
    const items: RecommendItemDTO[] = [];
    for (const c of rows) {
      const video = cardById.get(c.dataId);
      if (!video) continue;   // 影片已被删除：不返回残缺卡片
      items.push({
        dataId: c.dataId,
        video,
        matchScore: c.matchScore,
        confidence: c.confidenceLevel,
        reasons: c.reasons.map(r => this.toReasonDTO(r)),
        isRecent: c.isRecent,
      });
    }
    let status: RecommendSnapshotDTO['status'] = 'ok';
    // PRD 11：冷启动（完全没有画像）与「只有负向偏好」是两种不同空态。
    // 注意 coldStart 只表示「没有正向画像」，负向显式偏好也会命中它，
    // 因此必须先判是否有负向画像，否则 only-negative 是不可达分支。
    const hasPositive = session.result.profile.some(p => p.affinity > 0);
    const hasNegative = session.result.profile.some(p => p.affinity < 0);
    if (!hasPositive) status = hasNegative ? 'only-negative' : 'cold-start';
    else if (!session.result.total) status = session.showRecent ? 'no-candidate' : 'all-cooling';

    return {
      snapshotId: session.snapshotId,
      revision: session.revision,
      generatedAt: session.generatedAt,
      stale,
      coldStart: session.result.coldStart,
      status,
      dbId: session.dbId,
      includeWatched: session.includeWatched,
      showRecent: session.showRecent,
      page: current,
      pageCount,
      pageSize: 20,
      total: session.result.total,
      items,
      message: STATUS_TEXT[status],
    };
  }

  /** 打开 / 刷新 / 翻页。翻页沿用同一会话，不改 snapshotId。 */
  async load(p: RecommendLoadParams): Promise<RecommendSnapshotDTO> {
    const dbId = asInt(p?.dbId, 1, Number.MAX_SAFE_INTEGER, 0);
    if (!dbId) throw new RecommendError('invalid-db');
    const token = ++this.requestSeq;
    const page = asInt(p?.page, 1, 1_000_000, 1);
    const includeWatched = !!p?.includeWatched;
    const showRecent = !!p?.showRecent;
    let session = this.sessions.get(dbId);
    const reuse = !!session && !p?.refresh && !!p?.snapshotId
      && p.snapshotId === session.snapshotId
      && session.includeWatched === includeWatched
      && session.showRecent === showRecent;

    if (!reuse) {
      const data = this.repo.loadSnapshot(dbId, Date.now());
      await yieldToUi();
      if (token !== this.requestSeq) throw new RecommendError('request-superseded');
      session = this.createSession(dbId, includeWatched, showRecent, data);
    }
    const current = session as Session;
    const stale = this.repo.inputVersion(dbId) !== current.data.version;
    await yieldToUi();
    if (token !== this.requestSeq) throw new RecommendError('request-superseded');
    return this.buildSnapshot(current, page, stale);
  }

  setPref(p: RecommendPrefParams): { ok: true; revision: number } {
    if (!validKey(p?.key) || !validName(p?.name) || !GROUP_KEYS.has(String(p?.group))) {
      throw new RecommendError('invalid-feature');
    }
    if (p.value !== 1 && p.value !== -1 && p.value !== 0) throw new RecommendError('invalid-pref-value');
    const dbId = asInt(p?.dbId, 1, Number.MAX_SAFE_INTEGER, 0);
    if (!dbId) throw new RecommendError('invalid-db');
    return this.replayOp(p.opId, 'pref', () => {
      if (p.value === 0) this.repo.removePref(p.key);
      else this.repo.setPref(p.key, p.group as FeatureGroupKey, p.name, p.value, Date.now());

      const session = this.sessions.get(dbId);
      const next = session ? this.recompute(session) : undefined;
      return { ok: true as const, revision: next?.revision || 0 };
    });
  }

  setDislike(p: RecommendDislikeParams): { ok: true; revision: number } {
    const dataId = asInt(p?.dataId, 1, Number.MAX_SAFE_INTEGER, 0);
    if (!dataId) throw new RecommendError('invalid-video');
    if (p?.action !== 'set' && p?.action !== 'undo') throw new RecommendError('invalid-action');
    const dbId = asInt(p?.dbId, 1, Number.MAX_SAFE_INTEGER, 0);
    if (!dbId) throw new RecommendError('invalid-db');
    return this.replayOp(p.opId, 'dislike', () => {
      if (p.action === 'set') this.repo.setDislike(dataId, Date.now());
      else this.repo.removeDislike(dataId);

      const session = this.sessions.get(dbId);
      const next = session ? this.recompute(session) : undefined;
      return { ok: true as const, revision: next?.revision || 0 };
    });
  }

  /** 曝光时间由主进程生成；同快照同影片由 UNIQUE 约束幂等 */
  recordExposure(p: RecommendExposureParams): { recorded: boolean } {
    if (!validKey(p?.snapshotId) || p.snapshotId.length > 80) throw new RecommendError('invalid-snapshot');
    const dataId = asInt(p?.dataId, 1, Number.MAX_SAFE_INTEGER, 0);
    if (!dataId) throw new RecommendError('invalid-video');
    const session = [...this.sessions.values()].find(s => s.snapshotId === p.snapshotId);
    if (!session) throw new RecommendError('unknown-snapshot');
    return this.replayOp(p.opId, 'exposure', () => {
      if (session.exposed.has(dataId)) return { recorded: false };
      const recorded = this.repo.recordExposure(p.snapshotId, dataId, Date.now());
      if (recorded) session.exposed.add(dataId);
      return { recorded };
    });
  }

  /** 画像可见性 + 设置页可选特征 */
  profile(dbIdRaw: number): RecommendProfileDTO {
    const dbId = asInt(dbIdRaw, 1, Number.MAX_SAFE_INTEGER, 0);
    if (!dbId) throw new RecommendError('invalid-db');
    const session = this.sessions.get(dbId);
    const data = session?.data || this.repo.loadSnapshot(dbId, Date.now());
    const profile: ProfileFeature[] = session?.result.profile || computeRecommendations({
      movies: data.movies,
      signals: data.signals,
      explicitPreferences: data.explicitPreferences,
      includeWatched: false,
      showRecent: false,
      nowMs: Date.now(),
    }).profile;

    const explicitByKey = new Map(data.explicitPreferences.map(p => [p.key, p.value]));
    const profileByKey = new Map(profile.map(p => [p.key, p]));
    const optionByKey = new Map<string, RecommendFeatureOptionDTO>();
    for (const o of data.featureOptions) {
      const pf = profileByKey.get(o.key);
      optionByKey.set(o.key, {
        ...o,
        label: groupLabel(o.group),
        value: explicitByKey.get(o.key) || 0,
        ...(pf ? { affinity: pf.affinity, confidence: pf.confidence } : {}),
      });
    }
    for (const pref of data.explicitPreferences) {
      if (optionByKey.has(pref.key)) continue;
      optionByKey.set(pref.key, {
        key: pref.key,
        group: pref.group || 'genre',
        label: groupLabel(pref.group || 'genre'),
        name: pref.name || pref.key,
        count: 0,
        value: pref.value,
      });
    }

    return {
      features: profile
        .slice()
        .sort((a, b) => Math.abs(b.affinity) * b.confidence - Math.abs(a.affinity) * a.confidence || a.key.localeCompare(b.key))
        .slice(0, 60)
        .map(p => ({
          key: p.key,
          group: p.group,
          label: groupLabel(p.group),
          name: p.name,
          affinity: p.affinity,
          confidence: p.confidence,
          explicit: p.explicit,
          sourceKinds: p.sourceKinds,
          sourceCount: p.sourceCount,
          ...(p.lastWatchAtMs ? { lastWatchAtMs: p.lastWatchAtMs } : {}),
        })),
      options: [...optionByKey.values()]
        .sort((a, b) => Math.abs(b.value) - Math.abs(a.value) || b.count - a.count || a.key.localeCompare(b.key))
        .slice(0, 400),
      sourceCounts: session?.result.sourceCounts || { favorite: 0, rating: 0, watch: 0 },
      dislikedCount: data.dislikedIds.length,
      exposureCount: Object.keys(data.exposures).length,
    };
  }

  /** 二次确认后只清本功能数据；评分/收藏/观看/影片资料不动 */
  clear(p?: { opId?: string }): { prefs: number; dislikes: number; exposures: number; operations: number } {
    return this.replayOp(p?.opId, 'clear', () => {
      this.requestSeq += 1;
      this.sessions.clear();
      return this.repo.clearAll();
    });
  }
}

let instance: RecommendService | null = null;
export function getRecommendService(): RecommendService {
  if (!instance) instance = new RecommendService();
  return instance;
}
