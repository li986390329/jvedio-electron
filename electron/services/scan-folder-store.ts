/* ============================================================
   扫描目录历史（common_scan_folders）
   ------------------------------------------------------------
   原挂在 ScanService 里，与「文件枚举 / 解析 / 入库」混在一个 1255 行的类里。
   它只依赖 DBConnection，不碰任何 repo，是独立的一块 —— 单独拆出来后，
   ScanService 只保留同名委托方法，调用方（scan-manager / IPC）无需改动。

   表里的记录有两个来源：
     ① 真扫过一次（recordScanFolders 累加 ScanCount）
     ② 只在设置页勾了「自动扫描」（setFoldersAutoScan 直接 upsert 一条 ScanCount=0）
   两者必须共存，否则用户没扫描过就勾选的目录会丢。
   ============================================================ */
import * as fs from 'fs'
import { DBConnection } from '../db/connection'

/** 目录在磁盘上是否仍然存在（列表页要用它标灰失效目录） */
export function isExistingDir(p: string): boolean {
  try { return !!p && fs.existsSync(p) && fs.statSync(p).isDirectory() } catch { return false }
}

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

/** 扫描目录历史记录（已扫描过的文件夹） */
export function recordScanFolders(dbId: number, folders: string[]): void {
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
export function listScanFolders(dbId: number): ScanFolderRecord[] {
  try {
    const rows = DBConnection.getDatasDB().prepare(
      `SELECT Id,DBId,Folder,FirstScanDate,LastScanDate,ScanCount,VideoCount,FileCount,
              AutoScan,LastScanStatus,LastNewAdded,LastFileCount,LastDurationMs
       FROM common_scan_folders WHERE DBId=? ORDER BY LastScanDate DESC`
    ).all(dbId) as ScanFolderRecord[]
    for (const r of rows) {
      try { (r as any).Exists = isExistingDir(r.Folder) } catch { (r as any).Exists = false }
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
export function setFoldersAutoScan(dbId: number, folders: string[], auto: boolean): number {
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
export function listAutoScanFolders(dbId?: number): AutoScanGroup[] {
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
export function updateScanFolderStats(dbId: number, folders: string[], stats: {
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
export function removeScanFolder(dbId: number, folder: string): void {
  try {
    DBConnection.getDatasDB().prepare('DELETE FROM common_scan_folders WHERE DBId=? AND Folder=?').run(dbId, folder)
  } catch { /* ignore */ }
}
