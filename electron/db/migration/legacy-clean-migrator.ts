// 老库「清洗迁移 / 增量融合」服务
//
// 背景：旧数据有两种形态，都要「增量融合」到当前新库（当前激活的库）中：
//
//   ① 老版 Jvedio 库（legacy）：只有 actress / javdb / library / movie 四张表，
//      与当前库表结构不一致。需要字段映射后清洗入库（丢失效路径、丢远程图片）。
//
//   ② 已升级的新版库（upgraded）：与当前库 21 张表结构完全一致，
//      只是数据需要清理（剔除失效本地路径 / 过期远程图片）。
//      由于 DataID / ActorID 等是自增主键且跨库冲突，需要逐表「重映射主键」后合并。
//
// 统一清洗策略（对应需求 a/b）：
//   ✅ 保留：VID、标题、类型、导演、工作室、演员、标签、简介、来源页等「信息」
//   ❌ 丢弃：失效本地路径(Path，文件不存在则清空)、全部远程图片地址(ImageUrls / ImageUrl)
// 迁移后无本地路径的影片 → 符合需求 a（片库查询默认隐藏无路径记录）；
// 影片带 VID/Hash → 扫描目录时按 VID 自动重新关联本地文件（需求 b）。

import Database from 'better-sqlite3'
import * as path from 'path'
import * as fs from 'fs'
import { DBConnection } from '../connection'
import { AppDatabasesRepo } from '../repositories/app-databases.repo'
import { ActorRepo } from '../repositories/actor.repo'

export type LegacyDbType = 'legacy' | 'upgraded' | 'unknown'

export interface DetectResult {
  type: LegacyDbType
  tables: string[]
}

export interface CleanMigrateStats {
  /** 识别出的旧库类型 */
  type: LegacyDbType
  /** 成功导入/复用的影片数 */
  movies: number
  /** 保留了有效本地路径的影片数 */
  moviesPathKept: number
  /** 被剔除失效本地路径的影片数 */
  moviesPathDropped: number
  /** 导入/复用的演员数 */
  actors: number
  /** 被丢弃失效远程头像的演员数 */
  actorImagesDropped: number
  /** 导入的标签数 */
  labels: number
  /** 导入的来源映射(common_url_code)数 */
  urlCodes: number
  /** 导入的磁力链接数 */
  magnets: number
  /** 复用的标签戳(common_tagstamp)数 */
  tags: number
  /** 因 VID/Hash 已存在而跳过的影片数（幂等保护） */
  skipped: number
}

export interface CleanMigrateResult {
  ok: boolean
  message: string
  dbId?: number
  type?: LegacyDbType
  stats?: CleanMigrateStats
}

const str = (v: any): string => (v === null || v === undefined ? '' : String(v))
const num = (v: any): number => {
  const n = typeof v === 'number' ? v : parseFloat(v as any)
  return Number.isFinite(n) ? Math.round(n as number) : 0
}
/** 清洗本地路径：文件存在则保留，否则返回空（失效路径剔除） */
const cleanPath = (v: any): string => {
  const s = str(v)
  return s && fs.existsSync(s) ? s : ''
}
const hasTable = (db: Database.Database, t: string): boolean =>
  !!(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t))

/** 读取某表实际存在的列名集合（用于按目标库 schema 动态构造 INSERT，容忍 schema 漂移） */
const tableColumns = (db: Database.Database, t: string): Set<string> => {
  const rows = db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]
  return new Set(rows.map((r) => r.name))
}

/**
 * 构造「仅含目标表实际存在列」的插入器。
 * candidates 为期望写入的列名（可多于目标表真实列），运行时会自动剔除目标表中不存在的列，
 * 从而避免「table X has no column named Y」类报错。
 * 返回 cols（实际可用列）与 run(vals)（vals 以列名为 key，缺失列自动补 null）。
 */
function makeInserter(
  datas: Database.Database,
  table: string,
  candidates: string[],
  ignore = true,
): { cols: string[]; run: (vals: Record<string, any>) => any } {
  const tc = tableColumns(datas, table)
  const cols = candidates.filter((c) => tc.has(c))
  const verb = ignore ? 'INSERT OR IGNORE' : 'INSERT'
  const stmt = datas.prepare(
    `${verb} INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
  )
  return {
    cols,
    run: (vals: Record<string, any>) => stmt.run(...cols.map((c) => (vals[c] === undefined ? null : vals[c]))),
  }
}

export class LegacyCleanMigrator {
  /**
   * 清洗迁移 / 增量融合旧库到当前新库。
   * @param oldPath     旧库 sqlite 路径（只读打开）
   * @param targetDbId  目标库 DBId（合并进当前激活库）；不传则回退到首个库，都没有则新建「合并导入-<文件名>」
   */
  static migrate(oldPath: string, targetDbId?: number): CleanMigrateResult {
    let old: Database.Database
    try {
      old = new Database(oldPath, { readonly: true, fileMustExist: true })
    } catch (e: any) {
      return { ok: false, message: `无法打开旧库文件：${e?.message || e}` }
    }
    try {
      const detected = LegacyCleanMigrator.detect(old)
      if (detected.type === 'unknown') {
        const preview = detected.tables.slice(0, 14).join(', ')
        return {
          ok: false,
          message:
            `无法识别旧库类型：共检测到 ${detected.tables.length} 张表（${preview}…）。` +
            `既非老版 Jvedio（应含 movie 表），也非已升级的新版库（应含 metadata 表）。`,
        }
      }

      const datas = DBConnection.getDatasDB()
      const dbId = LegacyCleanMigrator.resolveTargetDb(datas, targetDbId, path.basename(oldPath))

      const stats: CleanMigrateStats =
        detected.type === 'legacy'
          ? LegacyCleanMigrator.runLegacyMigration(old, datas, dbId)
          : LegacyCleanMigrator.runUpgradedMerge(old, datas, dbId)
      stats.type = detected.type

      // 刷新库计数（db:list 依赖 Count）
      try {
        const row = datas.prepare('SELECT COUNT(*) c FROM metadata WHERE DBId=?').get(dbId) as { c: number }
        new AppDatabasesRepo(datas).updateCount(dbId, row.c)
      } catch { /* ignore */ }

      const isLegacy = detected.type === 'legacy'
      return {
        ok: true,
        message: isLegacy
          ? `清洗迁移完成（老版库）：影片 ${stats.movies} 部、演员 ${stats.actors} 位（无本地路径的影片已默认隐藏，扫描重新关联后才会显示）`
          : `合并完成（已升级库）：影片 ${stats.movies} 部、演员 ${stats.actors} 位（有效本地路径已保留，失效路径已剔除；扫描可重新关联）`,
        dbId,
        type: detected.type,
        stats,
      }
    } catch (e: any) {
      return { ok: false, message: `迁移失败：${e?.message || e}` }
    } finally {
      try { old.close() } catch { /* ignore */ }
    }
  }

  /** 识别旧库类型：先判老版(movie)，再判已升级(metadata) */
  static detect(old: Database.Database): DetectResult {
    const tables = (old.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    const set = new Set(tables)
    if (set.has('movie') || set.has('actress') || set.has('javdb') || set.has('library')) {
      return { type: 'legacy', tables }
    }
    if (set.has('metadata') && set.has('metadata_video') && set.has('actor_info')) {
      return { type: 'upgraded', tables }
    }
    return { type: 'unknown', tables }
  }

  /** 解析目标库：targetDbId 优先 → 首个库 → 新建「合并导入-<名>」 */
  private static resolveTargetDb(datas: Database.Database, targetDbId: number | undefined, baseName: string): number {
    if (targetDbId && datas.prepare('SELECT 1 FROM app_databases WHERE DBId=?').get(targetDbId)) {
      return targetDbId
    }
    const first = datas.prepare('SELECT DBId FROM app_databases ORDER BY DBId ASC LIMIT 1').get() as { DBId: number } | undefined
    if (first) return first.DBId
    const repo = new AppDatabasesRepo(datas)
    const base = baseName.replace(/\.sqlite3?$/i, '')
    return repo.create({
      Name: `合并导入-${base}`,
      ScanPath: '',
      DataType: 0,
      Hide: 0,
      Count: 0,
      ViewCount: 0,
      ImagePath: '',
      ExtraInfo: '',
    })
  }

  // ==================== ① 老版 Jvedio（movie/actress/javdb/library）====================
  private static runLegacyMigration(old: Database.Database, datas: Database.Database, dbId: number): CleanMigrateStats {
    const stats: CleanMigrateStats = {
      type: 'legacy', movies: 0, moviesPathKept: 0, moviesPathDropped: 0, actors: 0,
      actorImagesDropped: 0, labels: 0, urlCodes: 0, magnets: 0, tags: 0, skipped: 0,
    }

    const movieCols = new Set(
      (old.prepare('PRAGMA table_info(movie)').all() as { name: string }[]).map((r) => r.name),
    )
    const g = (row: any, c: string): any => (movieCols.has(c) ? row[c] : null)

    // 已存在 VID / Hash（幂等保护，避免重复导入）
    const existingVID = new Set(
      (datas.prepare(
        'SELECT v.VID FROM metadata_video v INNER JOIN metadata m ON m.DataID=v.DataID WHERE m.DBId=?',
      ).all(dbId) as { VID: string }[]).map((r) => (r.VID || '').toUpperCase()),
    )
    const existingHash = new Set(
      (datas.prepare('SELECT Hash FROM metadata WHERE DBId=? AND Hash IS NOT NULL AND Hash<>\'\'').all(dbId) as { Hash: string }[])
        .map((r) => (r.Hash || '').toUpperCase()),
    )

    // 演员名→ID 映射（复用现有 actor_info）
    const actorRepo = new ActorRepo(datas)
    const nameToId = new Map<string, number>()
    for (const a of datas.prepare('SELECT ActorID, ActorName FROM actor_info').all() as { ActorID: number; ActorName: string }[]) {
      if (a.ActorName) nameToId.set(a.ActorName.toUpperCase(), a.ActorID)
    }
    const getActorId = (name: string): number => {
      const key = name.toUpperCase()
      if (nameToId.has(key)) return nameToId.get(key)!
      const id = actorRepo.getOrCreate(name, {})
      nameToId.set(key, id)
      return id
    }

    const insertMeta = datas.prepare(
      `INSERT INTO metadata
       (DBId,Title,Size,Path,Hash,Country,ReleaseDate,ReleaseYear,ViewCount,DataType,
        Rating,RatingCount,FavoriteCount,Genre,Grade,ViewDate,FirstScanDate,LastScanDate,PathExist)
       VALUES (@DBId,@Title,@Size,@Path,@Hash,@Country,@ReleaseDate,@ReleaseYear,@ViewCount,@DataType,
        @Rating,@RatingCount,@FavoriteCount,@Genre,@Grade,@ViewDate,@FirstScanDate,@LastScanDate,@PathExist)`,
    )
    const insertVideo = datas.prepare(
      `INSERT OR IGNORE INTO metadata_video
       (DataID,VID,VideoType,Series,Director,Studio,Publisher,Plot,Outline,Duration,SubSection,ImageUrls,WebType,WebUrl,ExtraInfo)
       VALUES (@DataID,@VID,@VideoType,@Series,@Director,@Studio,@Publisher,@Plot,@Outline,@Duration,@SubSection,@ImageUrls,@WebType,@WebUrl,@ExtraInfo)`,
    )
    const insertLabel = datas.prepare('INSERT OR IGNORE INTO metadata_to_label (DataID,LabelName) VALUES (?,?)')
    const linkActor = datas.prepare('INSERT OR IGNORE INTO metadata_to_actor (ActorID,DataID) VALUES (?,?)')
    const insertUrlCode = datas.prepare(
      'INSERT OR IGNORE INTO common_url_code (LocalValue,ValueType,RemoteValue,WebType) VALUES (?,?,?,?)',
    )

    const now = new Date().toISOString().slice(0, 19).replace('T', ' ')

    const tx = datas.transaction(() => {
      // ---------- 1. 演员（movie 关联要用，先导入） ----------
      const actressCols = new Set(
        (old.prepare('PRAGMA table_info(actress)').all() as { name: string }[]).map((r) => r.name),
      )
      if (actressCols.size) {
        const insActor = datas.prepare(
          `INSERT INTO actor_info
           (ActorName,Country,BirthPlace,Birthday,Age,Height,Cup,Chest,Waist,Hipline,Hobby,WebType,WebUrl,ImageUrl,ImagePath)
           VALUES (@ActorName,@Country,@BirthPlace,@Birthday,@Age,@Height,@Cup,@Chest,@Waist,@Hipline,@Hobby,@WebType,@WebUrl,@ImageUrl,@ImagePath)`,
        )
        for (const a of old.prepare('SELECT * FROM actress').all() as any[]) {
          const name = (a.name || '').toString().trim()
          if (!name) continue
          if (nameToId.has(name.toUpperCase())) { stats.actors++; continue } // 已存在则复用
          // 旧 actress.imageurl 是远程头像，已失效 → 明确丢弃（置空）
          const info = insActor.run({
            ActorName: name,
            Country: '',
            BirthPlace: str(a.birthplace),
            Birthday: str(a.birthday),
            Age: num(a.age),
            Height: num(a.height),
            Cup: (str(a.cup) || 'Z').toUpperCase().slice(0, 1) || 'Z',
            Chest: num(a.chest),
            Waist: num(a.waist),
            Hipline: num(a.hipline),
            Hobby: str(a.hobby),
            WebType: str(a.source),
            WebUrl: str(a.sourceurl), // 来源页保留（非图片）
            ImageUrl: '',             // ❌ 丢弃失效远程头像
            ImagePath: '',
          })
          nameToId.set(name.toUpperCase(), Number(info.lastInsertRowid))
          stats.actors++
          stats.actorImagesDropped++
        }
      }

      // ---------- 2. 影片 ----------
      for (const m of old.prepare('SELECT * FROM movie').all() as any[]) {
        const vid = str(g(m, 'id')).trim()
        const hash = str(g(m, 'hash'))
        if ((vid && existingVID.has(vid.toUpperCase())) || (hash && existingHash.has(hash.toUpperCase()))) {
          stats.skipped++
          continue
        }

        const releasedate = str(g(m, 'releasedate'))
        const yearRaw = num(g(m, 'year'))
        const year = yearRaw >= 1900
          ? yearRaw
          : (releasedate && /^\d{4}/.test(releasedate) ? parseInt(releasedate.slice(0, 4), 10) : 1900)
        const label = str(g(m, 'label')).trim()
        const source = str(g(m, 'source'))
        const sourceurl = str(g(m, 'sourceurl'))
        const webType = source || (sourceurl ? 'bus' : '')

        const scandate = str(g(m, 'scandate')) || now

        const metaInfo = insertMeta.run({
          DBId: dbId,
          Title: str(g(m, 'title')),
          Size: num(g(m, 'filesize')),
          Path: '',            // ❌ 丢弃失效的本地路径（老版路径必失效）
          Hash: hash,
          Country: str(g(m, 'country')),
          ReleaseDate: releasedate,
          ReleaseYear: year,
          ViewCount: num(g(m, 'visits')),
          DataType: 0,
          Rating: num(g(m, 'rating')),
          RatingCount: 0,
          FavoriteCount: num(g(m, 'favorites')),
          Genre: str(g(m, 'genre')),
          Grade: 0,
          ViewDate: '',
          FirstScanDate: scandate,
          LastScanDate: scandate,
          PathExist: 0,
        })
        stats.moviesPathDropped++
        const dataId = Number(metaInfo.lastInsertRowid)
        if (vid) existingVID.add(vid.toUpperCase())
        if (hash) existingHash.add(hash.toUpperCase())

        insertVideo.run({
          DataID: dataId,
          VID: vid,
          VideoType: num(g(m, 'vediotype')),
          Series: '',
          Director: str(g(m, 'director')),
          Studio: str(g(m, 'studio')),
          Publisher: '',
          Plot: str(g(m, 'plot')),
          Outline: str(g(m, 'outline')),
          Duration: num(g(m, 'runtime')),
          SubSection: '',    // ❌ 丢弃失效的分段路径
          ImageUrls: '',     // ❌ 丢弃失效的远程封面/缩略图/预览图地址
          WebType: webType,
          WebUrl: sourceurl, // ✅ 保留来源页（用于后续重新刮削定位），非图片地址
          ExtraInfo: '',
        })
        stats.movies++

        if (label) { insertLabel.run(dataId, label); stats.labels++ }

        // 演员关联（movie.actor 空格分隔；不在 actress 表的也建最小演员条目）
        const actorStr = str(g(m, 'actor'))
        if (actorStr.trim()) {
          for (const nm of actorStr.split(/\s+/).map((s) => s.trim()).filter(Boolean)) {
            const aid = getActorId(nm)
            linkActor.run(aid, dataId)
          }
        }

        // 来源映射（保留，便于按来源重新刮削）
        if (sourceurl && webType) {
          insertUrlCode.run(vid || hash, 'video', sourceurl, webType)
          stats.urlCodes++
        }
      }
    })

    tx()
    return stats
  }

  // ==================== ② 已升级的新版库（与当前库同构）====================
  /**
   * 逐表合并，重映射自增主键（DataID / ActorID / TagID / TranslationID），
   * 并清理失效本地路径与远程图片地址。
   */
  private static runUpgradedMerge(old: Database.Database, datas: Database.Database, dbId: number): CleanMigrateStats {
    const stats: CleanMigrateStats = {
      type: 'upgraded', movies: 0, moviesPathKept: 0, moviesPathDropped: 0, actors: 0,
      actorImagesDropped: 0, labels: 0, urlCodes: 0, magnets: 0, tags: 0, skipped: 0,
    }

    const now = new Date().toISOString().slice(0, 19).replace('T', ' ')

    // 已存在 VID / Hash（幂等保护，按当前库去重）
    const existingVID = new Set(
      (datas.prepare(
        'SELECT v.VID FROM metadata_video v INNER JOIN metadata m ON m.DataID=v.DataID WHERE m.DBId=?',
      ).all(dbId) as { VID: string }[]).map((r) => (r.VID || '').toUpperCase()),
    )
    const existingHash = new Set(
      (datas.prepare('SELECT Hash FROM metadata WHERE DBId=? AND Hash IS NOT NULL AND Hash<>\'\'').all(dbId) as { Hash: string }[])
        .map((r) => (r.Hash || '').toUpperCase()),
    )

    const actorCols = new Set(
      (old.prepare('PRAGMA table_info(actor_info)').all() as { name: string }[]).map((r) => r.name),
    )
    const metaCols = new Set(
      (old.prepare('PRAGMA table_info(metadata)').all() as { name: string }[]).map((r) => r.name),
    )
    // 子表存在性（防御：极个别「同构但不完整」的旧库可能缺某张关联表）
    const hasVideo = hasTable(old, 'metadata_video')
    const hasToLabel = hasTable(old, 'metadata_to_label')
    const hasToTagstamp = hasTable(old, 'metadata_to_tagstamp')
    const hasToTranslation = hasTable(old, 'metadata_to_translation')
    const hasToActor = hasTable(old, 'metadata_to_actor')
    const hasMagnets = hasTable(old, 'common_magnets')

    // ---------- 1. 演员（重映射 ActorID，按名去重复用） ----------
    const targetActorName = new Map<string, number>()
    for (const a of datas.prepare('SELECT ActorID, ActorName FROM actor_info').all() as { ActorID: number; ActorName: string }[]) {
      if (a.ActorName) targetActorName.set(a.ActorName.toUpperCase(), a.ActorID)
    }
    const oldActorIdMap = new Map<number, number>() // 旧 ActorID → 新 ActorID
    if (actorCols.size) {
      const insActor = makeInserter(datas, 'actor_info', [
        'ActorName', 'Country', 'Nation', 'BirthPlace', 'Birthday', 'Age', 'BloodType', 'Height',
        'Weight', 'Gender', 'Hobby', 'Cup', 'Chest', 'Waist', 'Hipline', 'WebType', 'WebUrl',
        'Grade', 'ExtraInfo', 'ImageUrl', 'ImagePath',
      ])
      for (const a of old.prepare('SELECT * FROM actor_info').all() as any[]) {
        const name = (a.ActorName || '').toString().trim()
        if (!name) continue
        const key = name.toUpperCase()
        if (targetActorName.has(key)) { oldActorIdMap.set(a.ActorID, targetActorName.get(key)!); stats.actors++; continue }
        if (oldActorIdMap.has(a.ActorID)) continue
        const oldRemote = str(a.ImageUrl)
        const info = insActor.run({
          ActorName: name,
          Country: str(a.Country), Nation: str(a.Nation), BirthPlace: str(a.BirthPlace),
          Birthday: str(a.Birthday), Age: num(a.Age), BloodType: str(a.BloodType),
          Height: num(a.Height), Weight: num(a.Weight), Gender: num(a.Gender), Hobby: str(a.Hobby),
          Cup: (str(a.Cup) || 'Z').toUpperCase().slice(0, 1) || 'Z',
          Chest: num(a.Chest), Waist: num(a.Waist), Hipline: num(a.Hipline),
          WebType: str(a.WebType), WebUrl: str(a.WebUrl), Grade: num(a.Grade),
          ExtraInfo: str(a.ExtraInfo),
          ImageUrl: '',                  // ❌ 丢弃远程头像（已失效）
          ImagePath: cleanPath(a.ImagePath), // ✅ 本地头像文件存在才保留
        })
        const newId = Number(info.lastInsertRowid)
        oldActorIdMap.set(a.ActorID, newId)
        targetActorName.set(key, newId)
        stats.actors++
        if (oldRemote) stats.actorImagesDropped++
      }
    }

    // ---------- 2. 标签戳 common_tagstamp（INSERT OR IGNORE，映射 TagID） ----------
    const tagIdMap = new Map<number, number>()
    if (hasTable(old, 'common_tagstamp')) {
      const insTag = makeInserter(datas, 'common_tagstamp', ['TagID', 'TagName', 'Background', 'Foreground', 'ExtraInfo'])
      for (const t of old.prepare('SELECT * FROM common_tagstamp').all() as any[]) {
        insTag.run({
          TagID: num(t.TagID), TagName: str(t.TagName),
          Background: str(t.Background), Foreground: str(t.Foreground), ExtraInfo: str(t.ExtraInfo),
        })
        tagIdMap.set(num(t.TagID), num(t.TagID)) // 命中 IGNORE 则目标库已存在同 TagID（标准标签）
        stats.tags++
      }
    }

    // ---------- 3. 翻译 common_translations（重映射 TranslationID） ----------
    const transIdMap = new Map<number, number>()
    if (hasTable(old, 'common_translations')) {
      // 注意：不写 TranslationID（让其自增），并交由 makeInserter 自动剔除目标库中不存在的列（如旧库的 ExtraInfo）
      const insTrans = makeInserter(datas, 'common_translations', [
        'SourceLang', 'TargetLang', 'SourceText', 'TargetText', 'Platform', 'ExtraInfo',
      ], false)
      for (const t of old.prepare('SELECT * FROM common_translations').all() as any[]) {
        const info = insTrans.run({
          SourceLang: str(t.SourceLang), TargetLang: str(t.TargetLang),
          SourceText: str(t.SourceText), TargetText: str(t.TargetText),
          Platform: str(t.Platform), ExtraInfo: str(t.ExtraInfo),
        })
        transIdMap.set(num(t.TranslationID), Number(info.lastInsertRowid))
      }
    }

    // ---------- 4. 影片 metadata + 子表 ----------
    const insertMeta = makeInserter(datas, 'metadata', [
      'DBId', 'Title', 'Size', 'Path', 'Hash', 'Country', 'ReleaseDate', 'ReleaseYear', 'ViewCount',
      'DataType', 'Rating', 'RatingCount', 'FavoriteCount', 'Genre', 'Grade', 'ViewDate',
      'FirstScanDate', 'LastScanDate', 'PathExist',
    ])
    const insertVideo = makeInserter(datas, 'metadata_video', [
      'DataID', 'VID', 'VideoType', 'Series', 'Director', 'Studio', 'Publisher', 'Plot', 'Outline',
      'Duration', 'SubSection', 'ImageUrls', 'WebType', 'WebUrl', 'ExtraInfo',
    ])
    const oldDataIdMap = new Map<number, number>() // 旧 DataID → 新 DataID

    const tx = datas.transaction(() => {
      const colOf = (row: any, c: string) => (metaCols.has(c) ? row[c] : null)
      for (const m of old.prepare('SELECT * FROM metadata').all() as any[]) {
        const oldDataId = num(m.DataID)
        const vidRows = hasVideo ? (old.prepare('SELECT VID FROM metadata_video WHERE DataID=?').all(oldDataId) as { VID: string }[]) : []
        const vid = (vidRows.map((r) => (r.VID || '').toString().trim()).find(Boolean)) || ''
        const hash = str(colOf(m, 'hash'))
        if ((vid && existingVID.has(vid.toUpperCase())) || (hash && existingHash.has(hash.toUpperCase()))) {
          stats.skipped++
          continue
        }

        const pathRaw = str(colOf(m, 'path'))
        const pathExists = !!pathRaw && fs.existsSync(pathRaw)
        const metaInfo = insertMeta.run({
          DBId: dbId,
          Title: str(colOf(m, 'title')),
          Size: num(colOf(m, 'size')),
          Path: pathExists ? pathRaw : '',   // ✅ 有效路径保留 / ❌ 失效路径剔除
          Hash: hash,
          Country: str(colOf(m, 'country')),
          ReleaseDate: str(colOf(m, 'releasedate')),
          ReleaseYear: num(colOf(m, 'releaseyear')),
          ViewCount: num(colOf(m, 'viewcount')),
          DataType: num(colOf(m, 'datatype')),
          Rating: num(colOf(m, 'rating')),
          RatingCount: num(colOf(m, 'ratingcount')),
          FavoriteCount: num(colOf(m, 'favoritecount')),
          Genre: str(colOf(m, 'genre')),
          Grade: num(colOf(m, 'grade')),
          ViewDate: str(colOf(m, 'viewdate')),
          FirstScanDate: str(colOf(m, 'firstscandate')) || now,
          LastScanDate: str(colOf(m, 'lastscandate')) || now,
          PathExist: pathExists ? 1 : 0,
        })
        const newId = Number(metaInfo.lastInsertRowid)
        oldDataIdMap.set(oldDataId, newId)
        if (vid) existingVID.add(vid.toUpperCase())
        if (hash) existingHash.add(hash.toUpperCase())
        if (pathExists) stats.moviesPathKept++
        else stats.moviesPathDropped++
        stats.movies++

        // metadata_video（全部 VID 行）
        if (hasVideo) {
          for (const v of old.prepare('SELECT * FROM metadata_video WHERE DataID=?').all(oldDataId) as any[]) {
            insertVideo.run({
              DataID: newId,
              VID: str(v.VID),
              VideoType: num(v.VideoType),
              Series: str(v.Series),
              Director: str(v.Director),
              Studio: str(v.Studio),
              Publisher: str(v.Publisher),
              Plot: str(v.Plot),
              Outline: str(v.Outline),
              Duration: num(v.Duration),
              SubSection: str(v.SubSection),
              ImageUrls: '',     // ❌ 丢弃远程图片地址
              WebType: str(v.WebType),
              WebUrl: str(v.WebUrl),
              ExtraInfo: str(v.ExtraInfo),
            })
          }
        }

        // 子类型表（picture/comic/game，重映射 DataID，子主键自增）
        LegacyCleanMigrator.copySubTyped(old, datas, 'metadata_picture', oldDataId, newId)
        LegacyCleanMigrator.copySubTyped(old, datas, 'metadata_comic', oldDataId, newId)
        LegacyCleanMigrator.copySubTyped(old, datas, 'metadata_game', oldDataId, newId)

        // 标签 / 标签戳 / 翻译 / 演员 关联
        if (hasToLabel) {
          for (const row of old.prepare('SELECT * FROM metadata_to_label WHERE DataID=?').all(oldDataId) as any[]) {
            datas.prepare('INSERT OR IGNORE INTO metadata_to_label (DataID,LabelName) VALUES (?,?)').run(newId, str(row.LabelName))
            stats.labels++
          }
        }
        if (hasToTagstamp) {
          for (const row of old.prepare('SELECT * FROM metadata_to_tagstamp WHERE DataID=?').all(oldDataId) as any[]) {
            const newTag = tagIdMap.get(num(row.TagID)) ?? num(row.TagID)
            datas.prepare('INSERT OR IGNORE INTO metadata_to_tagstamp (DataID,TagID) VALUES (?,?)').run(newId, newTag)
          }
        }
        if (hasToTranslation) {
          for (const row of old.prepare('SELECT * FROM metadata_to_translation WHERE DataID=?').all(oldDataId) as any[]) {
            const newTrans = transIdMap.get(num(row.TranslationID)) ?? num(row.TranslationID)
            datas.prepare('INSERT OR IGNORE INTO metadata_to_translation (DataID,FieldType,TranslationID) VALUES (?,?,?)')
              .run(newId, str(row.FieldType), newTrans)
          }
        }
        if (hasToActor) {
          for (const row of old.prepare('SELECT * FROM metadata_to_actor WHERE DataID=?').all(oldDataId) as any[]) {
            const newActor = oldActorIdMap.get(num(row.ActorID))
            if (newActor) datas.prepare('INSERT OR IGNORE INTO metadata_to_actor (ActorID,DataID) VALUES (?,?)').run(newActor, newId)
          }
        }

        // 磁力链接（重映射 DataID）
        if (hasMagnets) {
          for (const row of old.prepare('SELECT * FROM common_magnets WHERE DataID=?').all(oldDataId) as any[]) {
            datas.prepare(
              `INSERT OR IGNORE INTO common_magnets (MagnetLink,TorrentUrl,DataID,VID,Title,Size,Releasedate,Tag,DownloadNumber,ExtraInfo)
               VALUES (?,?,?,?,?,?,?,?,?,?)`,
            ).run(str(row.MagnetLink), str(row.TorrentUrl), newId, str(row.VID), str(row.Title), num(row.Size), str(row.Releasedate), str(row.Tag), num(row.DownloadNumber), str(row.ExtraInfo))
            stats.magnets++
          }
        }
      }

      // ---------- 5. 全局辅助表（不按 metadata 行，整体合并） ----------
      // 来源映射（无 FK，直接 IGNORE）
      if (hasTable(old, 'common_url_code')) {
        const ins = makeInserter(datas, 'common_url_code', ['LocalValue', 'ValueType', 'RemoteValue', 'WebType'])
        for (const row of old.prepare('SELECT * FROM common_url_code').all() as any[]) {
          ins.run({ LocalValue: str(row.LocalValue), ValueType: str(row.ValueType), RemoteValue: str(row.RemoteValue), WebType: str(row.WebType) })
          stats.urlCodes++
        }
      }
      // 关联 common_association（MainDataID/SubDataID 重映射）
      if (hasTable(old, 'common_association')) {
        const ins = makeInserter(datas, 'common_association', ['MainDataID', 'SubDataID', 'AssociationType'])
        for (const row of old.prepare('SELECT * FROM common_association').all() as any[]) {
          const main = oldDataIdMap.get(num(row.MainDataID))
          const sub = oldDataIdMap.get(num(row.SubDataID))
          if (!main || !sub) continue
          ins.run({ MainDataID: main, SubDataID: sub, AssociationType: num(row.AssociationType) })
        }
      }
      // 图片存在标记 common_picture_exist（DataID 重映射）
      if (hasTable(old, 'common_picture_exist')) {
        const ins = makeInserter(datas, 'common_picture_exist', ['DataID', 'PathType', 'ImageType', 'Exist'])
        for (const row of old.prepare('SELECT * FROM common_picture_exist').all() as any[]) {
          const d = oldDataIdMap.get(num(row.DataID))
          if (!d) continue
          ins.run({ DataID: d, PathType: num(row.PathType), ImageType: num(row.ImageType), Exist: num(row.Exist) })
        }
      }
      // 其余纯辅助全局表（无跨库 FK）：best-effort IGNORE 合并
      LegacyCleanMigrator.copyWholeTable(old, datas, 'common_ai_face',
        ['Age', 'Beauty', 'Expression', 'FaceShape', 'Gender', 'Glasses', 'Race', 'Emotion', 'Mask', 'Platform', 'ExtraInfo'])
      LegacyCleanMigrator.copyWholeTable(old, datas, 'common_search_histories',
        ['SearchMode', 'SearchField', 'SearchValue', 'CreateYear', 'CreateMonth', 'CreateDay', 'ExtraInfo'])
      LegacyCleanMigrator.copyWholeTable(old, datas, 'common_images',
        ['Name', 'Path', 'PathType', 'Ext', 'Size', 'Height', 'Width', 'Url', 'ExtraInfo', 'Source'])
    })

    tx()
    return stats
  }

  /** 复制子类型表（picture/comic/game）：重映射 DataID，子主键(PID/CID/GID)自增留空 */
  private static copySubTyped(old: Database.Database, datas: Database.Database, table: string, oldDataId: number, newDataId: number): void {
    if (!hasTable(old, table)) return
    const cols = (old.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((r) => r.name)
    if (!cols.includes('DataID')) return
    const targetCols = tableColumns(datas, table) // 仅写入目标表真实存在的列，容忍 schema 漂移
    const subIdCol = cols.find((c) => c === 'PID' || c === 'CID' || c === 'GID')
    const copyCols = cols.filter((c) => c !== subIdCol && targetCols.has(c)) // 排除子主键，让其自增
    if (!copyCols.length) return
    const placeholders = copyCols.map(() => '?').join(',')
    const rows = old.prepare(`SELECT * FROM ${table} WHERE DataID=?`).all(oldDataId) as any[]
    const stmt = datas.prepare(`INSERT OR IGNORE INTO ${table} (${copyCols.join(',')}) VALUES (${placeholders})`)
    for (const row of rows) {
      const params = copyCols.map((c) => (c === 'DataID' ? newDataId : (row[c] ?? null)))
      stmt.run(...params)
    }
  }

  /** 整表 IGNORE 合并（列白名单，主键自增） */
  private static copyWholeTable(old: Database.Database, datas: Database.Database, table: string, cols: string[]): void {
    if (!hasTable(old, table)) return
    const have = (old.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((r) => r.name)
    const targetCols = tableColumns(datas, table) // 仅写入目标表真实存在的列
    const use = cols.filter((c) => have.includes(c) && targetCols.has(c))
    if (!use.length) return
    const placeholders = use.map(() => '?').join(',')
    const rows = old.prepare(`SELECT * FROM ${table}`).all() as any[]
    const stmt = datas.prepare(`INSERT OR IGNORE INTO ${table} (${use.join(',')}) VALUES (${placeholders})`)
    for (const row of rows) {
      stmt.run(...use.map((c) => (row[c] ?? null)))
    }
  }
}

export default LegacyCleanMigrator
