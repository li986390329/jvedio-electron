/* ============================================================
   发现栏目 · 演员黑名单（本地，纯文件）
   ------------------------------------------------------------
   参考 Tampermonkey/other-func.js 的「演员黑名单」：某些演员的作品
   不想在榜单 / 作品流里看到。这里是应用级的本地黑名单，落
   <userData>/discovery-blacklist.json。

   【与 JavDB 脚本的差异】
   脚本只在 JavDB 网页内屏蔽；我们的榜单来自 JavLibrary（演员排行榜），
   所以在 getActorRanking 里按演员名 / starId 过滤。作品流是「某演员的
   全部作品」，屏蔽该演员本身无意义，故只作用于排行榜。
   ============================================================ */
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { logService } from './log-service'

const STORE_FILE = 'discovery-blacklist.json'
const STORE_VERSION = 1

interface BlacklistStore {
  version: number
  actors: ActorBlacklistRecord[]
}
interface ActorBlacklistRecord {
  name: string
  starId?: string
  addedAt: number
}

class ActorBlacklistStore {
  /** 内存缓存：本应用内只有本 store 会写该文件，写后失效即可，避免过滤百条榜单时反复读盘 */
  private mem: BlacklistStore | null = null

  private filePath(): string {
    return path.join(app.getPath('userData'), STORE_FILE)
  }

  private read(): BlacklistStore {
    if (this.mem) return this.mem
    try {
      const f = this.filePath()
      if (!fs.existsSync(f)) { this.mem = { version: STORE_VERSION, actors: [] }; return this.mem }
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8')) as BlacklistStore
      const actors = Array.isArray(obj?.actors) ? obj.actors : []
      this.mem = {
        version: Number(obj?.version) || STORE_VERSION,
        actors: actors.filter(x => x && typeof x.name === 'string' && x.name.trim()),
      }
      return this.mem
    } catch (e: any) {
      logService.warn('ActorBlacklist', `读取失败，按空名单处理：${e?.message || e}`)
      this.mem = { version: STORE_VERSION, actors: [] }
      return this.mem
    }
  }

  private write(store: BlacklistStore): void {
    const f = this.filePath()
    const tmp = `${f}.tmp`
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8')
      fs.renameSync(tmp, f)
      this.mem = store
    } catch (e: any) {
      logService.warn('ActorBlacklist', `写入失败：${e?.message || e}`)
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ }
    }
  }

  list(): string[] {
    return this.read().actors.map(a => a.name)
  }

  has(name: string): boolean {
    if (!name) return false
    const k = name.toLowerCase()
    return this.read().actors.some(a => a.name.toLowerCase() === k)
  }

  /** 内存中的小写名集合（过滤榜单时一次构建、反复查询） */
  blockedNameSet(): Set<string> {
    const s = new Set<string>()
    for (const a of this.read().actors) s.add(a.name.toLowerCase())
    return s
  }

  /** 排行榜过滤：演员名或 starId 命中即视为屏蔽 */
  isBlocked(name?: string, starId?: string): boolean {
    if (!name && !starId) return false
    const actors = this.read().actors
    if (name) {
      const k = name.toLowerCase()
      if (actors.some(a => a.name.toLowerCase() === k)) return true
    }
    if (starId) {
      if (actors.some(a => a.starId && a.starId === starId)) return true
    }
    return false
  }

  /** 切换：返回切换后是否处于屏蔽态 */
  toggle(name: string, starId?: string): { blacklisted: boolean; list: string[] } {
    const n = String(name || '').trim()
    if (!n) return { blacklisted: false, list: this.list() }
    const store = this.read()
    const key = n.toLowerCase()
    const idx = store.actors.findIndex(a => a.name.toLowerCase() === key)
    if (idx >= 0) {
      store.actors.splice(idx, 1)
    } else {
      store.actors.push({ name: n, starId, addedAt: Date.now() })
    }
    this.write(store)
    return { blacklisted: idx < 0, list: store.actors.map(a => a.name) }
  }
}

export const actorBlacklist = new ActorBlacklistStore()

export function blacklistedActorNames(): string[] {
  return actorBlacklist.list()
}

export function isActorBlacklisted(name?: string, starId?: string): boolean {
  return actorBlacklist.isBlocked(name, starId)
}

export function toggleActorBlacklist(name: string, starId?: string): { blacklisted: boolean; list: string[] } {
  return actorBlacklist.toggle(name, starId)
}
