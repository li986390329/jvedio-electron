// 扫描入库的去重决策 + 写入（原 ScanService.handleImport 的事务体，321→643 行）
//
// 为什么拆出来：
//   1. handleImport 一个方法 320 行，里面「有 VID 去重 / 有 Hash 去重 / 都没有」三套
//      规则彼此纠缠，改任何一条都要在 320 行里定位；
//   2. 这段规则是全应用最容易出错的地方（同番号多文件、移动文件、重压制版、
//      分段视频合并），拆开后每条规则各自独立、能单独读；
//   3. 事务/分批/让出事件循环留在 ScanService.handleImport，这里只管「一条怎么落库」。
//
// 注意：这里是纯搬移，判定顺序与副作用（更新内存索引、写 result）逐条保持一致，
// 改造前后用同一份脚本对同一批样本跑过对照（见 scripts/check-scan-import.cjs）。

import * as fs from 'fs'
import * as path from 'path'
import { normalizeVID } from '../utils/vid-parser'
import { SUBSECTION_SEP } from '../utils/subsection'
import { HAS_PATH_SQL } from '../db/video-scope'
import { NotImportReason } from '../types/enums'
import type { MetaData, MetadataVideo } from '../../src/types/video'
import type { MetadataRepo } from '../db/repositories/metadata.repo'
import type { ActorRepo } from '../db/repositories/actor.repo'
import type { TagstampRepo } from '../db/repositories/tagstamp.repo'

// ========== NotImportReason 枚举（对应 ScanTask.cs NotImportReason）==========
// 唯一真源在 electron/types/enums.ts；这里 re-export，保持既有 import 路径不变。
export { NotImportReason }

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

export interface ImportWriterDeps {
  db: any
  metadataRepo: MetadataRepo
  actorRepo: ActorRepo
  tagRepo: TagstampRepo
  dbId: number
  /** 入库时间戳（一次入库全程用同一个，避免批间出现两个日期） */
  now: string
  existingVIDs: Map<string, ExistingVIDItem[]>
  existingHashes: Map<string, ExistingHashItem[]>
}

/**
 * 一次扫描入库的写入器：持有「当前库里已有什么」的索引，
 * 对每条待入库文件给出 新增 / 更新 / 跳过 的判定并执行。
 *
 * 用完即弃（一次 handleImport 一个实例）——索引会随写入同步更新，
 * 所以同一批次内后一条文件能看到前一条刚写入的记录。
 */
export class ScanImportWriter {
  readonly result: ImportResult = {
    newAdded: 0, updated: 0, skipped: 0, notImported: [], newDataIds: [], updatedDataIds: [],
  }

  /** 同批次内已处理的 path 去重 */
  private seenInBatch = new Set<string>()

  constructor(private readonly ctx: ImportWriterDeps) {}

  /** 处理一条；调用方负责把它包在事务里 */
  writeOne(it: ParsedFile): void {
    if (this.seenInBatch.has(it.filePath)) {
      this.result.skipped++
      return
    }
    this.seenInBatch.add(it.filePath)

    if (it.vid) this.writeWithVID(it)
    else if (it.hash) this.writeWithHash(it)
    else this.writeWithoutVIDHash(it)
  }

  // ============================================================
  // 有 VID：走 VID 去重
  // ============================================================
  private writeWithVID(it: ParsedFile): void {
    const nvid = normalizeVID(it.vid)
    const list = this.ctx.existingVIDs.get(nvid) || []

    // ⓪ 分段视频合并项：一条记录承载多个分段（Path=首段，SubSection=全部路径，Size=各段之和）
    //    同时把历史遗留的「CD1/CD2 各一条」独立记录合并掉，避免同番号多条目
    if (it.subSectionPaths && it.subSectionPaths.length > 1) {
      try {
        const joined = it.subSectionPaths.join(SUBSECTION_SEP)
        const main = list.find(x => x.Path === it.filePath)
        if (main) {
          this.ctx.metadataRepo.update(main.DataID, {
            Path: it.filePath, Size: it.fileSize, Hash: it.hash,
            LastScanDate: this.ctx.now, PathExist: 1,
          })
          this.ctx.db.prepare('UPDATE metadata_video SET SubSection=? WHERE DataID=?').run(joined, main.DataID)
          this.result.updated++
          it.reuseDataId = main.DataID
          this.result.updatedDataIds.push(main.DataID)
          main.Path = it.filePath
          main.Size = it.fileSize
          main.SubSection = joined
        } else {
          const newId = this.insert(it)
          this.indexVID(nvid, {
            DataID: newId, Path: it.filePath, Size: it.fileSize, SubSection: joined, VID: it.vid,
          })
          this.result.newAdded++
          this.result.newDataIds.push(newId)
        }
        const mainId = main ? main.DataID : 0
        const stale = list.filter(x =>
          x.DataID !== mainId && it.subSectionPaths!.includes(x.Path))
        if (stale.length) {
          try {
            this.ctx.metadataRepo.deleteByIds(stale.map(x => x.DataID))
          } catch (e) {
            console.warn('delete stale subsection records failed', e)
          }
          for (const s of stale) {
            const idx = list.indexOf(s)
            if (idx >= 0) list.splice(idx, 1)
          }
        }
        return
      } catch (e) {
        console.warn('merge subsection failed', e)
      }
    }

    // ① 同 path + 同 size → 跳过（完全重复）
    const samePathSameSize = list.find(x => x.Path === it.filePath && x.Size === it.fileSize)
    if (samePathSameSize) {
      this.skip(it.filePath, NotImportReason.RepetitiveVideo)
      return
    }

    // ② 不同 path + 同 size + 同 VID + 原文件存在 → 跳过（重复文件换位置）
    const sameSizeDiffPath = list.find(x => x.Size === it.fileSize && x.Path !== it.filePath)
    if (sameSizeDiffPath) {
      try {
        if (fs.existsSync(sameSizeDiffPath.Path)) {
          this.skip(it.filePath, NotImportReason.RepetitiveVID)
          return
        }
      } catch {}
    }

    // ②.5【对齐 C# ScanTask.cs 第 3 条】不同 path + 不同 size + 同 VID + 旧文件存在 + 分段相同
    //     → 跳过（同一段位的剪辑版/重压制版，不能抢走仍有文件的记录的路径）
    const cutVersion = list.find(x =>
      x.Path !== it.filePath && x.Size !== it.fileSize &&
      (x.SubSection || '') === (it.subSection || '') && this.fileExists(x.Path))
    if (cutVersion) {
      this.skip(it.filePath, NotImportReason.RepetitiveVID)
      return
    }

    // ③ 同 VID + (不同 path 或不同 SubSection) → update 路径，复用 DataID
    // 【移动文件场景】文件从 A 挪到 B 时旧记录的文件已不在磁盘，
    // 优先挑「旧文件已不存在」的记录来承接新路径，避免覆盖仍有文件的记录；
    // 若候选记录的旧文件都还在：SubSection 相同视为重复 → 跳过，
    // SubSection 不同（同番号新分段如 CD2）→ 落到 insert 新增，而不是覆盖 CD1 的记录
    const candidates = list.filter(x =>
      x.Path !== it.filePath || (x.SubSection || '') !== (it.subSection || ''))
    let target = candidates.find(x => !this.fileExists(x.Path)) || null
    if (!target && !candidates.length && list.length) {
      // 同 path + 同 SubSection 但 size 不同：文件被原地替换（重编码），直接更新该记录
      target = list[0]
    }
    if (target) {
      try {
        this.ctx.metadataRepo.update(target.DataID, {
          Path: it.filePath,
          Size: it.fileSize,
          Hash: it.hash,
          LastScanDate: this.ctx.now,
          PathExist: 1,
        })
        if (it.subSection) {
          this.ctx.db.prepare('UPDATE metadata_video SET SubSection=? WHERE DataID=?')
            .run(it.subSection, target.DataID)
        }
        this.result.updated++
        it.reuseDataId = target.DataID
        this.result.updatedDataIds.push(target.DataID)
        // 给后续流程用：更新索引
        target.Path = it.filePath
        target.Size = it.fileSize
        target.SubSection = it.subSection
        return
      } catch (e) {
        console.warn('update vid match failed', e)
      }
    }
    // 所有候选记录的文件都还在且 SubSection 相同 → 纯重复，跳过
    if (candidates.some(x => (x.SubSection || '') === (it.subSection || ''))) {
      this.skip(it.filePath, NotImportReason.RepetitiveVID)
      return
    }

    // ④ 剩余 → insert
    const newId = this.insert(it)
    this.indexVID(nvid, {
      DataID: newId, Path: it.filePath, Size: it.fileSize, SubSection: it.subSection, VID: it.vid,
    })
    this.result.newAdded++
    this.result.newDataIds.push(newId)
  }

  // ============================================================
  // 无 VID 有 Hash：按 Hash 去重
  // ============================================================
  private writeWithHash(it: ParsedFile): void {
    const list = this.ctx.existingHashes.get(it.hash) || []

    // ① 同 Hash + 同 path → 跳过
    const samePath = list.find(x => x.Path === it.filePath)
    if (samePath) {
      this.skip(it.filePath, NotImportReason.RepetitiveVideo)
      return
    }

    // ② 同 Hash + 不同 path → update
    // 【移动文件场景】优先挑「旧文件已不在磁盘」的记录承接新路径；
    // 若所有记录的文件都还在（同内容复制了一份）→ 跳过，避免覆盖已有记录的路径
    const hashCandidates = list.filter(x => x.Path !== it.filePath)
    const hashTarget = hashCandidates.find(x => !this.fileExists(x.Path)) || null
    if (hashTarget) {
      try {
        this.ctx.metadataRepo.update(hashTarget.DataID, {
          Path: it.filePath, Size: it.fileSize,
          LastScanDate: this.ctx.now, PathExist: 1,
        })
        this.result.updated++
        it.reuseDataId = hashTarget.DataID
        this.result.updatedDataIds.push(hashTarget.DataID)
        hashTarget.Path = it.filePath
        return
      } catch {}
    }
    if (hashCandidates.length) {
      // 同内容的另一份副本（旧文件仍在磁盘）→ 重复
      this.skip(it.filePath, NotImportReason.RepetitiveVideo)
      return
    }
    const sameHash = list[0]
    if (sameHash) {
      // 同 path + 同 hash 但 size 不同：文件被原地替换，更新记录
      try {
        this.ctx.metadataRepo.update(sameHash.DataID, {
          Path: it.filePath, Size: it.fileSize,
          LastScanDate: this.ctx.now, PathExist: 1,
        })
        this.result.updated++
        it.reuseDataId = sameHash.DataID
        this.result.updatedDataIds.push(sameHash.DataID)
        sameHash.Path = it.filePath
        return
      } catch {}
    }

    // ③ insert
    const newId = this.insert(it)
    this.ctx.existingHashes.set(it.hash, [...(this.ctx.existingHashes.get(it.hash) || []), {
      DataID: newId, Path: it.filePath, Hash: it.hash,
    }])
    this.result.newAdded++
    this.result.newDataIds.push(newId)
  }

  // ============================================================
  // 无 VID 无 Hash：只按 path+size 查
  // ============================================================
  private writeWithoutVIDHash(it: ParsedFile): void {
    const samePathSize = this.ctx.metadataRepo.existsByPath(this.ctx.dbId, it.filePath)
    if (samePathSize) { this.result.skipped++; return }
    // 【移动兜底】Hash 计算失败的文件换个目录会被当新增，这里按「文件名+大小」
    // 匹配旧记录，且旧文件必须已不在磁盘（否则视为两份拷贝）→ 只更新路径
    try {
      const baseName = path.basename(it.filePath)
      const rows = this.ctx.db.prepare(
        `SELECT DataID, Path FROM metadata
          WHERE DBId=? AND Size=? AND ${HAS_PATH_SQL('')} AND Path<>?
          ORDER BY DataID LIMIT 50`
      ).all(this.ctx.dbId, it.fileSize, it.filePath) as { DataID: number; Path: string }[]
      const moved = rows.find(r => path.basename(r.Path) === baseName && !this.fileExists(r.Path))
      if (moved) {
        this.ctx.metadataRepo.update(moved.DataID, {
          Path: it.filePath, Size: it.fileSize, Hash: it.hash,
          LastScanDate: this.ctx.now, PathExist: 1,
        })
        this.result.updated++
        it.reuseDataId = moved.DataID
        this.result.updatedDataIds.push(moved.DataID)
        return
      }
    } catch { /* 兜底失败走新增 */ }
    const newId = this.insert(it)
    this.result.newAdded++
    this.result.newDataIds.push(newId)
  }

  // ============================================================
  // 公共小工具
  // ============================================================

  private skip(file: string, reason: NotImportReason): void {
    this.result.skipped++
    this.result.notImported.push({ file, reason })
  }

  private indexVID(nvid: string, row: ExistingVIDItem): void {
    this.ctx.existingVIDs.set(nvid, [...(this.ctx.existingVIDs.get(nvid) || []), row])
  }

  /** 安全封装 existsSync：单条磁盘检查失败不中断整个入库事务 */
  private fileExists(p: string): boolean {
    try { return !!p && fs.existsSync(p) } catch { return false }
  }

  private insert(it: ParsedFile): number {
    const newId = this.insertOne(it)
    this.postInsert(newId, it)
    return newId
  }

  private insertOne(it: ParsedFile): number {
    const meta: Partial<MetaData> = {
      DBId: this.ctx.dbId,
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
      FirstScanDate: this.ctx.now,
      LastScanDate: this.ctx.now,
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
    return this.ctx.metadataRepo.insert(meta, video)
  }

  /**
   * 入库后的附加操作（ScanTask.cs:662 AddTags + HandleActor）
   * - HD(1) / 中文(2) / 新加入(10000) 标签戳
   * - 演员名 split → actor_info + metadata_to_actor
   */
  private postInsert(dataId: number, it: ParsedFile): void {
    const tagIds: number[] = []
    if (it.isHDV) tagIds.push(1)     // common_tagstamp.TagID=1 HD
    if (it.isCHS) tagIds.push(2)     // common_tagstamp.TagID=2 中文
    tagIds.push(10000)               // 新加入
    try {
      for (const tid of tagIds) {
        this.ctx.db.prepare(`
          INSERT OR IGNORE INTO metadata_to_tagstamp (DataID, TagID) VALUES (?, ?)
        `).run(dataId, tid)
      }
    } catch {}

    // 从文件名提取演员名（ScanTask HandleActor：从目录/父文件夹名 + NFO；此处仅 best-effort 留字段）
    const actors = it.actorNamesInFile || []
    for (const aName of actors) {
      try {
        const actorId = this.ctx.actorRepo.getOrCreate(aName)
        this.ctx.db.prepare(`
          INSERT OR IGNORE INTO metadata_to_actor (DataID, ActorID) VALUES (?, ?)
        `).run(dataId, actorId)
      } catch {}
    }
  }
}
