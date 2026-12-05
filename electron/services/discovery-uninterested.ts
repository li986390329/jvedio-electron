/* ============================================================
   发现栏目 · 在线影片「不感兴趣」标记
   ------------------------------------------------------------
   与「意向收藏」同一层级的应用级、跨影片库本地数据：
   <userData>/discovery-uninterested.json。

   【为什么不放进 recommend_dislike】
   那张表是「猜你喜欢」画像用的，键是本地库 DataID。发现栏的卡片来自
   高评价 / 新发行 / JavBus / 新片速递 / Netflav，很多还没入库、没有
   DataID；硬塞进去既无法按站点 videoId 命中，还会污染推荐画像。
   这里按「番号宽松键 + 站点 videoId」双重键去重，口径与 discovery-wishlist
   完全一致，所以详情面板里收藏/不感兴趣可以各自独立 remembered。

   设计要点：
   1) 只存最小快照（videoId / vid / title / 时间），不存整份详情；
   2) hasMany() 一次读盘问完整批 —— 一页几十张卡片不能逐条 parse JSON；
   3) 原子写（tmp + rename），与收藏清单同款；
   4) 所有写操作幂等，重复标记不产生新记录。
   ============================================================ */
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { vidLooseKey } from './discovery-library'

/** 标记所需的最小信息（与 WishInput 的前三个字段同口径） */
export interface UninterestedInput {
  videoId?: string
  vid?: string
  title?: string
}

/** 落盘记录 */
export interface UninterestedRecord {
  videoId: string
  vid: string
  title: string
  markedAt: number
}

interface UninterestedStore {
  version: number
  items: UninterestedRecord[]
}

const STORE_VERSION = 1
const STORE_FILE = 'discovery-uninterested.json'
/** 这不是数据库：几万条既没意义也拖慢每次批量查询 */
const MAX_ITEMS = 5000

class DiscoveryUninterestedStore {
  private filePath(): string {
    return path.join(app.getPath('userData'), STORE_FILE)
  }

  private read(): UninterestedStore {
    try {
      const f = this.filePath()
      if (!fs.existsSync(f)) return { version: STORE_VERSION, items: [] }
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8')) as UninterestedStore
      const items = Array.isArray(obj?.items) ? obj.items : []
      return {
        version: Number(obj?.version) || STORE_VERSION,
        items: items.filter(x => x && typeof x === 'object'),
      }
    } catch (e: any) {
      console.warn('[discovery-uninterested] 读取失败，按空清单处理：', e?.message || e)
      return { version: STORE_VERSION, items: [] }
    }
  }

  /** 原子写：先 tmp 再 rename，主进程被强杀也不会留下半个 JSON */
  private write(store: UninterestedStore): void {
    const f = this.filePath()
    const tmp = `${f}.tmp`
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8')
      fs.renameSync(tmp, f)
    } catch (e: any) {
      console.warn('[discovery-uninterested] 写入失败：', e?.message || e)
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ }
      throw new Error(`不感兴趣标记保存失败：${e?.message || e}`)
    }
  }

  /** 与 discovery-wishlist.keysOf 完全同口径：前缀保证番号和站点 ID 不互配 */
  private keysOf(input: UninterestedInput | UninterestedRecord): string[] {
    const out: string[] = []
    const vid = String((input as any)?.vid || '').trim()
    if (vid) out.push(`vid:${vidLooseKey(vid)}`)
    const videoId = String((input as any)?.videoId || '').trim()
    if (videoId) out.push(`id:${videoId.toUpperCase()}`)
    return out
  }

  private sameVideo(a: UninterestedInput | UninterestedRecord, b: UninterestedInput | UninterestedRecord): boolean {
    const bk = new Set(this.keysOf(b))
    return this.keysOf(a).some(k => bk.has(k))
  }

  /** 单条查询（详情面板打开时用） */
  has(input: UninterestedInput): { has: boolean; key: string } {
    const keys = this.keysOf(input)
    if (!keys.length) return { has: false, key: '' }
    const hit = this.read().items.find(x => this.sameVideo(x, input))
    return { has: !!hit, key: hit ? keys[0] : '' }
  }

  /** 批量查询（榜单 / 列表一次问完整批） */
  hasMany(inputs: UninterestedInput[]): boolean[] {
    if (!inputs.length) return []
    const items = this.read().items
    return inputs.map(i => {
      if (!this.keysOf(i).length) return false
      return items.some(x => this.sameVideo(x, i))
    })
  }

  /**
   * 设置 / 撤销标记（幂等）。
   * 返回 changed=false 表示状态本来就是目标值（界面不必重复提示）。
   */
  set(input: UninterestedInput, value: boolean): { has: boolean; changed: boolean } {
    const keys = this.keysOf(input)
    if (!keys.length) return { has: false, changed: false }
    const store = this.read()
    const idx = store.items.findIndex(x => this.sameVideo(x, input))
    const current = idx >= 0
    if (current === !!value) return { has: current, changed: false }
    if (value) {
      store.items.push({
        videoId: String(input.videoId || '').trim(),
        vid: String(input.vid || '').trim(),
        title: String(input.title || '').trim(),
        markedAt: Date.now(),
      })
      // 超出上限丢最旧的标记
      if (store.items.length > MAX_ITEMS) {
        store.items = [...store.items].sort((a, b) => (b.markedAt || 0) - (a.markedAt || 0)).slice(0, MAX_ITEMS)
      }
    } else {
      store.items = store.items.filter(x => !this.sameVideo(x, input))
    }
    this.write(store)
    return { has: !!value, changed: true }
  }

  /** 清单（标记时间倒序），供将来做「不感兴趣管理」入口 */
  list(): UninterestedRecord[] {
    return [...this.read().items].sort((a, b) => (b.markedAt || 0) - (a.markedAt || 0))
  }

  /** 清空全部标记 */
  clear(): number {
    const store = this.read()
    const n = store.items.length
    if (!n) return 0
    this.write({ version: STORE_VERSION, items: [] })
    return n
  }
}

export const discoveryUninterested = new DiscoveryUninterestedStore()
