/* ============================================================
   duplicate-service.ts —— 重复影片检测
   ------------------------------------------------------------
   重复有两种来源：
     1. 同一番号（VID）被导入多次 —— 例如不同目录各有一份、或分段被拆开导入
     2. 文件内容相同（Hash 一致）但 VID 没识别出来
   检测策略：先用 VID 分组；没进组的再按 Hash 分组。只返回条目数 >1 的组。
   本服务只做「查」，删除/合并复用既有的 videoOps:deleteInfo / deleteFile，
   避免在两处维护删除逻辑。
   ============================================================ */
import { DBConnection } from '../db/connection';
import { VALID_VIDEO_SQL } from '../db/video-scope';
import { logService } from './log-service';

export interface DuplicateItem {
  DataID: number;
  DBId: number;
  Title: string;
  Path: string;
  Size: number;
  Hash: string;
  VID: string;
  /** 该条是否已刮削（有标题即视为已刮削，用于推荐保留哪一条） */
  Scraped: boolean;
}

export interface DuplicateGroup {
  /** 分组依据的值（番号或 Hash） */
  key: string;
  reason: 'vid' | 'hash';
  items: DuplicateItem[];
  /** 组内总占用字节 */
  totalSize: number;
}

/** 查询出的原始行（metadata + 首个 VID） */
export interface DuplicateRow {
  DataID: number; DBId: number; Title: string; Path: string;
  Size: number; Hash: string; VID: string | null;
}

/**
 * 纯函数：把原始行按「番号 → 再按 Hash」的规则分组，只保留条目数 >1 的组。
 * 单独抽出来是为了可测试（不依赖 DB / electron）。
 */
export function groupDuplicates(
  rows: DuplicateRow[],
  mode: 'vid' | 'hash' | 'both' = 'both',
): DuplicateGroup[] {
  const toItem = (r: DuplicateRow): DuplicateItem => ({
    DataID: Number(r.DataID) || 0,
    DBId: Number(r.DBId) || 0,
    Title: String(r.Title || ''),
    Path: String(r.Path || ''),
    Size: Number(r.Size) || 0,
    Hash: String(r.Hash || ''),
    VID: String(r.VID || ''),
    Scraped: !!String(r.Title || '').trim(),
  });

  const groups: DuplicateGroup[] = [];
  const used = new Set<number>();

  const pushGroup = (key: string, reason: 'vid' | 'hash', items: DuplicateItem[]): void => {
    if (items.length < 2) return;
    // 组内排序：已刮削的优先，其次体积大的优先（便于默认保留第一条）
    items.sort((a, b) => (Number(b.Scraped) - Number(a.Scraped)) || (b.Size - a.Size));
    groups.push({
      key, reason, items,
      totalSize: items.reduce((s, it) => s + it.Size, 0),
    });
    for (const it of items) used.add(it.DataID);
  };

  if (mode === 'vid' || mode === 'both') {
    const byVid = new Map<string, DuplicateItem[]>();
    for (const r of rows) {
      const vid = String(r.VID || '').trim().toUpperCase();
      if (!vid) continue;
      const arr = byVid.get(vid) || [];
      arr.push(toItem(r));
      byVid.set(vid, arr);
    }
    for (const [vid, arr] of byVid) pushGroup(vid, 'vid', arr);
  }

  if (mode === 'hash' || mode === 'both') {
    const byHash = new Map<string, DuplicateItem[]>();
    for (const r of rows) {
      if (used.has(Number(r.DataID) || 0)) continue;     // 已在番号组里出现过
      const h = String(r.Hash || '').trim();
      if (!h) continue;
      const arr = byHash.get(h) || [];
      arr.push(toItem(r));
      byHash.set(h, arr);
    }
    for (const [h, arr] of byHash) pushGroup(h, 'hash', arr);
  }

  // 组大、体积大的排前面
  groups.sort((a, b) => (b.items.length - a.items.length) || (b.totalSize - a.totalSize));
  return groups;
}

/**
 * 查找库内重复影片。
 * @param dbId 库 ID
 * @param mode 'vid' 只按番号 / 'hash' 只按 Hash / 'both' 两者都查（默认）
 */
export function findDuplicates(dbId: number, mode: 'vid' | 'hash' | 'both' = 'both'): DuplicateGroup[] {
  const db = DBConnection.getDatasDB();
  const rows = db.prepare(`
    SELECT m.DataID AS DataID, m.DBId AS DBId, m.Title AS Title, m.Path AS Path,
           m.Size AS Size, m.Hash AS Hash,
           (SELECT v.VID FROM metadata_video v WHERE v.DataID = m.DataID LIMIT 1) AS VID
      FROM metadata m
     WHERE m.DBId = ? AND ${VALID_VIDEO_SQL('m')}
  `).all(dbId) as DuplicateRow[];

  const groups = groupDuplicates(rows, mode);
  logService.info('Duplicate', `查重完成：dbId=${dbId} mode=${mode} 共 ${groups.length} 组`);
  return groups;
}
