// association.repo：common_association（关联：同演员续作等，邻接表 BFS）
// 来源：Mapper/Common/AssociationMapper.cs - InitAdjacencyList + GetAssociationDatas
import type Database from 'better-sqlite3'
import type { Association } from '../../../src/types/common'

const FIELDS = `AID,MainDataID,SubDataID,AssociationType,CreateDate,UpdateDate`

export class AssociationRepo {
  constructor(private db: Database.Database) {}

  listByMain(mainDataId: number, associationType?: number): Association[] {
    let sql = `SELECT ${FIELDS} FROM common_association WHERE MainDataID=?`
    const args: any[] = [mainDataId]
    if (associationType !== undefined) { sql += ' AND AssociationType=?'; args.push(associationType) }
    return this.db.prepare(sql).all(...args) as Association[]
  }
  listBySub(subDataId: number, associationType?: number): Association[] {
    let sql = `SELECT ${FIELDS} FROM common_association WHERE SubDataID=?`
    const args: any[] = [subDataId]
    if (associationType !== undefined) { sql += ' AND AssociationType=?'; args.push(associationType) }
    return this.db.prepare(sql).all(...args) as Association[]
  }
  link(mainDataId: number, subDataId: number, associationType = 0): void {
    if (mainDataId === subDataId) return
    // 正反都插一份（对称），方便 listByMain 查全
    this.db.prepare(`INSERT OR IGNORE INTO common_association (MainDataID,SubDataID,AssociationType) VALUES (?,?,?)`)
      .run(mainDataId, subDataId, associationType)
    this.db.prepare(`INSERT OR IGNORE INTO common_association (MainDataID,SubDataID,AssociationType) VALUES (?,?,?)`)
      .run(subDataId, mainDataId, associationType)
  }
  unlink(mainDataId: number, subDataId: number, associationType = 0): void {
    this.db.prepare(`DELETE FROM common_association WHERE MainDataID=? AND SubDataID=? AND AssociationType=?`)
      .run(mainDataId, subDataId, associationType)
    this.db.prepare(`DELETE FROM common_association WHERE MainDataID=? AND SubDataID=? AND AssociationType=?`)
      .run(subDataId, mainDataId, associationType)
  }
  /** BFS 广度遍历，返回关联的所有 DataID（按深度扩散，限制最大跳数避免死循环） */
  getAssociationDatas(dataId: number, associationType = 0, maxHop = 3): number[] {
    const visited = new Set<number>([dataId])
    let frontier: number[] = [dataId]
    const result: number[] = []
    for (let hop = 0; hop < maxHop && frontier.length; hop++) {
      const ph = frontier.map(() => '?').join(',')
      const next = new Set<number>()
      const rows = this.db.prepare(`
        SELECT SubDataID FROM common_association
        WHERE MainDataID IN (${ph}) AND AssociationType=?
      `).all(...frontier, associationType) as { SubDataID: number }[]
      for (const r of rows) {
        if (!visited.has(r.SubDataID)) {
          visited.add(r.SubDataID)
          next.add(r.SubDataID)
          result.push(r.SubDataID)
        }
      }
      frontier = [...next]
    }
    return result
  }
  deleteByDataIDs(dataIds: number[]): void {
    if (!dataIds.length) return
    const ph = dataIds.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM common_association WHERE MainDataID IN (${ph}) OR SubDataID IN (${ph})`).run(...dataIds, ...dataIds)
  }
}
