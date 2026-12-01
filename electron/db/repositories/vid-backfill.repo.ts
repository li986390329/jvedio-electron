// vid-backfill.repo：历史「有番号但 VID 为空」记录的回填专用 SQL
// ----------------------------------------------------------------------------
// 背景：旧 parseVID 的分隔符只容忍一个字符，`MIAB- 142- C.mp4` 这类
// 「连字符 + 空格」文件名解析为空，记录以无 VID 入库；重扫时 writer 只更新
// 路径/大小，VID 依旧为空，扫描新增的 HAS_VID_SQL 于是永远排除它们。
// 这里集中承载回填所需的 SQL（electron/db/** 是裸 SQL 的合法住所）。
import type Database from 'better-sqlite3'
import { HAS_PATH_SQL } from '../video-scope'

export interface BlankVidCandidate {
  DataID: number
  Path: string
}

export class VidBackfillRepo {
  constructor(private db: Database.Database) {}

  /** 库内有本地路径、但 VID 为空的记录（按 DataID 去重，含无 metadata_video 行的情况） */
  listCandidates(dbId: number): BlankVidCandidate[] {
    return this.db.prepare(`
      SELECT m.DataID, m.Path FROM metadata m
      LEFT JOIN metadata_video v ON v.DataID=m.DataID
      WHERE m.DBId=@dbId AND ${HAS_PATH_SQL('m')}
        AND (v.VID IS NULL OR v.VID='')
      GROUP BY m.DataID
    `).all({ dbId }) as BlankVidCandidate[]
  }

  /** 该 DataID 下一条空 VID 子行（有则 UPDATE，无则 INSERT） */
  findBlankRow(dataId: number): { MVID: number } | undefined {
    return this.db.prepare("SELECT MVID FROM metadata_video WHERE DataID=? AND (VID IS NULL OR VID='') LIMIT 1")
      .get(dataId) as { MVID: number } | undefined
  }

  /** 同一 DataID 是否已有该 VID（防重复写、防 UNIQUE(DataID,VID) 冲突） */
  hasVid(dataId: number, vid: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM metadata_video WHERE DataID=? AND VID=? LIMIT 1').get(dataId, vid)
  }

  /** 该番号是否已被别的 DataID 占用（避免制造同番号重复记录） */
  takenByOther(dataId: number, vid: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM metadata_video WHERE VID=? AND DataID<>? LIMIT 1').get(vid, dataId)
  }

  setVid(mvid: number, vid: string, videoType: number): void {
    this.db.prepare('UPDATE metadata_video SET VID=?, VideoType=? WHERE MVID=?').run(vid, videoType, mvid)
  }

  insertVid(dataId: number, vid: string, videoType: number): void {
    this.db.prepare('INSERT INTO metadata_video (DataID, VID, VideoType) VALUES (?, ?, ?)').run(dataId, vid, videoType)
  }
}
