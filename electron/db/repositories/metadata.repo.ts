// metadata.repo：主查询仓储（对应 VideoMapper + MetaDataMapper），负责视频列表/详情/增删改
// 来源：Mapper/Common/VideoMapper.cs + Mapper/Common/MetaDataMapper.cs
import type Database from 'better-sqlite3'
import { HAS_PATH_SQL, NOT_OFFLINE_SQL, INCOMPLETE_INFO_SQL, GENRE_EXACT_SQL } from '../video-scope'
import type { Video, MetaData, MetadataVideo, VideoListQuery, VideoListResult } from '../../../src/types/video'

// 列清单（避免 SELECT *）
const META_FIELDS = `m.DataID,m.DBId,m.Title,m.Size,m.Path,m.Hash,m.Country,m.ReleaseDate,m.ReleaseYear,
  m.ViewCount,m.DataType,m.Rating,m.RatingCount,m.FavoriteCount,m.Genre,m.Grade,
  m.ViewDate,m.FirstScanDate,m.LastScanDate,m.CreateDate,m.UpdateDate,m.PathExist`
const VIDEO_FIELDS = `v.MVID,v.VID,v.VideoType,v.Series,v.Director,v.Studio,v.Publisher,
  v.Plot,v.Outline,v.Duration,v.SubSection,v.ImageUrls,v.WebType,v.WebUrl,v.ExtraInfo`

/**
 * 「有效评分」表达式 —— 必须与渲染层 VideoUtils.toViewModel 的 Rating 折算完全一致：
 *   Rating（刮削分，0~10）优先；>5 时折半归到 5 分制；为空/0 才回退 Grade（用户评分，0~5）。
 * 评分筛选与卡片星级展示用同一个表达式，才能避免「筛 4~5 星却出来 3 星片」。
 */
const EFFECTIVE_GRADE_SQL = `(CASE
  WHEN COALESCE(m.Rating,0) > 0 THEN (CASE WHEN m.Rating > 5 THEN m.Rating / 2.0 ELSE m.Rating END)
  ELSE COALESCE(m.Grade,0) END)`
// 列表视图专用：网格只用到封面/基本信息，「剧情简介(Plot)/大纲(Outline)/扩展信息(ExtraInfo)」
// 这类大文本字段 fromViewModel 根本不读取，却会随每行一起序列化并经 IPC 传回渲染层，
// 大库下徒增 DB 读取与 IPC 体积。列表查询改用此精简字段集，详情页 getById 仍取完整字段。
const LIST_VIDEO_FIELDS = `v.MVID,v.VID,v.VideoType,v.Series,v.Director,v.Studio,v.Publisher,
  v.Duration,v.SubSection,v.ImageUrls,v.WebType,v.WebUrl`
// 关联表聚合字段（对齐原版 VideoMapper.SelectFields 的 Label/TagIDs）
// 供前端 toViewModel 组装 ActorList/LabelList/HasSubtitleCn/IsHD/MagnetCount
const AGG_FIELDS = `
  (SELECT GROUP_CONCAT(DISTINCT LabelName) FROM metadata_to_label WHERE DataID=m.DataID) AS Label,
  (SELECT GROUP_CONCAT(DISTINCT TagID) FROM metadata_to_tagstamp WHERE DataID=m.DataID) AS TagIDs,
  (SELECT GROUP_CONCAT(ai.ActorName, ',') FROM metadata_to_actor m2a INNER JOIN actor_info ai ON ai.ActorID=m2a.ActorID WHERE m2a.DataID=m.DataID) AS ActorNames,
  (SELECT COUNT(*) FROM common_magnets cm WHERE cm.DataID=m.DataID) AS MagnetCount`

/**
 * 搜索字段映射：逻辑字段 → 带**正确表别名**的模糊匹配表达式
 *
 * ⚠️ 关键：VID / Series / Studio / Director / Publisher / Plot 都在 metadata_video（别名 v）上，
 *    metadata（别名 m）上没有这些列。早期实现直接拼 `m.VID='xxx'`，
 *    既用错了表别名（SQLite 报 no such column → 整个列表查询失败返回空），
 *    又用了精确 '='（搜 "ipx" 永远匹配不到 "IPX-123"），导致主窗口搜索搜不到内容。
 * 这里统一改为 LIKE 模糊匹配，并把关联表字段（演员/标签）走 EXISTS 子查询。
 */
// 【修复】搜索统一不区分大小写：列与参数都 LOWER()，并对中文/拉丁字符都生效
// （SQLite 默认 LIKE 在部分构建/PRAGMA 下仍可能区分大小写，显式 LOWER 双端最稳妥）
const SEARCH_FIELD_SQL: Record<string, string> = {
  code: 'LOWER(v.VID) LIKE LOWER(@fv)',
  vid: 'LOWER(v.VID) LIKE LOWER(@fv)',
  title: 'LOWER(m.Title) LIKE LOWER(@fv)',
  path: 'LOWER(m.Path) LIKE LOWER(@fv)',
  director: 'LOWER(v.Director) LIKE LOWER(@fv)',
  studio: 'LOWER(v.Studio) LIKE LOWER(@fv)',
  publisher: 'LOWER(v.Publisher) LIKE LOWER(@fv)',
  series: 'LOWER(v.Series) LIKE LOWER(@fv)',
  plot: 'LOWER(v.Plot) LIKE LOWER(@fv)',
  outline: 'LOWER(v.Outline) LIKE LOWER(@fv)',
  label: 'EXISTS (SELECT 1 FROM metadata_to_label sf_l WHERE sf_l.DataID=m.DataID AND LOWER(sf_l.LabelName) LIKE LOWER(@fv))',
  labelname: 'EXISTS (SELECT 1 FROM metadata_to_label sf_l WHERE sf_l.DataID=m.DataID AND LOWER(sf_l.LabelName) LIKE LOWER(@fv))',
  actor: 'EXISTS (SELECT 1 FROM metadata_to_actor sf_a INNER JOIN actor_info sf_ai ON sf_ai.ActorID=sf_a.ActorID WHERE sf_a.DataID=m.DataID AND LOWER(sf_ai.ActorName) LIKE LOWER(@fv))',
  actorname: 'EXISTS (SELECT 1 FROM metadata_to_actor sf_a INNER JOIN actor_info sf_ai ON sf_ai.ActorID=sf_a.ActorID WHERE sf_a.DataID=m.DataID AND LOWER(sf_ai.ActorName) LIKE LOWER(@fv))',
}

/**
 * 类型（Genre）整段匹配已下沉到 video-scope.ts 的 GENRE_EXACT_SQL，
 * 与 splitMultiValue 放在一处 —— 分开放就一定会走样（此前这里只替换 5 个分隔符，
 * 那边按 `[,，、;；/\s]+` 切，库里一旦出现 `；` 或制表/全角空格分隔的类型串，
 * 就是「分类页列得出、点进去一条没有」）。
 */

export class MetadataRepo {
  constructor(private db: Database.Database) {}

  /**
   * 列表查询的 WHERE 条件（与 list() 完全同源）。
   * 抽出来是为了让「详情窗口翻页序列」listRows() 复用同一份条件 —— 两处各写一份
   * 必然出现「翻页顺序和网格里看到的不一样」。
   *
   * 基础作用域：当前库 + 影片类型 + 磁盘在线（NOT_OFFLINE）。
   * NOT_OFFLINE 由 drive-watcher 维护（U 盘拔除/移动硬盘断电置 1，插回置 0），
   * 在此统一叠加，使主列表与侧栏统计（stats.side 走 VALID_VIDEO_SQL）、
   * 详情页翻页器口径一致，拔除磁盘时影片自动从列表消失、插回自动恢复。
   * 「是否有本地路径」(HAS_PATH) 由下方 hideNoPath 条件控制，保留该开关原语义。
   */
  private buildWhere(q: VideoListQuery): { whereSql: string; args: Record<string, any> } {
    const where: string[] = ['m.DBId=@dbId', 'm.DataType=@dataType', NOT_OFFLINE_SQL('m')]
    const args: Record<string, any> = {
      dbId: q.dbId,
      dataType: q.dataType,
    }
    // 字段搜索优先：命中已知字段时不再叠加通用关键字匹配。
    // ⚠️ keyword 只覆盖 Title/VID/Path 三列，若与指定字段同时 AND，
    //    搜 Studio/Director/Series/Label 这类字段会被它错误地过滤掉（结果永远为空）。
    let fieldSearchApplied = false
    if (q.filterField && q.filterValue !== undefined && q.filterValue !== '') {
      // 【修复】按逻辑字段映射到「带正确别名的列」并做模糊匹配；
      // 未知字段直接忽略，避免拼出非法列名把整条查询打挂（此前表现为搜索永远为空）
      const expr = SEARCH_FIELD_SQL[String(q.filterField).toLowerCase()]
      if (expr) {
        where.push(expr)
        args.fv = `%${String(q.filterValue).trim().toLowerCase()}%`
        fieldSearchApplied = true
      }
    }
    if (!fieldSearchApplied && q.keyword && q.keyword.trim()) {
      // 主页搜索框：标题/番号/路径，不区分大小写
      const kw = `%${q.keyword.trim().toLowerCase()}%`
      where.push('(LOWER(m.Title) LIKE LOWER(@kw) OR LOWER(v.VID) LIKE LOWER(@kw) OR LOWER(m.Path) LIKE LOWER(@kw))')
      args.kw = kw
    }
    if (q.actorId) {
      where.push('EXISTS (SELECT 1 FROM metadata_to_actor a2m WHERE a2m.DataID=m.DataID AND a2m.ActorID=@actorId)')
      args.actorId = q.actorId
    }
    if (q.labelName) {
      where.push('EXISTS (SELECT 1 FROM metadata_to_label l2m WHERE l2m.DataID=m.DataID AND l2m.LabelName=@labelName)')
      args.labelName = q.labelName
    }
    // 自定义清单（custom_list）：侧栏「我的清单」点进来时的筛选
    if (q.listName) {
      where.push('EXISTS (SELECT 1 FROM custom_list cl WHERE cl.DataID=m.DataID AND cl.ListName=@listName)')
      args.listName = q.listName
    }
    // 分类筛选（类型/系列/工作室/导演/标签/出版商）
    if (q.classify && q.classifyValue) {
      switch (q.classify) {
        case 'Genre':
          // 【坑】类型是多值字段（'单体作品 中出 巨乳'），曾经直接
          //   `m.Genre LIKE '%中出%'`，子串命中会把「中出し」「中出×」
          //   这类名字里含该词的无关影片一起捞出来 —— 点一个类型看到别的类型。
          // 现在做**按分隔符的整段匹配**：先把各种分隔符统一成空格、首尾各补一个空格，
          // 再按「空格 + 值 + 空格」精确夹住，同义词不会被子串带进来。
          where.push(GENRE_EXACT_SQL('m', '@cv'))
          args.cv = `% ${String(q.classifyValue).trim()} %`
          break
        case 'Label':
          where.push('EXISTS (SELECT 1 FROM metadata_to_label l2m WHERE l2m.DataID=m.DataID AND l2m.LabelName=@cvExact)')
          args.cvExact = q.classifyValue; break
        case 'Series':
          where.push('v.Series=@cvExact'); args.cvExact = q.classifyValue; break
        case 'Studio':
          where.push('v.Studio=@cvExact'); args.cvExact = q.classifyValue; break
        case 'Director':
          where.push('v.Director=@cvExact'); args.cvExact = q.classifyValue; break
        case 'Publisher':
          where.push('v.Publisher=@cvExact'); args.cvExact = q.classifyValue; break
      }
    }
    if (q.actorName && q.actorName.trim()) {
      // 【修复】主页按演员名搜索：双端 LOWER，大小写不敏感
      where.push(`EXISTS (SELECT 1 FROM metadata_to_actor a2m2 INNER JOIN actor_info ai2 ON ai2.ActorID=a2m2.ActorID WHERE a2m2.DataID=m.DataID AND LOWER(ai2.ActorName) LIKE LOWER(@an))`)
      args.an = `%${q.actorName.trim()}%`
    }
    if (q.tagId) {
      where.push('EXISTS (SELECT 1 FROM metadata_to_tagstamp t2m WHERE t2m.DataID=m.DataID AND t2m.TagID=@tagId)')
      args.tagId = q.tagId
    }
    if (q.favoriteOnly) {
      where.push('m.FavoriteCount>0')
    }
    if (q.favNot) {
      where.push('(m.FavoriteCount IS NULL OR m.FavoriteCount = 0)')
    }
    if (q.watched === 'watched') {
      where.push("(m.ViewDate IS NOT NULL AND m.ViewDate <> '')")
    } else if (q.watched === 'unwatched') {
      where.push("(m.ViewDate IS NULL OR m.ViewDate = '')")
    }
    // 【P0 修复】隐藏无本地路径的脏数据（迁移导入或扫描未关联的影片）
    if (q.hideNoPath) {
      where.push(HAS_PATH_SQL('m'))
    }
    // 刮削信息筛选：scraped=有刮削信息 / unscraped=无刮削信息（残缺，需重新入队）
    if (q.scraped === 'scraped' || q.scraped === 'unscraped') {
      const inc = INCOMPLETE_INFO_SQL('m', 'v')
      where.push(q.scraped === 'unscraped' ? `(${inc})` : `NOT (${inc})`)
    }
    if (q.videoType !== undefined) {
      where.push('v.VideoType=@videoType')
      args.videoType = q.videoType
    }
    if (q.releaseYearFrom) { where.push('m.ReleaseYear>=@ryf'); args.ryf = q.releaseYearFrom }
    if (q.releaseYearTo)   { where.push('m.ReleaseYear<=@ryt'); args.ryt = q.releaseYearTo }
    /**
     * 年月区间（'YYYY-MM'，都比到月粒度）。
     * 【为什么要单独一条】m.ReleaseYear 只有年份，用户想筛「2024 年 3 月之后」
     * 根本表达不出来。ReleaseDate 是 ISO 串（'2024-03-16'），截取前 7 位后
     * 字典序等于时间序，可以直接做 >= / <=，无需日期函数。
     * 空值会被 substr 得到空串 —— 空串不小于任何 'YYYY-MM'，自动被排除，正合预期。
     */
    if (q.releaseDateFrom) {
      where.push(`substr(COALESCE(m.ReleaseDate,''),1,7)>=@rdf`)
      args.rdf = q.releaseDateFrom
    }
    if (q.releaseDateTo) {
      where.push(`substr(COALESCE(m.ReleaseDate,''),1,7)<=@rdt`)
      args.rdt = q.releaseDateTo
    }
    /**
     * 评分区间：必须按**卡片展示的那一套口径**筛，否则所见非所得。
     * 【坑】此前直接筛 m.Grade（用户评分 0~5），而卡片显示的是
     * VideoUtils.toViewModel 算出来的「有效评分」= Rating(刮削分 0~10) 优先、
     * >5 时折半成 5 分制，Rating 为空才回退 Grade。
     * 于是会出现：一部片刮削分 7.0（显示 3.5 星）但 Grade=0，
     * 筛「4~5 星」时它凭 Grade 落进结果 —— 用户看到的就是「选了 4~5 星却冒出 3 星片」。
     * 这里把同一套折算搬进 SQL，保证筛选与展示同源。
     */
    if (q.gradeFrom !== undefined) { where.push(`${EFFECTIVE_GRADE_SQL}>=@grf`); args.grf = q.gradeFrom }
    if (q.gradeTo !== undefined)   { where.push(`${EFFECTIVE_GRADE_SQL}<=@grt`); args.grt = q.gradeTo }
    // 时长（分钟）：未刮削的条目 Duration 为 0/NULL，区间下界为 0 时视为不限制
    if (typeof q.durationFrom === 'number' && q.durationFrom > 0) {
      where.push('COALESCE(v.Duration,0)>=@duf'); args.duf = q.durationFrom
    }
    if (typeof q.durationTo === 'number' && q.durationTo > 0) {
      where.push('COALESCE(v.Duration,0)<=@dut'); args.dut = q.durationTo
    }
    // 文件大小（字节）
    if (typeof q.sizeFrom === 'number' && q.sizeFrom > 0) {
      where.push('COALESCE(m.Size,0)>=@szf'); args.szf = q.sizeFrom
    }
    if (typeof q.sizeTo === 'number' && q.sizeTo > 0) {
      where.push('COALESCE(m.Size,0)<=@szt'); args.szt = q.sizeTo
    }

    return {
      whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
      args,
    }
  }

  /** 列表排序（与 list() 同源）：字段必须带表别名，RANDOM() 单独放行 */
  private orderBy(q: VideoListQuery): { sortField: string; sortOrder: 'ASC' | 'DESC' } {
    return {
      sortField:
        q.sortField === 'RANDOM()' ? 'RANDOM()'
        : (q.sortField && /^[A-Za-z_][\w.]*$/.test(q.sortField) ? q.sortField : 'm.DataID'),
      sortOrder: (q.sortOrder || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC',
    }
  }

  /**
   * 与 list() **完全同口径**的有序影片序列（只要 DataID / VID / Title 三列）。
   *
   * 用途：详情窗口「上一部 / 下一部 / 第 N 部」要严格跟随主窗口网格当前的排序与筛选，
   * 就必须复用同一条 WHERE + ORDER BY；各写一份条件必然对不上（用户看到的是番号倒序，
   * 翻页却按 DataID 走）。
   *
   * ⚠️ 调用方必须缓存结果：sortField 为 RANDOM() 时每次查询顺序都不同，
   *    同一部片翻两页会翻回自己（见 detail-browse.service）。
   */
  listRows(q: VideoListQuery): { DataID: number; VID: string; Title: string }[] {
    const { whereSql, args } = this.buildWhere(q)
    const { sortField, sortOrder } = this.orderBy(q)
    const sql = `SELECT m.DataID AS DataID, COALESCE(v.VID,'') AS VID, COALESCE(m.Title,'') AS Title
      FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID
      ${whereSql} ORDER BY ${sortField} ${sortOrder}`
    return this.db.prepare(sql).all(args) as { DataID: number; VID: string; Title: string }[]
  }

  // ========== 主查询（分页 + JOIN metadata_video）==========
  list(q: VideoListQuery): VideoListResult {
    // 基础作用域/筛选条件与 listRows 同源（buildWhere），保证「看到的顺序 = 翻页的顺序」
    const { whereSql, args } = this.buildWhere(q)
    const { sortField, sortOrder } = this.orderBy(q)
    const limit = Math.max(1, q.pageSize || 20)
    const offset = Math.max(0, (q.page - 1) * limit)

    // COUNT(DISTINCT m.DataID)：一部影片可能有多条 metadata_video（多 VID），
    // 直接 COUNT(*) 会把同一部片重复计数，导致列表总数虚高。
    const countSql = `SELECT COUNT(DISTINCT m.DataID) AS c FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID ${whereSql}`
    const totalRow = this.db.prepare(countSql).get(args) as { c: number }
    const total = totalRow.c

    const listSql = `SELECT ${META_FIELDS},${LIST_VIDEO_FIELDS},${AGG_FIELDS}
      FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID
      ${whereSql} ORDER BY ${sortField} ${sortOrder} LIMIT @limit OFFSET @offset`
    const list = this.db.prepare(listSql).all({ ...args, limit, offset }) as Video[]
    return { total, list }
  }

  // ========== 单条查询（附带演员表） ==========
  getById(dataId: number): Video | undefined {
    const sql = `SELECT ${META_FIELDS},${VIDEO_FIELDS},${AGG_FIELDS} FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DataID=?`
    const row = this.db.prepare(sql).get(dataId) as Video | undefined
    if (!row) return undefined
    // 附带演员名
    const actors = this.db.prepare(`
      SELECT ai.ActorName FROM metadata_to_actor m2a
      INNER JOIN actor_info ai ON ai.ActorID=m2a.ActorID
      WHERE m2a.DataID=? ORDER BY m2a.ID ASC
    `).pluck().all(dataId) as string[]
    if (actors.length) (row as any).ActorNames = actors.join('/')
    return row
  }

  // ========== 查重 ==========
  existsByHash(dbId: number, hash: string): boolean {
    const r = this.db.prepare(`SELECT 1 FROM metadata WHERE DBId=? AND Hash=? LIMIT 1`).get(dbId, hash)
    return !!r
  }
  existsByVID(dbId: number, vid: string): boolean {
    const r = this.db.prepare(`SELECT 1 FROM metadata m INNER JOIN metadata_video v ON v.DataID=m.DataID WHERE m.DBId=? AND v.VID=? LIMIT 1`).get(dbId, vid)
    return !!r
  }
  existsByPath(dbId: number, path: string): boolean {
    const r = this.db.prepare(`SELECT 1 FROM metadata WHERE DBId=? AND Path=? LIMIT 1`).get(dbId, path)
    return !!r
  }

  // ========== 插入（事务：metadata + metadata_video） ==========
  insert(meta: Partial<MetaData>, video?: Partial<MetadataVideo>): number {
    const tx = this.db.transaction((): number => {
      const metaStmt = this.db.prepare(`
        INSERT INTO metadata (DBId,Title,Size,Path,Hash,Country,ReleaseDate,ReleaseYear,ViewCount,DataType,
          Rating,RatingCount,FavoriteCount,Genre,Grade,ViewDate,FirstScanDate,LastScanDate,PathExist)
        VALUES (@DBId,@Title,@Size,@Path,@Hash,@Country,@ReleaseDate,@ReleaseYear,@ViewCount,@DataType,
          @Rating,@RatingCount,@FavoriteCount,@Genre,@Grade,@ViewDate,@FirstScanDate,@LastScanDate,@PathExist)
      `)
      const info = metaStmt.run({
        DBId: meta.DBId ?? 0, Title: meta.Title ?? '', Size: meta.Size ?? 0, Path: meta.Path ?? '',
        Hash: meta.Hash ?? '', Country: meta.Country ?? '', ReleaseDate: meta.ReleaseDate ?? '',
        ReleaseYear: meta.ReleaseYear ?? 1900, ViewCount: meta.ViewCount ?? 0, DataType: meta.DataType ?? 0,
        Rating: meta.Rating ?? 0, RatingCount: meta.RatingCount ?? 0, FavoriteCount: meta.FavoriteCount ?? 0,
        Genre: meta.Genre ?? '', Grade: meta.Grade ?? 0, ViewDate: meta.ViewDate ?? '',
        FirstScanDate: meta.FirstScanDate ?? '', LastScanDate: meta.LastScanDate ?? '',
        PathExist: meta.PathExist ?? 0,
      })
      const dataId = Number(info.lastInsertRowid)
      if (video) {
        const vStmt = this.db.prepare(`
          INSERT OR IGNORE INTO metadata_video (DataID,VID,VideoType,Series,Director,Studio,Publisher,Plot,Outline,Duration,SubSection,ImageUrls,WebType,WebUrl,ExtraInfo)
          VALUES (@DataID,@VID,@VideoType,@Series,@Director,@Studio,@Publisher,@Plot,@Outline,@Duration,@SubSection,@ImageUrls,@WebType,@WebUrl,@ExtraInfo)
        `)
        vStmt.run({
          DataID: dataId, VID: video.VID ?? '', VideoType: video.VideoType ?? 0,
          Series: video.Series ?? '', Director: video.Director ?? '', Studio: video.Studio ?? '',
          Publisher: video.Publisher ?? '', Plot: video.Plot ?? '', Outline: video.Outline ?? '',
          Duration: video.Duration ?? 0, SubSection: video.SubSection ?? '', ImageUrls: video.ImageUrls ?? '',
          WebType: video.WebType ?? '', WebUrl: video.WebUrl ?? '', ExtraInfo: video.ExtraInfo ?? '',
        })
      }
      return dataId
    })
    return tx()
  }

  // ========== 更新（分 metadata / metadata_video 字段） ==========
  update(dataId: number, fields: Record<string, any>): void {
    const metaOnly = new Set(['DBId','Title','Size','Path','Hash','Country','ReleaseDate','ReleaseYear','ViewCount','DataType','Rating','RatingCount','FavoriteCount','Genre','Grade','ViewDate','FirstScanDate','LastScanDate','PathExist','HideSync','SyncFailCount'])
    const videoOnly = new Set(['MVID','VID','VideoType','Series','Director','Studio','Publisher','Plot','Outline','Duration','SubSection','ImageUrls','WebType','WebUrl','ExtraInfo'])
    const metaFields: Record<string, any> = {}
    const videoFields: Record<string, any> = {}
    for (const k of Object.keys(fields)) {
      if (metaOnly.has(k)) metaFields[k] = fields[k]
      else if (videoOnly.has(k)) videoFields[k] = fields[k]
    }
    const tx = this.db.transaction(() => {
      if (Object.keys(metaFields).length) {
        const sets = Object.keys(metaFields).map(k => `${k}=@${k}`)
        const stmt = this.db.prepare(`UPDATE metadata SET ${sets.join(',')}, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=@_id`)
        stmt.run({ ...metaFields, _id: dataId })
      }
      if (Object.keys(videoFields).length) {
        const sets = Object.keys(videoFields).map(k => `${k}=@${k}`)
        const stmt = this.db.prepare(`UPDATE metadata_video SET ${sets.join(',')} WHERE DataID=@_id`)
        stmt.run({ ...videoFields, _id: dataId })
      }
    })
    tx()
  }

  // ========== 级联删除（5张关联表 + 3张子类型表 + 2张通用表 + metadata） ==========
  deleteByIds(dataIds: number[]): void {
    if (!dataIds.length) return
    const tx = this.db.transaction(() => {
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
      this.db.prepare(`DELETE FROM common_picture_exist WHERE DataID IN (${ph})`).run(...dataIds)
      this.db.prepare(`DELETE FROM metadata WHERE DataID IN (${ph})`).run(...dataIds)
    })
    tx()
  }

  /** 设置收藏（FavoriteCount 旧版用作 bool 标记，0/1） */
  toggleFavorite(dataId: number, fav: boolean): void {
    this.db.prepare(`UPDATE metadata SET FavoriteCount=?, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=?`).run(fav ? 1 : 0, dataId)
  }

  /** 标记已观看（ViewCount+1，ViewDate=今天） */
  markWatched(dataId: number): void {
    const today = new Date().toISOString().slice(0, 10)
    this.db.prepare(`UPDATE metadata SET ViewCount=ViewCount+1, ViewDate=?, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=?`).run(today, dataId)
  }

  /** 批量更新 PathExist（重新扫描后） */
  setPathExist(dataId: number, exist: number): void {
    this.db.prepare(`UPDATE metadata SET PathExist=?, UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=?`).run(exist, dataId)
  }
}
