// ScanService：扫描 + VID/Hash + 去重 + 入库
// 来源：Core/Scan/ScanTask.cs + ScanHelper.cs + ScanFactory.cs
import * as fs from 'fs'
import * as path from 'path'
import { calcFileHash } from '../utils/hash'
import { parseVID, stripSubsection, SUBSECTION_RE, normalizeVID } from '../utils/vid-parser'
import { DBConnection } from '../db/connection'
import type { MetaData, MetadataVideo } from '../../src/types/video'
import type { MetadataRepo } from '../db/repositories/metadata.repo'
import { MetadataRepo as _MetadataRepoCls } from '../db/repositories/metadata.repo'
import type { MetadataVideoRepo } from '../db/repositories/metadata-video.repo'
import { MetadataVideoRepo as _MetadataVideoRepoCls } from '../db/repositories/metadata-video.repo'
import type { ActorRepo } from '../db/repositories/actor.repo'
import { ActorRepo as _ActorRepoCls } from '../db/repositories/actor.repo'
import type { TagstampRepo } from '../db/repositories/tagstamp.repo'
import { TagstampRepo as _TagstampRepoCls } from '../db/repositories/tagstamp.repo'
import { VALID_VIDEO_SQL, HAS_VID_SQL, INCOMPLETE_INFO_SQL } from '../db/video-scope'
import { AppDatabasesRepo } from '../db/repositories/app-databases.repo'

// ========== 扩展名全量（来源 ScanTask.cs:24-25 DEFAULT_VIDEO_EXT/PICTURE_EXT）==========

export const VIDEO_EXT = new Set([
  '3g2','3gp','3gp2','3gpp','amr','amv','asf','avi','bdmv','bik','d2v','divx','drc','dsa','dsm','dss','dsv','evo',
  'f4v','flc','fli','flic','flv','hdmov','ifo','ivf','m1v','m2p','m2t','m2ts','m2v','m4b','m4p','m4v','mkv','mp2v',
  'mp4','mp4v','mpe','mpeg','mpg','mpls','mpv2','mpv4','mov','mts','ogm','ogv','pss','pva','qt','ram','ratdvd','rm',
  'rmm','rmvb','roq','rpm','smil','smk','swf','tp','tpr','ts','vob','vp6','webm','wm','wmp','wmv'
].map(e => '.' + e.toLowerCase()))

export const PICTURE_EXT = new Set(
  ['png','jpg','jpeg','bmp','jpe','ico','gif'].map(e => '.' + e.toLowerCase())
)

// ========== NotImportReason 枚举（对应 ScanTask.cs NotImportReason）==========
export enum NotImportReason {
  NotInExtension = 0,
  SizeTooSmall = 1,
  SizeTooLarge = 2,
  RepetitiveVideo = 3,    // 同 size + 同 path
  RepetitiveVID = 4,      // 同 size + 同 VID + 原文件存在
}

// ========== 数据结构 ==========

export interface ParsedFile {
  filePath: string
  fileName: string
  fileSize: number
  hash: string
  vid: string
  videoType: number
  isCHS: boolean
  isHDV: boolean
  subSection: string
  releaseDate?: string
  actorNamesInFile?: string[]
  skip?: boolean
  notImportReason?: NotImportReason
  reuseDataId?: number      // update 时复用的 DataID
}

export interface ImportResult {
  newAdded: number
  updated: number
  skipped: number
  notImported: { file: string; reason: NotImportReason }[]
  /** 本次新入库的 DataID（供「扫描后自动同步」投喂刮削队列） */
  newDataIds: number[]
  /** 本次复用/更新路径的 DataID（可能仍是未同步的老条目） */
  updatedDataIds: number[]
}

// 查找 DB 中已存在项（用于去重）
interface ExistingVIDItem { DataID: number; Path: string; Size: number; SubSection: string; VID: string }
interface ExistingHashItem { DataID: number; Path: string; Hash: string }

export class ScanService {
  VIDEO_EXT = VIDEO_EXT
  PICTURE_EXT = PICTURE_EXT

  private getRepos(dbId: number) {
    const db = DBConnection.getDatasDB()
    return {
      db,
      metadataRepo: new _MetadataRepoCls(db) as MetadataRepo,
      videoRepo: new _MetadataVideoRepoCls(db) as MetadataVideoRepo,
      actorRepo: new _ActorRepoCls(db) as ActorRepo,
      tagRepo: new _TagstampRepoCls(db) as TagstampRepo,
    }
  }

  // ========== 1. 目录扫描（BFS 递归，跨平台；Windows USN 走原生 API 可选）==========
  validatePath(p: string): boolean {
    try { return fs.existsSync(p) && fs.statSync(p).isDirectory() } catch { return false }
  }

  enumerateFiles(scanPaths: string[], exts: Set<string>, onFile?: (f: string) => void): string[] {
    const results: string[] = []
    const seen = new Set<string>()
    const excludeDirs = new Set(['$RECYCLE.BIN','System Volume Information','@eadir','.thumbnails','node_modules'])

    function walk(dir: string) {
      let entries: fs.Dirent[]
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) }
      catch { return }

      for (const e of entries) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) {
          if (excludeDirs.has(e.name)) continue
          const real = fs.realpathSync ? (() => { try { return fs.realpathSync(full) } catch { return full } })() : full
          if (seen.has(real)) continue
          seen.add(real)
          walk(full)
        } else if (e.isFile()) {
          const ext = path.extname(e.name).toLowerCase()
          if (exts.has(ext)) {
            results.push(full)
            onFile?.(full)
          }
        }
      }
    }

    for (const p of scanPaths) {
      if (this.validatePath(p)) walk(p)
    }
    return results
  }

  enumerateFilesUSN(_drive: string, _exts: Set<string>): string[] {
    // 🔍 Windows USN 需要原生模块（fsevents/ntfs-usn），mac/linux 退回 enumerateFiles
    return []
  }

  // ========== 2. 分段视频识别（ScanHelper.cs:254-345）==========
  detectSegmentedVideos(files: string[]): Map<string, string[]> {
    const map = new Map<string, string[]>()
    for (const f of files) {
      const base = stripSubsection(path.basename(f, path.extname(f)))
      const dir = path.dirname(f)
      const key = path.join(dir, base)
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(f)
    }
    return map
  }

  private extractSubSection(fileName: string): string {
    const base = fileName.replace(/\.[^.]+$/, '')
    const m = base.match(SUBSECTION_RE)
    return m ? m[0] : ''
  }

  // ========== 3. 单文件处理：Hash + VID ==========
  processFile(filePath: string, opts: { dbId: number; fetchVID: boolean; minFileSize: number }): ParsedFile | null {
    let stat: fs.Stats
    try { stat = fs.statSync(filePath) } catch { return null }

    if (stat.size < (opts.minFileSize || 0)) {
      return {
        filePath, fileName: path.basename(filePath), fileSize: stat.size,
        hash: '', vid: '', videoType: 0, isCHS: false, isHDV: false, subSection: '',
        skip: true, notImportReason: NotImportReason.SizeTooSmall
      }
    }

    let hash = ''
    try { hash = calcFileHash(filePath) } catch {}

    const fileName = path.basename(filePath)
    let vid = '', videoType = 0, isCHS = false, isHDV = false

    if (opts.fetchVID) {
      const r = parseVID(fileName)
      vid = r.vid; videoType = r.videoType; isCHS = r.isCHS; isHDV = r.isHDV
    }

    const subSection = this.extractSubSection(fileName)

    return {
      filePath, fileName, fileSize: stat.size, hash,
      vid, videoType, isCHS, isHDV, subSection,
    }
  }

  // ========== 3.5 扫描目录历史 / 重复检测 / 本地文件校验（新增） ==========

  /** 扫描目录历史记录（已扫描过的文件夹） */
  recordScanFolders(dbId: number, folders: string[]): void {
    if (!Array.isArray(folders) || !folders.length || !dbId) return
    const db = DBConnection.getDatasDB()
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ')
    const sel = db.prepare('SELECT Id,ScanCount FROM common_scan_folders WHERE DBId=? AND Folder=?')
    const ins = db.prepare(
      `INSERT INTO common_scan_folders (DBId,Folder,FirstScanDate,LastScanDate,ScanCount,VideoCount,FileCount)
       VALUES (@DBId,@Folder,@now,@now,1,0,0)`)
    const upd = db.prepare('UPDATE common_scan_folders SET ScanCount=ScanCount+1, LastScanDate=@now WHERE Id=@Id')
    const tx = db.transaction((list: string[]) => {
      for (const f of list) {
        const s = String(f || '').trim()
        if (!s) continue
        const row = sel.get(dbId, s) as { Id: number; ScanCount: number } | undefined
        if (row) upd.run({ Id: row.Id, now })
        else ins.run({ DBId: dbId, Folder: s, now })
      }
    })
    try { tx(folders) } catch (e) { console.warn('recordScanFolders failed', e) }
  }

  /** 列出某库已扫描过的目录（最近扫描时间倒序） */
  listScanFolders(dbId: number): ScanFolderRecord[] {
    try {
      return DBConnection.getDatasDB().prepare(
        `SELECT Id,DBId,Folder,FirstScanDate,LastScanDate,ScanCount,VideoCount,FileCount
         FROM common_scan_folders WHERE DBId=? ORDER BY LastScanDate DESC`
      ).all(dbId) as ScanFolderRecord[]
    } catch { return [] }
  }

  /** 移除某条已扫描目录记录（仅清记录，不删磁盘文件） */
  removeScanFolder(dbId: number, folder: string): void {
    try {
      DBConnection.getDatasDB().prepare('DELETE FROM common_scan_folders WHERE DBId=? AND Folder=?').run(dbId, folder)
    } catch { /* ignore */ }
  }

  /**
   * 查重：把「同一个 VID（番号）或同一文件 Hash」下、存在多个不同本地路径的影片聚合成
   * 「重复记录」候选组，供扫描任务里展示并让用户选择保留哪一个。
   * - 文件存在的候选会标注 fileExists（这就是「检查旧文件是否存在」）；
   * - keepDataId 给出默认建议：文件仍存在的里挑体积最大的，若都不存在则取第一个。
   */
  findDuplicateGroups(dbId: number): DuplicateGroup[] {
    const db = DBConnection.getDatasDB()
    const groups = new Map<string, DuplicateGroup>()
    const addGroup = (key: string, vid: string | undefined, hash: string | undefined, size: number) => {
      let g = groups.get(key)
      if (!g) { g = { key, vid, hash, size, candidates: [], keepDataId: 0 }; groups.set(key, g) }
    }

    // ① 按 VID（番号）分组：先用 SQL 聚合找出「同一 VID 下存在 ≥2 个不同本地路径」的番号，
    //    再仅拉取这些番号的候选行，避免全表加载（大库性能）。
    try {
      const vidGroups = db.prepare(`
        SELECT v.VID AS grp, COUNT(DISTINCT m.Path) AS pc
        FROM metadata m INNER JOIN metadata_video v ON v.DataID=m.DataID
        WHERE m.DBId=? AND v.VID IS NOT NULL AND v.VID<>'' AND m.Path IS NOT NULL AND m.Path<>''
        GROUP BY v.VID HAVING pc >= 2
      `).all(dbId) as { grp: string; pc: number }[]
      for (const vg of vidGroups) {
        const key = 'vid:' + normalizeVID(vg.grp)
        const rows = db.prepare(`
          SELECT m.DataID, m.Path, m.Size, m.Hash, v.VID
          FROM metadata m INNER JOIN metadata_video v ON v.DataID=m.DataID
          WHERE m.DBId=? AND v.VID=? AND m.Path IS NOT NULL AND m.Path<>''
        `).all(dbId, vg.grp) as { DataID: number; Path: string; Size: number; Hash: string; VID: string }[]
        if (!rows.length) continue
        addGroup(key, vg.grp, undefined, rows[0].Size)
        const g = groups.get(key)!
        for (const r of rows) {
          g.candidates.push({ dataId: r.DataID, path: r.Path, size: r.Size, hash: r.Hash, fileExists: safeExists(r.Path) })
        }
      }
    } catch { /* ignore */ }

    // ② 按 Hash 分组：覆盖「无番号影片」与「同文件不同番号」，同样先用聚合找出重复 hash
    try {
      const hashGroups = db.prepare(`
        SELECT Hash AS grp, COUNT(DISTINCT DataID) AS dc, COUNT(DISTINCT Path) AS pc
        FROM metadata
        WHERE DBId=? AND Hash IS NOT NULL AND Hash<>'' AND Path IS NOT NULL AND Path<>''
        GROUP BY Hash HAVING pc >= 2 OR dc >= 2
      `).all(dbId) as { grp: string; dc: number; pc: number }[]
      for (const hg of hashGroups) {
        const key = 'hash:' + hg.grp
        const rows = db.prepare(`
          SELECT DataID, Path, Size, Hash FROM metadata
          WHERE DBId=? AND Hash=? AND Path IS NOT NULL AND Path<>''
        `).all(dbId, hg.grp) as { DataID: number; Path: string; Size: number; Hash: string }[]
        if (!rows.length) continue
        addGroup(key, undefined, hg.grp, rows[0].Size)
        const g = groups.get(key)!
        for (const r of rows) {
          g.candidates.push({ dataId: r.DataID, path: r.Path, size: r.Size, hash: r.Hash, fileExists: safeExists(r.Path) })
        }
      }
    } catch { /* ignore */ }

    const out: DuplicateGroup[] = []
    for (const g of groups.values()) {
      const distinctPaths = new Set(g.candidates.map(c => c.path))
      // 真正"重复"：至少 2 条且路径不完全相同（同路径多 VID 不算）
      if (g.candidates.length >= 2 && distinctPaths.size >= 2) {
        const exist = g.candidates.filter(c => c.fileExists)
        const pool = exist.length ? exist : g.candidates
        pool.sort((a, b) => b.size - a.size)
        g.keepDataId = pool[0].dataId
        out.push(g)
      }
    }
    return out
  }

  /**
   * 选择保留哪一个：把 keepDataId 的路径置为「有效」（PathExist=1），
   * 其余候选（同 VID/Hash 的其它 DataID）清空本地路径 → 由 HAS_PATH 作用域自动隐藏，
   * 实现「只保留用户选中的那一个本地文件」。其余影片的刮削信息保留，后续重新扫描可再次关联。
   */
  resolveDuplicate(
    dbId: number, keepDataId: number, otherDataIds: number[], keepPath?: string
  ): { ok: boolean; error?: string } {
    if (!keepDataId) return { ok: false, error: 'keepDataId 必填' }
    const db = DBConnection.getDatasDB()
    try {
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ')
      const pathRow = db.prepare('SELECT Path FROM metadata WHERE DataID=?').get(keepDataId) as { Path: string } | undefined
      const keptPath = (keepPath && keepPath.trim()) ? keepPath : (pathRow?.Path || '')
      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE metadata SET Path=@p, PathExist=1, LastScanDate=@t,
             UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=@id`
        ).run({ p: keptPath, t: now, id: keepDataId })
        for (const oid of otherDataIds) {
          if (oid === keepDataId) continue
          db.prepare(
            `UPDATE metadata SET Path='', PathExist=0,
               UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=@id`
          ).run({ id: oid })
        }
      })
      tx()
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  }

  /**
   * 校验本地文件：遍历有路径的影片，用 fs.existsSync 检查磁盘文件是否还在，
   * 回填 metadata.PathExist（1=在 / 0=丢失），返回统计。用于发现「库里有记录但文件已被删/移动」的情况。
   */
  verifyLocalFiles(dbId: number): { checked: number; exist: number; missing: number; recovered: number } {
    const db = DBConnection.getDatasDB()
    const rows = db.prepare(
      'SELECT DataID, Path, PathExist FROM metadata WHERE DBId=? AND Path IS NOT NULL AND Path<>\'\''
    ).all(dbId) as { DataID: number; Path: string; PathExist: number }[]
    let checked = 0, exist = 0, missing = 0, recovered = 0
    const upd = db.prepare('UPDATE metadata SET PathExist=? WHERE DataID=?')
    const tx = db.transaction(() => {
      for (const r of rows) {
        checked++
        if (safeExists(r.Path)) {
          exist++
          if (r.PathExist !== 1) { upd.run(1, r.DataID); recovered++ }
        } else {
          missing++
          if (r.PathExist !== 0) upd.run(0, r.DataID)
        }
      }
    })
    try { tx() } catch { /* ignore */ }
    return { checked, exist, missing, recovered }
  }

  /**
   * 清理失效路径：库里仍记着本地路径、但磁盘上文件已经不存在的记录，
   * 清空其 Path（PathExist=0）→ 被 HAS_PATH 作用域排除，列表中不再显示。
   * 只清路径，不删记录：刮削信息/Hash 都保留，文件找回后重新扫描仍可自动关联回去。
   */
  clearMissingPaths(dbId: number): { checked: number; missing: number; cleared: number } {
    const db = DBConnection.getDatasDB()
    const rows = db.prepare(
      'SELECT DataID, Path FROM metadata WHERE DBId=? AND Path IS NOT NULL AND Path<>\'\''
    ).all(dbId) as { DataID: number; Path: string }[]
    let checked = 0, missing = 0, cleared = 0
    const upd = db.prepare(
      `UPDATE metadata SET Path='', PathExist=0,
         UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=?`
    )
    const tx = db.transaction(() => {
      for (const r of rows) {
        checked++
        if (safeExists(r.Path)) continue
        missing++
        upd.run(r.DataID)
        cleared++
      }
    })
    try {
      tx()
      new AppDatabasesRepo(db).updateCount(dbId)
    } catch { /* ignore */ }
    return { checked, missing, cleared }
  }

  // ========== 4. 去重 + 入库（ScanTask.cs:250-378 HandleImport）==========
  // 改为 async：逐批（BATCH）放进一个事务里写库，批次之间用 setImmediate 让出事件循环，
  // 避免上万条影片一次性同步写库 + 无 await 导致主线程长时间阻塞、程序「未响应」。
  async handleImport(items: (ParsedFile | null)[], dbId: number): Promise<ImportResult> {
    const validItems = items.filter((x): x is ParsedFile => x !== null)
    const result: ImportResult = {
      newAdded: 0, updated: 0, skipped: 0, notImported: [],
      newDataIds: [], updatedDataIds: [],
    }

    // 先记录显式跳过（Size 过小等）
    for (const it of validItems) {
      if (it.skip && it.notImportReason !== undefined) {
        result.skipped++
        result.notImported.push({ file: it.filePath, reason: it.notImportReason })
      }
    }

    const workItems = validItems.filter(x => !x.skip)
    if (!workItems.length) return result

    const { db, metadataRepo, actorRepo, tagRepo } = this.getRepos(dbId)

    // 预加载 DB 中已有 VID/Hash 索引，避免逐条查
    const existingVIDs = new Map<string, ExistingVIDItem[]>()
    const existingVIDRows = db.prepare(`
      SELECT m.DataID, m.Path, m.Size, v.SubSection, v.VID
      FROM metadata m INNER JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DBId=? AND v.VID IS NOT NULL AND v.VID<>''
    `).all(dbId) as ExistingVIDItem[]
    for (const r of existingVIDRows) {
      const key = normalizeVID(r.VID)
      if (!existingVIDs.has(key)) existingVIDs.set(key, [])
      existingVIDs.get(key)!.push(r)
    }

    const existingHashes = new Map<string, ExistingHashItem[]>()
    const existingHashRows = db.prepare(`
      SELECT DataID, Path, Hash FROM metadata WHERE DBId=? AND Hash IS NOT NULL AND Hash<>''
    `).all(dbId) as ExistingHashItem[]
    for (const r of existingHashRows) {
      if (!existingHashes.has(r.Hash)) existingHashes.set(r.Hash, [])
      existingHashes.get(r.Hash)!.push(r)
    }

    // 同批次内已处理的 path 去重
    const seenInBatch = new Set<string>()

    const now = new Date().toISOString().slice(0, 19).replace('T', ' ')

    // 分批写入：每批 1000 条放进一个事务，批间让出事件循环
    const BATCH = 1000
    for (let start = 0; start < workItems.length; start += BATCH) {
      const slice = workItems.slice(start, start + BATCH)
      const tx = db.transaction(() => {
        for (const it of slice) {
          if (seenInBatch.has(it.filePath)) {
            result.skipped++
            continue
          }
          seenInBatch.add(it.filePath)

      // ========== 有 VID：走 VID 去重 ==========
      if (it.vid) {
        const nvid = normalizeVID(it.vid)
        const list = existingVIDs.get(nvid) || []

        // ① 同 path + 同 size → 跳过（完全重复）
        const samePathSameSize = list.find(x => x.Path === it.filePath && x.Size === it.fileSize)
        if (samePathSameSize) {
          result.skipped++
          result.notImported.push({ file: it.filePath, reason: NotImportReason.RepetitiveVideo })
          continue
        }

        // ② 不同 path + 同 size + 同 VID + 原文件存在 → 跳过（重复文件换位置）
        const sameSizeDiffPath = list.find(x => x.Size === it.fileSize && x.Path !== it.filePath)
        if (sameSizeDiffPath) {
          try {
            if (fs.existsSync(sameSizeDiffPath.Path)) {
              result.skipped++
              result.notImported.push({ file: it.filePath, reason: NotImportReason.RepetitiveVID })
              continue
            }
          } catch {}
        }

        // ③ 同 VID + (不同 path 或不同 SubSection) → update 路径，复用 DataID
        const sameVIDMatch = list.find(x => {
          return (x.Path !== it.filePath) || (x.SubSection !== it.subSection)
        })
        if (sameVIDMatch) {
          try {
            metadataRepo.update(sameVIDMatch.DataID, {
              Path: it.filePath,
              Size: it.fileSize,
              Hash: it.hash,
              LastScanDate: now,
              PathExist: 1,
            })
            if (it.subSection) {
              db.prepare('UPDATE metadata_video SET SubSection=? WHERE DataID=?')
                .run(it.subSection, sameVIDMatch.DataID)
            }
            result.updated++
            it.reuseDataId = sameVIDMatch.DataID
            result.updatedDataIds.push(sameVIDMatch.DataID)
            // 给后续流程用：更新索引
            sameVIDMatch.Path = it.filePath
            sameVIDMatch.Size = it.fileSize
            sameVIDMatch.SubSection = it.subSection
            continue
          } catch (e) {
            console.warn('update vid match failed', e)
          }
        }

        // ④ 剩余 → insert
        const newId = this.insertOne(metadataRepo, it, dbId, now)
        this.postInsert(db, actorRepo, tagRepo, newId, it)
        // 写入 VID 索引
        existingVIDs.set(nvid, [...(existingVIDs.get(nvid) || []), {
          DataID: newId, Path: it.filePath, Size: it.fileSize, SubSection: it.subSection, VID: it.vid
        }])
        result.newAdded++
        result.newDataIds.push(newId)
        continue
      }

      // ========== 无 VID：按 Hash 去重 ==========
      if (it.hash) {
        const list = existingHashes.get(it.hash) || []

        // ① 同 Hash + 同 path → 跳过
        const samePath = list.find(x => x.Path === it.filePath)
        if (samePath) {
          result.skipped++
          result.notImported.push({ file: it.filePath, reason: NotImportReason.RepetitiveVideo })
          continue
        }

        // ② 同 Hash + 不同 path → update
        const sameHash = list[0]
        if (sameHash) {
          try {
            metadataRepo.update(sameHash.DataID, {
              Path: it.filePath, Size: it.fileSize,
              LastScanDate: now, PathExist: 1,
            })
            result.updated++
            it.reuseDataId = sameHash.DataID
            result.updatedDataIds.push(sameHash.DataID)
            sameHash.Path = it.filePath
            continue
          } catch {}
        }

        // ③ insert
        const newId = this.insertOne(metadataRepo, it, dbId, now)
        this.postInsert(db, actorRepo, tagRepo, newId, it)
        existingHashes.set(it.hash, [...(existingHashes.get(it.hash) || []), {
          DataID: newId, Path: it.filePath, Hash: it.hash
        }])
        result.newAdded++
        result.newDataIds.push(newId)
        continue
      }

      // 无 VID 无 Hash：只按 path+size 查
      const samePathSize = metadataRepo.existsByPath(dbId, it.filePath)
      if (samePathSize) { result.skipped++; continue }
      const newId = this.insertOne(metadataRepo, it, dbId, now)
      this.postInsert(db, actorRepo, tagRepo, newId, it)
          result.newAdded++
          result.newDataIds.push(newId)
        }
      })
      tx()
      // 批间让出事件循环，避免上万条影片同步写库时主线程卡死
      if (start + BATCH < workItems.length) {
        await new Promise<void>(r => setImmediate(r))
      }
    }

    return result
  }

  /**
   * 筛选出「信息未同步 / 信息残缺」的 DataID
   *
   * 口径统一使用 INCOMPLETE_INFO_SQL：
   * 有番号（VID 非空）且 —— 标题为空、标题仍是番号、没有发行日期、缺 WebUrl 或缺预览图地址。
   * （旧口径只判 Title/WebUrl/ImageUrls 是否为空，会漏掉「标题被填成番号」和「没有日期」的影片）
   *
   * @param dataIds 限定范围；不传则扫全库（仍受 dbId 约束）
   */
  filterUnsyncedDataIds(dbId: number, dataIds?: number[]): number[] {
    const db = DBConnection.getDatasDB()
    const where = [
      'm.DBId=@dbId',
      // 【有效影片口径】只在「有本地路径」的有效影片里挑待同步项：
      // 合并多个数据库后会有大量无路径的脏数据，扫描新增不应再去刮削它们
      VALID_VIDEO_SQL('m'),
      // 没有识别出番号的影片不刮削：没有 VID 无法定位数据源，必然失败
      HAS_VID_SQL('v'),
      INCOMPLETE_INFO_SQL('m', 'v'),
      // 【新增】已标记为「不需要同步」的影片（片名在各数据源查不到）不再纳入扫描新增
      '(m.HideSync IS NULL OR m.HideSync=0)',
    ]
    if (Array.isArray(dataIds) && dataIds.length) {
      where.push(`m.DataID IN (${dataIds.map(n => Number(n)).filter(n => n > 0).join(',')})`)
    }
    const sql = `SELECT m.DataID FROM metadata m
      INNER JOIN metadata_video v ON v.DataID=m.DataID
      WHERE ${where.join(' AND ')}
      ORDER BY m.DataID DESC`
    try {
      return (db.prepare(sql).all({ dbId }) as { DataID: number }[]).map(r => Number(r.DataID))
    } catch {
      return []
    }
  }

  /**
   * 把「已放弃同步」但信息仍然残缺的影片重新放回刮削队列
   *
   * 背景：番号连续 3 次未找到会被标记 HideSync=1 以杜绝无谓请求，
   *       但刮削站点有临时性抽风 / 番号后来才被收录的情况，
   *       用户显式要求重试时应当给它们一次机会。
   *
   * 只解封「信息确实还残缺」的影片：已经补全的一律不动，避免重新拉一遍已有内容。
   * @returns 被解封的 DataID 数量
   */
  resetAbandonedSync(dbId: number, dataIds?: number[]): number {
    const db = DBConnection.getDatasDB()
    const where = [
      'm.DBId=@dbId',
      VALID_VIDEO_SQL('m'),
      HAS_VID_SQL('v'),
      INCOMPLETE_INFO_SQL('m', 'v'),
      'm.HideSync=1',
    ]
    if (Array.isArray(dataIds) && dataIds.length) {
      where.push(`m.DataID IN (${dataIds.map(n => Number(n)).filter(n => n > 0).join(',')})`)
    }
    const sql = `SELECT m.DataID FROM metadata m
      INNER JOIN metadata_video v ON v.DataID=m.DataID
      WHERE ${where.join(' AND ')}`
    try {
      const ids = (db.prepare(sql).all({ dbId }) as { DataID: number }[]).map(r => Number(r.DataID))
      if (!ids.length) return 0
      const upd = db.prepare('UPDATE metadata SET HideSync=0, SyncFailCount=0 WHERE DataID=?')
      const tx = db.transaction((list: number[]) => { for (const id of list) upd.run(id) })
      tx(ids)
      return ids.length
    } catch {
      return 0
    }
  }

  private insertOne(metadataRepo: MetadataRepo, it: ParsedFile, dbId: number, now: string): number {
    const baseName = it.fileName.replace(/\.[^.]+$/, '')
    const meta: Partial<MetaData> = {
      DBId: dbId,
      Title: '',
      Size: it.fileSize,
      Path: it.filePath,
      Hash: it.hash,
      Country: '',
      ReleaseDate: it.releaseDate ?? '',
      ReleaseYear: it.releaseDate ? parseInt(it.releaseDate.slice(0, 4), 10) || 1900 : 1900,
      ViewCount: 0,
      DataType: 0,
      Rating: 0,
      RatingCount: 0,
      FavoriteCount: 0,
      Genre: '',
      Grade: 0,
      ViewDate: '',
      FirstScanDate: now,
      LastScanDate: now,
      PathExist: 1,
    }
    const video: Partial<MetadataVideo> = {
      VID: it.vid,
      VideoType: it.videoType,
      SubSection: it.subSection,
      Series: '', Director: '', Studio: '', Publisher: '',
      Plot: '', Outline: '', Duration: 0,
      ImageUrls: '', WebType: '', WebUrl: '', ExtraInfo: '',
    }
    return metadataRepo.insert(meta, video)
  }

  /**
   * 入库后的附加操作（ScanTask.cs:662 AddTags + HandleActor）
   * - HD(1) / 中文(2) / 新加入(10000) 标签戳
   * - 演员名 split → actor_info + metadata_to_actor
   */
  private postInsert(
    db: any, actorRepo: ActorRepo, tagRepo: TagstampRepo, dataId: number, it: ParsedFile
  ): void {
    const tagIds: number[] = []
    if (it.isHDV) tagIds.push(1)     // common_tagstamp.TagID=1 HD
    if (it.isCHS) tagIds.push(2)     // common_tagstamp.TagID=2 中文
    tagIds.push(10000)               // 新加入
    try {
      for (const tid of tagIds) {
        db.prepare(`
          INSERT OR IGNORE INTO metadata_to_tagstamp (DataID, TagID) VALUES (?, ?)
        `).run(dataId, tid)
      }
    } catch {}

    // 从文件名提取演员名（ScanTask HandleActor：从目录/父文件夹名 + NFO；此处仅 best-effort 留字段）
    const actors = it.actorNamesInFile || []
    for (const aName of actors) {
      try {
        const actorId = actorRepo.getOrCreate(aName)
        db.prepare(`
          INSERT OR IGNORE INTO metadata_to_actor (DataID, ActorID) VALUES (?, ?)
        `).run(dataId, actorId)
      } catch {}
    }
  }

  // ========== 5. NFO 导入（ScanTask.cs HandleImportNFO，基础版本只读取 <movie>/<title>）==========
  handleImportNFO(items: ParsedFile[], dbId: number, onProgress?: (i: number, total: number) => void): number {
    let updated = 0
    const { metadataRepo } = this.getRepos(dbId)
    const total = items.length
    for (let i = 0; i < total; i++) {
      const it = items[i]
      const nfoPath = it.filePath.replace(/\.[^.]+$/, '.nfo')
      try {
        if (!fs.existsSync(nfoPath)) continue
        const xml = fs.readFileSync(nfoPath, 'utf-8')
        const title = (xml.match(/<title>([\s\S]*?)<\/title>/) || [])[1]?.trim()
        const release = (xml.match(/<premiered?>([\s\S]*?)<\/premiered?>/) || xml.match(/<release(d|date)?>([\s\S]*?)<\/release(d|date)?>/) || [])[1]?.trim()
        if (!title && !release) continue
        const dataId = it.reuseDataId
        if (!dataId) continue
        const patch: Record<string, any> = {}
        if (title) patch.Title = title
        if (release) {
          patch.ReleaseDate = release.slice(0, 10)
          const y = parseInt(release.slice(0, 4), 10)
          if (y >= 1900) patch.ReleaseYear = y
        }
        metadataRepo.update(dataId, patch)
        updated++
      } catch {}
      onProgress?.(i + 1, total)
    }
    return updated
  }

  // ========== 6. 未导入记录（可选写 common_not_import，简化为返回数组即可）==========
  handleNotImport(_notImported: ImportResult['notImported'], _dbId: number): void {
    // 旧版写 common_not_import 表，但该表未在 schema 21 表清单中；简化即不写
    // 如后续需要可：INSERT INTO common_not_import(DBId,Path,Reason,Date) VALUES(?,?,?,?)
  }

  // ========== 兼容旧接口（ScanService.run 由 ScanManager 调用）==========
  validateScanConfig(c: any): boolean {
    return !!c.scanPaths?.length && typeof c.dbId === 'number'
  }

  // 旧接口兼容：run() —— 实际应由 scanManager.start 驱动，此处提供程序化入口
  async run(c: {
    scanPaths: string[]; dbId: number; dataType?: number;
    minFileSize?: number; fetchVID?: boolean; scanNfo?: boolean;
    onProgress?: (phase: string, p: number, msg: string) => void;
  }) {
    const dataType = c.dataType ?? 0
    const ext = dataType === 1 ? PICTURE_EXT : VIDEO_EXT
    const minSize = c.minFileSize ?? 0
    const fetchVID = c.fetchVID ?? true
    const scanNfo = c.scanNfo ?? true
    const onP = c.onProgress || (() => {})

    onP('scan', 0, '扫描目录...')
    const files = this.enumerateFiles(c.scanPaths, ext)
    onP('scan', 30, `发现 ${files.length} 个文件`)

    onP('parse', 30, '解析 VID/Hash...')
    const parsed: ParsedFile[] = []
    for (let i = 0; i < files.length; i++) {
      const p = this.processFile(files[i], { dbId: c.dbId, fetchVID, minFileSize: minSize })
      if (p) parsed.push(p)
      const pct = 30 + Math.floor(((i + 1) / files.length) * 30)
      if (pct !== (30 + Math.floor((i / files.length) * 30))) onP('parse', pct, `解析 ${i + 1}/${files.length}`)
    }

    onP('import', 60, '去重入库...')
    const r = await this.handleImport(parsed, c.dbId)
    onP('import', 70, `新增${r.newAdded} 更新${r.updated} 跳过${r.skipped}`)

    if (scanNfo) {
      onP('nfo', 70, '导入NFO...')
      const nUpd = this.handleImportNFO(parsed.filter(x => x.reuseDataId !== undefined || true), c.dbId)
      r.updated += nUpd
    }
    onP('done', 100, `完成：新增${r.newAdded} 更新${r.updated} 跳过${r.skipped}`)
    return { ...r, totalFound: files.length, failed: 0, duration: 0 }
  }
}

// ========== 扫描目录历史 / 重复检测（新增） ==========
export interface ScanFolderRecord {
  Id: number
  DBId: number
  Folder: string
  FirstScanDate: string
  LastScanDate: string
  ScanCount: number
  VideoCount: number
  FileCount: number
}

export interface DuplicateCandidate {
  dataId: number
  path: string
  size: number
  hash: string
  /** 该文件的磁盘是否仍存在（用于「检查旧文件是否存在」） */
  fileExists: boolean
}

export interface DuplicateGroup {
  /** 归一化键：vid:<norm> 或 hash:<hash> */
  key: string
  vid?: string
  hash?: string
  size: number
  candidates: DuplicateCandidate[]
  /** 默认建议保留的 DataID（文件存在且体积最大者） */
  keepDataId: number
}

/** 安全封装 existsSync，避免单条异常中断批量校验 */
function safeExists(p: string): boolean {
  try { return !!p && fs.existsSync(p) } catch { return false }
}

export const scanService = new ScanService()
