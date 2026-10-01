// ScanService：扫描 + VID/Hash + 去重 + 入库
// 来源：Core/Scan/ScanTask.cs + ScanHelper.cs + ScanFactory.cs
import * as fs from 'fs'
import * as path from 'path'
import { calcFileHash } from '../utils/hash'
import { parseVID, stripSubsection, SUBSECTION_RE, normalizeVID } from '../utils/vid-parser'
import { handleSubSection, SUBSECTION_FEATURE, SUBSECTION_SEP } from '../utils/subsection'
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
  /**
   * 分段视频合并后的完整路径列表（按文件名排序）。
   * 对齐 C#：同番号判定为分段时合并为【一条】记录，
   * Path 取第一个分段，Size 取各段之和，SubSection 存全部分段路径。
   */
  subSectionPaths?: string[]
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

  /**
   * 异步版目录枚举：与 enumerateFiles 等价，但每处理 50 个目录就让出一次事件循环。
   * 后台自动扫描往往面对上万文件的目录树，同步递归会把主进程独占几百毫秒到数秒，
   * 期间 IPC/渲染进程全部「未响应」；这里改成显式栈 + 定期 await，全程不阻塞。
   * @param shouldStop 返回 true 时提前结束（用于任务取消）
   */
  async enumerateFilesAsync(
    scanPaths: string[],
    exts: Set<string>,
    onFile?: (f: string) => void,
    shouldStop?: () => boolean,
  ): Promise<string[]> {
    const results: string[] = []
    const seen = new Set<string>()
    const excludeDirs = new Set(['$RECYCLE.BIN', 'System Volume Information', '@eadir', '.thumbnails', 'node_modules'])
    const stack: string[] = []
    for (const p of scanPaths) {
      if (this.validatePath(p)) stack.push(p)
    }

    let processed = 0
    while (stack.length) {
      if (shouldStop && shouldStop()) return results
      const dir = stack.pop()!
      let entries: fs.Dirent[]
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }

      for (const e of entries) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) {
          if (excludeDirs.has(e.name)) continue
          let real = full
          try { real = fs.realpathSync(full) } catch { real = full }
          if (seen.has(real)) continue
          seen.add(real)
          stack.push(full)
        } else if (e.isFile()) {
          if (exts.has(path.extname(e.name).toLowerCase())) {
            results.push(full)
            onFile?.(full)
          }
        }
      }

      if (++processed % 50 === 0) await new Promise<void>(r => setImmediate(r))
    }
    return results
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

  /**
   * 分段视频合并 / 重复视频取舍
   * 对齐 Jvedio-master ScanHelper.cs:400-465：一个 VID 对应多个文件时
   *  · 判定为分段（-1/-2、cd1/cd2、_1/_2、A/B/C…）→ 合并为【一条】记录，
   *    Path=排序后第一个分段，Size=各段之和，subSectionPaths=全部分段路径
   *  · 判定为重复（文件名不符分段特征）→ 只导入体积最大的一个，其余记 RepetitiveVID
   */
  mergeSubSections(
    items: ParsedFile[],
    feature: string = SUBSECTION_FEATURE,
  ): { items: ParsedFile[]; notImported: { file: string; reason: NotImportReason }[] } {
    const out: ParsedFile[] = []
    const notImported: { file: string; reason: NotImportReason }[] = []
    const groups = new Map<string, ParsedFile[]>()

    for (const it of items) {
      // 无 VID / 显式跳过的项原样透传
      if (!it || it.skip || !it.vid) { out.push(it); continue }
      const key = normalizeVID(it.vid)
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(it)
    }

    for (const group of groups.values()) {
      if (group.length === 1) { out.push(group[0]); continue }

      let res = { isSubSection: false, subSectionList: [] as string[], notSubSection: group.map(x => x.filePath) }
      try {
        res = handleSubSection(group.map(x => x.filePath), feature)
      } catch {
        /* 解析异常按「非分段」处理 */
      }

      // ① 分段视频 → 合并
      if (res.isSubSection && res.subSectionList.length > 1) {
        const byPath = new Map(group.map(x => [x.filePath, x]))
        const merged = res.subSectionList
          .map(p => byPath.get(p))
          .filter((x): x is ParsedFile => !!x)
        if (merged.length > 1) {
          const first = merged[0]
          const totalSize = merged.reduce((s, x) => s + (Number(x.fileSize) || 0), 0)
          out.push({
            ...first,
            fileSize: totalSize,
            subSectionPaths: res.subSectionList,
            // C# 里分段记录的 SubSection 存的是全部路径，不是 "-1" 这种特征串
            subSection: res.subSectionList.join(SUBSECTION_SEP),
          })
          continue
        }
      }

      // ② 重复视频 → 只保留体积最大的一个
      const candidatePaths = res.notSubSection.length ? res.notSubSection : group.map(x => x.filePath)
      const candidates = candidatePaths
        .map(p => group.find(x => x.filePath === p))
        .filter((x): x is ParsedFile => !!x)
      if (!candidates.length) continue
      let maxItem = candidates[0]
      for (const c of candidates) if ((Number(c.fileSize) || 0) > (Number(maxItem.fileSize) || 0)) maxItem = c
      out.push(maxItem)
      for (const c of candidates) {
        if (c !== maxItem) notImported.push({ file: c.filePath, reason: NotImportReason.RepetitiveVID })
      }
    }

    return { items: out, notImported }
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

  /**
   * 列出某库已扫描过的目录（最近扫描时间倒序）
   * 附带 Exists（磁盘上是否还在）与自动扫描标记，便于设置页直接展示。
   */
  listScanFolders(dbId: number): ScanFolderRecord[] {
    try {
      const rows = DBConnection.getDatasDB().prepare(
        `SELECT Id,DBId,Folder,FirstScanDate,LastScanDate,ScanCount,VideoCount,FileCount,
                AutoScan,LastScanStatus,LastNewAdded,LastFileCount,LastDurationMs
         FROM common_scan_folders WHERE DBId=? ORDER BY LastScanDate DESC`
      ).all(dbId) as ScanFolderRecord[]
      for (const r of rows) {
        try { (r as any).Exists = this.validatePath(r.Folder) } catch { (r as any).Exists = false }
        r.AutoScan = Number(r.AutoScan || 0)
      }
      return rows
    } catch { return [] }
  }

  /**
   * 批量设置目录的「自动扫描」标记（folders 为空则作用于该库全部目录）。
   * 【重要】未扫描过的配置目录在 common_scan_folders 里没有记录，
   * 这里用 upsert 直接补一条 ScanCount=0 的「仅勾选」记录，
   * 让用户在「扫描目录」列表勾选自动扫描不依赖"是否扫描过"；
   * 之后真正扫描时 recordScanFolders 会命中已有记录只累加次数，AutoScan 标记保留。
   */
  setFoldersAutoScan(dbId: number, folders: string[], auto: boolean): number {
    if (!dbId) return 0
    try {
      const db = DBConnection.getDatasDB()
      const list = (folders || []).map(f => String(f || '').trim()).filter(Boolean)
      const v = auto ? 1 : 0
      if (!list.length) {
        return db.prepare('UPDATE common_scan_folders SET AutoScan=? WHERE DBId=?').run(v, dbId).changes
      }
      const upsert = db.prepare(
        `INSERT INTO common_scan_folders (DBId,Folder,ScanCount,AutoScan) VALUES (@dbId,@folder,0,@auto)
         ON CONFLICT(DBId,Folder) DO UPDATE SET AutoScan=excluded.AutoScan`)
      const tx = db.transaction((fs: string[]) => {
        let n = 0
        for (const f of fs) {
          if (!f) continue
          n += upsert.run({ dbId, folder: f, auto: v }).changes
        }
        return n
      })
      return Number(tx(list) || 0)
    } catch { return 0 }
  }

  /** 列出所有勾选了自动扫描的目录，按库分组（不传 dbId 则跨库） */
  listAutoScanFolders(dbId?: number): AutoScanGroup[] {
    try {
      const db = DBConnection.getDatasDB()
      const rows = (dbId
        ? db.prepare('SELECT DBId,Folder FROM common_scan_folders WHERE AutoScan=1 AND DBId=? ORDER BY DBId,Folder').all(dbId)
        : db.prepare('SELECT DBId,Folder FROM common_scan_folders WHERE AutoScan=1 ORDER BY DBId,Folder').all()
      ) as { DBId: number; Folder: string }[]
      const map = new Map<number, string[]>()
      for (const r of rows) {
        const id = Number(r.DBId)
        if (!map.has(id)) map.set(id, [])
        map.get(id)!.push(r.Folder)
      }
      return [...map.entries()].map(([k, v]) => ({ dbId: k, folders: v }))
    } catch { return [] }
  }

  /**
   * 扫描收尾：把本次结果（新增数/文件数/耗时/状态）回写到目录记录，
   * 让设置页能看到「上次扫描新增了多少、耗时多久、是否失败」。
   */
  updateScanFolderStats(dbId: number, folders: string[], stats: {
    status: 'ok' | 'fail' | 'cancel' | 'running';
    newAdded?: number; fileCount?: number; durationMs?: number;
  }): void {
    if (!dbId || !Array.isArray(folders) || !folders.length) return
    try {
      const db = DBConnection.getDatasDB()
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ')
      const stmt = db.prepare(
        `UPDATE common_scan_folders
            SET LastScanStatus=@status, LastNewAdded=@newAdded, LastFileCount=@fileCount,
                LastDurationMs=@durationMs, FileCount=@fileCount, LastScanDate=@now
          WHERE DBId=@dbId AND Folder=@folder`
      )
      const payload = {
        status: stats.status,
        newAdded: Number(stats.newAdded || 0),
        fileCount: Number(stats.fileCount || 0),
        durationMs: Number(stats.durationMs || 0),
        now,
      }
      const tx = db.transaction((fs: string[]) => {
        for (const f of fs) {
          const s = String(f || '').trim()
          if (s) stmt.run({ ...payload, dbId, folder: s })
        }
      })
      tx(folders)
    } catch { /* 统计回写失败不影响主流程 */ }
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
   * 批量解决重复记录（单次事务，供「应用全部」使用）。
   * items 中每项 { keepDataId, otherDataIds } 与 resolveDuplicate 语义一致。
   */
  resolveDuplicates(
    dbId: number, items: { keepDataId: number; otherDataIds: number[] }[]
  ): { ok: boolean; error?: string; resolved?: number } {
    if (!dbId) return { ok: false, error: 'dbId 必填' }
    const list = Array.isArray(items) ? items : []
    if (!list.length) return { ok: true, resolved: 0 }
    const db = DBConnection.getDatasDB()
    try {
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ')
      const tx = db.transaction(() => {
        for (const it of list) {
          const keepDataId = Number(it.keepDataId)
          if (!keepDataId) continue
          const pathRow = db.prepare('SELECT Path FROM metadata WHERE DataID=?').get(keepDataId) as { Path: string } | undefined
          const keptPath = pathRow?.Path || ''
          db.prepare(
            `UPDATE metadata SET Path=@p, PathExist=1, LastScanDate=@t,
               UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=@id`
          ).run({ p: keptPath, t: now, id: keepDataId })
          for (const oid of (it.otherDataIds || [])) {
            if (oid === keepDataId) continue
            db.prepare(
              `UPDATE metadata SET Path='', PathExist=0,
                 UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime') WHERE DataID=@id`
            ).run({ id: oid })
          }
        }
      })
      tx()
      return { ok: true, resolved: list.length }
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

    // 安全封装 existsSync：单条磁盘检查失败不中断整个入库事务
    const fileExists = (p: string): boolean => { try { return !!p && fs.existsSync(p) } catch { return false } }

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

        // ⓪ 分段视频合并项：一条记录承载多个分段（Path=首段，SubSection=全部路径，Size=各段之和）
        //    同时把历史遗留的「CD1/CD2 各一条」独立记录合并掉，避免同番号多条目
        if (it.subSectionPaths && it.subSectionPaths.length > 1) {
          try {
            const joined = it.subSectionPaths.join(SUBSECTION_SEP)
            const main = list.find(x => x.Path === it.filePath)
            if (main) {
              metadataRepo.update(main.DataID, {
                Path: it.filePath, Size: it.fileSize, Hash: it.hash,
                LastScanDate: now, PathExist: 1,
              })
              db.prepare('UPDATE metadata_video SET SubSection=? WHERE DataID=?').run(joined, main.DataID)
              result.updated++
              it.reuseDataId = main.DataID
              result.updatedDataIds.push(main.DataID)
              main.Path = it.filePath
              main.Size = it.fileSize
              main.SubSection = joined
            } else {
              const newId = this.insertOne(metadataRepo, it, dbId, now)
              this.postInsert(db, actorRepo, tagRepo, newId, it)
              existingVIDs.set(nvid, [...(existingVIDs.get(nvid) || []), {
                DataID: newId, Path: it.filePath, Size: it.fileSize, SubSection: joined, VID: it.vid,
              }])
              result.newAdded++
              result.newDataIds.push(newId)
            }
            const mainId = main ? main.DataID : 0
            const stale = list.filter(x =>
              x.DataID !== mainId && it.subSectionPaths!.includes(x.Path))
            if (stale.length) {
              try {
                metadataRepo.deleteByIds(stale.map(x => x.DataID))
              } catch (e) {
                console.warn('delete stale subsection records failed', e)
              }
              for (const s of stale) {
                const idx = list.indexOf(s)
                if (idx >= 0) list.splice(idx, 1)
              }
            }
            continue
          } catch (e) {
            console.warn('merge subsection failed', e)
          }
        }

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

        // ②.5【对齐 C# ScanTask.cs 第 3 条】不同 path + 不同 size + 同 VID + 旧文件存在 + 分段相同
        //     → 跳过（同一段位的剪辑版/重压制版，不能抢走仍有文件的记录的路径）
        const cutVersion = list.find(x =>
          x.Path !== it.filePath && x.Size !== it.fileSize &&
          (x.SubSection || '') === (it.subSection || '') && fileExists(x.Path))
        if (cutVersion) {
          result.skipped++
          result.notImported.push({ file: it.filePath, reason: NotImportReason.RepetitiveVID })
          continue
        }

        // ③ 同 VID + (不同 path 或不同 SubSection) → update 路径，复用 DataID
        // 【移动文件场景】文件从 A 挪到 B 时旧记录的文件已不在磁盘，
        // 优先挑「旧文件已不存在」的记录来承接新路径，避免覆盖仍有文件的记录；
        // 若候选记录的旧文件都还在：SubSection 相同视为重复 → 跳过，
        // SubSection 不同（同番号新分段如 CD2）→ 落到 insert 新增，而不是覆盖 CD1 的记录
        const candidates = list.filter(x =>
          x.Path !== it.filePath || (x.SubSection || '') !== (it.subSection || ''))
        let target = candidates.find(x => !fileExists(x.Path)) || null
        if (!target && !candidates.length && list.length) {
          // 同 path + 同 SubSection 但 size 不同：文件被原地替换（重编码），直接更新该记录
          target = list[0]
        }
        if (target) {
          try {
            metadataRepo.update(target.DataID, {
              Path: it.filePath,
              Size: it.fileSize,
              Hash: it.hash,
              LastScanDate: now,
              PathExist: 1,
            })
            if (it.subSection) {
              db.prepare('UPDATE metadata_video SET SubSection=? WHERE DataID=?')
                .run(it.subSection, target.DataID)
            }
            result.updated++
            it.reuseDataId = target.DataID
            result.updatedDataIds.push(target.DataID)
            // 给后续流程用：更新索引
            target.Path = it.filePath
            target.Size = it.fileSize
            target.SubSection = it.subSection
            continue
          } catch (e) {
            console.warn('update vid match failed', e)
          }
        }
        // 所有候选记录的文件都还在且 SubSection 相同 → 纯重复，跳过
        if (candidates.some(x => (x.SubSection || '') === (it.subSection || ''))) {
          result.skipped++
          result.notImported.push({ file: it.filePath, reason: NotImportReason.RepetitiveVID })
          continue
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
        // 【移动文件场景】优先挑「旧文件已不在磁盘」的记录承接新路径；
        // 若所有记录的文件都还在（同内容复制了一份）→ 跳过，避免覆盖已有记录的路径
        const hashCandidates = list.filter(x => x.Path !== it.filePath)
        const hashTarget = hashCandidates.find(x => !fileExists(x.Path)) || null
        if (hashTarget) {
          try {
            metadataRepo.update(hashTarget.DataID, {
              Path: it.filePath, Size: it.fileSize,
              LastScanDate: now, PathExist: 1,
            })
            result.updated++
            it.reuseDataId = hashTarget.DataID
            result.updatedDataIds.push(hashTarget.DataID)
            hashTarget.Path = it.filePath
            continue
          } catch {}
        }
        if (hashCandidates.length) {
          // 同内容的另一份副本（旧文件仍在磁盘）→ 重复
          result.skipped++
          result.notImported.push({ file: it.filePath, reason: NotImportReason.RepetitiveVideo })
          continue
        }
        const sameHash = list[0]
        if (sameHash) {
          // 同 path + 同 hash 但 size 不同：文件被原地替换，更新记录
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
      // 【移动兜底】Hash 计算失败的文件换个目录会被当新增，这里按「文件名+大小」
      // 匹配旧记录，且旧文件必须已不在磁盘（否则视为两份拷贝）→ 只更新路径
      try {
        const baseName = path.basename(it.filePath)
        const rows = db.prepare(
          `SELECT DataID, Path FROM metadata
            WHERE DBId=? AND Size=? AND Path IS NOT NULL AND Path<>'' AND Path<>?
            ORDER BY DataID LIMIT 50`
        ).all(dbId, it.fileSize, it.filePath) as { DataID: number; Path: string }[]
        const moved = rows.find(r => path.basename(r.Path) === baseName && !fileExists(r.Path))
        if (moved) {
          metadataRepo.update(moved.DataID, {
            Path: it.filePath, Size: it.fileSize, Hash: it.hash,
            LastScanDate: now, PathExist: 1,
          })
          result.updated++
          it.reuseDataId = moved.DataID
          result.updatedDataIds.push(moved.DataID)
          continue
        }
      } catch { /* 兜底失败走新增 */ }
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
   * 筛选出「信息未同步 / 信息残缺」的影片（DataID + VID + 失败次数）
   *
   * 口径统一使用 INCOMPLETE_INFO_SQL：
   * 有番号（VID 非空）且 —— 标题为空、标题仍是番号、没有发行日期、缺 WebUrl 或缺预览图地址。
   * （旧口径只判 Title/WebUrl/ImageUrls 是否为空，会漏掉「标题被填成番号」和「没有日期」的影片）
   *
   * 【优先级】失败次数越多，优先级越低：按 SyncFailCount 升序排，失败的排在队尾。
   * 于是按 limit 截断时反复失败的条目不占名额 —— 100 部里 10 部曾失败，取前 50
   * 就全是没失败过的；只有等其余都补完后才轮到它们重试。
   *
   * 【修复】此前只 `SELECT m.DataID`，把 VID 丢掉了：入队时没有番号可用，
   * ScrapeTask 只能把任务名写成「刮削: #1977」这种看不出是哪部片的名字，
   * 必须等任务真正跑起来从库里再查一次 VID 才改得过来 —— 于是等待中的任务
   * 清一色是 `#数字`，只有运行中的才看得出在刮哪部。这里把 VID 一并选出。
   *
   * @param dataIds 限定范围；不传则扫全库（仍受 dbId 约束）
   */
  filterUnsynced(dbId: number, dataIds?: number[]): { dataId: number; vid: string; fails: number }[] {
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
    // 【优先级】失败次数越多，优先级越低：按 SyncFailCount 升序排。
    // 这样按 limit 截断时，反复失败的条目不会占用名额 ——
    // 例如 100 部待补全里 10 部曾失败，取前 50 就全是没失败过的；
    // 只有等其余都补完后（排在队列最后）才轮到它们重试。
    const sql = `SELECT m.DataID, v.VID, COALESCE(m.SyncFailCount,0) AS Fails FROM metadata m
      INNER JOIN metadata_video v ON v.DataID=m.DataID
      WHERE ${where.join(' AND ')}
      ORDER BY COALESCE(m.SyncFailCount,0) ASC, m.DataID DESC`
    try {
      return (db.prepare(sql).all({ dbId }) as { DataID: number; VID: string; Fails: number }[])
        .map(r => ({
          dataId: Number(r.DataID),
          vid: String(r.VID || '').trim(),
          fails: Number(r.Fails || 0),
        }))
    } catch {
      return []
    }
  }

  /** 仅取 DataID（兼容旧调用方，语义与 filterUnsynced 一致） */
  filterUnsyncedDataIds(dbId: number, dataIds?: number[]): number[] {
    return this.filterUnsynced(dbId, dataIds).map(r => r.dataId)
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
      SubSection: it.subSectionPaths?.length ? it.subSectionPaths.join(SUBSECTION_SEP) : it.subSection,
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

    // 分段视频合并 / 重复视频取舍（对齐 C# ScanHelper：一个 VID 多个文件时合并或取最大）
    onP('parse', 58, '合并分段视频...')
    const merged = this.mergeSubSections(parsed)

    onP('import', 60, '去重入库...')
    const r = await this.handleImport(merged.items, c.dbId)
    if (merged.notImported.length) {
      r.skipped += merged.notImported.length
      r.notImported.push(...merged.notImported)
    }
    onP('import', 70, `新增${r.newAdded} 更新${r.updated} 跳过${r.skipped}`)

    if (scanNfo) {
      onP('nfo', 70, '导入NFO...')
      const nUpd = this.handleImportNFO(merged.items, c.dbId)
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
  /** 是否参与自动扫描（1/0） */
  AutoScan?: number
  /** 最近一次扫描结果：ok / fail / cancel / running */
  LastScanStatus?: string
  LastNewAdded?: number
  LastFileCount?: number
  LastDurationMs?: number
}

/** 自动扫描分组：一个库 + 该库下勾选了自动扫描的目录 */
export interface AutoScanGroup {
  dbId: number
  folders: string[]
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
