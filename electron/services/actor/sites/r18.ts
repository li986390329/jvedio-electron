// R18 演员源：复用本地 r18 PostgreSQL 镜像的 derived_actress 表。
//
// r18 在 amane / 影片爬虫里是「影片元数据源」，本文件把它也接入「演员信息源」体系——
// 本地镜像有 10 万+ 演员（name_romaji/kanji/kana + image_url），可直接按名反查演员头像，
// 作为 gFriends 头像源的本地兜底（gFriends 走 GitHub 源，本机镜像零网络依赖、命中稳定）。
//
// 与影片爬虫共用 R18Config：R18 未启用 / 未配置时优雅返回 null，不影响其它演员源。
import { BaseActorSource } from '../source'
import { ActorGender, type ActorFetchContext, type ActorMetadata, type ActorSourceProfile } from '../types'
import { getR18Database, getR18Config } from '../../r18'
import { logService } from '../../log-service'

/** 演员头像相对路径 → DMM CDN（与影片 jacket 同源；裸文件名补 mono/actjpgs，已含 http 则原样） */
function actressImageUrl(path?: string | null): string | undefined {
  if (!path) return undefined
  const s = String(path).trim()
  if (/^https?:\/\//i.test(s)) return s
  return `https://pics.dmm.co.jp/mono/actjpgs/${s}`
}

export class R18ActorSource extends BaseActorSource {
  readonly profile: ActorSourceProfile = {
    name: 'r18',
    baseUrl: 'postgres://r18_db',
    capabilities: ['image', 'profile'],
    genders: [ActorGender.Female],
  }

  constructor(ctx?: ActorFetchContext) {
    super(ctx)
  }

  /** 按名查 r18 镜像演员表；未启用/未命中返回 null */
  override async fetch(name: string): Promise<ActorMetadata | null> {
    const cfg = getR18Config()
    if (!cfg.Enabled) {
      logService.debug('ActorSource', '[r18] 数据源未启用，跳过')
      return null
    }
    const db = getR18Database()
    if (!db) {
      logService.debug('ActorSource', '[r18] 未连接，跳过')
      return null
    }
    try {
      const p = await db.repository().findActressByName(name)
      if (!p) {
        logService.debug('ActorSource', `[r18] 未命中 name=${name}`)
        return null
      }
      const bestName = p.name_kanji || p.name_romaji || p.name_kana || name
      const aliases = [p.name_romaji, p.name_kanji, p.name_kana].filter(Boolean) as string[]
      const img = actressImageUrl(p.image_url)
      return {
        name: bestName,
        aliases: aliases.filter(a => a !== bestName),
        imageUrls: img ? [img] : [],
        providerIds: p.id != null ? { r18: String(p.id) } : undefined,
        sourceUrl: undefined,
        contentPath: p.image_url || undefined,
        source: 'r18',
      }
    } catch (e: any) {
      logService.warn('ActorSource', `[r18] 查询异常 name=${name}：${e?.message || e}`)
      return null
    }
  }
}

export const r18ActorSource = new R18ActorSource()
