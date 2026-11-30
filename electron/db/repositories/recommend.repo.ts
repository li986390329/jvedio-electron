/**
 * 猜你喜欢 —— 本地持久层与批量快照读取
 *
 * 这里是本功能唯一允许出现 SQL 的地方（electron/db 是 SQL 合法住所，
 * ipc/services 层的 raw-sql 棘轮不增）。所有读都是**批量**：一次取影片元数据、
 * 一次取演员、一次取标签、一次取进度、一次取反馈/曝光；绝不逐片查询、不读媒体内容。
 */
import type Database from 'better-sqlite3'
import { splitMultiValue, VALID_VIDEO_SQL } from '../video-scope'
import { BROWSE_WINDOW_DAYS, DAY_MS, EXPOSURE_WINDOW_DAYS, makeFeatureKey } from '../../services/recommend/recommend-core'
import type {
  CandidateMovie,
  ExplicitPreference,
  ExposureRecord,
  FeatureGroupKey,
  MovieFeature,
  SignalMovie,
  WatchState,
} from '../../services/recommend/recommend-core'

export interface RecommendFeatureOption {
  key: string;
  group: FeatureGroupKey;
  name: string;
  count: number;
}

interface MovieRow {
  DataID: number;
  Title: string;
  VID: string;
  Genre: string;
  Grade: number;
  FavoriteCount: number;
  Path: string;
  PathExist: number;
  ImageUrls: string;
  Studio: string;
  Series: string;
  Director: string;
  ReleaseDate: string;
  ReleaseYear: number;
  Duration: number;
  Rating: number;
  ViewCount: number;
  HideSync: number;
  TagIDs: string | null;
}

/**
 * 渲染层卡片所需字段：与「全部视频」的 VideoCard 展示口径一致。
 * 缺少 ReleaseDate/Duration/Rating/TagIDs 会让卡片显示「未知日期」且丢掉
 * 时长、评分、中字戳（toViewModel 读的就是这些名字）。
 */
export interface RecommendCardRow {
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
  ReleaseDate: string;
  ReleaseYear: number;
  Duration: number;
  Rating: number;
  ViewCount: number;
  HideSync: number;
  TagIDs: string;
}

export interface RecommendSnapshotData {
  movies: CandidateMovie[];
  signals: SignalMovie[];
  explicitPreferences: ExplicitPreference[];
  dislikedIds: number[];
  exposures: Record<number, ExposureRecord>;
  featureOptions: RecommendFeatureOption[];
  cards: RecommendCardRow[];
  version: string;
}

/** 把 SQLite 的本地时间串（YYYY-MM-DD HH:mm:ss）转成 UTC epoch 毫秒；无效返回 null */
export function parseLocalTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  return Number.isFinite(ms) ? ms : null;
}

export class RecommendRepo {
  constructor(private datas: Database.Database, private configs?: Database.Database) {}

  /** 一次性读取某库的全部推荐输入；N 部影片固定次数查询，不随影片数增长 */
  loadSnapshot(dbId: number, nowMs: number): RecommendSnapshotData {
    const rows = this.datas.prepare(`
      SELECT m.DataID,m.DBId,m.Title,COALESCE(v.VID,'') AS VID,
             COALESCE(m.Genre,'') AS Genre,COALESCE(m.Grade,0) AS Grade,
             COALESCE(m.FavoriteCount,0) AS FavoriteCount,m.Path,COALESCE(m.PathExist,0) AS PathExist,
             COALESCE(v.ImageUrls,'') AS ImageUrls,COALESCE(v.Studio,'') AS Studio,
             COALESCE(v.Series,'') AS Series,COALESCE(v.Director,'') AS Director,
             COALESCE(m.ReleaseDate,'') AS ReleaseDate,COALESCE(m.ReleaseYear,0) AS ReleaseYear,
             COALESCE(v.Duration,0) AS Duration,COALESCE(m.Rating,0) AS Rating,
             COALESCE(m.ViewCount,0) AS ViewCount,COALESCE(m.HideSync,0) AS HideSync,
             (SELECT GROUP_CONCAT(DISTINCT t.TagID) FROM metadata_to_tagstamp t WHERE t.DataID=m.DataID) AS TagIDs
        FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID
       WHERE m.DBId=@dbId AND ${VALID_VIDEO_SQL('m')}
    `).all({ dbId }) as (MovieRow & { DBId: number })[]

    const actors = new Map<number, { id: number; name: string }[]>()
    for (const r of this.datas.prepare(`
      SELECT a2m.DataID,ai.ActorID,ai.ActorName
        FROM metadata_to_actor a2m INNER JOIN actor_info ai ON ai.ActorID=a2m.ActorID
       INNER JOIN metadata m ON m.DataID=a2m.DataID AND m.DBId=@dbId
    `).all({ dbId }) as { DataID: number; ActorID: number; ActorName: string }[]) {
      const list = actors.get(r.DataID) || [];
      list.push({ id: r.ActorID, name: r.ActorName });
      actors.set(r.DataID, list);
    }

    const labels = new Map<number, string[]>()
    for (const r of this.datas.prepare(`
      SELECT l2m.DataID,l2m.LabelName
        FROM metadata_to_label l2m
       INNER JOIN metadata m ON m.DataID=l2m.DataID AND m.DBId=@dbId
    `).all({ dbId }) as { DataID: number; LabelName: string }[]) {
      const list = labels.get(r.DataID) || [];
      list.push(r.LabelName);
      labels.set(r.DataID, list);
    }

    const progress = new Map<number, { pos: number; dur: number; lastMs: number | null }>()
    if (this.configs) {
      for (const r of this.configs.prepare(`
        SELECT DataID,PositionSec,DurationSec,UpdateDate
          FROM common_playback_progress WHERE DataID>0
      `).all() as { DataID: number; PositionSec: number; DurationSec: number; UpdateDate: string }[]) {
        progress.set(r.DataID, {
          pos: Number(r.PositionSec) || 0,
          dur: Number(r.DurationSec) || 0,
          lastMs: parseLocalTimestampMs(r.UpdateDate),
        });
      }
    }

    const dislikedIds = (this.datas.prepare('SELECT DataID FROM recommend_dislike').all() as { DataID: number }[])
      .map(r => Number(r.DataID)).filter(n => Number.isInteger(n) && n > 0);
    const dislikeSet = new Set(dislikedIds);

    const exposures: Record<number, ExposureRecord> = {};
    const windowStart = nowMs - EXPOSURE_WINDOW_DAYS * DAY_MS;
    for (const r of this.datas.prepare(`
      SELECT DataID,MAX(ExposureAt) AS LastAt,
             SUM(CASE WHEN ExposureAt>=@from THEN 1 ELSE 0 END) AS Cnt
        FROM recommend_exposure GROUP BY DataID
    `).all({ from: windowStart }) as { DataID: number; LastAt: number; Cnt: number }[]) {
      exposures[Number(r.DataID)] = {
        dataId: Number(r.DataID),
        lastAtMs: Number(r.LastAt),
        count180d: Number(r.Cnt) || 0,
      };
    }

    // 详情浏览事件（v1.8）：14 天窗口、按天去重（同一天反复打开只算一次）
    const browses: Record<number, number> = {};
    try {
      const browseFrom = nowMs - BROWSE_WINDOW_DAYS * DAY_MS;
      for (const r of this.datas.prepare(`
        SELECT DataID,COUNT(DISTINCT EventAt/@dayMs) AS Cnt
          FROM recommend_event
         WHERE Kind='detail-open' AND EventAt>=@from
         GROUP BY DataID
      `).all({ from: browseFrom, dayMs: DAY_MS }) as { DataID: number; Cnt: number }[]) {
        browses[Number(r.DataID)] = Number(r.Cnt) || 0;
      }
    } catch {
      // 旧库无 recommend_event 表（建表前打开）：浏览信号静默缺席，不阻塞快照
    }

    const explicitPreferences: ExplicitPreference[] = (this.datas.prepare(`
      SELECT FeatureKey,GroupName,FeatureName,PrefValue FROM recommend_feature_pref
    `).all() as { FeatureKey: string; GroupName: string; FeatureName: string; PrefValue: number }[])
      .filter(r => r.PrefValue === 1 || r.PrefValue === -1)
      .map(r => ({
        key: r.FeatureKey,
        value: r.PrefValue as 1 | -1,
        name: r.FeatureName,
        group: r.GroupName as FeatureGroupKey,
      }));

    const movies: CandidateMovie[] = [];
    const cards: RecommendCardRow[] = [];
    const optionCounts = new Map<string, RecommendFeatureOption>();
    const bumpOption = (f: MovieFeature): void => {
      const o = optionCounts.get(f.key);
      if (o) o.count++;
      else optionCounts.set(f.key, { key: f.key, group: f.group, name: f.name, count: 1 });
    };

    for (const r of rows) {
      const id = Number(r.DataID);
      const features: MovieFeature[] = [];
      const seen = new Set<string>();
      const add = (group: FeatureGroupKey, name: string, key: string): void => {
        if (!name || !key || seen.has(key)) return;
        seen.add(key);
        const f: MovieFeature = { group, key, name };
        features.push(f);
        bumpOption(f);
      };
      // 类型/标签合并为一组（PRD 5.1 权重 3）
      for (const g of splitMultiValue(r.Genre)) add('genre', g, makeFeatureKey('genre', g));
      for (const l of labels.get(id) || []) add('genre', l, makeFeatureKey('genre', l));
      for (const a of actors.get(id) || []) add('actor', a.name, makeFeatureKey('actor', a.name, a.id));
      if (r.Studio) add('studio', r.Studio, makeFeatureKey('studio', r.Studio));
      if (r.Series) add('series', r.Series, makeFeatureKey('series', r.Series));
      if (r.Director) add('director', r.Director, makeFeatureKey('director', r.Director));

      const p = progress.get(id);
      let watchState: WatchState = 'unwatched';
      if (p && p.pos > 0) watchState = p.dur > 0 && p.pos / p.dur > 0 && p.pos / p.dur < 0.98 ? 'inProgress' : 'watched';
      // PathExist 仅作可播放提示：老库可能整列为 0，不能据此把全部影片判为不可用。
      // 有效性以 VALID_VIDEO_SQL 为准（DataType=0 + 有路径 + 磁盘在线）。
      const available = true;

      movies.push({
        dataId: id,
        features,
        available,
        watchState,
        disliked: dislikeSet.has(id),
        exposure: exposures[id],
        releaseYear: Number(r.ReleaseYear) || 0,
      });
      cards.push({
        DataID: id,
        DBId: Number(r.DBId),
        Title: r.Title || r.VID || `影片 ${id}`,
        VID: r.VID,
        Genre: r.Genre,
        ImageUrls: r.ImageUrls,
        Studio: r.Studio,
        Series: r.Series,
        Director: r.Director,
        Grade: Number(r.Grade) || 0,
        FavoriteCount: Number(r.FavoriteCount) || 0,
        Path: r.Path,
        PathExist: Number(r.PathExist) || 0,
        ActorNames: (actors.get(id) || []).map(a => a.name).join(','),
        Label: (labels.get(id) || []).join(','),
        ReleaseDate: r.ReleaseDate || '',
        ReleaseYear: Number(r.ReleaseYear) || 0,
        Duration: Number(r.Duration) || 0,
        Rating: Number(r.Rating) || 0,
        ViewCount: Number(r.ViewCount) || 0,
        HideSync: Number(r.HideSync) || 0,
        TagIDs: r.TagIDs || '',
      });
    }

    const signals: SignalMovie[] = cards.map(c => {
      const p = progress.get(c.DataID);
      return {
        dataId: c.DataID,
        favorite: c.FavoriteCount > 0,
        grade: c.Grade > 0 ? c.Grade : null,
        progressSec: p ? p.pos : null,
        durationSec: p && p.dur > 0 ? p.dur : null,
        lastWatchAtMs: p ? p.lastMs : null,
        viewCount: Number(c.ViewCount) || 0,
        browseCount14d: browses[c.DataID] || 0,
      };
    });

    const version = this.inputVersion(dbId);

    return {
      movies,
      signals,
      explicitPreferences,
      dislikedIds,
      exposures,
      featureOptions: [...optionCounts.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
      cards,
      version,
    };
  }

  /**
   * 轻量输入版本：用于把当前会话标记为过期，不重新读取整个快照。
   * 覆盖两部分外部变化：影片资料/评分/收藏（metadata 的条数与最大 UpdateDate），
   * 以及观看进度续播（config 库的 progress 表；它不更新 metadata.UpdateDate）。
   * 不纳入本功能自己的反馈/曝光表——那些由 service 的 recompute 显式处理，
   * 否则一次曝光就会把当前会话误标为 stale。
   */
  inputVersion(dbId: number): string {
    const row = this.datas.prepare(`
      SELECT COUNT(*) AS C,COALESCE(MAX(UpdateDate),'') AS V
        FROM metadata WHERE DBId=@dbId AND DataType=0
    `).get({ dbId }) as { C: number; V: string };
    let progress = 'none';
    if (this.configs) {
      try {
        const p = this.configs.prepare(`
          SELECT COUNT(*) AS C,COALESCE(MAX(UpdateDate),'') AS V
            FROM common_playback_progress WHERE DataID>0
        `).get() as { C: number; V: string };
        progress = `${p.C}:${p.V}`;
      } catch {
        progress = 'unavailable';
      }
    }
    return `${row.C}:${row.V}|${progress}`;
  }

  setPref(key: string, group: FeatureGroupKey, name: string, value: 1 | -1, nowMs: number): void {
    this.datas.prepare(`
      INSERT INTO recommend_feature_pref(FeatureKey,GroupName,FeatureName,PrefValue,UpdateDate)
      VALUES(@key,@group,@name,@value,@now)
      ON CONFLICT(FeatureKey) DO UPDATE SET GroupName=excluded.GroupName,
        FeatureName=excluded.FeatureName,PrefValue=excluded.PrefValue,UpdateDate=excluded.UpdateDate
    `).run({ key, group, name, value, now: nowMs });
  }

  removePref(key: string): boolean {
    return this.datas.prepare('DELETE FROM recommend_feature_pref WHERE FeatureKey=@key').run({ key }).changes > 0;
  }

  setDislike(dataId: number, nowMs: number): void {
    this.datas.prepare(`
      INSERT INTO recommend_dislike(DataID,CreateDate) VALUES(@id,@now)
      ON CONFLICT(DataID) DO NOTHING
    `).run({ id: dataId, now: nowMs });
  }

  removeDislike(dataId: number): boolean {
    return this.datas.prepare('DELETE FROM recommend_dislike WHERE DataID=@id').run({ id: dataId }).changes > 0;
  }

  /** 同快照同影片幂等；时间由主进程生成，不信任渲染层 */
  recordExposure(snapshotId: string, dataId: number, nowMs: number): boolean {
    return this.datas.prepare(`
      INSERT OR IGNORE INTO recommend_exposure(DataID,SnapshotID,ExposureAt) VALUES(@id,@sid,@now)
    `).run({ id: dataId, sid: snapshotId, now: nowMs }).changes > 0;
  }

  /** 详情浏览事件（v1.8）：写入并顺带修剪 90 天外的旧事件，控制表体积 */
  recordEvent(dataId: number, kind: string, nowMs: number): boolean {
    const tx = this.datas.transaction((): boolean => {
      this.datas.prepare('DELETE FROM recommend_event WHERE EventAt < @old')
        .run({ old: nowMs - 90 * DAY_MS });
      return this.datas.prepare(`
        INSERT INTO recommend_event(DataID,Kind,EventAt) VALUES(@id,@kind,@now)
      `).run({ id: dataId, kind, now: nowMs }).changes > 0;
    });
    return tx();
  }

  /**
   * 健康度计数（v1.8 计数 / v1.9 升级转化率归因）：
   * 曝光30d = 近 30 天曝光过的影片数；
   * 点击30d = 其中「曝光后 7 天内打开过详情」的影片数（近似 CTR，
   * 归因是近似的——用户也可能从别的入口浏览）。
   */
  healthCounts(nowMs: number): { exposure30d: number; clicked30d: number; browse30d: number } {
    const from = nowMs - 30 * DAY_MS;
    const winMs = 7 * DAY_MS;
    const e = this.datas.prepare(
      'SELECT COUNT(DISTINCT DataID) AS C FROM recommend_exposure WHERE ExposureAt>=@from',
    ).get({ from }) as { C: number } | undefined;
    let clicked30d = 0;
    let browse30d = 0;
    try {
      const clicked = this.datas.prepare(`
        SELECT COUNT(DISTINCT e.DataID) AS C
          FROM recommend_exposure e
         WHERE e.ExposureAt>=@from
           AND EXISTS (
             SELECT 1 FROM recommend_event v
              WHERE v.DataID=e.DataID AND v.Kind='detail-open'
                AND v.EventAt>=e.ExposureAt AND v.EventAt<=e.ExposureAt+@win
           )
      `).get({ from, win: winMs }) as { C: number } | undefined;
      clicked30d = Number(clicked?.C) || 0;
      const b = this.datas.prepare(
        "SELECT COUNT(DISTINCT DataID) AS C FROM recommend_event WHERE Kind='detail-open' AND EventAt>=@from",
      ).get({ from }) as { C: number } | undefined;
      browse30d = Number(b?.C) || 0;
    } catch {
      // 旧库无 recommend_event 表：点击归因按 0
    }
    return { exposure30d: Number(e?.C) || 0, clicked30d, browse30d };
  }

  /** 读取显式偏好现值（撤销恢复原值用）；无记录返回 0 */
  getPrefValue(key: string): 0 | 1 | -1 {
    const row = this.datas.prepare('SELECT PrefValue FROM recommend_feature_pref WHERE FeatureKey=@key')
      .get({ key }) as { PrefValue: number } | undefined;
    const v = Number(row?.PrefValue);
    return v === 1 || v === -1 ? v : 0;
  }

  /** PRD 14.3：同 opId 重放返回首次结果，不产生第二次写操作或修订号 */
  getOperation(opId: string): { kind: string; result: string } | null {
    const row = this.datas.prepare('SELECT Kind,Result FROM recommend_operation WHERE OpId=@id')
      .get({ id: opId }) as { Kind: string; Result: string } | undefined;
    return row ? { kind: row.Kind, result: row.Result } : null;
  }

  saveOperation(opId: string, kind: string, result: string, nowMs: number): void {
    this.datas.prepare(`
      INSERT INTO recommend_operation(OpId,Kind,Result,CreateDate) VALUES(@id,@kind,@result,@now)
      ON CONFLICT(OpId) DO UPDATE SET Kind=excluded.Kind,Result=excluded.Result
    `).run({ id: opId, kind, result, now: nowMs });
  }

  deleteOperation(opId: string): void {
    this.datas.prepare('DELETE FROM recommend_operation WHERE OpId=@id').run({ id: opId });
  }

  clearAll(): { prefs: number; dislikes: number; exposures: number; operations: number } {
    const tx = this.datas.transaction(() => ({
      prefs: this.datas.prepare('DELETE FROM recommend_feature_pref').run().changes,
      dislikes: this.datas.prepare('DELETE FROM recommend_dislike').run().changes,
      exposures: this.datas.prepare('DELETE FROM recommend_exposure').run().changes,
      operations: this.datas.prepare('DELETE FROM recommend_operation').run().changes,
    }));
    return tx();
  }

  /** 影片删除时清理本功能记录（由 metadata.repo.deleteByIds 在同一事务内调用） */
  purgeVideos(dataIds: number[]): void {
    const ids = dataIds.filter(n => Number.isInteger(n) && n > 0);
    if (!ids.length) return;
    const marks = ids.map(() => '?').join(',');
    this.datas.prepare(`DELETE FROM recommend_dislike WHERE DataID IN (${marks})`).run(...ids);
    this.datas.prepare(`DELETE FROM recommend_exposure WHERE DataID IN (${marks})`).run(...ids);
    try {
      this.datas.prepare(`DELETE FROM recommend_event WHERE DataID IN (${marks})`).run(...ids);
    } catch {
      // 旧库无 recommend_event 表：跳过
    }
  }
}
