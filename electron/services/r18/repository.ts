/**
 * r18.dev 只读查询 —— 固定显式列 SQL。
 *
 * 移植自 amane `crawlers/r18dev/repository.py`，并针对本机镜像做了两处适配（见下）。
 *
 * 这组 SQL 是本项目与 r18 schema 的**唯一契约**。r18 dump 改结构时只需审计本文件：
 * - 只 SELECT 点名的列 → r18 新增/改动我们没引用的列零影响（不映射全表，刻意收窄依赖面）。
 * - 与运行时同款 SELECT 也用于连接期 schema 校验（`schemaProbes()`），列被删/改名 →
 *   拒绝启用该数据源，回落到 HTTP 爬虫。
 *
 * ## 与 amane 的差异（本机实测）
 *
 * amane 用 `upper(dvd_id) = upper($1)` 匹配。本机镜像 1,902,762 行，没有 `upper(dvd_id)`
 * 索引，实测 **267ms 全表并行扫描**；而镜像自带三个针对「归一化形式」的索引：
 * - `derived_video_lower_idx`  → `lower(replace(dvd_id, '-', ''))`
 * - `derived_video_lower_idx1` → `lower(content_id)`
 * - `derived_video_lower_idx3` → `lower(replace(replace(content_id, '0', ''), '-', ''))`
 *
 * 改用去横线匹配后实测 **4ms（BitmapOr 走索引）**，快 67 倍。顺带解决了 amane 版
 * 「入参不带短横线就匹配不上」的问题（`MIDV123` 与 `MIDV-123` 现在等价）。
 *
 * 另一处差异：同一番号常有多行（`service_code='digital'` 与 `'mono'`），amane 仅按
 * `release_date DESC` 排序，同日期时命中哪一行不确定。实测 `digital` 行明显更完整
 * （有英文标题、sample_url、高清图床 `digital/video/`），故加 service_code 优选。
 */

import type {
  R18Named, R18Person, R18Video, R18VideoDetail,
} from './models'
import { toR18Named, toR18Person, toR18Video } from './models'

// ===== 番号 → content_id 候选 =====

/**
 * 番号 → (前缀小写, 数字串)。无法解析返回 null。
 */
function normalize(number: string): { prefix: string; digits: string } | null {
  const m = /([a-zA-Z]+)-?(\d+)/.exec(number || '')
  if (!m) return null
  return { prefix: m[1].toLowerCase(), digits: m[2] }
}

/**
 * 由番号生成可能的 DMM content_id 变体（零填充 5 位 / 原零填充 / 去零）。
 *
 * 例：`MIDV-123` → `['midv00123', 'midv123']`
 * 例：`MLDE-013` → `['mlde00013', 'mlde013', 'mlde13']`
 *
 * 顺序即优先级：5 位标准零填充 > 保留原始零填充 > 去前导零。
 */
export function contentIdCandidates(number: string): string[] {
  const parsed = normalize(number)
  if (!parsed) return []
  const { prefix, digits } = parsed
  const digitsInt = digits.replace(/^0+/, '') || '0'
  const padded = `${prefix}${digitsInt.padStart(5, '0')}`
  const preserved = `${prefix}${digits}`
  const plain = `${prefix}${digitsInt}`
  const out: string[] = []
  for (const c of [padded, preserved, plain]) {
    if (!out.includes(c)) out.push(c)
  }
  return out
}

/** 去横线/空格并小写，用于 dvd_id 归一化匹配 */
export function compactId(s: string): string {
  return (s || '').replace(/[\s-]/g, '').toLowerCase()
}

// ===== 查询契约 =====

/** 主行：显式列，不取我们用不到的字段 */
const VIDEO_COLS = [
  'content_id', 'service_code', 'dvd_id', 'title_en', 'title_ja',
  'comment_en', 'comment_ja', 'runtime_mins', 'release_date', 'sample_url',
  'maker_id', 'label_id', 'series_id',
  'jacket_full_url', 'jacket_thumb_url',
  'gallery_full_first', 'gallery_full_last',
  'gallery_thumb_first', 'gallery_thumb_last',
].join(', ')

/**
 * r18 只读查询封装。
 *
 * 每个方法接收一个查询函数（由 `R18Database` 注入），保持与具体驱动解耦，
 * 便于测试与后续替换连接实现。
 */
export class R18Repository {
  constructor(private readonly query: (sql: string, params?: any[]) => Promise<Record<string, any>[]>) {}

  /**
   * 番号 → derived_video 主行。找不到返回 null。
   *
   * 匹配策略（按优先级，全部走索引）：
   * 1. `lower(replace(dvd_id,'-',''))` 命中归一化番号（r18 的 dvd_id 通常即标准番号）
   * 2. `lower(content_id)` 落在零填充/原样变体集合内
   *
   * 多行命中时优先 `service_code='digital'`（信息最全），再按 release_date 倒序。
   */
  async findVideoRow(number: string): Promise<R18Video | null> {
    const candidates = contentIdCandidates(number)
    if (!candidates.length) return null
    const sql = `
      SELECT ${VIDEO_COLS} FROM derived_video
      WHERE lower(replace(dvd_id, '-', '')) = $1
         OR lower(content_id) = ANY($2::text[])
      ORDER BY
        CASE service_code WHEN 'digital' THEN 0 WHEN 'mono' THEN 1 ELSE 2 END,
        release_date DESC NULLS LAST
      LIMIT 1
    `
    const rows = await this.query(sql, [compactId(number), candidates])
    if (!rows.length) return null
    return toR18Video(rows[0])
  }

  /** 番号 → 完整聚合详情（主行 + 关联实体）。找不到返回 null。 */
  async getDetail(number: string): Promise<R18VideoDetail | null> {
    // 主行需要 maker_id/label_id/series_id 才能查关联实体，这里单独取原始行
    const row = await this.findRawRow(number)
    if (!row) return null
    const video = toR18Video(row)
    const cid = video.content_id

    const [maker, label, series, actresses, actors, directors, categories, trailer] = await Promise.all([
      this.getNamed('derived_maker', row.maker_id),
      this.getNamed('derived_label', row.label_id),
      this.getNamed('derived_series', row.series_id),
      this.actresses(cid),
      this.actors(cid),
      this.directors(cid),
      this.categories(cid),
      this.trailer(cid),
    ])

    return {
      video,
      maker,
      label,
      series,
      actresses,
      actors,
      directors,
      categories,
      trailer_url: trailer || video.sample_url,
    }
  }

  // ===== 内部：主行（含外键值）=====

  private async findRawRow(number: string): Promise<Record<string, any> | null> {
    const candidates = contentIdCandidates(number)
    if (!candidates.length) return null
    const sql = `
      SELECT ${VIDEO_COLS} FROM derived_video
      WHERE lower(replace(dvd_id, '-', '')) = $1
         OR lower(content_id) = ANY($2::text[])
      ORDER BY
        CASE service_code WHEN 'digital' THEN 0 WHEN 'mono' THEN 1 ELSE 2 END,
        release_date DESC NULLS LAST
      LIMIT 1
    `
    const rows = await this.query(sql, [compactId(number), candidates])
    return rows.length ? rows[0] : null
  }

  // ===== 关联实体 =====

  /** maker / label / series：三张表结构一致（id, name_en, name_ja），表名来自硬编码常量 */
  private async getNamed(table: 'derived_maker' | 'derived_label' | 'derived_series', id: unknown): Promise<R18Named | null> {
    if (id === null || id === undefined) return null
    const rows = await this.query(`SELECT id, name_en, name_ja FROM ${table} WHERE id = $1`, [id])
    return rows.length ? toR18Named(rows[0]) : null
  }

  private async actresses(contentId: string): Promise<R18Person[]> {
    const rows = await this.query(
      `SELECT a.id, a.name_romaji, a.name_kanji, a.name_kana, a.image_url
       FROM derived_video_actress va JOIN derived_actress a ON a.id = va.actress_id
       WHERE va.content_id = $1 ORDER BY va.ordinality NULLS LAST`,
      [contentId],
    )
    return rows.map(toR18Person)
  }

  /**
   * 按演员名查 derived_actress（供「演员信息源」复用 R18 镜像）。
   * 匹配优先级：romaji 忽略大小写 → kanji 精确 → kana 精确。
   * 找不到返回 null。不抛错（演员源需优雅降级）。
   */
  async findActressByName(name: string): Promise<R18Person | null> {
    const n = (name || '').trim()
    if (!n) return null
    const rows = await this.query(
      `SELECT id, name_romaji, name_kanji, name_kana, image_url
       FROM derived_actress
       WHERE lower(name_romaji) = lower($1)
          OR name_kanji = $1
          OR name_kana = $1
       LIMIT 1`,
      [n],
    )
    if (!rows.length) return null
    return toR18Person(rows[0])
  }

  private async actors(contentId: string): Promise<R18Person[]> {
    // derived_actor 无 name_romaji 列，用 NULL 占位保持 R18Person 结构统一
    const rows = await this.query(
      `SELECT a.id, NULL AS name_romaji, a.name_kanji, a.name_kana
       FROM derived_video_actor va JOIN derived_actor a ON a.id = va.actor_id
       WHERE va.content_id = $1 ORDER BY va.ordinality NULLS LAST`,
      [contentId],
    )
    return rows.map(toR18Person)
  }

  private async directors(contentId: string): Promise<R18Person[]> {
    const rows = await this.query(
      `SELECT d.id, d.name_romaji, d.name_kanji, d.name_kana
       FROM derived_video_director vd JOIN derived_director d ON d.id = vd.director_id
       WHERE vd.content_id = $1`,
      [contentId],
    )
    return rows.map(toR18Person)
  }

  private async categories(contentId: string): Promise<R18Named[]> {
    const rows = await this.query(
      `SELECT c.id, c.name_en, c.name_ja
       FROM derived_video_category vc JOIN derived_category c ON c.id = vc.category_id
       WHERE vc.content_id = $1`,
      [contentId],
    )
    return rows.map(toR18Named)
  }

  private async trailer(contentId: string): Promise<string | null> {
    const rows = await this.query(
      `SELECT url FROM source_dmm_trailer WHERE content_id = $1 LIMIT 1`,
      [contentId],
    )
    const v = rows[0]?.url
    return v ? String(v) : null
  }

  // ===== 连接期 schema 校验探针 =====

  /**
   * 返回一组 LIMIT 1 探针 SQL，覆盖运行时实际依赖的所有表与列。
   *
   * 连接数据源时用它打目标库；任一条失败（列被删/改名/类型不兼容）→ 判定为不兼容。
   * 与上面的查询保持同源，改查询时同步改这里。
   */
  static schemaProbes(): string[] {
    return [
      `SELECT ${VIDEO_COLS} FROM derived_video LIMIT 1`,
      'SELECT id, name_en, name_ja FROM derived_maker LIMIT 1',
      'SELECT id, name_en, name_ja FROM derived_label LIMIT 1',
      'SELECT id, name_en, name_ja FROM derived_series LIMIT 1',
      'SELECT id, name_en, name_ja FROM derived_category LIMIT 1',
      'SELECT id, name_romaji, name_kanji, name_kana FROM derived_actress LIMIT 1',
      'SELECT id, name_kanji, name_kana FROM derived_actor LIMIT 1',
      'SELECT id, name_romaji, name_kanji, name_kana FROM derived_director LIMIT 1',
      'SELECT content_id, actress_id, ordinality FROM derived_video_actress LIMIT 1',
      'SELECT content_id, actor_id, ordinality FROM derived_video_actor LIMIT 1',
      'SELECT content_id, category_id FROM derived_video_category LIMIT 1',
      'SELECT content_id, director_id FROM derived_video_director LIMIT 1',
      'SELECT content_id, url FROM source_dmm_trailer LIMIT 1',
    ]
  }
}
