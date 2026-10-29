/* ============================================================
   发现栏目 · 本地库比对（番号 → DataID / 本地封面）
   ------------------------------------------------------------
   原先是 DiscoveryService 的私有方法 lookupLibraryByVids + 模块内的
   localCoverFrom，只有「榜单」和「详情」两处能用。
   新增的「意向收藏」也要判断「收藏的远程片子后来是不是入库了」，
   再让它去 import discovery-service 会把 HttpClient / downloadService
   那一坨都拖进来 —— 所以把这两段抽成独立的叶子模块（只依赖 DBConnection）。

   【番号比对的坑】同一个番号在不同来源里写法不一致：
     站上 ABC-123，本地库可能存成 ABC123（或反过来）。
   只按原字符串精确比对会漏判 —— 表现为「其实库里有，页面却说没收录」。
   这里用「大写 + 去连字符/下划线/空格」的宽松键做二级匹配。
   ============================================================ */
import * as fs from 'fs'
import { DBConnection } from '../db/connection'
import { ACTOR_AVATAR_COLUMNS, actorSelect } from '../db/actor-columns'

/** 一条命中结果 */
export interface LibraryHit {
  dataId: number
  localCoverPath: string
  /** 实际存命中的番号（可能与入参大小写/连字符写法不同，UI 可据此提示） */
  vid?: string
}

/**
 * 宽松番号键：大写 + 去掉连字符 / 下划线 / 空格。
 * ABC-123、abc123、ABC 123 → ABC123
 */
export function vidLooseKey(vid: string): string {
  return String(vid || '').toUpperCase().replace(/[\s\-_]/g, '')
}

/**
 * 批量查询本地库：给定番号清单，返回「精确番号」→ 命中结果。
 *
 * 两级键都塞进同一个 Map：
 *   - 精确键：`ABC-123`（调用方原样 uppercase）
 *   - 宽松键：`#ABC123`（带前缀，避免和精确键撞车）
 * 调用方用 `findLibraryHit(map, vid)` 取值，不关心内部键。
 */
export function lookupLibraryByVids(vids: string[]): Map<string, LibraryHit> {
  const out = new Map<string, LibraryHit>()
  const list = (vids || []).map(v => String(v || '').trim()).filter(Boolean)
  if (!list.length) return out

  // 查询候选：原番号 + 宽松番号（站上带杠、库里无杠时靠它命中）
  const cands: string[] = []
  for (const v of list) {
    cands.push(v.toUpperCase())
    const loose = vidLooseKey(v)
    if (loose) cands.push(loose)
  }
  const uniq = [...new Set(cands)]
  if (!uniq.length) return out

  try {
    const db = DBConnection.getDatasDB()
    const ph = uniq.map(() => '?').join(',')
    const rows = db.prepare(`
      SELECT v.VID AS VID, m.DataID AS DataID, v.ImageUrls AS ImageUrls
      FROM metadata_video v INNER JOIN metadata m ON m.DataID=v.DataID
      WHERE m.DataType=0
        AND (UPPER(v.VID) IN (${ph})
             OR REPLACE(REPLACE(REPLACE(UPPER(v.VID),'-',''),'_',''),' ','') IN (${ph}))
    `).all(...uniq, ...uniq) as { VID: string; DataID: number; ImageUrls?: string }[]

    for (const r of rows) {
      const vid = String(r.VID || '').trim()
      const hit: LibraryHit = {
        dataId: Number(r.DataID) || 0,
        localCoverPath: localCoverFrom(r.ImageUrls),
        vid,
      }
      const exact = vid.toUpperCase()
      if (exact && !out.has(exact)) out.set(exact, hit)
      const loose = '#' + vidLooseKey(vid)
      if (!out.has(loose)) out.set(loose, hit)
    }
  } catch (e: any) {
    console.warn('[discovery-library] 本地命中查询失败：', e?.message || e)
  }
  return out
}

/** 按番号取一条命中：先精确后宽松 */
export function findLibraryHit(map: Map<string, LibraryHit>, vid: string): LibraryHit | null {
  if (!vid) return null
  return map.get(String(vid).trim().toUpperCase()) || map.get('#' + vidLooseKey(vid)) || null
}

/**
 * 宽松演员名键：去空白（含全角空格/制表符）+ 全角字母数字转半角 + 大小写统一。
 *
 * 【为什么要它】榜单上的写法来自站点 HTML，和本地库里手改过的名字常常差一个空格
 * 或全半角（「三上 悠亚」/「三上悠亜」），精确比对会判成「本地没这个人」，
 * 于是详情里的演员项既不显示「已收录」、也不给跳转。
 */
export function actorNameKey(name: string): string {
  return String(name || '')
    // 全角 → 半角（！～ 区间）：ﾞ 之类半角浊点不在范围内，忽略
    .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\s+/g, '')
    .toUpperCase()
}

/**
 * 按演员名在本地演员库里找人：先精确（NOCASE），再宽松（去空白/全半角）。
 * @returns `null` 表示库里没有这个人
 */
export function lookupActorByName(name: string): {
  actorId: number; actorName: string; imagePath: string; imageUrl: string;
  matchedBy: 'exact' | 'loose';
} | null {
  const n = String(name || '').trim()
  if (!n) return null
  try {
    const db = DBConnection.getDatasDB()
    type ActorRow = {
      ActorID: number; ActorName: string; ImagePath?: string; ImageUrl?: string;
    } | undefined
    const row = db.prepare(
      `SELECT ${actorSelect(ACTOR_AVATAR_COLUMNS)} FROM actor_info
       WHERE ActorName=? COLLATE NOCASE LIMIT 1`,
    ).get(n) as ActorRow
    if (row) {
      return {
        actorId: Number(row.ActorID) || 0,
        actorName: String(row.ActorName || n),
        imagePath: String(row.ImagePath || ''),
        imageUrl: String(row.ImageUrl || ''),
        matchedBy: 'exact',
      }
    }
    const loose = db.prepare(
      `SELECT ${actorSelect(ACTOR_AVATAR_COLUMNS)} FROM actor_info
       WHERE REPLACE(REPLACE(REPLACE(REPLACE(ActorName, ' ', ''), '\u3000', ''), CHAR(9), ''), CHAR(10), '') = ? COLLATE NOCASE
       LIMIT 1`,
    ).get(actorNameKey(n)) as ActorRow
    if (loose) {
      return {
        actorId: Number(loose.ActorID) || 0,
        actorName: String(loose.ActorName || n),
        imagePath: String(loose.ImagePath || ''),
        imageUrl: String(loose.ImageUrl || ''),
        matchedBy: 'loose',
      }
    }
  } catch (e: any) {
    console.warn('[discovery-library] 演员查询失败：', e?.message || e)
  }
  return null
}

/**
 * 从 ImageUrls(JSON) 里取**本地大图**路径。
 * 只认已落盘的本地图：远程被墙时用它才不会裂，文件不在就当没有 ——
 * 少了 existsSync 这步，封面会拿着一个不存在的路径反复走降级。
 */
export function localCoverFrom(imageUrls?: string): string {
  try {
    const o = JSON.parse(imageUrls || '{}')
    const local = String(o?.bigimage_local || '').trim()
    return local && fs.existsSync(local) ? local : ''
  } catch {
    return '' // ImageUrls 非法 JSON 时按「无本地图」处理
  }
}
