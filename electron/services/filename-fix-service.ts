/* ============================================================
   FilenameFixService —— 本地文件名与番号（VID）不一致的批量修正

   背景：下载站/网盘来的文件常带前缀后缀，例如
         `489155.com@NMSL-033.mp4`、`107EMOI-040.mp4`、`092113-437-carib.mp4`，
   而库里已经正确识别出 VID（NMSL-033 / EMOI-040 / 092113-437）。
   本服务负责把这类「文件名 ≠ 番号」的条目挑出来，
   生成规范名「VID + 分段后缀 + 原扩展名」，并可批量改名 + 同步库内地址。

   注意：影片本地路径列在 **metadata.Path**（metadata_video 没有 Path 列）。
   ============================================================ */
import * as path from 'path'
import * as fs from 'fs'
import { DBConnection } from '../db/connection'
import { HAS_PATH_SQL, HAS_VID_SQL, NOT_OFFLINE_SQL } from '../db/video-scope'
import { detectSubsection } from './rename-service'

/** 一条待修正记录 */
export interface FilenameFixItem {
  dataId: number
  dbId: number
  /** 库内已识别的番号 */
  vid: string
  /** 库内标题（真实刮削过的证据：标题存在且不等于番号本身） */
  title: string
  /** 分段后缀，如 '-3' / '_1'；无分段为空串 */
  sub: string
  oldPath: string
  /** 当前文件名（含扩展名） */
  oldName: string
  /** 规范文件名（含扩展名） */
  newName: string
  newPath: string
  dir: string
  ext: string
  /**
   * ok=可修正；skip=已经是规范名；
   * unverified=未刮削（无真实标题），番号本身不可信，不提供修正；
   * error=无法处理（见 reason）
   */
  status: 'ok' | 'skip' | 'unverified' | 'error'
  reason?: string
}

/** 一条执行结果 */
export interface FilenameFixResult {
  dataId: number
  ok: boolean
  oldPath: string
  newPath: string
  error?: string
}

/** 归一化：忽略大小写与 - _ 空格等分隔差异（ABC-123 与 abc123 视为同名） */
function norm(s: string): string {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/**
 * 扫描「文件名与 VID 不一致」的影片
 * @param dbId 限定库；不传则扫全部库
 */
export function scanFilenameIssues(dbId?: number): FilenameFixItem[] {
  const db = DBConnection.getDatasDB()
  const where = [
    'm.DataType=0',
    HAS_PATH_SQL('m'),
    HAS_VID_SQL('v'),
    // 外接磁盘已拔掉的先不处理（文件根本读不到）
    NOT_OFFLINE_SQL('m'),
  ]
  const args: any[] = []
  if (typeof dbId === 'number' && dbId > 0) {
    where.push('m.DBId=?')
    args.push(dbId)
  }
  const sql = `SELECT m.DataID, m.DBId, m.Path, m.Title, v.VID, v.SubSection
    FROM metadata m
    INNER JOIN metadata_video v ON v.DataID=m.DataID
    WHERE ${where.join(' AND ')}
    ORDER BY m.DataID DESC`

  let rows: any[] = []
  try {
    rows = args.length
      ? (db.prepare(sql).all(...args) as any[])
      : (db.prepare(sql).all() as any[])
  } catch {
    return []
  }

  const out: FilenameFixItem[] = []
  for (const r of rows) {
    const oldPath = String(r.Path || '')
    const vid = String(r.VID || '').trim()
    const dir = path.dirname(oldPath)
    const ext = path.extname(oldPath)
    const base = path.basename(oldPath, ext)
    // 分段后缀：优先用库里记录的，没有再从文件名尾部识别（-cd1 / _2 / hd3 …）
    const sub = String(r.SubSection || '').trim() || detectSubsection(base)
    const expectedBase = `${vid}${sub}`
    const item: FilenameFixItem = {
      dataId: Number(r.DataID),
      dbId: Number(r.DBId),
      vid,
      title: '',
      sub,
      oldPath,
      oldName: path.basename(oldPath),
      newName: expectedBase + ext,
      newPath: path.join(dir, expectedBase + ext),
      dir,
      ext,
      status: 'ok',
    }

    // 【校验层】只有真正刮削过（有真实标题）的影片才提供修正。
    // 光凭文件名匹配出一个 VID 并不代表番号正确 —— 扫描出来的垃圾信息常常被匹配到
    // 似是而非的番号。没有真实标题说明这条从未刮削成功，用它去改名风险太大，一律跳过。
    const title = String(r.Title || '').trim()
    const hasTitle = title !== '' && norm(title) !== norm(vid)
    item.title = title

    if (!vid) {
      item.status = 'error'
      item.reason = '无番号'
    } else if (!fs.existsSync(oldPath)) {
      item.status = 'error'
      item.reason = '文件不存在'
    } else if (!hasTitle) {
      // 【校验层】未刮削的一律不提供修正
      item.status = 'unverified'
      item.reason = title ? '标题仍是番号（未刮削）' : '无标题（未刮削）'
    } else if (norm(base) === norm(expectedBase)) {
      // 已经是规范名（仅大小写/分隔符不同的也算一致）
      item.status = 'skip'
      item.reason = '已规范'
    } else if (fs.existsSync(item.newPath)) {
      item.status = 'error'
      item.reason = '目标文件已存在'
    }
    out.push(item)
  }
  return out
}

/**
 * 批量执行改名：改本地文件 + 同步更新库内 metadata.Path
 * （顺带把同名 .nfo 一起改名，行为与 rename.ipc 保持一致）
 */
export function applyFilenameFix(
  items: { dataId: number; oldPath: string; newPath: string }[],
): FilenameFixResult[] {
  const db = DBConnection.getDatasDB()
  const out: FilenameFixResult[] = []
  const upd = db.prepare(
    `UPDATE metadata SET Path=?, PathExist=1,
       UpdateDate=STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')
     WHERE DataID=?`,
  )

  for (const it of (items || [])) {
    const res: FilenameFixResult = {
      dataId: Number(it.dataId),
      ok: false,
      oldPath: it.oldPath,
      newPath: it.newPath,
    }
    try {
      if (!it.oldPath || !it.newPath) { res.error = '路径为空'; out.push(res); continue }
      if (it.oldPath === it.newPath) { res.ok = true; out.push(res); continue }
      if (!fs.existsSync(it.oldPath)) { res.error = '源文件不存在'; out.push(res); continue }
      if (fs.existsSync(it.newPath)) { res.error = '目标文件已存在'; out.push(res); continue }

      const dir = path.dirname(it.newPath)
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      fs.renameSync(it.oldPath, it.newPath)

      const id = Number(it.dataId)
      if (!isNaN(id)) upd.run(it.newPath, id)

      // 同名 .nfo 一并改名
      try {
        const oldExt = path.extname(it.oldPath)
        const newExt = path.extname(it.newPath)
        const oldNfo = it.oldPath.replace(new RegExp(`\\${oldExt}$`), '.nfo')
        const newNfo = it.newPath.replace(new RegExp(`\\${newExt}$`), '.nfo')
        if (fs.existsSync(oldNfo) && !fs.existsSync(newNfo)) fs.renameSync(oldNfo, newNfo)
      } catch { /* nfo 改名失败不影响主流程 */ }

      res.ok = true
    } catch (e: any) {
      res.error = String(e?.message || e)
    }
    out.push(res)
  }
  return out
}
