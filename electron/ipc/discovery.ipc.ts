// 「发现」栏目 IPC
// 渲染进程通过 api.discovery.* 调用（preload 已暴露）
import type { BrowserWindow, IpcMain } from 'electron'
import { discoveryService } from '../services/discovery-service'
import { logService } from '../services/log-service'
import { discoveryWishlist } from '../services/discovery-wishlist'
import type { WishInput } from '../services/discovery-wishlist'
import { discoveryUninterested } from '../services/discovery-uninterested'
import type { UninterestedInput } from '../services/discovery-uninterested'
import { discoveryViewHistory } from '../services/discovery-view-history'
import type { ViewHistoryInput, ViewHistorySite } from '../services/discovery-view-history'
import type { ViewHistoryListParams } from '../../src/types'
import { lookupLibraryByVids, findLibraryHit } from '../services/discovery-library'
import { probeStreaming, listStreamingSites } from '../services/streaming-source.service'
import { searchMagnetAggregate } from '../services/magnet-aggregate.service'
import { resolveFullVideo } from '../services/fullvideo-source.service'
import {
  fetchNetflavHome, fetchNetflavList, fetchNetflavYear,
} from '../services/netflav-browse.service'
import { fetchJavdbTab } from '../services/javdb-browse.service'
import { fetchJavbusTab } from '../services/javbus-browse.service'
import { siteGateway } from '../services/site-gateway.service'
import { siteAccelConfig, type IpMap } from '../services/site-accel-config.service'
import { fetchPreviewImage } from '../services/preview-source.service'
import { HttpClient } from '../utils/http-client'
import {
  prepareTrailer, resolveTrailer, resolveTrailerFallback, fetchTrailerSegment,
  reportTrailerSuccess, forgetTrailerSuccess, markTrailerSourceFailed,
} from '../services/trailer-source.service'
import type { TrailerPlaybackResult } from '../shared/api-contract'
import * as javxyAccount from '../services/javxy-account.service'
import { blacklistedActorNames, toggleActorBlacklist } from '../services/actor-blacklist'
import { ipcHandle } from '../utils/ipc-utils'

import {
  fetchActorAvatarsBatch, cancelAvatarBatch,
  resolveNetflavImage, precheckNetflavImages, resolveJavdbImage, precheckJavdbImages,
} from '../services/image-proxy-service'

/** 在线卡片的统一比对输入：番号宽松键 + 站点 videoId，与收藏清单同口径 */
function uninterestedInputs(cards: any[]): UninterestedInput[] {
  return cards.map(c => ({
    videoId: String(c?.videoId || ''),
    vid: String(c?.vid || c?.code || ''),
    title: String(c?.title || ''),
  }))
}

/** 在线卡片的「查看过 / 详情已缓存」比对输入：与在线查看历史同一套宽松键 + 站点缓存键 */
function viewInputs(cards: any[], site: ViewHistorySite): ViewHistoryInput[] {
  return cards.map(c => ({
    videoId: String(c?.videoId || ''),
    vid: String(c?.vid || c?.code || ''),
    title: String(c?.title || ''),
    coverUrl: String(c?.coverUrl || c?.cover || ''),
    detailUrl: String(c?.detailUrl || c?.url || ''),
    site,
  }))
}

/** 批量回填「已在线查看 / 详情已本地缓存」，只改返回副本，不污染任何列表缓存 */
function markViewedStatus<T extends Record<string, any>>(cards: T[], site: ViewHistorySite): Array<T & { viewed: boolean; cached: boolean }> {
  if (!Array.isArray(cards) || !cards.length) return []
  const inputs = viewInputs(cards, site)
  const viewed = discoveryViewHistory.hasMany(inputs)
  const cached = discoveryViewHistory.cachedMany(inputs)
  return cards.map((c, i) => ({ ...c, viewed: !!viewed[i], cached: !!cached[i] }))
}

/**
 * 在线榜单卡片回填「已收藏 / 已标记不感兴趣 / 已在库」（与高评价榜单同一套口径）。
 * JavBus 与 JavDB（新片速递）共用：两者卡片都是 vid=番号 / videoId=站点视频码，
 * 与 discoveryWishlist / discoveryUninterested / discovery-library 的匹配口径一致。
 *
 * 必须在 IPC 层实时算、且只改返回给渲染层的副本：
 *  - fetchJavbusTab / fetchJavdbTab 的 session 与 24h 缓存是共享引用，写进去会把
 *    「此刻的标记状态」冻进缓存（之后取消标记仍显示旧状态）；
 *  - 每次请求（含缓存命中 / more 续页）都重新比对，切标记后刷新即可更新。
 * 批量查库 + 批量读两份清单，N 张卡片固定三次 I/O，不逐条查。
 */
function enrichLocalStatus(cards: any[], site: ViewHistorySite): any[] {
  if (!Array.isArray(cards) || !cards.length) return cards || []
  const inputs = uninterestedInputs(cards)
  const viewFlags = viewInputs(cards, site)
  const hits = lookupLibraryByVids(cards.map(c => String(c?.vid || '')))
  const wished = discoveryWishlist.hasMany(inputs)
  const disliked = discoveryUninterested.hasMany(inputs)
  const viewed = discoveryViewHistory.hasMany(viewFlags)
  const cached = discoveryViewHistory.cachedMany(viewFlags)
  return cards.map((c, i) => {
    const hit = findLibraryHit(hits, String(c?.vid || ''))
    return {
      ...c,
      wished: !!wished[i],
      disliked: !!disliked[i],
      viewed: !!viewed[i],
      cached: !!cached[i],
      inLibrary: !!hit,
      dataId: hit?.dataId || 0,
      localCoverPath: hit?.localCoverPath || '',
    }
  })
}

/**
 * Netflav 主页 / 列表 / 年度页的卡片回填「不感兴趣」。
 * Netflav 卡片没有 vid 字段、番号在 code 里，所以匹配键由 uninterestedInputs 统一取。
 * 与 enrichLocalStatus 一样只改返回副本：fetchNetflav* 的 7 天缓存必须保持纯净。
 */
function markNetflavStatus<T extends Record<string, any>>(payload: T): T {
  if (!payload || typeof payload !== 'object') return payload
  const arrays = ['recommended', 'cards', 'censored', 'uncensored', 'chineseSub']
  const all = arrays.flatMap(k => Array.isArray((payload as any)[k]) ? (payload as any)[k] : [])
  if (!all.length) return payload
  const disliked = discoveryUninterested.hasMany(uninterestedInputs(all))
  const viewFlags = viewInputs(all, 'netflav')
  const viewed = discoveryViewHistory.hasMany(viewFlags)
  const cached = discoveryViewHistory.cachedMany(viewFlags)
  const copy: Record<string, any> = { ...payload }
  let n = 0
  for (const k of arrays) {
    if (!Array.isArray(copy[k])) continue
    copy[k] = copy[k].map((c: any, i: number) => {
      const idx = n + i
      return { ...c, disliked: !!disliked[idx], viewed: !!viewed[idx], cached: !!cached[idx] }
    })
    n += copy[k].length
  }
  return copy as T
}

export function registerDiscoveryIpc(
  ipcMain: IpcMain,
  getMainWindow: () => BrowserWindow | null = () => null,
): void {
  const emit = (channel: string, data: any): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, data)
  }

  /**
   * 演员排行榜（JavLibrary /cn/star_mostfav.php）
   * @param params.force   true 强制重新抓取（忽略缓存）
   * @param params.baseUrl 覆盖站点根地址
   */
  ipcHandle(ipcMain, 'discovery:actorRanking', async (_e, params?: { force?: boolean; baseUrl?: string }) => {
    try {
      const data = await discoveryService.getActorRanking(params || {})
      return { ok: true, data }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 影片榜单（高评价 /cn/vl_bestrated.php、新发行 /cn/vl_newrelease.php）
   * @param params.kind 'bestRated' | 'newRelease'
   * @param params.mode 'month'=上个月 / 'all'=全部
   * @param params.page 页码，从 1 起
   */
  ipcHandle(ipcMain, 'discovery:videoRanking', async (_e, params?: {
    kind?: 'bestRated' | 'newRelease'; mode?: 'month' | 'all';
    page?: number; force?: boolean; baseUrl?: string;
  }) => {
    try {
      const data = await discoveryService.getVideoRanking(params || {})
      // 榜单缓存由 discovery-service 维护；状态角标只在返回副本上实时回填，
      // 不写回缓存，避免「已查看」状态被冻在抓取时刻。
      return { ok: true, data: { ...data, list: markViewedStatus(data.list || [], 'javlib') } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 影片详情（应用内查看，替代跳转外部浏览器）
   * 解析 JavLibrary 详情页：核心信息 + 预览图 + 评论里可能存在的下载/预览链接
   * @param params.videoId 站内影片 ID（详情页文件名），优先
   * @param params.url     详情页完整地址（videoId 为空时使用）
   * @param params.force   true 忽略缓存强制重新抓取
   */
  ipcHandle(ipcMain, 'discovery:videoDetail', async (_e, params?: {
    videoId?: string; url?: string; force?: boolean; baseUrl?: string;
    seed?: { vid?: string; title?: string; cover?: string; score?: number; date?: string };
  }) => {
    try {
      const data = await discoveryService.getVideoDetail({
        ...params,
        // SWR：命中缓存时先秒回缓存，后台刷新完成后推送新 payload 让渲染层静默替换。
        // videoId/url 回显调用方的原始值，供渲染层判定是否仍是当前打开的片（避免用被清洗的 cache key）。
        onRevalidated: (key, payload) => emit('discovery:detailUpdated', {
          key, payload,
          videoId: (params?.videoId || '').trim(),
          url: (params?.url || '').trim(),
        }),
      })
      return { ok: true, data }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 演员作品页（/cn/vl_star.php?s=xxxx）：应用内查看该演员的全部作品
   * 点击作品卡片再走 discovery:videoDetail，与「高评价 / 新发行」共用一套详情面板
   * @param params.starId 星级 ID（与 url 二选一）
   * @param params.url    作品页完整地址
   * @param params.name   演员名（页面解析不出时的兜底）
   * @param params.mode   comments=有评论的影片 / all=所有的影片
   * @param params.page   页码，从 1 起
   * @param params.force  true 忽略缓存强制重新抓取
   */
  ipcHandle(ipcMain, 'discovery:actorWorks', async (_e, params?: {
    starId?: string; url?: string; name?: string;
    mode?: 'comments' | 'all'; page?: number; force?: boolean; baseUrl?: string;
  }) => {
    try {
      const data = await discoveryService.getActorWorks(params || {})
      return { ok: true, data }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 单个演员头像：本地优先，本地缺失则从演员数据源抓取并落盘
   * @param params.name      演员名
   * @param params.remoteUrl 榜单页远程头像地址（兜底候选）
   */
  ipcHandle(ipcMain, 'discovery:actorAvatar', async (
    _e, params?: { name?: string; remoteUrl?: string },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    const name = String(params?.name || '').trim()
    if (!name) return { ok: false, error: '演员名为空' }
    try {
      const data = await discoveryService.fetchActorAvatar({ name, remoteUrl: params?.remoteUrl })
      return { ok: true, data }
    } catch (e: any) {
      logService.warn('DiscoveryIPC', `[actorAvatar] ${name} 失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /**
   * 批量补全头像（榜单加载后由 UI 主动调用，逐个从演员数据源补齐）
   * 通过 discovery:avatarProgress 实时推送：{ name, ok, localAvatarPath, current, total }
   */
  // 头像批量补全（P1-3 迁往 services/image-proxy-service.ts）：并发池/单条超时/取消在 service，IPC 只编排+emit
  ipcHandle(ipcMain, 'discovery:actorAvatars', async (
    _e, params?: { names?: { name: string; remoteUrl?: string }[] },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    const items = (params?.names || []).filter(x => x && String(x.name || '').trim())
    return fetchActorAvatarsBatch(items, (p) => emit('discovery:avatarProgress', p))
  })

  /** 取消正在进行的头像批量补全（P1-3 迁往 image-proxy-service） */
  ipcHandle(ipcMain, 'discovery:cancelAvatars', async (): Promise<{ ok: boolean }> => {
    cancelAvatarBatch()
    return { ok: true }
  })

  /* ==================== 意向收藏 ====================
     远程影片的「想看」清单：存在 <userData>/discovery-wishlist.json，
     跨影片库（与当前选中的 datas 库无关），详见 discovery-wishlist.ts。 */

  /** 清单（收藏时间倒序），已实时回填本地库命中 */
  ipcHandle(ipcMain, 'discovery:wishlistList', async (): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const items = discoveryWishlist.list()
      return { ok: true, data: { items, total: items.length } }
    } catch (e: any) {
      logService.warn('DiscoveryIPC', `[wishlistList] 失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 某番号是否已收藏（详情页据此切换「加入 / 取消」按钮） */
  ipcHandle(ipcMain, 'discovery:wishlistHas', async (
    _e, params?: WishInput,
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      return { ok: true, data: discoveryWishlist.has(params || {}) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 加入收藏（已存在则刷新快照，added=false） */
  ipcHandle(ipcMain, 'discovery:wishlistAdd', async (
    _e, params?: WishInput,
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const r = discoveryWishlist.add(params || {})
      return { ok: true, data: r }
    } catch (e: any) {
      logService.warn('DiscoveryIPC', `[wishlistAdd] 失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 取消收藏 */
  ipcHandle(ipcMain, 'discovery:wishlistRemove', async (
    _e, params?: WishInput,
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const removed = discoveryWishlist.remove(params || {})
      return { ok: true, data: { removed } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 改备注 */
  ipcHandle(ipcMain, 'discovery:wishlistNote', async (
    _e, params?: WishInput & { note?: string },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const note = String((params as any)?.note || '')
      const updated = discoveryWishlist.setNote(params || {}, note)
      return { ok: true, data: { updated } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 清空清单 */
  ipcHandle(ipcMain, 'discovery:wishlistClear', async (): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const cleared = discoveryWishlist.clear()
      return { ok: true, data: { cleared } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /* ==================== 不感兴趣 ====================
     发现栏在线影片的负反馈：与收藏清单同键口径，但独立存
     <userData>/discovery-uninterested.json，不影响「猜你喜欢」画像与收藏。 */
  ipcHandle(ipcMain, 'discovery:uninterestedHas', async (
    _e, params?: UninterestedInput,
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      return { ok: true, data: discoveryUninterested.has(params || {}) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcHandle(ipcMain, 'discovery:uninterestedSet', async (
    _e, params?: UninterestedInput & { value?: boolean },
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const p = params || {}
      return { ok: true, data: discoveryUninterested.set(p, p.value !== false) }
    } catch (e: any) {
      logService.warn('DiscoveryIPC', `[uninterestedSet] 失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /* ==================== 在线查看历史 ====================
     应用内打开过详情的影片都记在 datas 库 discovery_view_history；
     老版本已落 discovery_detail_cache 的详情在首次查询时自动回填。 */
  ipcHandle(ipcMain, 'discovery:viewedList', async (
    _e, params?: ViewHistoryListParams,
  ): Promise<{ ok: boolean; data?: any; error?: string }> => {
    try {
      const result = discoveryViewHistory.list(params || {})
      // 在线查看历史是跨库持久化的，收藏/不感兴趣标记同样要实时回填（不落历史表），
      // 否则从本页看不出哪些片子已收藏，也得刷新才生效。
      const inputs = result.items.map(it => ({ videoId: it.videoId, vid: it.vid, title: it.title }))
      const wished = discoveryWishlist.hasMany(inputs)
      const disliked = discoveryUninterested.hasMany(inputs)
      return {
        ok: true,
        data: {
          ...result,
          items: result.items.map((it, i) => ({ ...it, wished: !!wished[i], disliked: !!disliked[i] })),
        },
      }
    } catch (e: any) {
      logService.warn('DiscoveryIPC', `[viewedList] 失败：${e?.message || e}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  /** 当前生效的 JavLibrary 站点地址（供 UI 展示来源） */
  ipcHandle(ipcMain, 'discovery:libraryBaseUrl', async () => {
    try {
      return { ok: true, data: discoveryService.getLibraryBaseUrl() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T2 在线片源探测：手动触发，主进程有总预算 / 熔断 / 低并发，避免拖慢应用
  ipcHandle(ipcMain, 'discovery:probeStreaming', async (_e, params: {
    vid: string; disabled?: string[]; hideFailed?: boolean; multipleNavi?: boolean;
    force?: boolean; retrySites?: string[]; onlyNew?: boolean;
  }) => {
    try {
      if (!params?.vid) return { ok: false, error: 'vid required' }
      const results = await probeStreaming(params.vid, {
        disabled: params.disabled,
        hideFailed: params.hideFailed,
        multipleNavi: params.multipleNavi,
        force: params.force,
        retrySites: params.retrySites,
        onlyNew: params.onlyNew,
      }, (ev) => {
        // 探测进度实时推给渲染层（UI 展示「正在探测谁/完成几个」，不假死）
        emit('discovery:streamingProgress', ev)
      })
      return { ok: true, data: results }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 在线片源站点清单（含默认隐藏标记与信誉统计），供 UI 渲染开关
  ipcHandle(ipcMain, 'discovery:streamingSites', async () => {
    try {
      return { ok: true, data: listStreamingSites() }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // Netflav 图片代理：主进程拉取封面/头像 → imgcache/netflav/ 本地持久化 → file:// 返回
  // （dmm / imgur 图床被墙，渲染层直连 img 全部裂图——走主进程 net 通道+本地缓存解决）
  // 【关键】必须用 getBuffer：HttpClient.get() 把响应当 UTF-8 文本解码，
  // JPEG 里的非 ASCII 字节会变成 U+FFFD，再 `Buffer.from(str,'binary')` 回转已不可逆，
  // 落盘的是损坏文件 —— 这是「几个 Tab 下影片图片都不对」的根因。
  // Netflav 图片代理 + 批量预检（P1-3 迁往 services/image-proxy-service.ts：
  //  getBuffer 落盘 / 魔数校验 / DMM 占位图自愈 / pl- 键迁移 / 防盗链重试都在 service）。
  // 【关键】必须用 getBuffer：HttpClient.get() 把响应当 UTF-8 文本解码，JPEG 里的非 ASCII
  //  字节会变 U+FFFD 不可逆 —— 这是「几个 Tab 下影片图片都不对」的根因（规则已收进 service）。
  ipcHandle(ipcMain, 'discovery:netflavImage', async (_e, params?: { videoId?: string; url?: string }) => {
    return resolveNetflavImage(String(params?.url || '').trim(), String(params?.videoId || '').trim())
  })

  // 【批量预检】一次 IPC 返回所有「已缓存且有效」的本地路径，未命中/失效的 key 不返回。
  //  背景：应用重启后渲染层的内存映射全空，若逐张走 netflavImage（并发 5），
  //  片单页 120 张封面 = 24 批进程往返，即使全部命中缓存也要几百 ms 才铺满 ——
  //  用户感知「缓存了却秒不开」。批量预检只在主进程做 stat+12B 魔数读（零网络、零 md5），
  //  一次返回全部命中，渲染层直接 set file://；只有 miss 的才进单张下载队列。
  ipcHandle(ipcMain, 'discovery:netflavImageBatch', async (
    _e, params?: { items?: Array<{ key?: string; url?: string }> },
  ) => precheckNetflavImages(Array.isArray(params?.items) ? params!.items! : []))


  // JavDB 列表（发现栏 DB tab / 新片速递）：首屏 1 页 + more:true 会话续页，24h 本地优先
  ipcHandle(ipcMain, 'discovery:javdbTab', async (
    _e, params?: { tab?: string; filter?: string; vst?: number; force?: boolean; more?: boolean },
  ) => {
    try {
      const r = await fetchJavdbTab(String(params?.tab || 'all'), {
        force: !!params?.force, filter: String(params?.filter || 'magnet'),
        vst: params?.vst, more: !!params?.more,
      })
      // 与高评价 / JavBus 同款：实时回填「已收藏 / 已查看 / 详情已缓存 / 已在库」到返回副本，
      // 不写回 fetchJavdbTab 的会话与 24h 缓存（否则状态被冻在抓取时刻）。
      return { ok: true, data: { ...r, cards: enrichLocalStatus(r.cards, 'javdb') } }
    } catch (e: any) {
      logService.error('Discovery', `javdbTab 失败：${e?.message || String(e)}`)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // JavBus 列表（发现栏 JavBus tab）：首屏 3 页，more:true 按会话逐页续抓，24h 本地优先
  ipcHandle(ipcMain, 'discovery:javbusTab', async (
    _e, params?: { tab?: string; force?: boolean; more?: boolean },
  ) => {
    try {
      const r = await fetchJavbusTab(String(params?.tab || 'censored'), {
        force: !!params?.force, more: !!params?.more,
      })
      return { ok: true, data: { ...r, cards: enrichLocalStatus(r.cards, 'javbus') } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // JavDB 图片代理（封面在 c0.jdbstatic.com，与 netflavImage 同一套：getBuffer + 落盘 + 魔数校验）
  // JavDB 图片代理 + 批量预检（P1-3 迁往 services/image-proxy-service.ts，与 netflav 同一套规则）
  ipcHandle(ipcMain, 'discovery:javdbImage', async (_e, params?: { videoId?: string; url?: string }) => {
    return resolveJavdbImage(String(params?.url || '').trim(), String(params?.videoId || '').trim())
  })

  ipcHandle(ipcMain, 'discovery:javdbImageBatch', async (
    _e, params?: { items?: Array<{ key?: string; url?: string }> },
  ) => precheckJavdbImages(Array.isArray(params?.items) ? params!.items! : []))

  // 在线预览（三源预览大图，对齐 other-func2.js v3.0.7 的 Ka 模块）：
  // 依次尝试 javfree → projectjav → javstore，返回预览大图 URL；三源都无图返回 null
  ipcHandle(ipcMain, 'discovery:previewImage', async (_e, params?: { vid?: string }) => {
    try {
      const r = await fetchPreviewImage(String(params?.vid || ''))
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // Netflav 浏览（发现栏同级）：主页聚合/列表/年度，7 天本地优先 + 24h SWR
  ipcHandle(ipcMain, 'discovery:netflavHome', async (_e, params?: { force?: boolean }) => {
    try {
      // 缓存先回 + 后台重抓；抓完推送新 payload，渲染层静默替换（不闪骨架）。
      const r = await fetchNetflavHome({ force: !!params?.force }, undefined, home => {
        // SWR 推送直接替换渲染层数据，也必须带同一份标记（不能把旧卡片标成未标记）
        emit('discovery:netflavHomeUpdated', markNetflavStatus(home))
      })
      return { ok: true, data: markNetflavStatus(r) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcHandle(ipcMain, 'discovery:netflavList', async (_e, params?: {
    path?: string; title?: string; force?: boolean;
  }) => {
    try {
      // 首页秒回 + 后台分页合并/封面补全：完成后推送，渲染层静默重拉拿全量
      const r = await fetchNetflavList(String(params?.path || ''), String(params?.title || ''), {
        force: !!params?.force,
        onListUpdated: (p) => emit('discovery:netflavListUpdated', { path: p }),
      })
      return { ok: true, data: markNetflavStatus(r) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcHandle(ipcMain, 'discovery:netflavYear', async (_e, params?: { year?: string; force?: boolean }) => {
    try {
      // 封面后台补全完成后推送：渲染层静默重拉（缓存直出，拿到带封面的完整数据）
      const r = await fetchNetflavYear(String(params?.year || ''), {
        force: !!params?.force,
        onCoversEnriched: (y) => emit('discovery:netflavYearCovers', { year: y }),
      })
      return { ok: true, data: markNetflavStatus(r) }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 完整正片播放：MissAV 正片流解析（移植 other-func2 JAVDB_FULL_VIDEO）
  ipcHandle(ipcMain, 'discovery:fullVideoResolve', async (_e, params?: {
    vid?: string; preference?: 'censored' | 'uncensored' | 'chinese-subtitle' | '';
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    try {
      const r = await resolveFullVideo(vid, { preference: params?.preference || '' })
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 磁力聚合搜索（移植 other-func2 六引擎）：按番号并发搜索 → btih 去重 → 来源标注。
  // 缓存 24h 优先（force=true 重搜）；进度经 discovery:magnetProgress 推给渲染层。
  ipcHandle(ipcMain, 'discovery:magnetSearch', async (_e, params?: {
    vid?: string; force?: boolean;
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    try {
      const r = await searchMagnetAggregate(vid, { force: !!params?.force }, (ev) => {
        emit('discovery:magnetProgress', ev)
      })
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T3 演员黑名单：列出已屏蔽演员
  ipcHandle(ipcMain, 'discovery:blacklistActors', async () => {
    try {
      return { ok: true, data: { names: blacklistedActorNames() } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T3 演员黑名单：切换某演员的屏蔽态，返回最新名单
  ipcHandle(ipcMain, 'discovery:toggleActorBlacklist', async (_e, params?: {
    name?: string; starId?: string;
  }) => {
    try {
      const name = String(params?.name || '').trim()
      if (!name) return { ok: false, error: 'name required' }
      const r = toggleActorBlacklist(name, params?.starId)
      return { ok: true, data: r }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T1b 预告片①：照搬 other-func.js 的 TrailerResolver.get()
  // 首次查询只传 vid；播放失败后渲染层把「已失败来源名」放进 skip 再调一次，
  // 这里按脚本 fallbackJavxyResult 的规则补 source / purpose 并标记 DMM 失败。
  ipcHandle(ipcMain, 'discovery:trailerSources', async (_e, params?: {
    vid?: string; links?: Array<{ url: string; kind?: string }>; force?: boolean;
    skip?: string[]; source?: string[]; playbackFallback?: boolean;
    proxyPlayback?: boolean; requestID?: string; staleUrl?: string; javdbUrl?: string;
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    // 记忆里的地址本次播不了：先清掉，避免下次继续撞同一堵墙
    // （渲染层会同时带 source=记忆来源 重新查询，直接拿同源的新签名地址）
    const stale = !!params?.staleUrl && forgetTrailerSuccess(vid, params?.staleUrl)
    try {
      const r = (params?.playbackFallback || !!params?.skip?.length)
        ? await resolveTrailerFallback(vid, params?.skip || [], params?.requestID)
        : await resolveTrailer({
          vid,
          force: !!params?.force,
          links: params?.links || [],
          // 【修复2】来源偏好必须透传：渲染层记忆失效/信任源重查都带 source
          source: params?.source,
          proxyPlayback: !!params?.proxyPlayback,
          requestID: params?.requestID,
          javdbUrl: params?.javdbUrl,
        })
      const diagnostics = stale
        ? ['记住的地址已失效，已按同源优先重新查询', ...r.diagnostics]
        : r.diagnostics
      return { ok: true, data: { ...r, diagnostics } }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // T1b 预告片④：起播成功后回报，主进程持久化该番号的可播放源（下次零请求复用）
  //   sourceFail：某来源重查 3 次仍不可播被弃用 → 源级统计记一次失败，
  //   之后的取源偏好不再优先它（URL 过期不算源失败，只有真正弃源才计）。
  ipcHandle(ipcMain, 'discovery:trailerSuccess', async (_e, params?: {
    vid?: string; url?: string; result?: TrailerPlaybackResult; forget?: boolean; sourceFail?: string;
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    if (params?.sourceFail) markTrailerSourceFailed(params.sourceFail, vid)
    if (params?.forget || !params?.url || !params?.result) {
      forgetTrailerSuccess(vid)
      return { ok: true, data: { remembered: false, vid } }
    }
    reportTrailerSuccess(vid, params.url, params.result as any)
    return { ok: true, data: { remembered: true, vid } }
  })

  // T1b 预告片②：HLS 分片 / 播放列表的跨域请求（主进程发，等价 GM_xmlhttpRequest）
  // 渲染层自定义 Hls loader 先试 fetch，失败才走这里；不用于 MP4 播放。
  ipcHandle(ipcMain, 'discovery:trailerFetch', async (_e, params?: {
    url?: string; binary?: boolean; timeout?: number; headers?: Record<string, string>;
  }) => {
    const url = String(params?.url || '').trim()
    if (!url) return { ok: false, error: 'url required' }
    const r = await fetchTrailerSegment({
      url, binary: !!params?.binary, timeout: params?.timeout, headers: params?.headers,
    })
    return { ok: true, data: r }
  })

  // T1b 预告片③：把「当前播放地址」另存到本地并校验（播放通道不经过这里）
  // 单个源失败是业务结果，不是 IPC 异常 → 信封固定 ok:true
  ipcHandle(ipcMain, 'discovery:prepareTrailer', async (_e, params?: {
    vid?: string; url?: string; force?: boolean;
  }) => {
    const vid = String(params?.vid || '').trim()
    if (!vid) return { ok: false, error: 'vid required' }
    const r = await prepareTrailer({ vid, url: params?.url, force: params?.force })
    return { ok: true, data: r }
  })

  // ---- 3.4 Javxy 个人口令 / 账号状态 / 中转探测 ----
  ipcHandle(ipcMain, 'discovery:javxyAccount', async () => {
    return {
      ok: true,
      data: {
        hasToken: javxyAccount.hasToken(),
        accountUrl: javxyAccount.accountCenterUrl(),
        status: javxyAccount.accountStatus(),
      },
    }
  })
  ipcHandle(ipcMain, 'discovery:javxySetToken', async (_e, params?: { token?: string }) => {
    const r = await javxyAccount.verifyToken(String(params?.token || ''))
    return r.ok
      ? { ok: true, data: { ok: true, displayName: r.displayName } }
      : { ok: true, data: { ok: false, error: r.error } }
  })
  ipcHandle(ipcMain, 'discovery:javxyClearToken', async () => {
    javxyAccount.clearToken()
    return { ok: true, data: { ok: true } }
  })
  ipcHandle(ipcMain, 'discovery:javxyProxyStatus', async () => {
    const r = await javxyAccount.proxyStatus()
    return {
      ok: true,
      data: { available: r.available, closed: r.closed, banned: r.banned, reason: r.reason },
    }
  })

  // ========== 站点访问加速（方案 A 镜像池 / B DoH / C IP 兜底） ==========
  // 读加速配置（含镜像池、DoH、IP 映射启用开关）
  ipcHandle(ipcMain, 'discovery:siteAccelConfig', async () => {
    try { return { ok: true, data: siteAccelConfig.read() } }
    catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })

  // 写加速配置（浅合并）。DoH/镜像池即时生效；IP 映射需重启（由 writeIpMap 的提示表达）
  ipcHandle(ipcMain, 'discovery:setSiteAccelConfig', async (_e, patch?: any) => {
    try {
      if (!patch || typeof patch !== 'object') return { ok: false, error: 'config patch required' }
      const next = siteAccelConfig.write(patch)
      return { ok: true, data: next }
    } catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })

  // 读 IP 映射（域名→IP）
  ipcHandle(ipcMain, 'discovery:siteIpMap', async () => {
    try { return { ok: true, data: siteAccelConfig.readIpMap() } }
    catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })

  // 写 IP 映射：命令行开关需重启才生效，返回 needsRestart=true 供 UI 提示
  // enabled 一并写入文件（app ready 前 buildResolverRules 只能读文件，读不到 DB）
  ipcHandle(ipcMain, 'discovery:setSiteIpMap', async (_e, params?: { map?: IpMap; enabled?: boolean }) => {
    try {
      const map = params?.map
      if (!map || typeof map !== 'object' || Array.isArray(map)) return { ok: false, error: 'ip map required' }
      const r = siteAccelConfig.writeIpMap(map, params?.enabled)
      return { ok: true, data: r }
    } catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })

  // 域名健康快照：供 UI 展示当前每族镜像的健康/冷却状态
  ipcHandle(ipcMain, 'discovery:siteHealth', async () => {
    try { return { ok: true, data: siteGateway.snapshot() } }
    catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })

  // 地址配置页跟随站点加速：写回最快地址（保留 Cookie/启用/默认），返回变更供 UI 提示
  ipcHandle(ipcMain, 'discovery:serverBaseSync', async () => {
    try {
      const result = siteGateway.syncServerBases()
      return { ok: true, data: result }
    } catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })

  // 只读推荐值（不写库）：设置页打开时展示各族当前最快地址
  ipcHandle(ipcMain, 'discovery:serverBaseRecommend', async () => {
    try { return { ok: true, data: siteGateway.serverBaseRecommend() } }
    catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })

  // ========== 直连 IP 自动收集 ==========
  // 读自动池：{ host: { ip: { hits, at } } }，供 UI 展示收集到的 IP 与命中次数
  ipcHandle(ipcMain, 'discovery:autoIpPool', async () => {
    try { return { ok: true, data: siteAccelConfig.readAutoIp() } }
    catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })

  // 清空自动池（不影响手动映射）
  ipcHandle(ipcMain, 'discovery:clearAutoIp', async () => {
    try { siteAccelConfig.clearAutoIp(); return { ok: true, data: true } }
    catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })

  // 一键应用：把自动池达阈值的 IP 合并进手动映射并开启开关 → 重启生效
  // 返回合并后的条数与 needsRestart（命令行开关需重启）
  ipcHandle(ipcMain, 'discovery:applyAutoIp', async () => {
    try {
      const auto = siteAccelConfig.autoIpForMap()
      const manual = siteAccelConfig.readIpMap()
      const merged: IpMap = { ...auto, ...manual }   // 手动优先
      const r = siteAccelConfig.writeIpMap(merged, true)
      return { ok: true, data: { ...r, applied: Object.keys(auto).length } }
    } catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  })
}
