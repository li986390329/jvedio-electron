import { contextBridge, ipcRenderer } from 'electron';
import type { ApiContract } from './shared/api-contract';
import type {
  RecommendDislikeParams, RecommendExposureParams, RecommendLoadParams, RecommendPrefParams,
  DiskAnalyzeParams, DiskDeleteParams, WishInput, UninterestedInput, ViewHistoryListParams,
} from '../src/types';

/**
 * 订阅型方法的回调载荷一律从契约里取，不在这里重抄一遍。
 * 以前两边各自写一份，改了契约忘了改 preload（或反过来）都不会报错，
 * 只能等运行时发现「事件里的字段怎么是 undefined」。
 */
type ListenerArg<K extends keyof ApiContract, M extends keyof ApiContract[K]> =
  ApiContract[K][M] extends (cb: (payload: infer P) => any) => any ? P : never;

/**
 * 安全序列化：对传递给 IPC 的参数做 JSON round-trip
 * - 去除 Vue Proxy / Reactive 包装，避免 Electron structured clone 报错 "An object could not be cloned"
 * - 去除不可序列化字段（Function/Symbol/undefined 等）
 */
function toPlain<T>(val: T): T {
  if (val === null || val === undefined) return val;
  if (typeof val !== 'object') return val;
  try {
    return JSON.parse(JSON.stringify(val));
  } catch {
    // JSON 序列化失败（如循环引用）时手动降级
    if (Array.isArray(val)) return (val as any[]).map(toPlain) as any;
    const out: Record<string, any> = {};
    for (const k of Object.keys(val as object)) {
      try { out[k] = toPlain((val as any)[k]); } catch { out[k] = null; }
    }
    return out as T;
  }
}

/** 包装 ipcRenderer.invoke：对所有参数做安全序列化 */
function invokeSafe(channel: string, ...args: any[]): Promise<any> {
  const safeArgs = args.map(a => toPlain(a));
  return ipcRenderer.invoke(channel, ...safeArgs);
}

/**
 * 包装 ipcRenderer.send：给「不需要返回值」的高频指令用
 * （如 WebContentsView 的位置同步，跟着 ResizeObserver 一帧一帧地发）。
 */
function sendSafe(channel: string, ...args: any[]): void {
  ipcRenderer.send(channel, ...args.map(a => toPlain(a)));
}

/** 契约约束放在这里而不是塞进 exposeInMainWorld 的实参位：少一个方法就是编译错误 */
const api = {
  // ========== 应用级：版本 / 自动更新 / 日志 ==========
  app: {
    /** 版本与环境信息（关于对话框用） */
    version: () => invokeSafe('app:version'),
    /** 检查更新（未打包时返回 ok:false 并说明原因） */
    checkUpdate: () => invokeSafe('app:checkUpdate'),
    /** 下载已发现的更新 */
    downloadUpdate: () => invokeSafe('app:downloadUpdate'),
    /** 安装并重启 */
    installUpdate: () => invokeSafe('app:installUpdate'),
    /** 打开日志所在目录 */
    openLogDir: () => invokeSafe('app:openLogDir'),
    /** 清理压缩/截断残留的临时文件（.jvtmp/.jvpart/.jvold/.ready.json） */
    clearTemp: () => invokeSafe('app:clearTemp'),
    /** 用系统浏览器打开外部链接 */
    openExternal: (url: string) => invokeSafe('app:openExternal', url),
    /** 订阅更新事件：checking / available / not-available / progress / downloaded / error */
    onUpdateEvent: (callback: (e: ListenerArg<'app', 'onUpdateEvent'>) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('app:updateEvent', handler);
      return () => ipcRenderer.removeListener('app:updateEvent', handler);
    },
  },
  // ========== 外接磁盘（拔盘自动隐藏 / 插回自动恢复）==========
  drive: {
    /** 各盘在线状态与影片条数 */
    status: () => invokeSafe('drive:status'),
    /** 立即重算一次 */
    refresh: () => invokeSafe('drive:refresh'),
    /** 运行时开关：开启/关闭「外接磁盘自动隐藏」 */
    setAutoHide: (val: boolean) => invokeSafe('drive:setAutoHide', val),
    /** 订阅盘符上下线事件（渲染层据此刷新列表并提示） */
    onDriveChanged: (callback: (e: { root: string; online: boolean; count: number }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('drive:changed', handler);
      return () => ipcRenderer.removeListener('drive:changed', handler);
    },
  },
  // ========== 托盘动作（托盘菜单点击 → 渲染层执行）==========
  tray: {
    /** 订阅托盘菜单动作：open-task-panel = 打开任务面板 Tab（含运行中计数在菜单文案里） */
    onAction: (callback: (e: { action: 'open-task-panel' }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('tray:action', handler);
      return () => ipcRenderer.removeListener('tray:action', handler);
    },
  },
  // ========== 窗口控制 ==========
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    close: () => ipcRenderer.invoke('window:close'),
    startDrag: () => ipcRenderer.invoke('window:startDrag'),
    /** 按屏幕坐标增量移动窗口（mpv 播放器控制层用：transparent 子窗口拖不动，
     *  startDragging 行为不确定，改由主进程按增量 setPosition） */
    dragBy: (d: { dx: number; dy: number }) => ipcRenderer.invoke('window:dragBy', d),
    /** 当前是否处于播放器全屏（手动全屏，供控制层初始化显示） */
    isFullScreen: () => ipcRenderer.invoke('window:isFullScreen'),
    /** 全屏切换（mpv 架构下由控制层调用，作用于播放器主窗口） */
    toggleFullScreen: () => ipcRenderer.invoke('window:toggleFullScreen'),
    /** 动态切换标题栏叠加层颜色（暗色/亮色），让右上角控制钮底色跟随主题 */
    setTitleBarOverlay: (dark: boolean) => ipcRenderer.invoke('window:setTitleBarOverlay', dark),
    resizeStartUp: () => ipcRenderer.invoke('window:resizeStartUp'),
    resizeMain: () => ipcRenderer.invoke('window:resizeMain'),
    /**
     * 打开视频详情独立 BrowserWindow，入参 videoId，返回 {ok,id,error}。
     * 第二参数 listQuery 是主窗口网格当前的排序/筛选条件，详情窗口翻页据此复现同一序列。
     */
    openDetails: (
      videoId: string | number,
      /** edit=true：打开即进入编辑态（右键「修改信息」） */
      opts?: { listQuery?: any; edit?: boolean },
    ) => invokeSafe('window:openDetails', videoId, opts),
    /**
     * 主窗口每次加载列表后调用：同步当前网格的排序 / 筛选到主进程，
     * 供详情窗口翻页定位（send 通道，无返回值）。
     */
    setDetailScope: (listQuery: any) => ipcRenderer.send('window:setDetailScope', listQuery),
    /** 打开内置播放器独立窗口，返回 {ok,id,error} */
    openPlayer: (payload: { path: string; dataId?: number | string }) =>
      invokeSafe('window:openPlayer', payload),
    /** 播放器窗口订阅：复用已存在窗口时切换片源（不整页重载） */
    onPlayerOpen: (callback: (payload: { path: string; dataId?: number | string }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('player:open', handler);
      return () => ipcRenderer.removeListener('player:open', handler);
    },
    /** 打开预告片独立窗口（渲染层点预览图下的「预告片」格子） */
    openTrailer: (payload: any) => invokeSafe('window:openTrailer', payload),
    /** 预告片独立窗口收到的完整载荷（code/url/source/links） */
    onTrailerOpen: (callback: (payload: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('trailer:open', handler);
      return () => ipcRenderer.removeListener('trailer:open', handler);
    },
    /** 独立预告片窗口关闭自己（不影响播放器/详情窗口） */
    closeTrailer: () => sendSafe('trailer:close'),
    /** 播放器窗口的续播进度实时推送（主页卡片即时更新进度条） */
    onPlayerProgress: (callback: (p: {
      Path: string; PositionSec: number; DurationSec: number; Finished: number;
    }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('player:progress', handler);
      return () => ipcRenderer.removeListener('player:progress', handler);
    },
    /**
     * 已观看状态回传：内置播放器起播且播放进度首次 >0 后，主进程写库成功即推送。
     * 打开详情页 / 打开播放器窗口（还没起播）/ 外部播放器都不会推。
     * 统一由主窗口收广播更新列表，避免「播放完卡片角标还停在未看」。
     */
    onVideoWatched: (callback: (p: {
      DataID: number; ViewCount: number; ViewDate: string;
    }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('video:watched', handler);
      return () => ipcRenderer.removeListener('video:watched', handler);
    },
    onStateChange: (callback: (state: { maximized?: boolean; fullscreen?: boolean }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('window:stateChange', handler);
      return () => ipcRenderer.removeListener('window:stateChange', handler);
    },
    /** 详情窗口点击演员 → 通知主窗口聚焦并筛选该演员（send，无返回值） */
    showActorFromDetail: (name: string) => ipcRenderer.send('detail:showActor', name),
    /**
     * 详情窗口点击任意字段（导演/系列/工作室/发行商/类型/标签）→ 通知主窗口按该值筛选。
     * 此前详情页这些入口只弹一句 toast，点了等于没点。
     */
    showFilterFromDetail: (payload: { kind: string; value: string }) =>
      ipcRenderer.send('detail:filter', payload),
    /** 主窗口订阅：详情窗口转发的「按任意字段筛选」指令 */
    onNavFilter: (callback: (payload: { kind: string; value: string }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('nav:filter', handler);
      return () => ipcRenderer.removeListener('nav:filter', handler);
    },
    /** 主窗口订阅：详情窗口转发的「按演员筛选」指令 */
    onNavActor: (callback: (payload: { actorId: number | null; name: string }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('nav:actor', handler);
      return () => ipcRenderer.removeListener('nav:actor', handler);
    },
    /**
     * 详情窗口订阅：主窗口点击其它影片时切换当前详情内容（复用同一窗口，不整页重载）。
     * 载荷可能是纯 id（旧协议），也可能是 { id, edit } —— edit 表示要求直接进入编辑态。
     */
    onDetailsNavigate: (
      callback: (payload: string | number | { id: string | number; edit?: boolean }) => void,
    ) => {
      const handler = (_e: any, payload: any) => callback(payload);
      ipcRenderer.on('details:navigate', handler);
      return () => ipcRenderer.removeListener('details:navigate', handler);
    },
  },

  // ========== 数据库 ==========
  db: {
    list: () => invokeSafe('db:list'),
    open: (dbId: string) => invokeSafe('db:open', dbId),
    create: (config: any) => invokeSafe('db:create', config),
    delete: (dbId: string) => invokeSafe('db:delete', dbId),
    /** 更新库元信息：Name / ScanPath（数组或 JSON 串） / Hide。设置页「影片扫描数据源」用它落盘扫描目录 */
    update: (dbId: string | number, fields: { Name?: string; ScanPath?: string | string[]; Hide?: number }) =>
      invokeSafe('db:update', dbId, fields)
  },
  video: {
    list: (params: any) => invokeSafe('video:list', params),
    get: (id: string) => invokeSafe('video:get', id),
    /** 详情页本地图片清单：{ big, small, extra[], screenshot[], gif }（file:// URL） */
    images: (id: string) => invokeSafe('video:images', id),
    /** 详情页上一部/下一部：{ prev, next, index(1-based), total } */
    neighbors: (id: string) => invokeSafe('video:neighbors', id),
    /** 详情页「跳至第 N 部」：以当前影片所在库为准，返回 { DataID, index } */
    atIndex: (id: string, index: number) => invokeSafe('video:atIndex', id, index),
    update: (id: string, data: any) => invokeSafe('video:update', id, data),
    delete: (id: string | number | (string | number)[]) => invokeSafe('video:delete', id),
    /** 查重：按番号/Hash 找出重复条目（只查不改，删除复用 videoOps.deleteInfo/deleteFile） */
    findDuplicates: (p?: { dbId?: number; mode?: 'vid' | 'hash' | 'both' }) =>
      invokeSafe('video:findDuplicates', p || {}),
    insert: (data: any) => invokeSafe('video:insert', data),
    setLabels: (id: string, labels: string[]) => invokeSafe('video:setLabels', id, labels),
    addToList: (id: string, listName: string) => invokeSafe('video:addToList', id, listName),
    /** 移出清单 */
    removeFromList: (id: string, listName: string) => invokeSafe('video:removeFromList', id, listName),
    /** 库内所有清单（名称 + 影片数） */
    listLists: (p?: { dbId?: number }) => invokeSafe('video:listLists', p || {}),
    /** 新建空清单 */
    createList: (name: string) => invokeSafe('video:createList', name),
    /** 某部影片所在的全部清单名 */
    listsOf: (id: string) => invokeSafe('video:listsOf', id),
    /** 重命名 / 删除清单 */
    renameList: (oldName: string, newName: string) => invokeSafe('video:renameList', oldName, newName),
    deleteList: (name: string) => invokeSafe('video:deleteList', name),
    /** 标记/取消标记影片「不需要同步」：扫描新增会跳过 HideSync=1 的影片 */
    setHideSync: (id: string | number, hide: boolean) => invokeSafe('video:setHideSync', id, hide),
    /** 分类浏览聚合：{ name, count }[]（类型/系列/工作室/导演/标签） */
    classify: (params: any) => invokeSafe('video:classify', params),
    /** 标记已观看（写入 ViewDate，供「最近观看」使用） */
    markWatched: (id: string | number) => invokeSafe('video:markWatched', id),
    /** 收藏 / 取消收藏（写库；此前详情页只改内存，刷新就丢） */
    toggleFavorite: (id: string | number, fav: boolean) =>
      invokeSafe('video:toggleFavorite', id, !!fav)
  },
  // ========== 影片自定义标签 ==========
  label: {
    /** 库内已有标签（去重 + 各自影片数），供详情页「添加标签」时复用 */
    list: (params?: { dbId?: number }) => invokeSafe('label:list', params || {})
  },
  // ========== 扫描 ==========
  scan: {
    start: (params: any) => invokeSafe('scan:start', params),
    cancel: () => invokeSafe('scan:cancel'),
    /** 扫描新增：仅库内未同步影片 → 自动同步（弹窗里配同步项参数，无需目录） */
    new: (params: any) => invokeSafe('scan:new', params),
    /** 已扫描目录列表（记录扫描过的文件夹） */
    folders: (params: { dbId: number }) => invokeSafe('scan:folders', params),
    /** 移除一条已扫描目录记录 */
    folderRemove: (params: { dbId: number; folder: string }) => invokeSafe('scan:folderRemove', params),
    /** 批量设置「自动扫描」标记（folders 为空 = 该库全部目录） */
    folderAuto: (params: { dbId: number; folders: string[]; auto: boolean }) => invokeSafe('scan:folderAuto', params),
    /** 自动扫描状态：配置 + 上次/下次运行 + 是否运行中 */
    autoStatus: () => invokeSafe('scan:autoStatus'),
    /** 某库勾选了「自动扫描」的目录列表（含未扫描过、仅勾选的配置目录） */
    autoFolders: (params: { dbId: number }) => invokeSafe('scan:autoFolders', params),
    /** 更新自动扫描配置（enabled/mode/time/intervalHours/autoSync） */
    autoConfig: (patch: {
      enabled?: boolean; mode?: 'daily' | 'interval'; time?: string;
      intervalHours?: number; autoSync?: boolean;
    }) => invokeSafe('scan:autoConfig', patch),
    /** 立即执行一次后台自动扫描 */
    autoRun: () => invokeSafe('scan:autoRun'),
    /** 重复记录：同 VID / 同 Hash 下存在多个不同本地路径的影片 */
    duplicates: (params: { dbId: number }) => invokeSafe('scan:duplicates', params),
    /** 选择保留哪个重复项 */
    resolveDuplicate: (params: { dbId: number; keepDataId: number; otherDataIds: number[]; keepPath?: string }) =>
      invokeSafe('scan:resolveDuplicate', params),
    /** 批量解决重复记录（「应用全部」）：单次事务处理多组 */
    resolveDuplicates: (params: { dbId: number; items: { keepDataId: number; otherDataIds: number[] }[] }) =>
      invokeSafe('scan:resolveDuplicates', params),
    /** 校验本地文件：检查磁盘文件是否还在，回填 PathExist */
    verify: (params: { dbId: number }) => invokeSafe('scan:verify', params),
    /** 清理失效路径：文件已不在磁盘上的记录清空 Path，从列表中移除（信息保留） */
    clearMissing: (params: { dbId: number }) => invokeSafe('scan:clearMissing', params),
    onProgress: (callback: (progress: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('scan:progress', handler);
      return () => ipcRenderer.removeListener('scan:progress', handler);
    },
    onComplete: (callback: (result: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('scan:complete', handler);
      return () => ipcRenderer.removeListener('scan:complete', handler);
    },
    /** 自动扫描状态推送（配置变更 / 开始 / 结束） */
    onAutoStatus: (callback: (status: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('scan:auto', handler);
      return () => ipcRenderer.removeListener('scan:auto', handler);
    }
  },
  crawler: {
    /** 带链路日志的 fetch：打印参数/耗时/结果，便于定位爬取卡点 */
    fetch: async (params: any) => {
      const t0 = Date.now()
      console.log('[Crawler:Preload] → invoke crawler:fetch', JSON.stringify({ vid: params?.vid, webType: params?.webType }))
      try {
        const r = await invokeSafe('crawler:fetch', params)
        console.log(`[Crawler:Preload] ← crawler:fetch 返回 耗时=${Date.now() - t0}ms ok=${r?.ok} error=${r?.error || '无'} logs=${(r?.data?.logs || []).length}条`)
        if (r?.data?.logs?.length) console.log('[Crawler:Preload] 链路日志:\n' + (r.data.logs as string[]).map(l => '  ' + l).join('\n'))
        return r
      } catch (e: any) {
        console.error(`[Crawler:Preload] ✗ crawler:fetch 异常 耗时=${Date.now() - t0}ms:`, e)
        throw e
      }
    },
    batch: (params: any) => invokeSafe('crawler:batch', params),
    sites: () => invokeSafe('crawler:sites'),
    /** 影片刮削站点连通性检测（设置页「地址配置」逐条测试用） */
    testServer: (params: { url?: string; cookies?: string }) => invokeSafe('crawler:testServer', params),
    onProgress: (callback: (progress: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('crawler:progress', handler);
      return () => ipcRenderer.removeListener('crawler:progress', handler);
    }
  },
  // ========== 统计 / 演员（均从 DB 真实聚合，不再用估算公式）==========
  stats: {
    /** 侧栏各导航项真实计数（全部/收藏/最近观看/演员/标签/类型/系列/工作室/导演） */
    side: (params: any) => invokeSafe('stats:side', params)
  },
  actor: {
    /** 演员列表（带每位演员的作品数 _count） */
    list: (params: any) => invokeSafe('actor:list', params),
    /** 同步演员信息：逐演员抓取资料 → 写库 → 下载头像，过程通过 actor:syncProgress 事件推送 */
    sync: (params: any) => invokeSafe('actor:sync', params),
    /** 取消正在进行的演员同步 */
    cancel: () => invokeSafe('actor:cancel'),
    /** 演员详情（含 ImagePath 本地头像路径 + 作品数） */
    get: (params: { actorId: number; dbId?: number }) => invokeSafe('actor:get', params),
    /** 新增演员（手动录入） */
    create: (params: any) => invokeSafe('actor:create', params),
    /** 编辑演员信息（白名单字段） */
    update: (params: { actorId: number; fields: Record<string, any> }) => invokeSafe('actor:update', params),
    /** 删除演员（同时解除与影片的关联） */
    remove: (params: { actorIds: number[] }) => invokeSafe('actor:delete', params),
    /** 演员参演影片列表 */
    videos: (params: { actorId: number; dbId?: number; page?: number; pageSize?: number }) =>
      invokeSafe('actor:videos', params),
    /**
     * 修复本地图片路径：把磁盘已存在、但库里没记录的图片路径补写进库
     * 适用于升级前已下载 / 手动拷入 / 刮削中断留下的缺口
     */
    syncLocalPaths: (params?: { dbId?: number; dataIds?: number[]; force?: boolean; actors?: boolean }) =>
      invokeSafe('images:syncLocalPaths', params || {}),
    /**
     * 演员信息数据源配置（设置页「演员信息数据源」增删改查）
     * get 返回与内置默认项合并后的完整列表；set 保存后立即对后续同步生效
     */
    sources: () => invokeSafe('actor:sources:get'),
    setSources: (list: any[]) => invokeSafe('actor:sources:set', list),
    /** 演员数据源连通性检测（设置页「演员信息数据源」逐条测试用） */
    testSource: (params: { name?: string; baseUrl?: string; cookies?: string }) => invokeSafe('actor:testSource', params),
    /** 订阅演员同步进度事件 */
    onSyncProgress: (callback: (p: any) => void) => {
      if (typeof callback !== 'function') return () => {}
      const handler = (_e: unknown, p: any) => callback(p)
      ipcRenderer.on('actor:syncProgress', handler)
      return () => ipcRenderer.removeListener('actor:syncProgress', handler)
    }
  },
  // ========== 发现栏目（JavLibrary 榜单）==========
  discovery: {
    /** 演员排行榜：force=true 忽略缓存强制重新抓取 */
    actorRanking: (params?: { force?: boolean; baseUrl?: string }) =>
      invokeSafe('discovery:actorRanking', params || {}),
    /** 影片榜单：高评价 / 新发行（mode=month 上个月 / all 全部，page 从 1 起） */
    videoRanking: (params?: {
      kind?: 'bestRated' | 'newRelease';
      mode?: 'month' | 'all';
      page?: number;
      force?: boolean;
      baseUrl?: string;
    }) => invokeSafe('discovery:videoRanking', params || {}),
    /**
     * 影片详情（应用内展示，不再跳浏览器）：核心信息 + 预览图 + 下载/预览链接
     * videoId 优先（详情页文件名），也可直接给 url；force=true 忽略缓存
     */
    videoDetail: (params?: {
      videoId?: string; url?: string; force?: boolean; baseUrl?: string;
    }) => invokeSafe('discovery:videoDetail', params || {}),
    /**
     * 演员作品页（应用内查看该演员的全部作品，不再跳浏览器）
     * starId（vl_star.php?s=xxxx）优先，也可直接给 url；
     * mode=comments 有评论的影片 / all 所有的影片；page 从 1 起；force=true 忽略缓存
     */
    actorWorks: (params?: {
      starId?: string; url?: string; name?: string;
      mode?: 'comments' | 'all'; page?: number; force?: boolean; baseUrl?: string;
    }) => invokeSafe('discovery:actorWorks', params || {}),
    /** 单个演员头像：本地优先，缺失则从演员数据源抓取落盘 */
    actorAvatar: (params?: { name?: string; remoteUrl?: string }) =>
      invokeSafe('discovery:actorAvatar', params || {}),
    /** 批量补全演员头像（主进程逐个抓取，进度走 discovery:avatarProgress） */
    actorAvatars: (params?: { names?: { name: string; remoteUrl?: string }[] }) =>
      invokeSafe('discovery:actorAvatars', params || {}),
    /** 取消头像批量补全 */
    cancelAvatars: () => invokeSafe('discovery:cancelAvatars'),
    /** 头像补全进度：{ name, current, total, phase, ok, localAvatarPath, error } */
    onAvatarProgress: (callback: (p: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('discovery:avatarProgress', handler);
      return () => ipcRenderer.removeListener('discovery:avatarProgress', handler);
    },
    /** 当前生效的 JavLibrary 站点根地址 */
    libraryBaseUrl: () => invokeSafe('discovery:libraryBaseUrl'),
    // ---- 意向收藏：远程影片的「想看」清单 ----
    /** 清单（收藏时间倒序），已回填本地库命中 */
    wishlistList: () => invokeSafe('discovery:wishlistList'),
    /** 某番号是否已收藏：{ has, key } */
    wishlistHas: (params?: WishInput) => invokeSafe('discovery:wishlistHas', params || {}),
    /** 加入收藏（已存在则刷新快照）：{ item, added } */
    wishlistAdd: (params?: WishInput) => invokeSafe('discovery:wishlistAdd', params || {}),
    /** 取消收藏：{ removed } */
    wishlistRemove: (params?: WishInput) => invokeSafe('discovery:wishlistRemove', params || {}),
    /** 改备注：{ updated } */
    wishlistNote: (params?: WishInput & { note?: string }) => invokeSafe('discovery:wishlistNote', params || {}),
    /** 清空清单：{ cleared } */
    wishlistClear: () => invokeSafe('discovery:wishlistClear'),
    // ---- 在线影片「不感兴趣」（与收藏独立） ----
    uninterestedHas: (params?: UninterestedInput) => invokeSafe('discovery:uninterestedHas', params || {}),
    uninterestedSet: (params?: UninterestedInput & { value?: boolean }) => invokeSafe('discovery:uninterestedSet', params || {}),
    // ---- 在线查看历史 ----
    viewedList: (params?: ViewHistoryListParams) => invokeSafe('discovery:viewedList', params || {}),
    // ---- T2 在线片源探测 ----
    probeStreaming: (params: any) => invokeSafe('discovery:probeStreaming', params),
    /** 探测进度实时推送（每站开始/完成一条） */
    onStreamingProgress: (callback: (ev: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('discovery:streamingProgress', handler);
      return () => ipcRenderer.removeListener('discovery:streamingProgress', handler);
    },
    /** Netflav 主页 SWR 后台刷新完成推送（payload: NetflavHome）——渲染层静默替换 */
    onNetflavHomeUpdated: (callback: (p: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('discovery:netflavHomeUpdated', handler);
      return () => ipcRenderer.removeListener('discovery:netflavHomeUpdated', handler);
    },
    /** Netflav 年度页封面后台补全完成推送（payload: {year}）——渲染层静默重拉拿完整封面 */
    onNetflavYearCovers: (callback: (p: { year: string }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('discovery:netflavYearCovers', handler);
      return () => ipcRenderer.removeListener('discovery:netflavYearCovers', handler);
    },
    /** Netflav 列表后台分页合并/封面补全完成推送（payload: {path}）——渲染层静默重拉拿全量 */
    onNetflavListUpdated: (callback: (p: { path: string }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('discovery:netflavListUpdated', handler);
      return () => ipcRenderer.removeListener('discovery:netflavListUpdated', handler);
    },
    /** 影片详情 SWR 后台刷新完成推送（payload: {key, payload, videoId, url}）——渲染层静默替换当前详情 */
    onDetailUpdated: (callback: (p: { key: string; payload: any; videoId?: string; url?: string }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('discovery:detailUpdated', handler);
      return () => ipcRenderer.removeListener('discovery:detailUpdated', handler);
    },
    streamingSites: () => invokeSafe('discovery:streamingSites'),
    // ---- 磁力聚合搜索（other-func2 六引擎移植）----
    netflavHome: (params: any) => invokeSafe('discovery:netflavHome', params),
    netflavList: (params: any) => invokeSafe('discovery:netflavList', params),
    netflavImage: (params: any) => invokeSafe('discovery:netflavImage', params),
    netflavImageBatch: (params: any) => invokeSafe('discovery:netflavImageBatch', params),
    netflavYear: (params: any) => invokeSafe('discovery:netflavYear', params),
    javdbTab: (params: any) => invokeSafe('discovery:javdbTab', params),
    javbusTab: (params: any) => invokeSafe('discovery:javbusTab', params),
    javdbImage: (params: any) => invokeSafe('discovery:javdbImage', params),
    javdbImageBatch: (params: any) => invokeSafe('discovery:javdbImageBatch', params),
    previewImage: (params: any) => invokeSafe('discovery:previewImage', params),
    fullVideoResolve: (params: any) => invokeSafe('discovery:fullVideoResolve', params),
    magnetSearch: (params: any) => invokeSafe('discovery:magnetSearch', params),
    onMagnetProgress: (callback: (ev: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('discovery:magnetProgress', handler);
      return () => ipcRenderer.removeListener('discovery:magnetProgress', handler);
    },
    trailerSources: (params: any) => invokeSafe('discovery:trailerSources', params),
    trailerFetch: (params: any) => invokeSafe('discovery:trailerFetch', params),
    prepareTrailer: (params: any) => invokeSafe('discovery:prepareTrailer', params),
    trailerSuccess: (params: any) => invokeSafe('discovery:trailerSuccess', params),
    // 3.4 Javxy 个人口令 / 账号状态 / 中转探测
    javxyAccount: () => invokeSafe('discovery:javxyAccount'),
    javxySetToken: (params: any) => invokeSafe('discovery:javxySetToken', params),
    javxyClearToken: () => invokeSafe('discovery:javxyClearToken'),
    javxyProxyStatus: () => invokeSafe('discovery:javxyProxyStatus'),
    // ---- T3 演员黑名单 ----
    blacklistActors: () => invokeSafe('discovery:blacklistActors'),
    toggleActorBlacklist: (params: any) => invokeSafe('discovery:toggleActorBlacklist', params),
    // ---- 站点访问加速（方案 A 镜像池 / B DoH / C IP 兜底）----
    siteAccelConfig: () => invokeSafe('discovery:siteAccelConfig'),
    setSiteAccelConfig: (params: any) => invokeSafe('discovery:setSiteAccelConfig', params),
    siteIpMap: () => invokeSafe('discovery:siteIpMap'),
    setSiteIpMap: (params: any) => invokeSafe('discovery:setSiteIpMap', params),
    siteHealth: () => invokeSafe('discovery:siteHealth'),
    autoIpPool: () => invokeSafe('discovery:autoIpPool'),
    clearAutoIp: () => invokeSafe('discovery:clearAutoIp'),
    applyAutoIp: () => invokeSafe('discovery:applyAutoIp'),
    serverBaseSync: () => invokeSafe('discovery:serverBaseSync'),
    serverBaseRecommend: () => invokeSafe('discovery:serverBaseRecommend'),
  },

  // ========== 发现 → JavDB 内嵌网页（主进程 WebContentsView 渲染）==========
  javdb: {
    /** 系统配置里的 JavDB 域名与 Cookie（Servers.pluginID='db'） */
    config: () => invokeSafe('javdb:config'),
    /** 挂载视图到主窗口（首次会顺带加载站点首页） */
    attach: (params: {
      bounds: { x: number; y: number; width: number; height: number };
      url?: string;
    }) => invokeSafe('javdb:attach', params),
    /** 同步视图矩形（高频，fire-and-forget） */
    bounds: (b: { x: number; y: number; width: number; height: number }) =>
      sendSafe('javdb:bounds', b),
    /** 被弹层遮挡时隐藏（fire-and-forget） */
    visible: (v: boolean) => sendSafe('javdb:visible', { visible: v }),
    /** 切走标签页时摘下视图（fire-and-forget） */
    detach: () => sendSafe('javdb:detach'),
    /** 导航到指定地址（地址补协议在主进程完成） */
    load: (url: string) => invokeSafe('javdb:load', url),
    /** 工具栏动作：back / forward / reload / stop */
    command: (action: 'back' | 'forward' | 'reload' | 'stop') =>
      invokeSafe('javdb:command', { action }),
    /** 当前导航状态（地址 + 前进后退可用性） */
    state: () => invokeSafe('javdb:state'),
    /** 用系统默认浏览器打开（不传则用配置域名） */
    openExternal: (url?: string) => invokeSafe('javdb:openExternal', url),
    /** 订阅视图事件：loading / dom-ready / loaded / navigate / fail / crash / unresponsive */
    onViewEvent: (callback: (e: ListenerArg<'javdb', 'onViewEvent'>) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('javdb:viewEvent', handler);
      return () => ipcRenderer.removeListener('javdb:viewEvent', handler);
    },
  },

  // ========== 在线片源 → 程序内观看（独立 BrowserWindow）==========
  onlinewatch: {
    /** 打开（或聚焦）观看窗口并加载目标站点地址；失败时渲染层回退系统浏览器 */
    open: (p: { url: string; name?: string }) =>
      invokeSafe('onlinewatch:open', p),
    /** 兜底出口：交给系统浏览器打开 */
    openExternal: (url: string) => invokeSafe('onlinewatch:openExternal', url),
  },

  // ========== 刮削全链路（抓取 → 入库 → 下载图片 → 演员 → 预览图）==========
  scrape: {
    /** 单条：传 dataId，或传 vid + dbId 由主进程回查 */
    start: (params: any) => invokeSafe('scrape:start', params),
    /** 批量：传 { dbId, onlyMissing, site } 或 { dataIds } */
    batch: (params: any) => invokeSafe('scrape:batch', params),
    list: () => invokeSafe('scrape:list'),
    cancel: (params: any) => invokeSafe('scrape:cancel', params),
    /** 设置刮削并发数（设置页改完立即生效） */
    setConcurrency: (n: number) => invokeSafe('scrape:setConcurrency', n),
    // 主 → 渲 事件
    onProgress: (callback: (snapshot: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('scrape:progress', handler);
      return () => ipcRenderer.removeListener('scrape:progress', handler);
    },
    onInfoSaved: (callback: (payload: { dataId: number }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('scrape:infoSaved', handler);
      return () => ipcRenderer.removeListener('scrape:infoSaved', handler);
    },
    onDone: (callback: (snapshot: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('scrape:done', handler);
      return () => ipcRenderer.removeListener('scrape:done', handler);
    }
  },
  ffmpeg: {
    screenshot: (params: any) => invokeSafe('ffmpeg:screenshot', params),
    gif: (params: any) => invokeSafe('ffmpeg:gif', params),
    info: (filePath: string) => invokeSafe('ffmpeg:info', filePath),
    /** 环境自检：ffmpeg/ffprobe 路径、版本、可用编码器 */
    check: () => invokeSafe('ffmpeg:check'),
    /** 压缩预设列表 */
    presets: () => invokeSafe('ffmpeg:presets'),
    /** 探测可用的硬件编码器（NVENC / QSV / AMF，带冒烟验证） */
    hwencoders: (force?: boolean) => invokeSafe('ffmpeg:hwencoders', force),
    /** 生成截图（后台任务，输出目录与主程序读取截图的位置一致） */
    screenshotTask: (o?: { dataId?: number; videoPath?: string; count?: number; force?: boolean }) =>
      invokeSafe('ffmpeg:screenshotTask', o),
    /** 生成 GIF（后台任务） */
    gifTask: (o?: { dataId?: number; videoPath?: string; duration?: number; width?: number; height?: number }) =>
      invokeSafe('ffmpeg:gifTask', o),
    /** 单部压缩（后台任务，立即返回 taskId） */
    compress: (opts: { input: string; dataId?: number; presetId?: string; mode?: 'replace' | 'new-file'; keepBackup?: boolean; outputSuffix?: string; threads?: number }) =>
      invokeSafe('ffmpeg:compress', opts),
    /** 批量压缩 */
    compressBatch: (list: Array<{ input: string; dataId?: number; presetId?: string; mode?: 'replace' | 'new-file'; keepBackup?: boolean; outputSuffix?: string; threads?: number }>, concurrency?: number) =>
      invokeSafe('ffmpeg:compressBatch', list, concurrency),
    /** 设置压缩并发数（1~4） */
    compressConcurrency: (n: number) => invokeSafe('ffmpeg:compressConcurrency', n),
    /** 批量压缩的候选影片（直接查库，含 Path/Size/VID） */
    compressCandidates: (o?: { dbId?: number; minSizeMB?: number; limit?: number }) =>
      invokeSafe('ffmpeg:compressCandidates', o),

    /** 单部截断：去掉片头 N 秒，另存新文件（后台任务，立即返回 taskId） */
    trim: (opts: { input: string; dataId?: number; startSec: number; mode?: 'copy' | 'encode'; crf?: number; preset?: string; threads?: number; outputSuffix?: string; outputDir?: string; faststart?: boolean }) =>
      invokeSafe('ffmpeg:trim', opts),
    /** 批量截断 */
    trimBatch: (list: Array<{ input: string; dataId?: number; startSec: number; mode?: 'copy' | 'encode'; crf?: number; preset?: string; threads?: number; outputSuffix?: string; outputDir?: string; faststart?: boolean; overwrite?: boolean }>, concurrency?: number) =>
      invokeSafe('ffmpeg:trimBatch', list, concurrency),
    /** 读截断配置（预设秒数 / 默认秒数 / 后缀 / 模式…） */
    trimConfig: () => invokeSafe('ffmpeg:trimConfig'),
    /** 写截断配置 */
    setTrimConfig: (cfg: {
      Presets?: number[]; DefaultSeconds?: number; Mode?: 'copy' | 'encode';
      Suffix?: string; Crf?: number; Concurrency?: number;
      Preset?: string; Faststart?: boolean; OutputDir?: string | null;
    }) => invokeSafe('ffmpeg:setTrimConfig', cfg),
  },
  config: {
    get: (key: string) => invokeSafe('config:get', key),
    set: (key: string, value: any) => invokeSafe('config:set', key, value),
    getAll: () => invokeSafe('config:getAll')
  },
  magnet: {
    copy: (magnetLink: string) => invokeSafe('magnet:copy', magnetLink),
    list: (vidOrDataId: string | number) => invokeSafe('magnet:list', vidOrDataId),
    parse: (link: string) => invokeSafe('magnet:parse', link)
  },
  // ========== r18 PostgreSQL 镜像数据源 ==========
  r18: {
    /** 测试连接（可传表单配置临时验证，不持久化） */
    test: (cfg?: any) => invokeSafe('r18:test', cfg),
    /** 试查番号（基于已启用配置） */
    lookup: (vid: string) => invokeSafe('r18:lookup', vid)
  },
  // ========== 下载 ==========
  download: {
    image: (params: any) => invokeSafe('download:image', params),
    queue: (params: any) => invokeSafe('download:queue', params),
    list: () => invokeSafe('download:list'),
    cancel: (taskId: string) => invokeSafe('download:cancel', taskId),
    wait: (params: any) => invokeSafe('download:wait', params),
    file: (params: any) => invokeSafe('download:file', params),
    onProgress: (callback: (list: any[]) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('download:progress', handler);
      return () => ipcRenderer.removeListener('download:progress', handler);
    },
    /** 【⑯】网页另存（download:file）的真进度：{ url, name, loaded, total } */
    onFileProgress: (callback: (p: { url: string; name: string; loaded: number; total: number }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('download:fileProgress', handler);
      return () => ipcRenderer.removeListener('download:fileProgress', handler);
    }
  },
  task: {
    list: () => invokeSafe('task:list'),
    cancel: (taskId: string) => invokeSafe('task:cancel', taskId),
    restart: (taskId: string) => invokeSafe('task:restart', taskId),
    remove: (taskIds: string[]) => invokeSafe('task:remove', taskIds),
    /** 继续任务（断点续传 / 重新执行）：{ kind, taskId } */
    resume: (kind: string, taskId: string) => invokeSafe('task:resume', kind, taskId),
    /** 全量统计：{ total, running, pending, completed, failed, canceled, byKind } */
    stats: () => invokeSafe('task:stats'),
    /** 取消所有进行中/等待中的任务 */
    cancelAll: () => invokeSafe('task:cancelAll'),
    /** 清空已完成/失败/取消的历史记录 */
    clearFinished: () => invokeSafe('task:clearFinished'),
    /** 任务日志 */
    logs: (taskId: string) => invokeSafe('task:logs', taskId)
  },
  // ========== 视频操作（播放/路径/复制/删除） ==========
  videoOps: {
    play: (videoPath: string) => invokeSafe('videoOps:play', videoPath),
    openPath: (type: number, dataID: string) => invokeSafe('videoOps:openPath', type, dataID),
    openWeb: (url: string) => invokeSafe('videoOps:openWeb', url),
    deleteInfo: (dataID: string | number) => invokeSafe('videoOps:deleteInfo', dataID),
    /** 删除视频文件：带 dataId 时删除后会同步把该条 PathExist 置 0 */
    deleteFile: (filePath: string, dataId?: string | number) =>
      invokeSafe('videoOps:deleteFile', filePath, dataId),
    copyFile: (videoPath: string) => invokeSafe('videoOps:copyFile', videoPath),
    copyPath: (filePath: string) => invokeSafe('videoOps:copyPath', filePath),
    openImageFolder: (dataID: string | number) => invokeSafe('videoOps:openImageFolder', dataID),
    /** 另存图片：src 支持 file:// URL / 本地路径 / http(s) 远程地址 */
    saveImage: (src: string, targetPath: string) => invokeSafe('videoOps:saveImage', src, targetPath),
    /** 批量移动视频文件到目标目录，并同步更新库内 Path */
    moveFiles: (items: { dataId: number | string; from: string }[], targetDir: string) =>
      invokeSafe('videoOps:moveFiles', items, targetDir)
  },
  // ========== NFO 导入/导出 ==========
  nfo: {
    parseFile: (filePath: string) => invokeSafe('nfo:parseFile', filePath),
    parseXml: (xml: string) => invokeSafe('nfo:parseXml', xml),
    save: (filePath: string, data: any) => invokeSafe('nfo:save', filePath, data),
    exportByDataId: (dataID: string) => invokeSafe('nfo:exportByDataId', dataID),
    mapWebType: (source: string) => invokeSafe('nfo:mapWebType', source)
  },
  // ========== 重命名 ==========
  rename: {
    applyTemplate: (cfg: any, vars: any) => invokeSafe('rename:applyTemplate', cfg, vars),
    detectSubsection: (fileNameNoExt: string) => invokeSafe('rename:detectSubsection', fileNameNoExt),
    getDefaultConfig: () => invokeSafe('rename:getDefaultConfig'),
    listVariables: () => invokeSafe('rename:listVariables'),
    previewBatch: (dataIDs: (string | number)[], cfg: any) => invokeSafe('rename:previewBatch', dataIDs, cfg),
    executeBatch: (items: any[]) => invokeSafe('rename:executeBatch', items)
  },
  // ========== 文件名规范化（文件名与番号不一致的批量修正） ==========
  filenameFix: {
    scan: (params?: { dbId?: number }) => invokeSafe('filenameFix:scan', params),
    apply: (items: { dataId: number; oldPath: string; newPath: string }[]) =>
      invokeSafe('filenameFix:apply', items)
  },
  // ========== 离线字幕生成（ASR + 翻译） ==========
  subtitle: {
    checkEnv: () => invokeSafe('subtitle:checkEnv'),
    /** 一次性体检：缺什么、该怎么办 */
    diagnose: () => invokeSafe('subtitle:diagnose'),
    /** 模型直链清单 */
    models: () => invokeSafe('subtitle:models'),
    /** 从本地 whisper 预编译包提取引擎 */
    installEngine: (params: { zipPath: string }) => invokeSafe('subtitle:installEngine', params),
    /** 生成离线翻译脚本并写入配置 */
    setupTranslate: () => invokeSafe('subtitle:setupTranslate'),
    /** 在资源管理器中定位文件 */
    reveal: (filePath: string) => invokeSafe('subtitle:reveal', filePath),
    list: () => invokeSafe('subtitle:list'),
    generate: (params: { videoPath: string; dataId?: number }) => invokeSafe('subtitle:generate', params),
    batch: (params: { dataIds?: number[]; videoPaths?: string[] }) => invokeSafe('subtitle:batch', params),
    cancel: (params?: { taskId?: string; all?: boolean }) => invokeSafe('subtitle:cancel', params),
    setConcurrency: (n: number) => invokeSafe('subtitle:setConcurrency', n),
    outputPath: (videoPath: string) => invokeSafe('subtitle:outputPath', videoPath),
    /** 选已有的字幕文件（可多选），用于「已有字幕转中文」 */
    pickFiles: () => invokeSafe('subtitle:pickFiles'),
    /** 把选中的字幕文件批量翻译成中文 */
    translateFiles: (params: { files: string[] }) => invokeSafe('subtitle:translateFiles', params),
    /** 字幕文件转中文：文件级进度 */
    onFileProgress: (callback: (data: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('subtitle:fileProgress', handler);
      return () => ipcRenderer.removeListener('subtitle:fileProgress', handler);
    },
    /** 字幕文件转中文：翻译行级进度 */
    onFileLine: (callback: (data: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('subtitle:fileLine', handler);
      return () => ipcRenderer.removeListener('subtitle:fileLine', handler);
    },
    /** 字幕文件转中文：实时日志 */
    onFileLog: (callback: (data: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('subtitle:fileLog', handler);
      return () => ipcRenderer.removeListener('subtitle:fileLog', handler);
    },
    onProgress: (callback: (snapshot: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('subtitle:progress', handler);
      return () => ipcRenderer.removeListener('subtitle:progress', handler);
    },
    onDone: (callback: (snapshot: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('subtitle:done', handler);
      return () => ipcRenderer.removeListener('subtitle:done', handler);
    },
  },
  // ========== 系统对话框 ==========
  dialog: {
    openDirectory: (opts?: any) => invokeSafe('dialog:openDirectory', opts),
    openDirectories: (opts?: any) => invokeSafe('dialog:openDirectories', opts),
    openFile: (opts?: any) => invokeSafe('dialog:openFile', opts),
    saveFile: (opts?: any) => invokeSafe('dialog:saveFile', opts)
  },
  // ========== 旧库导入 ==========
  importLegacy: {
    detect: () => invokeSafe('db:detectLegacy'),
    start: (opts: any) => invokeSafe('db:importLegacy', opts)
  },
  // ========== 内置播放器（自研播放器）==========
  player: {
    /** 本地视频路径 → 可播放 URL（自定义协议，支持 Range 拖动） */
    mediaUrl: (filePath: string) => invokeSafe('player:mediaUrl', filePath),
    /** 读取上次播放进度（无则 data 为 null） */
    getProgress: (filePath: string) => invokeSafe('player:getProgress', filePath),
    /** 上报播放进度 */
    saveProgress: (p: {
      path: string; dataId?: number; dbId?: number;
      positionSec: number; durationSec: number; finished?: boolean;
    }) => invokeSafe('player:saveProgress', p),
    /** 追加一条播放记录 */
    addHistory: (p: {
      path: string; dataId?: number; dbId?: number;
      title?: string; vid?: string; durationSec?: number;
    }) => invokeSafe('player:addHistory', p),
    /** 最近播放（同文件去重，按时间倒序） */
    history: (limit?: number) => invokeSafe('player:history', limit),
    clearHistory: () => invokeSafe('player:clearHistory'),
    removeHistory: (id: number) => invokeSafe('player:removeHistory', id),
    /** 批量查询播放进度（列表页用） */
    progressMap: (paths: string[]) => invokeSafe('player:progressMap', paths),
    /** 读本地字幕文本文件（srt/vtt/ass，限 2MB） */
    readTextFile: (filePath: string) => invokeSafe('player:readTextFile', filePath),
    /** 清除续播进度 */
    clearProgress: (filePath: string) => invokeSafe('player:clearProgress', filePath),
    /** 强制用外部播放器打开（内置播放器的降级通路，始终可用） */
    playExternal: (filePath: string) => invokeSafe('player:playExternal', filePath),
    // ---- 字幕搜索/预览/下载（other-func2 迅雷字幕接口）----
    subtitleSearch: (videoPath: string) => invokeSafe('player:subtitleSearch', videoPath),
    subtitleDownload: (params: { videoPath: string; name: string; ext: string; url: string }) =>
      invokeSafe('player:subtitleDownload', params),
    subtitlePreview: (params: { name: string; ext: string; url: string }) =>
      invokeSafe('player:subtitlePreview', params),
  },
  // ========== mpv 播放内核（内置播放器的画面引擎，UI 走透明控制层）==========
  mpv: {
    /** mpv 是否可用（找到 mpv.exe）/ 是否已在运行 */
    ready: () => invokeSafe('mpv:ready'),
    /** 加载并播放本地文件（主进程负责 loadfile / 续播 seek / 写播放记录） */
    load: (p: {
      path: string; dataId?: number; dbId?: number;
      startSec?: number; durationSec?: number;
    }) => invokeSafe('mpv:load', p),
    play: () => invokeSafe('mpv:play'),
    pause: () => invokeSafe('mpv:pause'),
    toggle: () => invokeSafe('mpv:toggle'),
    /** 跳转：mode=absolute 绝对秒 / relative 相对秒 */
    seek: (sec: number, mode?: 'absolute' | 'relative') => invokeSafe('mpv:seek', { sec, mode }),
    volume: (v: number) => invokeSafe('mpv:volume', v),
    mute: (m: boolean) => invokeSafe('mpv:mute', m),
    speed: (r: number) => invokeSafe('mpv:speed', r),
    /** 停止并释放文件句柄（截断 / 移动文件前必须调用） */
    stop: () => invokeSafe('mpv:stop'),
    /** 加载外挂字幕（mpv 原生渲染，支持 srt/vtt/ass/ssa） */
    subtitle: (file: string) => invokeSafe('mpv:subtitle', file),
    /** 主动拉取当前播放状态（pause/volume/mute/speed/time-pos/duration）。
     *  observe 只在变化时推送，UI 挂载后必须拉一次才不会一直显示"暂停中"的大播放键 */
    state: () => invokeSafe('mpv:state'),
    /** 设置字幕属性（白名单 sub-*：visibility/delay/pos/scale/font/color） */
    setProp: (p: { name: string; value: any }) => invokeSafe('mpv:setProp', p),
    /** 当前位置/时长快照（读主进程缓存的最近观察值，不打扰 mpv） */
    snapshot: () => invokeSafe('mpv:snapshot'),
    /** 订阅属性变化（time-pos / duration / pause / eof-reached / volume / mute / speed） */
    onProp: (callback: (p: { name: string; value: any }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('mpv:prop', handler);
      return () => ipcRenderer.removeListener('mpv:prop', handler);
    },
    /** 订阅 mpv 原始事件（文件加载完成、结束等） */
    onEvent: (callback: (ev: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('mpv:event', handler);
      return () => ipcRenderer.removeListener('mpv:event', handler);
    }
  },
  migrateLegacy: {
    start: (opts: { datasPath: string; targetDbId?: number }) => invokeSafe('db:migrateLegacy', opts)
  },

  // ========== 猜你喜欢：只暴露用途受限的方法，不暴露任意通道 / 路径 / DB ==========
  recommend: {
    load: (p: RecommendLoadParams) => invokeSafe('recommend:load', p),
    profile: (p: { dbId: number }) => invokeSafe('recommend:profile', p),
    setPref: (p: RecommendPrefParams) => invokeSafe('recommend:setPref', p),
    setDislike: (p: RecommendDislikeParams) => invokeSafe('recommend:setDislike', p),
    recordExposure: (p: RecommendExposureParams) => invokeSafe('recommend:exposure', p),
    recordBrowse: (p: { dataId: number }) => invokeSafe('recommend:recordBrowse', p),
    clear: (p?: { opId?: string }) => invokeSafe('recommend:clear', p),
  },

  // ========== 磁盘分析：统计 + 只删源文件（保留刮削信息）==========
  disk: {
    analyze: (p: DiskAnalyzeParams) => invokeSafe('disk:analyze', p),
    delete: (p: DiskDeleteParams) => invokeSafe('disk:delete', p),
  },

  // ========== 磁盘归档：影片集中搬运 + 路径回写 + 进度迁移 ==========
  archive: {
    /** 当前库可归档影片清单（渲染层按源目录分组） */
    list: (p: { dbId: number }) => invokeSafe('archive:list', p),
    /** 生成归档计划（只读探测：命名/冲突/跨盘/只读标记），30 分钟内可执行 */
    plan: (p: { dbId: number; dataIds: number[]; options: any }) => invokeSafe('archive:plan', p),
    /** 执行归档（后台任务）：进度走 archive:progress，完成走 archive:complete */
    execute: (p: { planId: string }) => invokeSafe('archive:execute', p),
    onProgress: (callback: (p: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('archive:progress', handler);
      return () => ipcRenderer.removeListener('archive:progress', handler);
    },
    onComplete: (callback: (r: { ok: boolean; result?: any; error?: string }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('archive:complete', handler);
      return () => ipcRenderer.removeListener('archive:complete', handler);
    },
  },

  /**
   * 关键资源目录（数据库 / 刮削图片 / 发现缓存 / 日志）。
   * 默认全在 C 盘 userData 下，这里支持改路径并把已有数据迁移过去，
   * 配置落在 <userData>/resource-paths.json（先于 DB 读取，不随 data 目录搬家）。
   */
  resource: {
    /** 当前生效路径 + 各项体积统计；传 { stats: false } 只取路径（大目录时先秒开再补体积） */
    get: (opts?: { stats?: boolean }) => invokeSafe('resource:get', opts),
    /** 打开系统目录选择框（取消返回 null） */
    pickDir: (opts?: { title?: string; defaultPath?: string }) => invokeSafe('resource:pickDir', opts),
    /** 只改路径、不搬文件 */
    set: (patch: Record<string, string>) => invokeSafe('resource:set', patch),
    /** 一键设定：四项统一挂到同一个根目录（不搬文件） */
    setRoot: (root: string) => invokeSafe('resource:setRoot', root),
    /** 迁移：搬运旧目录内容到新目录并持久化 */
    migrate: (patch: Record<string, string>) => invokeSafe('resource:migrate', patch),
    /** 一键迁移：四项统一挂到同一个根目录**并把已有数据搬过去**（必须走这个，不能 setRoot + migrate 拼） */
    migrateRoot: (root: string) => invokeSafe('resource:migrateRoot', root),
    /** 在资源管理器里打开某项资源目录 */
    openDir: (kind: string) => invokeSafe('resource:openDir', kind)
  }
} satisfies ApiContract;

contextBridge.exposeInMainWorld('api', api);

export {};
