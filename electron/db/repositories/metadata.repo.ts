// metadata.repo：主查询仓储（对应 VideoMapper + MetaDataMapper），负责视频列表/详情/增删改
// 来源：Mapper/Common/VideoMapper.cs + Mapper/Common/MetaDataMapper.cs
import type Database from 'better-sqlite3'
import { HAS_PATH_SQL } from '../video-scope'
import type { Video, MetaData, MetadataVideo, VideoListQuery, VideoListResult } from '../../../src/types/video'

// 列清单（避免 SELECT *）
const META_FIELDS = `m.DataID,m.DBId,m.Title,m.Size,m.Path,m.Hash,m.Country,m.ReleaseDate,m.ReleaseYear,
  m.ViewCount,m.DataType,m.Rating,m.RatingCount,m.FavoriteCount,m.Genre,m.Grade,
  m.ViewDate,m.FirstScanDate,m.LastScanDate,m.CreateDate,m.UpdateDate,m.PathExist`
const VIDEO_FIELDS = `v.MVID,v.VID,v.VideoType,v.Series,v.Director,v.Studio,v.Publisher,
  v.Plot,v.Outline,v.Duration,v.SubSection,v.ImageUrls,v.WebType,v.WebUrl,v.ExtraInfo`
// 关联表聚合字段（对齐原版 VideoMapper.SelectFields 的 Label/TagIDs）
// 供前端 toViewModel 组装 ActorList/LabelList/HasSubtitleCn/IsHD/MagnetCount
const AGG_FIELDS = `
  (SELECT GROUP_CONCAT(DISTINCT LabelName) FROM metadata_to_label WHERE DataID=m.DataID) AS Label,
  (SELECT GROUP_CONCAT(DISTINCT TagID) FROM metadata_to_tagstamp WHERE DataID=m.DataID) AS TagIDs,
  (SELECT GROUP_CONCAT(ai.ActorName, ',') FROM metadata_to_actor m2a INNER JOIN actor_info ai ON ai.ActorID=m2a.ActorID WHERE m2a.DataID=m.DataID) AS ActorNames,
  (SELECT COUNT(*) FROM common_magnets cm WHERE cm.DataID=m.DataID) AS MagnetCount`

export class MetadataRepo {
  constructor(private db: Database.Database) {}

  // ========== 主查询（分页 + JOIN metadata_video）==========
  list(q: VideoListQuery): VideoListResult {
    const where: string[] = ['m.DBId=@dbId', 'm.DataType=@dataType']
    const args: Record<string, any> = {
      dbId: q.dbId,
      dataType: q.dataType,
    }
    if (q.keyword && q.keyword.trim()) {
      where.push('(m.Title LIKE @kw OR v.VID LIKE @kw OR m.Path LIKE @kw)')
      args.kw = `%${q.keyword.trim()}%`
    }
    if (q.filterField && q.filterValue !== undefined && q.filterValue !== '') {
      where.push(`m.${q.filterField}=@fv`)
      args.fv = q.filterValue
    }
    if (q.actorId) {
      where.push('EXISTS (SELECT 1 FROM metadata_to_actor a2m WHERE a2m.DataID=m.DataID AND a2m.ActorID=@actorId)')
      args.actorId = q.actorId
    }
    if (q.labelName) {
      where.push('EXISTS (SELECT 1 FROM metadata_to_label l2m WHERE l2m.DataID=m.DataID AND l2m.LabelName=@labelName)')
      args.labelName = q.labelName
    }
    // 分类筛选（类型/系列/工作室/导演/标签/出版商）
    if (q.classify && q.classifyValue) {
      const cv = `%${q.classifyValue}%`
      switch (q.classify) {
        case 'Genre':
          // 类型以空格分隔存储，用 LIKE 模糊匹配
          where.push('m.Genre LIKE @cv'); args.cv = cv; break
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
      where.push(`EXISTS (SELECT 1 FROM metadata_to_actor a2m2 INNER JOIN actor_info ai2 ON ai2.ActorID=a2m2.ActorID WHERE a2m2.DataID=m.DataID AND ai2.ActorName LIKE @an)`)
      args.an = `%${q.actorName.trim()}%`
    }
    if (q.tagId) {
      where.push('EXISTS (SELECT 1 FROM metadata_to_tagstamp t2m WHERE t2m.DataID=m.DataID AND t2m.TagID=@tagId)')
      args.tagId = q.tagId
    }
    if (q.favoriteOnly) {
      where.push('m.FavoriteCount>0')
    }
    // 【P0 修复】隐藏无本地路径的脏数据（迁移导入或扫描未关联的影片）
    if (q.hideNoPath) {
      where.push(HAS_PATH_SQL('m'))
    }
    if (q.videoType !== undefined) {
      where.push('v.VideoType=@videoType')
      args.videoType = q.videoType
    }
    if (q.releaseYearFrom) { where.push('m.ReleaseYear>=@ryf'); args.ryf = q.releaseYearFrom }
    if (q.releaseYearTo)   { where.push('m.ReleaseYear<=@ryt'); args.ryt = q.releaseYearTo }
    if (q.gradeFrom !== undefined) { where.push('m.Grade>=@grf'); args.grf = q.gradeFrom }
    if (q.gradeTo !== undefined)   { where.push('m.Grade<=@grt'); args.grt = q.gradeTo }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const sortField = q.sortField && /^[A-Za-z_][\w.]*$/.test(q.sortField) ? q.sortField : 'm.DataID'
    const sortOrder = (q.sortOrder || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC'
    const limit = Math.max(1, q.pageSize || 20)
    const offset = Math.max(0, (q.page - 1) * limit)

    // COUNT(DISTINCT m.DataID)：一部影片可能有多条 metadata_video（多 VID），
    // 直接 COUNT(*) 会把同一部片重复计数，导致列表总数虚高。
    const countSql = `SELECT COUNT(DISTINCT m.DataID) AS c FROM metadata m LEFT JOIN metadata_video v ON v.DataID=m.DataID ${whereSql}`
    const totalRow = this.db.prepare(countSql).get(args) as { c: number }
    const total = totalRow.c

    const listSql = `SELECT ${META_FIELDS},${VIDEO_FIELDS},${AGG_FIELDS}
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
    const metaOnly = new Set(['DBId','Title','Size','Path','Hash','Country','ReleaseDate','ReleaseYear','ViewCount','DataType','Rating','RatingCount','FavoriteCount','Genre','Grade','ViewDate','FirstScanDate','LastScanDate','PathExist','HideSync'])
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
