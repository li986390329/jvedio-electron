/**
 * video-query-store —— video.ipc 的成组 SQL 单源（P2-4 裸 SQL 清零第一批）
 * ----------------------------------------------------------------------------
 * 自 video.ipc.ts 逐行迁出的查询层：标签关联补全 / 详情图片行 / 翻页兜底序列 /
 * 标签覆盖写 / 标签聚合 / custom_list 全套 / 分类浏览聚合。
 * 迁移约定：SQL 与参数顺序为原实现**逐字搬运**，行为不变；ipc 层只编排与信封包装。
 * 分页主查询本就走 MetadataRepo.list，不经这里。
 */
import type Database from 'better-sqlite3'
import { VALID_VIDEO_SQL, splitMultiValue } from '../db/video-scope'
import { RecommendRepo } from '../db/repositories/recommend.repo'

export class VideoQueryStore {
  constructor(private db: Database.Database) {}

  /**
   * 删除某个库的全部影片数据（db:delete 级联，自 database.ipc.ts 逐行迁出）。
   * 按外键依赖顺序清关联表（actor/label/tagstamp/translation/video/picture/comic/game/magnet），
   * 最后删 metadata 主表。调用方负责在同一事务里调 app-databases.repo.delete(id) 删库记录本身。
   */
  deleteDbVideosCascade(dbId: number): void {
    const dataIds = this.db.prepare('SELECT DataID FROM metadata WHERE DBId=?').pluck().all(dbId) as number[]
    if (dataIds.length) {
      const ph = dataIds.map(() => '?').join(',')
      this.db.prepare(`DELETE FROM metadata_to_actor WHERE DataID IN (${ph})`).run(...dataIds)
      this.db.prepare(`DELETE FROM metadata_to_label WHERE DataID IN (${ph})`).run(...dataIds)
      this.db.prepare(`DELETE FROM metadata_to_tagstamp WHERE DataID IN (${ph})`).run(...dataIds)
      this.db.prepare(`DELETE FROM metadata_to_translation WHERE DataID IN (${ph})`).run(...dataIds)
      this.db.prepare(`DELETE FROM metadata_video WHERE DataID IN (${ph})`).run(...dataIds)
      this.db.prepare(`DELETE FROM metadata_picture WHERE DataID IN (${ph})`).run(...dataIds)
      this.db.prepare(`DELETE FROM metadata_comic WHERE DataID IN (${ph})`).run(...dataIds)
      this.db.prepare(`DELETE FROM metadata_game WHERE DataID IN (${ph})`).run(...dataIds)
      this.db.prepare(`DELETE FROM common_magnets WHERE DataID IN (${ph})`).run(...dataIds)
      // 猜你喜欢：随影片删除清理负反馈/曝光（整库删除同样不能残留）
      new RecommendRepo(this.db).purgeVideos(dataIds)
      this.db.prepare(`DELETE FROM metadata WHERE DataID IN (${ph})`).run(...dataIds)
    }
  }

  /* ---------- 标签关联：详情/列表补 LabelList ---------- */

  /**
   * 给影片行补上自定义标签 LabelList。
   * 背景：详情页的标签写入 metadata_to_label 关联表，而 metadata 表自身的 Label 字段是另一处数据；
   * 列表/详情查询不会自动带出关联表，若不显式补，详情页新增的标签在卡片上永远为空、两边不一致。
   */
  attachLabelLists(rows: any[]): void {
    const valid = (rows || []).filter(r => Number(r?.DataID) > 0)
    if (!valid.length) return
    const ids = valid.map(r => Number(r.DataID))
    try {
      const ph = ids.map(() => '?').join(',')
      const tagRows = this.db.prepare(
        `SELECT DataID, LabelName FROM metadata_to_label WHERE DataID IN (${ph}) ORDER BY DataID ASC, id ASC`
      ).all(...ids) as { DataID: number; LabelName: string }[]
      const map = new Map<number, string[]>()
      for (const r of tagRows) {
        const key = Number(r.DataID)
        const arr = map.get(key)
        if (arr) arr.push(String(r.LabelName))
        else map.set(key, [String(r.LabelName)])
      }
      for (const r of valid) r.LabelList = map.get(Number(r.DataID)) || []
    } catch { /* 补标签失败不影响列表本身 */ }
  }

  /** 设置影片标签（全量覆盖 metadata_to_label），事务内先清后插 */
  setLabels(dataId: number, labels: string[]): void {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM metadata_to_label WHERE DataID=?').run(dataId)
      for (const l of (labels || [])) {
        const name = (l || '').trim()
        if (name) this.db.prepare('INSERT OR IGNORE INTO metadata_to_label (DataID, LabelName) VALUES (?,?)').run(dataId, name)
      }
    })
    tx()
  }

  /* ---------- 详情图片行：Path/Hash/VID/ImageUrls 联查 ---------- */

  getImageRow(dataId: number): { Path: string; Hash: string; VID: string; ImageUrls: string } | undefined {
    return this.db.prepare(`
      SELECT m.Path, m.Hash, v.VID, v.ImageUrls
      FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DataID=?
    `).get(dataId) as { Path: string; Hash: string; VID: string; ImageUrls: string } | undefined
  }

  /* ---------- 翻页兜底序列：同库按 DataID 顺序（含有效集合口径） ---------- */

  private getDbIdByDataId(dataId: number): { DBId: number } | undefined {
    return this.db.prepare(`SELECT DBId FROM metadata WHERE DataID=?`).get(dataId) as { DBId: number } | undefined
  }

  private isInValidSet(dataId: number): boolean {
    return !!this.db.prepare(
      `SELECT 1 AS x FROM metadata m WHERE m.DataID=? AND ${VALID_VIDEO_SQL('m')}`
    ).get(dataId)
  }

  /**
   * 翻页兜底序列：prev / next / index / total 一次算齐。
   * 口径说明（原 video:neighbors 兜底注释，逐字保留）：
   *   · 翻页作用域必须与主列表一致：只遍历「有效视频」（有本地路径 + 所在磁盘在线），
   *     否则会把不可播放的脏数据也算进总数与相邻的「上一部/下一部」，
   *     表现为「共 2621 部」而实际能播放只有 1192 部。
   *   · 【兜底】若当前影片自己就不在有效集合里（例如它所在磁盘已离线），
   *     仍用有效集合算邻居就会自相矛盾：prev/next 来自一个「不含当前影片」的集合，
   *     极端情况下会同时为空（显示成「已是第一部」+「已是最后一部」）。
   *     这时退化为同库全部影片，保证翻页集合一定包含当前这条。
   * @returns null = 影片不存在（库中无此 DataID）
   */
  getNeighborsFallback(dataId: number): {
    prev: { DataID: number; VID: string; Title: string } | null
    next: { DataID: number; VID: string; Title: string } | null
    index: number; total: number
  } | null {
    const row = this.getDbIdByDataId(dataId)
    if (!row) return null
    const currentValid = this.isInValidSet(dataId)
    const scope = currentValid ? VALID_VIDEO_SQL('m') : `m.DataType=0`
    const prev = this.db.prepare(`
      SELECT m.DataID, v.VID, m.Title FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DBId=? AND ${scope} AND m.DataID<? ORDER BY m.DataID DESC LIMIT 1
    `).get(row.DBId, dataId) as any
    const next = this.db.prepare(`
      SELECT m.DataID, v.VID, m.Title FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DBId=? AND ${scope} AND m.DataID>? ORDER BY m.DataID ASC LIMIT 1
    `).get(row.DBId, dataId) as any
    // 当前是第几部 / 共多少部（用于详情页顶部翻页器显示进度），口径与主列表统一
    const totalRow = this.db.prepare(
      `SELECT COUNT(*) AS c FROM metadata m WHERE m.DBId=? AND ${scope}`
    ).get(row.DBId) as { c: number } | undefined
    const beforeRow = this.db.prepare(
      `SELECT COUNT(*) AS c FROM metadata m WHERE m.DBId=? AND ${scope} AND m.DataID<=?`
    ).get(row.DBId, dataId) as { c: number } | undefined
    const total = Number(totalRow?.c || 0)
    const index = Math.min(total, Math.max(1, Number(beforeRow?.c || 1)))
    return { prev: prev ?? null, next: next ?? null, index, total }
  }

  /**
   * 「跳至第 N 部」兜底：同库按 DataID 顺序取第 N 条（1-based，与 getNeighborsFallback 同口径）。
   * @returns null = 影片不存在；{ found:false } = index 超出范围
   */
  getDataIdAtIndex(dataId: number, target: number): { found: true; DataID: number; index: number } | { found: false; reason: 'no-video' | 'out-of-range' } | null {
    const row = this.getDbIdByDataId(dataId)
    if (!row) return null
    const currentValid = this.isInValidSet(dataId)
    const scope = currentValid ? VALID_VIDEO_SQL('m') : `m.DataType=0`
    const hit = this.db.prepare(`
      SELECT m.DataID FROM metadata m
       WHERE m.DBId=? AND ${scope}
       ORDER BY m.DataID LIMIT 1 OFFSET ?
    `).get(row.DBId, target - 1) as { DataID: number } | undefined
    if (!hit) return { found: false, reason: 'out-of-range' }
    return { found: true, DataID: hit.DataID, index: target }
  }

  /* ---------- 标签聚合：库内已有标签（去重 + 各自影片数） ---------- */

  /**
   * 列出库内已存在的标签（去重 + 各自影片数），供详情页「添加标签」时快速复用，
   * 避免同一个标签被打出多种写法。只统计有效影片（DataType=0 且有本地路径）。
   */
  listLabels(dbId: number): { name: string; count: number }[] {
    return (dbId
      ? this.db.prepare(`
          SELECT l2m.LabelName AS name, COUNT(*) AS count FROM metadata_to_label l2m
          INNER JOIN metadata m ON m.DataID=l2m.DataID
          WHERE ${VALID_VIDEO_SQL('m')} AND m.DBId=?
          GROUP BY l2m.LabelName ORDER BY count DESC, name ASC
        `).all(dbId)
      : this.db.prepare(`
          SELECT l2m.LabelName AS name, COUNT(*) AS count FROM metadata_to_label l2m
          INNER JOIN metadata m ON m.DataID=l2m.DataID
          WHERE ${VALID_VIDEO_SQL('m')}
          GROUP BY l2m.LabelName ORDER BY count DESC, name ASC
        `).all()) as { name: string; count: number }[]
  }

  /* ---------- 分类浏览聚合：类型/系列/工作室/导演/标签/出版商 ---------- */

  /**
   * 返回 { name, count }[]（原 video:classify 主体逐行迁出）。
   * @throws Error('unknown classify: xxx') 当分类键不在白名单
   */
  classifyVideos(dbId: number, classify: string): { name: string; count: number }[] {
    const out: { name: string; count: number }[] = []
    if (classify === 'Genre') {
      // 类型以空格分隔存储，按空格切分后聚合（只统计有本地路径的有效影片）
      const rows = this.db.prepare(`SELECT Genre FROM metadata WHERE DBId=? AND ${VALID_VIDEO_SQL('')} AND Genre<>''`).all(dbId) as { Genre: string }[]
      const map = new Map<string, number>()
      for (const r of rows) {
        // 必须与侧栏计数（stats:side 的 AllGenreCount）用同一份拆分规则，
        // 否则「侧栏写 193 个、点进来只有 189 项」这种对不上账的问题还会再犯
        for (const g of splitMultiValue(r.Genre)) map.set(g, (map.get(g) || 0) + 1)
      }
      for (const [name, count] of map) out.push({ name, count })
    } else if (classify === 'Label') {
      const rows = this.db.prepare(`
        SELECT l.LabelName AS name, COUNT(*) AS count
        FROM metadata_to_label l JOIN metadata m ON m.DataID=l.DataID
        WHERE ${VALID_VIDEO_SQL('m')} AND m.DBId=? GROUP BY l.LabelName ORDER BY count DESC
      `).all(dbId) as { name: string; count: number }[]
      for (const r of rows) out.push({ name: r.name, count: Number(r.count) })
    } else {
      const col =
        classify === 'Series' ? 'Series' :
        classify === 'Studio' ? 'Studio' :
        classify === 'Director' ? 'Director' :
        classify === 'Publisher' ? 'Publisher' : ''
      if (!col) throw new Error('unknown classify: ' + classify)
      const rows = this.db.prepare(`
        SELECT v.${col} AS name, COUNT(*) AS count
        FROM metadata m JOIN metadata_video v ON v.DataID=m.DataID
        WHERE ${VALID_VIDEO_SQL('m')} AND m.DBId=? AND v.${col}<>'' GROUP BY v.${col} ORDER BY count DESC
      `).all(dbId) as { name: string; count: number }[]
      for (const r of rows) out.push({ name: r.name, count: Number(r.count) })
    }
    return out
  }

  /* ---------- 自定义清单：custom_list 全套 ---------- */

  /**
   * 自定义清单表：建表 + 补列。
   * 【坑】老库里 custom_list 是两列版本（DataID, ListName），而
   *       CREATE TABLE IF NOT EXISTS 对已存在的表什么都不做 —— 只建不补的话，
   *       带 AddDate 的 INSERT 会抛 no column named AddDate，整个「加入清单」静默失效。
   *       所以建完必须再按 PRAGMA table_info 幂等补列（schema 的 EXTRA_COLUMNS
   *       只覆盖启动时那一次，这里是 IPC 路径上的即时兜底）。
   */
  ensureCustomList(): void {
    this.db.prepare(`CREATE TABLE IF NOT EXISTS custom_list (
      DataID INTEGER NOT NULL, ListName TEXT NOT NULL, AddDate TEXT,
      PRIMARY KEY (DataID, ListName)
    )`).run()
    try {
      const cols = (this.db.prepare('PRAGMA table_info(custom_list)').all() as { name: string }[])
        .map(r => r.name)
      if (!cols.includes('AddDate')) this.db.exec('ALTER TABLE custom_list ADD COLUMN AddDate TEXT')
    } catch { /* 补列失败不阻塞：没有 AddDate 也能存，只是少一个排序依据 */ }
  }

  /** 加入自定义清单 */
  addToList(dataId: number, name: string): void {
    this.ensureCustomList()
    this.db.prepare('INSERT OR IGNORE INTO custom_list (DataID, ListName, AddDate) VALUES (?,?,?)')
      .run(dataId, name, new Date().toISOString().slice(0, 19).replace('T', ' '))
  }

  /** 移出自定义清单（取消勾选） */
  removeFromList(dataId: number, name: string): void {
    this.ensureCustomList()
    this.db.prepare('DELETE FROM custom_list WHERE DataID=? AND ListName=?').run(dataId, name)
  }

  /**
   * 列出库内所有自定义清单（名称 + 影片数）。
   * 【背景】此前只有 addToList 一条写入通路，没有任何读取/查询入口 ——
   *        用户把影片加进清单后，界面上再也找不到它在哪个清单、也看不回来。
   *        这里给出清单总览，侧栏据此渲染「我的清单」导航组。
   * LEFT JOIN：允许「空清单」（建了还没装片，占一条 DataID=0 的哨兵行）也出现在侧栏。
   * 用 INNER JOIN 会让空清单直接消失，用户刚建完就找不到。
   * 计数只算有效影片（有本地路径 / 磁盘在线），与列表口径一致。
   */
  listLists(dbId: number): { name: string; count: number }[] {
    this.ensureCustomList()
    const rows = this.db.prepare(`
      SELECT cl.ListName AS name, COUNT(m.DataID) AS count
      FROM custom_list cl
      LEFT JOIN metadata m ON m.DataID=cl.DataID
        AND ${VALID_VIDEO_SQL('m')} AND (?=0 OR m.DBId=?)
      GROUP BY cl.ListName
      ORDER BY count DESC, name ASC
    `).all(dbId, dbId) as { name: string; count: number }[]
    return rows.map(r => ({ name: String(r.name), count: Number(r.count) }))
  }

  /**
   * 新建一个（空的）清单。
   * custom_list 的主键是 (DataID, ListName)，没有独立清单表，
   * 因此「空清单」用一条 DataID=0 的哨兵行占位 —— DataID 从 1 起自增，
   * 0 永远不会撞上真实影片，计数时自然为 0。
   */
  createList(name: string): void {
    this.ensureCustomList()
    this.db.prepare('INSERT OR IGNORE INTO custom_list (DataID, ListName, AddDate) VALUES (0,?,?)')
      .run(name, new Date().toISOString().slice(0, 19).replace('T', ' '))
  }

  /** 某部影片当前所在的全部清单名（供「管理清单」对话框回显勾选） */
  listsOf(dataId: number): string[] {
    this.ensureCustomList()
    const rows = this.db.prepare('SELECT ListName FROM custom_list WHERE DataID=? ORDER BY ListName')
      .all(dataId) as { ListName: string }[]
    return rows.map(r => String(r.ListName))
  }

  /** 重命名清单（批量改 ListName）；@returns 变更行数 */
  renameList(from: string, to: string): number {
    this.ensureCustomList()
    const r = this.db.prepare('UPDATE OR IGNORE custom_list SET ListName=? WHERE ListName=?').run(to, from)
    return Number(r?.changes || 0)
  }

  /** 删除整个清单（只解除关联，不动影片本身）；@returns 变更行数 */
  deleteList(name: string): number {
    this.ensureCustomList()
    const r = this.db.prepare('DELETE FROM custom_list WHERE ListName=?').run(name)
    return Number(r?.changes || 0)
  }
}
