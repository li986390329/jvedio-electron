// ScanService：扫描 + VID/Hash + 去重 + 入库
// 来源：Core/Scan/ScanTask.cs + ScanHelper.cs + ScanFactory.cs
import * as fs from 'fs'
import * as path from 'path'
import { calcFileHash } from '../utils/hash'
import { parseVID, SUBSECTION_RE, normalizeVID } from '../utils/vid-parser'
import { handleSubSection, SUBSECTION_FEATURE, SUBSECTION_SEP } from '../utils/subsection'
import { DBConnection } from '../db/connection'
import { logService } from './log-service'
import type { MetadataRepo } from '../db/repositories/metadata.repo'
import { MetadataRepo as _MetadataRepoCls } from '../db/repositories/metadata.repo'
import type { MetadataVideoRepo } from '../db/repositories/metadata-video.repo'
import { MetadataVideoRepo as _MetadataVideoRepoCls } from '../db/repositories/metadata-video.repo'
import type { ActorRepo } from '../db/repositories/actor.repo'
import { ActorRepo as _ActorRepoCls } from '../db/repositories/actor.repo'
import type { TagstampRepo } from '../db/repositories/tagstamp.repo'
import { TagstampRepo as _TagstampRepoCls } from '../db/repositories/tagstamp.repo'
import { VALID_VIDEO_SQL, HAS_VID_SQL, INCOMPLETE_INFO_SQL, EFFECTIVE_HIDE_SQL } from '../db/video-scope'
import { VidBackfillRepo } from '../db/repositories/vid-backfill.repo'
import { walkFilesSync, walkFilesAsync } from '../utils/dir-walk'
import * as FolderStore from './scan-folder-store'
import * as DupStore from './scan-duplicate-store'
import type { ScanFolderRecord, AutoScanGroup } from './scan-folder-store'
import type { DuplicateGroup } from './scan-duplicate-store'

// ========== 扩展名全量（单一真源见 utils/media-extensions.ts）==========
// ScanTask.cs:24-25 的 DEFAULT_VIDEO_EXT / DEFAULT_IMAGE_EXT 两份集合曾直接写在本文件，
// 与 http-client、path-resolver 各自的那份长期漂移；现由 media-extensions.ts 统一提供。
import { VIDEO_EXT, PICTURE_EXT } from '../utils/media-extensions'

// 入库的数据结构 / 枚举已搬到 scan-import-writer.ts（与去重规则住在一起），
// 这里 re-export，保持既有 import 路径（scan-service）不变。
import { ScanImportWriter, NotImportReason } from './scan-import-writer'
import type { ParsedFile, ImportResult } from './scan-import-writer'
export { NotImportReason } from './scan-import-writer'
export type { ParsedFile, ImportResult } from './scan-import-writer'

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
    return FolderStore.isExistingDir(p)
  }

  enumerateFiles(scanPaths: string[], exts: ReadonlySet<string>, onFile?: (f: string) => void): string[] {
    // 遍历规则（排除目录 / 软链去重 / 扩展名过滤）只在 utils/dir-walk.ts 定义一次：
    // 这里曾与 enumerateFilesAsync 各写一份，改一处就会让「手动扫描」与
    // 「后台自动扫描」扫出不同的文件集合。
    return walkFilesSync(scanPaths.filter(p => this.validatePath(p)), { exts, onFile })
  }

  /**
   * 异步版目录枚举：与 enumerateFiles 等价，但每处理 50 个目录就让出一次事件循环。
   * 后台自动扫描往往面对上万文件的目录树，同步递归会把主进程独占几百毫秒到数秒，
   * 期间 IPC/渲染进程全部「未响应」；这里改成显式栈 + 定期 await，全程不阻塞。
   * @param shouldStop 返回 true 时提前结束（用于任务取消）
   */
  async enumerateFilesAsync(
    scanPaths: string[],
    exts: ReadonlySet<string>,
    onFile?: (f: string) => void,
    shouldStop?: () => boolean,
  ): Promise<string[]> {
    return walkFilesAsync(
      scanPaths.filter(p => this.validatePath(p)),
      { exts, onFile },
      shouldStop,
    )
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

  // ========== 3.5 扫描目录历史 / 重复检测 / 本地文件校验 ==========
  // 实现已搬到 scan-folder-store.ts 与 scan-duplicate-store.ts（这两块只依赖 DBConnection，
  // 与文件枚举/入库无关，混在 ScanService 里让类膨胀到 1255 行）。
  // 这里保留同名方法做委托，调用方（scan-manager / IPC）无需改动。

  /** 扫描目录历史记录（已扫描过的文件夹） */
  recordScanFolders(dbId: number, folders: string[]): void {
    return FolderStore.recordScanFolders(dbId, folders)
  }

  /** 列出某库已扫描过的目录（最近扫描时间倒序） */
  listScanFolders(dbId: number): ScanFolderRecord[] {
    return FolderStore.listScanFolders(dbId)
  }

  /** 批量设置目录的「自动扫描」标记（folders 为空则作用于该库全部目录） */
  setFoldersAutoScan(dbId: number, folders: string[], auto: boolean): number {
    return FolderStore.setFoldersAutoScan(dbId, folders, auto)
  }

  /** 列出所有勾选了自动扫描的目录，按库分组（不传 dbId 则跨库） */
  listAutoScanFolders(dbId?: number): AutoScanGroup[] {
    return FolderStore.listAutoScanFolders(dbId)
  }

  /** 扫描收尾：把本次结果（新增数/文件数/耗时/状态）回写到目录记录 */
  updateScanFolderStats(dbId: number, folders: string[], stats: {
    status: 'ok' | 'fail' | 'cancel' | 'running';
    newAdded?: number; fileCount?: number; durationMs?: number;
  }): void {
    return FolderStore.updateScanFolderStats(dbId, folders, stats)
  }

  /** 移除某条已扫描目录记录（仅清记录，不删磁盘文件） */
  removeScanFolder(dbId: number, folder: string): void {
    return FolderStore.removeScanFolder(dbId, folder)
  }

  /** 查重：同 VID 或同 Hash 下的多个本地路径，聚合成候选组 */
  findDuplicateGroups(dbId: number): DuplicateGroup[] {
    return DupStore.findDuplicateGroups(dbId)
  }

  /** 选择保留哪一个：只留 keepDataId 的路径，其余清空本地路径 */
  resolveDuplicate(
    dbId: number, keepDataId: number, otherDataIds: number[], keepPath?: string
  ): { ok: boolean; error?: string } {
    return DupStore.resolveDuplicate(dbId, keepDataId, otherDataIds, keepPath)
  }

  /** 批量解决重复记录（单次事务，供「应用全部」使用） */
  resolveDuplicates(
    dbId: number, items: { keepDataId: number; otherDataIds: number[] }[]
  ): { ok: boolean; error?: string; resolved?: number } {
    return DupStore.resolveDuplicates(dbId, items)
  }

  /** 校验本地文件是否还在，回填 metadata.PathExist */
  verifyLocalFiles(dbId: number): { checked: number; exist: number; missing: number; recovered: number } {
    return DupStore.verifyLocalFiles(dbId)
  }

  /** 清理失效路径：只清 Path，不删记录 */
  clearMissingPaths(dbId: number): { checked: number; missing: number; cleared: number } {
    return DupStore.clearMissingPaths(dbId)
  }

  // ========== 4. 去重 + 入库（ScanTask.cs:250-378 HandleImport）==========
  // 改为 async：逐批（BATCH）放进一个事务里写库，批次之间用 setImmediate 让出事件循环，
  // 避免上万条影片一次性同步写库 + 无 await 导致主线程长时间阻塞、程序「未响应」。
  /**
   * 去重 + 入库。
   *
   * 判定规则本身（有 VID / 有 Hash / 都没有 —— 三套去重）在
   * services/scan-import-writer.ts，这里只负责编排：
   * 预加载库内索引 → 分批（1000 条/批）放进事务 → 批间让出事件循环。
   * 上万条影片同步写库若不分批，主进程会独占几百毫秒到数秒，IPC 全卡住。
   */
  async handleImport(items: (ParsedFile | null)[], dbId: number): Promise<ImportResult> {
    const validItems = items.filter((x): x is ParsedFile => x !== null)
    const { db, metadataRepo, actorRepo, tagRepo } = this.getRepos(dbId)

    const writer = new ScanImportWriter({
      db, metadataRepo, actorRepo, tagRepo, dbId,
      now: new Date().toISOString().slice(0, 19).replace('T', ' '),
      existingVIDs: this.loadVIDIndex(db, dbId),
      existingHashes: this.loadHashIndex(db, dbId),
    })

    // 先记录显式跳过（Size 过小等）
    for (const it of validItems) {
      if (it.skip && it.notImportReason !== undefined) {
        writer.result.skipped++
        writer.result.notImported.push({ file: it.filePath, reason: it.notImportReason })
      }
    }

    const workItems = validItems.filter(x => !x.skip)
    if (!workItems.length) return writer.result

    // 分批写入：每批 1000 条放进一个事务，批间让出事件循环
    const BATCH = 1000
    for (let start = 0; start < workItems.length; start += BATCH) {
      const slice = workItems.slice(start, start + BATCH)
      db.transaction(() => {
        for (const it of slice) writer.writeOne(it)
      })()
      if (start + BATCH < workItems.length) {
        await new Promise<void>(r => setImmediate(r))
      }
    }

    return writer.result
  }

  /** 预加载库内已有 VID 索引，避免逐条查（原在 handleImport 内联） */
  private loadVIDIndex(db: any, dbId: number) {
    type Row = { DataID: number; Path: string; Size: number; SubSection: string; VID: string }
    const index = new Map<string, Row[]>()
    const rows = db.prepare(`
      SELECT m.DataID, m.Path, m.Size, v.SubSection, v.VID
      FROM metadata m INNER JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DBId=? AND v.VID IS NOT NULL AND v.VID<>''
    `).all(dbId) as Row[]
    for (const r of rows) {
      const key = normalizeVID(r.VID)
      if (!index.has(key)) index.set(key, [])
      index.get(key)!.push(r)
    }
    return index
  }

  /** 预加载库内已有 Hash 索引，避免逐条查（原在 handleImport 内联） */
  private loadHashIndex(db: any, dbId: number) {
    type Row = { DataID: number; Path: string; Hash: string }
    const index = new Map<string, Row[]>()
    const rows = db.prepare(`
      SELECT DataID, Path, Hash FROM metadata WHERE DBId=? AND Hash IS NOT NULL AND Hash<>''
    `).all(dbId) as Row[]
    for (const r of rows) {
      if (!index.has(r.Hash)) index.set(r.Hash, [])
      index.get(r.Hash)!.push(r)
    }
    return index
  }

  /**
   * 回填「已入库但 VID 为空」的番号（扫描时解析失败留下的坑）。
   *
   * 旧 parseVID 的分隔符只容忍一个字符，`MIAB- 142- C.mp4` 这类
   * 「连字符 + 空格」文件名解析为空 → 以无 VID 入库 →
   * filterUnsynced 的 HAS_VID_SQL 永远排除它，重扫时 writer 也只更新路径/大小，
   * VID 依旧是空的。这里在取待刮削列表前按文件名重新解析并写回。
   *
   * 只处理真正的空 VID；已在别的 DataID 占用的番号跳过，避免制造重复记录。
   * @returns 回填条数
   */
  backfillVIDs(dbId: number): number {
    if (!dbId || dbId <= 0) return 0
    const db = DBConnection.getDatasDB()
    try {
      const repo = new VidBackfillRepo(db)
      const rows = repo.listCandidates(dbId)
      if (!rows.length) return 0

      let filled = 0
      db.transaction(() => {
        for (const r of rows) {
          const parsed = parseVID(path.basename(String(r.Path || '')))
          if (!parsed.vid) continue
          if (repo.hasVid(r.DataID, parsed.vid) || repo.takenByOther(r.DataID, parsed.vid)) continue
          const blank = repo.findBlankRow(r.DataID)
          if (blank) repo.setVid(blank.MVID, parsed.vid, parsed.videoType)
          else repo.insertVid(r.DataID, parsed.vid, parsed.videoType)
          filled++
        }
      })()
      if (filled > 0) logService.info('ScanService', `[backfill-vid] 回填 ${filled} 条历史无 VID 记录`)
      return filled
    } catch (e: any) {
      logService.warn('ScanService', `[backfill-vid] 失败：${e?.message || e}`)
      return 0
    }
  }

  /**
   * 筛选出「信息未同步 / 信息残缺」的影片（DataID + VID + 失败次数）
   *
   * 口径统一使用 INCOMPLETE_INFO_SQL：
   * 有番号（VID 非空）且 —— 标题为空、标题仍是番号、没有发行日期、缺 WebUrl 或缺预览图地址。
   * （旧口径只判 Title/WebUrl/ImageUrls 是否为空，会漏掉「标题被填成番号」和「没有日期」的影片）
   *
   * 【当天失败上限】当天失败 3 次的影片当天不再入队（HideSync=1 + SyncFailDate=今天），
   * 次日自动恢复请求，不是永久跳过。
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
    // 旧解析器漏掉的分隔符组合（如 `MIAB- 142- C`）先按新规则回填，
    // 否则这些「有番号但 VID 为空」的记录会被 HAS_VID_SQL 永久排除。
    this.backfillVIDs(dbId)
    const where = [
      'm.DBId=@dbId',
      // 【有效影片口径】只在「有本地路径」的有效影片里挑待同步项：
      // 合并多个数据库后会有大量无路径的脏数据，扫描新增不应再去刮削它们
      VALID_VIDEO_SQL('m'),
      // 没有识别出番号的影片不刮削：没有 VID 无法定位数据源，必然失败
      HAS_VID_SQL('v'),
      INCOMPLETE_INFO_SQL('m', 'v'),
      // 当天失败 3 次的影片当天不再入队；跨天由 EFFECTIVE_HIDE_SQL 自动恢复请求
      EFFECTIVE_HIDE_SQL('m'),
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
   * 背景：当天失败 3 次会被标记 HideSync=1，跨天本会自动恢复；
   *       但对刮削站点临时抽风 / 番号后来才被收录的情况，
   *       用户显式要求当天立即重试时应当给它们一次机会。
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
      const upd = db.prepare("UPDATE metadata SET HideSync=0, SyncFailCount=0, SyncFailDate='' WHERE DataID=?")
      const tx = db.transaction((list: number[]) => { for (const id of list) upd.run(id) })
      tx(ids)
      return ids.length
    } catch {
      return 0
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

}

// 扫描目录历史 / 重复检测的类型已搬到 scan-folder-store.ts / scan-duplicate-store.ts，
// 这里 re-export，保持既有 import 路径（scan-service）不变。
export type { ScanFolderRecord, AutoScanGroup } from './scan-folder-store'
export type { DuplicateCandidate, DuplicateGroup } from './scan-duplicate-store'

export const scanService = new ScanService()
