// translation.repo：common_translations + metadata_to_translation（翻译缓存）
import type Database from 'better-sqlite3'
import type { Translation } from '../../../src/types/common'

const FIELDS = `TranslationID,SourceLang,TargetLang,SourceText,TargetText,Platform,CreateDate,UpdateDate`

export class TranslationRepo {
  constructor(private db: Database.Database) {}

  /** 查找缓存翻译（按 SourceLang/TargetLang/SourceText + Platform，不区分平台也能命中） */
  findCached(sourceText: string, from: string, to: string, platform?: string): Translation | undefined {
    if (platform) {
      return this.db.prepare(`SELECT ${FIELDS} FROM common_translations WHERE SourceText=? AND SourceLang=? AND TargetLang=? AND Platform=? LIMIT 1`)
        .get(sourceText, from, to, platform) as Translation | undefined
    }
    return this.db.prepare(`SELECT ${FIELDS} FROM common_translations WHERE SourceText=? AND SourceLang=? AND TargetLang=? LIMIT 1`)
      .get(sourceText, from, to) as Translation | undefined
  }
  insert(t: Partial<Translation>): number {
    const info = this.db.prepare(`
      INSERT INTO common_translations (SourceLang,TargetLang,SourceText,TargetText,Platform)
      VALUES (@SourceLang,@TargetLang,@SourceText,@TargetText,@Platform)
    `).run({
      SourceLang: t.SourceLang ?? '', TargetLang: t.TargetLang ?? '', SourceText: t.SourceText ?? '',
      TargetText: t.TargetText ?? '', Platform: t.Platform ?? '',
    })
    return Number(info.lastInsertRowid)
  }
  /** 关联到字段：如 metadata DataID=123 的 Plot 字段使用翻译 456 */
  linkField(dataId: number, fieldType: string, translationId: number): void {
    this.db.prepare(`INSERT OR IGNORE INTO metadata_to_translation (DataID,FieldType,TranslationID) VALUES (?,?,?)`)
      .run(dataId, fieldType, translationId)
  }
  unlinkField(dataId: number, fieldType: string, translationId: number): void {
    this.db.prepare(`DELETE FROM metadata_to_translation WHERE DataID=? AND FieldType=? AND TranslationID=?`)
      .run(dataId, fieldType, translationId)
  }
  listByField(dataId: number, fieldType: string): Translation[] {
    return this.db.prepare(`
      SELECT t.* FROM common_translations t
      INNER JOIN metadata_to_translation m2t ON m2t.TranslationID=t.TranslationID
      WHERE m2t.DataID=? AND m2t.FieldType=? ORDER BY t.TranslationID ASC
    `).all(dataId, fieldType) as Translation[]
  }
  deleteByDataIDs(dataIds: number[]): void {
    if (!dataIds.length) return
    const ph = dataIds.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM metadata_to_translation WHERE DataID IN (${ph})`).run(...dataIds)
  }
}
