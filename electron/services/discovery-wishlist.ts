/* ============================================================
   发现栏目 · 意向收藏（远程影片的「想看」清单）
   ------------------------------------------------------------
   榜单 / 高评价 / 新发行里看到心动但还没下载的片子，以前只能当场记住或
   开浏览器收藏 —— 关掉详情页就找不回来了。这里给一个跨库的、轻量、
   纯本地的收藏清单。

   【为什么不用数据库】
   这份清单是**应用级**的：本地影片库有多份（切换 DBId 会换 datas 库），
   而「我想看什么」跟选了哪个库无关。塞进任何一份 datas 库都会出现
   「切个库收藏就消失」的怪事，所以单独落 <userData>/discovery-wishlist.json。

   【设计要点】
   1) 去重键宽松：番号 ABC-123 / ABC123 视为同一条（复用 discovery-library
      的 vidLooseKey），避免站上与本地写法不同导致收藏了两份。
   2) 存快照不存引用：收藏时把标题 / 封面 / 评分等都存下来。清单必须能
      离线查看预览信息 —— 回头站被墙了也能知道收藏的是什么。
   3) 入库状态是**实时算**的：不落盘。用户之后可能扫描入库了，每次列清单
      都重新比对本地库，标出「已入库」并给出跳转。
   4) 写入原子化（tmp + rename），主进程被强杀也不会写出半个 JSON。
   ============================================================ */
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { findLibraryHit, lookupLibraryByVids, vidLooseKey } from './discovery-library'

/** 一条收藏的完整字段（落盘部分不含 inLibrary 等运行期字段） */
export interface WishRecord {
  /** 站内影片 ID（详情页文件名） */
  videoId: string;
  /** 番号 */
  vid: string;
  title: string;
  coverUrl: string;
  coverFallbackUrl: string;
  /** 详情页地址 */
  sourceUrl: string;
  releaseDate: string;
  /** 时长（分钟，0=未知） */
  duration: number;
  /** 评分 0~10 */
  rating: number;
  director: string;
  maker: string;
  label: string;
  genres: string[];
  /** 演员名 */
  cast: string[];
  /** 收藏时间（epoch ms） */
  addedAt: number;
  updatedAt: number;
  /** 备注 */
  note: string;
}

/** 返回给 UI 的条目：在落盘字段上补一层实时状态 */
export interface WishItem extends WishRecord {
  /** 本次查阅运行时算出的入库状态 */
  inLibrary: boolean;
  dataId: number;
  localCoverPath: string;
}

/** 新增一条收藏所需的最小信息（详情 Transcription 传入） */
export interface WishInput {
  videoId?: string;
  vid?: string;
  title?: string;
  coverUrl?: string;
  coverFallbackUrl?: string;
  sourceUrl?: string;
  releaseDate?: string;
  duration?: number;
  rating?: number;
  director?: string;
  maker?: string;
  label?: string;
  genres?: string[];
  cast?: string[];
  note?: string;
}

/** 文件里的顶层结构 */
interface WishStore {
  version: number;
  items: WishRecord[];
}

const STORE_VERSION = 1
const STORE_FILE = 'discovery-wishlist.json'
/** 上限：超出后丢最旧的（清单不是数据库，几万条既没意义也会拖慢 IPC） */
const MAX_ITEMS = 2000

const NUM_FIELD_MAX = 1e9

class DiscoveryWishlistStore {
  private filePath(): string {
    return path.join(app.getPath('userData'), STORE_FILE)
  }

  /** 读盘；文件不存在 / 损坏都返回空清单（不能因为一次坏文件让整个栏目白屏） */
  private read(): WishStore {
    try {
      const f = this.filePath()
      if (!fs.existsSync(f)) return { version: STORE_VERSION, items: [] }
      const obj = JSON.parse(fs.readFileSync(f, 'utf-8')) as WishStore
      const items = Array.isArray(obj?.items) ? obj.items : []
      return { version: Number(obj?.version) || STORE_VERSION, items: items.filter(x => x && typeof x === 'object') }
    } catch (e: any) {
      console.warn('[discovery-wishlist] 读取失败，按空清单处理：', e?.message || e)
      return { version: STORE_VERSION, items: [] }
    }
  }

  /** 原子写：先写 .tmp 再 rename，避免中途崩溃留下半个文件 */
  private write(store: WishStore): void {
    const f = this.filePath()
    const tmp = `${f}.tmp`
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8')
      fs.renameSync(tmp, f)
    } catch (e: any) {
      // 落盘失败不能让调用方拿到异常——UI 还在展示上一次的结果，已经 add 过就算成功过
      console.warn('[discovery-wishlist] 写入失败：', e?.message || e)
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ }
      throw new Error(`收藏清单保存失败：${e?.message || e}`)
    }
  }

  /**
   * 一条记录的**全部**去重键：番号键 + videoId 键都算。
   *
   * 【为什么要两个键】查询侧只有一边信息是常态：
   *   - 收藏时番号齐全 → 以番号为主键；
   *   - 详情页番号解析失败、只剩站点 videoId → 仍要能识重、能取消收藏。
   * 只留一个键会让「换一边查询」以为没收藏过，于是重复收藏一份。
   * 前缀 `vid:` / `id:` 保证番号和站点 ID 永远不会互相误配。
   */
  private keysOf(input: WishInput | WishRecord): string[] {
    const out: string[] = []
    const vid = String((input as any)?.vid || '').trim()
    if (vid) out.push(`vid:${vidLooseKey(vid)}`)
    const videoId = String((input as any)?.videoId || '').trim()
    if (videoId) out.push(`id:${videoId.toUpperCase()}`)
    return out
  }

  /** 两边任一键相同即视为同一部片子 */
  private sameVideo(a: WishInput | WishRecord, b: WishInput | WishRecord): boolean {
    const bk = new Set(this.keysOf(b))
    return this.keysOf(a).some(k => bk.has(k))
  }

  /** 入参清洗：全字段兜底成合法类型，避免渲染层传来的 undefined 污染 JSON */
  private normalize(input: WishInput): WishRecord {
    const now = Date.now()
    const num = (v: any): number => {
      const n = Number(v)
      return Number.isFinite(n) && n >= 0 ? Math.min(n, NUM_FIELD_MAX) : 0
    }
    const str = (v: any): string => String(v ?? '').trim()
    const arr = (v: any): string[] =>
      Array.isArray(v) ? [...new Set(v.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 40) : []
    return {
      videoId: str(input.videoId),
      vid: str(input.vid),
      title: str(input.title),
      coverUrl: str(input.coverUrl),
      coverFallbackUrl: str(input.coverFallbackUrl),
      sourceUrl: str(input.sourceUrl),
      releaseDate: str(input.releaseDate),
      duration: num(input.duration),
      rating: num(input.rating),
      director: str(input.director),
      maker: str(input.maker),
      label: str(input.label),
      genres: arr(input.genres),
      cast: arr(input.cast),
      addedAt: now,
      updatedAt: now,
      note: str(input.note),
    }
  }

  /** 入库状态不落盘：每次列清单按番号重新比对本地库 */
  private enrich(items: WishRecord[]): WishItem[] {
    const hits = lookupLibraryByVids(items.map(x => x.vid))
    return items.map((rec) => {
      const hit = findLibraryHit(hits, rec.vid)
      return {
        ...rec,
        inLibrary: !!hit,
        dataId: hit?.dataId || 0,
        localCoverPath: hit?.localCoverPath || '',
      }
    })
  }

  /** 数量上限：按收藏时间保留最新的 */
  private trim(items: WishRecord[]): WishRecord[] {
    if (items.length <= MAX_ITEMS) return items
    return [...items].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).slice(0, MAX_ITEMS)
  }

  /** 列清单（收藏时间倒序），已回填本地库命中 */
  list(): WishItem[] {
    const items = [...this.read().items].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
    return this.enrich(items)
  }

  /** 某番号是否已收藏 */
  has(input: WishInput): { has: boolean; key: string } {
    const keys = this.keysOf(input)
    if (!keys.length) return { has: false, key: '' }
    const hit = this.read().items.find(x => this.sameVideo(x, input))
    return { has: !!hit, key: hit ? keys[0] : '' }
  }

  /**
   * 批量判断「这批片子收了没」—— 一次读盘给出 N 个结果。
   *
   * 【为什么要有它】榜单 / 演员作品一页几十条卡片，逐条调 has() 会把同一份 JSON
   * 读几十遍（每次都要 parse 一遍上千条记录）。列表这种「一次问几十个」的场景，
   * 读一次然后逐个比对才是正常写法。
   */
  hasMany(inputs: WishInput[]): boolean[] {
    if (!inputs.length) return []
    const items = this.read().items
    return inputs.map(i => {
      if (!this.keysOf(i).length) return false
      return items.some(x => this.sameVideo(x, i))
    })
  }

  /**
   * 加入收藏。已存在则**合并快照**（标题/封面等会跟着刷新，但保留原收藏时间），
   * 返回 added 标志供 UI 决定「已收藏 / 新加入」两种提示语。
   */
  add(input: WishInput): { item: WishItem; added: boolean } {
    const keys = this.keysOf(input)
    if (!keys.length) throw new Error('缺少番号或影片 ID，无法收藏')
    const store = this.read()
    const idx = store.items.findIndex(x => this.sameVideo(x, input))
    const fresh = this.normalize(input)

    if (idx >= 0) {
      const old = store.items[idx]
      store.items[idx] = {
        ...fresh,
        // 收藏时间保留首次；备注若已被用户改过且本次没带新备注，也保留
        addedAt: old.addedAt || fresh.addedAt,
        note: fresh.note || old.note || '',
        videoId: fresh.videoId || old.videoId,
        vid: fresh.vid || old.vid,
        coverUrl: fresh.coverUrl || old.coverUrl,
        sourceUrl: fresh.sourceUrl || old.sourceUrl,
      }
      store.items = this.trim(store.items)
      this.write(store)
      return { item: this.enrich([store.items[idx]])[0], added: false }
    }

    store.items.push(fresh)
    store.items = this.trim(store.items)
    this.write(store)
    return { item: this.enrich([fresh])[0], added: true }
  }

  /** 取消收藏（番号 / videoId 任一键命中即删） */
  remove(input: WishInput): boolean {
    const keys = this.keysOf(input)
    if (!keys.length) return false
    const store = this.read()
    const before = store.items.length
    store.items = store.items.filter(x => !this.sameVideo(x, input))
    if (store.items.length === before) return false
    this.write(store)
    return true
  }

  /** 改备注 */
  setNote(input: WishInput, note: string): boolean {
    const keys = this.keysOf(input)
    if (!keys.length) return false
    const store = this.read()
    const it = store.items.find(x => this.sameVideo(x, input))
    if (!it) return false
    it.note = String(note || '').trim()
    it.updatedAt = Date.now()
    this.write(store)
    return true
  }

  /** 清空清单 */
  clear(): number {
    const store = this.read()
    const n = store.items.length
    if (!n) return 0
    this.write({ version: STORE_VERSION, items: [] })
    return n
  }

  /** 清单总数（不做本地库比对，图表/角标场景用） */
  count(): number {
    return this.read().items.length
  }
}

export const discoveryWishlist = new DiscoveryWishlistStore()
