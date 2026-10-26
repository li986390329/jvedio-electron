/* ============================================================
   重复记录检测 + 本地文件校验
   ------------------------------------------------------------
   原挂在 ScanService 里（同一部影片在库里留下多条记录、或记录还指着已经
   被删掉的文件，都由这里处理）。它只依赖 DBConnection，与「扫描入库」本身
   没有耦合，拆出来后 ScanService 只保留同名委托，调用方无需改动。

   两条独立线索：
     ① 同 VID（番号）下存在多个不同本地路径 → 大概率是同一部片的多个副本
     ② 同 Hash → 覆盖「无番号影片」与「同文件不同番号」
   两条都要先做 SQL 聚合再拉候选行，避免大库全表加载。
   ============================================================ */
import * as fs from 'fs'
import { DBConnection } from '../db/connection'
import { HAS_PATH_SQL, HAS_VID_SQL } from '../db/video-scope'
import { normalizeVID } from '../utils/vid-parser'
import { AppDatabasesRepo } from '../db/repositories/app-databases.repo'

/** 安全封装 existsSync，避免单条异常中断批量校验 */
function safeExists(p: string): boolean {
  try { return !!p && fs.existsSync(p) } catch { return false }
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

/**
 * 查重：把「同一个 VID（番号）或同一文件 Hash」下、存在多个不同本地路径的影片聚合成
 * 「重复记录」候选组，供扫描任务里展示并让用户选择保留哪一个。
 * - 文件存在的候选会标注 fileExists（这就是「检查旧文件是否存在」）；
 * - keepDataId 给出默认建议：文件仍存在的里挑体积最大的，若都不存在则取第一个。
 */
export function findDuplicateGroups(dbId: number): DuplicateGroup[] {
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
      WHERE m.DBId=? AND ${HAS_VID_SQL('v')} AND ${HAS_PATH_SQL('m')}
      GROUP BY v.VID HAVING pc >= 2
    `).all(dbId) as { grp: string; pc: number }[]
    for (const vg of vidGroups) {
      const key = 'vid:' + normalizeVID(vg.grp)
      const rows = db.prepare(`
        SELECT m.DataID, m.Path, m.Size, m.Hash, v.VID
        FROM metadata m INNER JOIN metadata_video v ON v.DataID=m.DataID
        WHERE m.DBId=? AND v.VID=? AND ${HAS_PATH_SQL('m')}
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
      WHERE DBId=? AND Hash IS NOT NULL AND Hash<>'' AND ${HAS_PATH_SQL('')}
      GROUP BY Hash HAVING pc >= 2 OR dc >= 2
    `).all(dbId) as { grp: string; dc: number; pc: number }[]
    for (const hg of hashGroups) {
      const key = 'hash:' + hg.grp
      const rows = db.prepare(`
        SELECT DataID, Path, Size, Hash FROM metadata
        WHERE DBId=? AND Hash=? AND ${HAS_PATH_SQL('')}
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
export function resolveDuplicate(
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
export function resolveDuplicates(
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
export function verifyLocalFiles(dbId: number): { checked: number; exist: number; missing: number; recovered: number } {
  const db = DBConnection.getDatasDB()
  const rows = db.prepare(
    `SELECT DataID, Path, PathExist FROM metadata WHERE DBId=? AND ${HAS_PATH_SQL('')}`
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
export function clearMissingPaths(dbId: number): { checked: number; missing: number; cleared: number } {
  const db = DBConnection.getDatasDB()
  const rows = db.prepare(
    `SELECT DataID, Path FROM metadata WHERE DBId=? AND ${HAS_PATH_SQL('')}`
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
