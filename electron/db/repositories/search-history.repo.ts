// search-history.repo：common_search_histories（搜索历史）
import type Database from 'better-sqlite3'
import type { SearchHistory } from '../../../src/types/common'

const FIELDS = `ID,SearchMode,SearchField,SearchValue,CreateYear,CreateMonth,CreateDay,ExtraInfo,CreateDate,UpdateDate`

export class SearchHistoryRepo {
  constructor(private db: Database.Database) {}

  /** 最近搜索（按 SearchMode + SearchField 过滤） */
  recent(searchMode?: number, searchField?: string, limit = 20): SearchHistory[] {
    const where: string[] = []; const args: any[] = []
    if (searchMode !== undefined) { where.push('SearchMode=?'); args.push(searchMode) }
    if (searchField) { where.push('SearchField=?'); args.push(searchField) }
    const ws = where.length ? `WHERE ${where.join(' AND ')}` : ''
    return this.db.prepare(`SELECT ${FIELDS} FROM common_search_histories ${ws} ORDER BY ID DESC LIMIT ?`)
      .all(...args, limit) as SearchHistory[]
  }
  insert(h: Partial<SearchHistory>): number {
    const now = new Date()
    const info = this.db.prepare(`
      INSERT INTO common_search_histories (SearchMode,SearchField,SearchValue,CreateYear,CreateMonth,CreateDay,ExtraInfo)
      VALUES (@SearchMode,@SearchField,@SearchValue,@CreateYear,@CreateMonth,@CreateDay,@ExtraInfo)
    `).run({
      SearchMode: h.SearchMode ?? 0, SearchField: h.SearchField ?? '', SearchValue: h.SearchValue ?? '',
      CreateYear: h.CreateYear ?? now.getFullYear(),
      CreateMonth: h.CreateMonth ?? (now.getMonth() + 1),
      CreateDay: h.CreateDay ?? now.getDate(),
      ExtraInfo: h.ExtraInfo ?? '',
    })
    return Number(info.lastInsertRowid)
  }
  /** 清空当前用户/模式下历史 */
  clear(searchMode?: number, searchField?: string): void {
    let sql = `DELETE FROM common_search_histories`
    const where: string[] = []; const args: any[] = []
    if (searchMode !== undefined) { where.push('SearchMode=?'); args.push(searchMode) }
    if (searchField) { where.push('SearchField=?'); args.push(searchField) }
    if (where.length) sql += ` WHERE ${where.join(' AND ')}`
    this.db.prepare(sql).run(...args)
  }
  deleteById(id: number): void {
    this.db.prepare(`DELETE FROM common_search_histories WHERE ID=?`).run(id)
  }
}
