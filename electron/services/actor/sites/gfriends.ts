// gFriends 头像库：Filetree 索引按名查图
// 移植自 amane/src/amane/crawlers/actor/sites/gfriends.py。
// 价值：纯头像源。JavBus/JavLibrary 演员头像常为占位图或被防盗链拦截，gFriends 命中率高且稳定。
import * as fs from 'fs'
import * as path from 'path'
import { BaseActorSource } from '../source'
import { ActorGender, type ActorFetchContext, type ActorMetadata, type ActorSourceProfile } from '../types'
import { logService } from '../../log-service'

const DEFAULT_REPO = 'https://github.com/gfriends/gfriends'
const LOOKUP_EXTS = ['.jpg', '.png', '.JPG', '.PNG']

export interface GFriendsImage {
  url: string
  /** Content/{folder}/{file} */
  filePath: string
}

export class GFriendsActorSource extends BaseActorSource {
  readonly profile: ActorSourceProfile = {
    name: 'gfriends',
    baseUrl: 'https://raw.githubusercontent.com/gfriends/gfriends/master',
    capabilities: ['image'],
    genders: [ActorGender.Female],
  }

  private repoUrl: string = DEFAULT_REPO
  private index: Map<string, GFriendsImage> | null = null
  /** 建索引时使用的缓存目录；换目录则丢弃内存索引，避免缓存写错位置 */
  private indexCacheDir: string | null = null

  /** 复用实例时更新上下文；缓存目录变化会让已加载的索引失效 */
  override setContext(ctx: ActorFetchContext): void {
    super.setContext(ctx)
    if ((this.cachePath() || null) !== this.indexCacheDir) {
      if (this.index) {
        logService.info('ActorSource', '[gfriends] 缓存目录变化，丢弃内存索引')
      }
      this.index = null
      this.indexCacheDir = null
    }
  }
  constructor(ctx?: ActorFetchContext) {
    super(ctx)
  }

  /** 按名查 Filetree 索引取头像；未命中返回 null */
  override async fetch(name: string): Promise<ActorMetadata | null> {
    const index = await this.ensureIndex()
    const hit = lookup(index, name)
    if (!hit) return null
    return {
      name,
      imageUrls: [hit.url],
      providerIds: { gfriends: name },
      sourceUrl: blobUrl(this.repoUrl, hit.filePath),
      contentPath: hit.filePath,
    }
  }

  /** 加载索引：优先读本地缓存，否则拉取 Filetree.json 并写缓存 */
  private async ensureIndex(): Promise<Map<string, GFriendsImage>> {
    if (this.index) return this.index
    this.indexCacheDir = this.cachePath() || null
    const cache = this.cachePath()
    if (cache) {
      try {
        const raw = JSON.parse(fs.readFileSync(cache, 'utf-8'))
        if (raw && typeof raw === 'object') {
          const parsed = indexFromCache(raw)
          if (parsed) { this.index = parsed; return this.index }
        }
      } catch {
        logService.warn('ActorSource', '[gfriends] 缓存不可读，将重新拉取索引')
      }
    }

    const treeUrl = `${this.rawBase()}/Filetree.json`
    const data = await this.getJson<any>(treeUrl, {}, 2)
    this.index = data && typeof data === 'object'
      ? flattenFiletree(data, this.rawBase())
      : new Map()

    if (cache) {
      try {
        fs.mkdirSync(path.dirname(cache), { recursive: true })
        const payload: Record<string, { url: string; path: string }> = {}
        for (const [k, v] of this.index) payload[k] = { url: v.url, path: v.filePath }
        fs.writeFileSync(cache, JSON.stringify(payload), 'utf-8')
      } catch {
        logService.warn('ActorSource', '[gfriends] 索引缓存写入失败（不影响本次抓取）')
      }
    }
    return this.index
  }

  private rawBase(): string {
    // https://github.com/gfriends/gfriends → raw .../master
    if (this.repoUrl.includes('github.com') && !this.repoUrl.includes('raw.githubusercontent.com')) {
      const p = this.repoUrl.split('github.com/')[1] || ''
      return `https://raw.githubusercontent.com/${p}/master`
    }
    return this.profile.baseUrl
  }

  private cachePath(): string | null {
    const dir = this.ctx.cacheDir
    return dir ? path.join(dir, 'gfriends.json') : null
  }
}

/**
 * 扁平化 Filetree.json → filename → { raw URL, Content 相对路径 }。
 * Content 子目录按名字母序遍历；同一文件名先出现者保留（倾向非 z-* 低质源）。
 */
export function flattenFiletree(tree: any, rawBase: string): Map<string, GFriendsImage> {
  const out = new Map<string, GFriendsImage>()
  const content = tree?.Content
  if (!content || typeof content !== 'object') return out
  for (const folder of Object.keys(content).sort()) {
    const files = content[folder]
    if (!files || typeof files !== 'object') continue
    for (const filename of Object.keys(files)) {
      if (out.has(filename)) continue
      const value = files[filename]
      // value 形如 "Name.jpg?t=..." 或指向规范文件名（AI-Fix）
      const target = value ? String(value).split('?', 1)[0] : String(filename)
      const relPath = `Content/${folder}/${target}`
      const url = `${rawBase}/Content/${encodeURIComponent(folder)}/${encodeURIComponent(target)}`
      out.set(String(filename), { url, filePath: relPath })
    }
  }
  return out
}

function lookup(index: Map<string, GFriendsImage>, name: string): GFriendsImage | null {
  for (const ext of LOOKUP_EXTS) {
    const hit = index.get(`${name}${ext}`)
    if (hit) return hit
  }
  return null
}

/** GitHub blob 页（详情 source Badge 可点开） */
function blobUrl(repoUrl: string, contentPath: string): string {
  const encoded = contentPath.split('/').map(p => encodeURIComponent(p)).join('/')
  return `${repoUrl.replace(/\/+$/, '')}/blob/master/${encoded}`
}

/** 从 raw.githubusercontent URL 还原 Content/... 相对路径 */
function pathFromRawUrl(url: string): string {
  const marker = '/Content/'
  const idx = url.indexOf(marker)
  return idx < 0 ? '' : url.slice(idx + 1)
}

/** 兼容旧缓存（filename→url 字符串）与新格式（filename→{url,path}） */
export function indexFromCache(raw: Record<string, any>): Map<string, GFriendsImage> | null {
  const out = new Map<string, GFriendsImage>()
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') {
      out.set(String(key), { url: value, filePath: pathFromRawUrl(value) })
    } else if (value && typeof value === 'object') {
      const url = value.url
      const p = value.path
      if (typeof url === 'string' && url) {
        out.set(String(key), {
          url,
          filePath: typeof p === 'string' && p ? p : pathFromRawUrl(url),
        })
      } else {
        return null
      }
    } else {
      return null
    }
  }
  return out
}

export const gFriendsActorSource = new GFriendsActorSource()
