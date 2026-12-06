// api-contract.ts：渲染层 ↔ 主进程之间 window.api 的唯一契约
//
// 这份契约以前有两份各自手抄的副本：
//   - electron/preload.ts 里 exposeInMainWorld('api', {...}) 的对象字面量 —— 运行时的真相
//   - src/vite-env.d.ts 里手写的 ApiWindow 接口 —— 给渲染层用的类型
// 两边不同步时**编译不报错**，要到真正调用那一刻才会炸 `window.api.xxx is not a function`，
// 而且炸在一个跟改动点八竿子打不着的地方。
//
// 现在这一份是唯一真源：
//   - preload.ts 的 api 对象 `satisfies ApiContract`   —— 少实现 / 拼错方法名 = 编译错误
//   - src/vite-env.d.ts 的 Window.api 直接引用它       —— 渲染层看到的和实现的是同一份类型
//
// 新增通道的正确顺序：① 主进程 ipcHandle 注册 ② preload 暴露 ③ 这里补签名。
// 顺序反过来也没关系 —— 只要契约先落地，satisfies 会立刻把没实现的地方标出来。
//
// 注意：这里是纯类型文件，运行期不存在。别在里面放常量或函数。

import type {
  ActorRankItem, ActorWorksPayload, DiscoveryPayload, VideoDetailPayload, VideoRankItem,
  RecommendDislikeParams, RecommendExposureParams, RecommendLoadParams, RecommendPrefParams,
  RecommendProfileDTO, RecommendSnapshotDTO,
  DiskAnalyzeDTO, DiskAnalyzeParams, DiskDeleteParams, DiskDeleteResult,
  ArchiveListDTO, ArchivePlanDTO, ArchivePlanParams, ArchiveExecuteParams,
  ArchiveExecuteAccepted, ArchiveExecuteResult, ArchiveProgress,
  WishInput, WishItem, UninterestedInput, ViewHistoryList, ViewHistoryListParams,
} from '../../src/types';

// ============================ 载荷类型 ============================
export type WindowStateChange = { maximized?: boolean; fullscreen?: boolean };

/**
 * 预告片解析结果：与 Tampermonkey/other-func.js 的
 * TrailerResolver.result() / showTrailerOverlay() 参数一一对应。
 * 注意它不是「一堆候选 URL」，而是单个来源 + 画质表 + 备用线路。
 */
export type TrailerPlaybackResult = {
  /** 当前播放地址（qualities[quality] || trailer） */
  url: string;
  /** 展示名，例如 "Javxy | JavTrailers" */
  source: string;
  /** 原始来源名，例如 "JavTrailers" */
  javxySource: string;
  /** 'hls' 必须由渲染层 hls.js 播放；'video' 用原生 <video src> */
  type: 'hls' | 'video';
  /** 画质表，例如 { hhb, hmb, mmb } */
  qualities: Record<string, string>;
  quality: string | null;
  /** 备用画质 / 线路（播放失败先在这里换） */
  urls: string[];
  directUrl: string;
  proxied: boolean;
  requiresJP: boolean;
  /** 备用来源名（不是 URL） */
  fallbackSources: string[];
  requestID: string;
  endpoint: string;
};

/**
 * 打开预告片独立窗口的载荷。
 * code/url 至少给一个：只给 code 时独立窗口内重新解析（脚本 boot() 的 resolver 分支），
 * 给了 url 时直接挂载（脚本 boot() 的 hls 分支）。links 是详情评论区的取源线索。
 */
export type TrailerOpenPayload = {
  code?: string;
  url?: string;
  source?: string;
  type?: 'hls' | 'video';
  links?: Array<{ url: string; kind: string }>;
};

export type IpcResult<T = any> = { ok: boolean; data?: T; error?: string };

/** JavDB 内嵌视图的导航状态 */
export type JavDbNavState = {
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
};

/** JavDB 内嵌视图推给渲染层的事件 */
export type JavDbViewEvent = {
  type: 'loading' | 'dom-ready' | 'loaded' | 'navigate'
  | 'fail' | 'crash' | 'unresponsive' | 'responsive';
  url?: string;
  /** 已本地化的错误文案 */
  text?: string;
  code?: number;
  canGoBack?: boolean;
  canGoForward?: boolean;
};

/** 单个压缩任务的参数 */
export type CompressTaskPayload = {
  input: string;
  dataId?: number;
  presetId?: string;
  /** replace = 压缩后替换原文件；new-file = 保留原文件另存一份 */
  mode?: 'replace' | 'new-file';
  keepBackup?: boolean;
  outputSuffix?: string;
  threads?: number;
  /** 硬件解码方式（cuda / qsv / d3d11va）；留空 = 软解 */
  hwaccel?: string;
  /** 输出最大高度（只缩不放），0 = 保持原始分辨率 */
  maxHeight?: number;
  /** 速度档位 */
  speed?: 'fast' | 'balanced' | 'quality';
};

/** 单个截断任务的参数（去掉片头 N 秒，同目录另存新文件） */
export type TrimTaskPayload = {
  input: string;
  dataId?: number;
  /** 从开头截掉的秒数 */
  startSec: number;
  /** copy = 流拷贝（快、无损、起点吸附关键帧）；encode = 重新编码（精确但慢） */
  mode?: 'copy' | 'encode';
  /** encode 模式的画质 crf */
  crf?: number;
  /** encode 模式的速度档 */
  preset?: string;
  threads?: number;
  /** 输出文件名后缀 */
  outputSuffix?: string;
  /** 输出目录（留空 = 与源文件同目录）；指到另一块磁盘可加快机械硬盘的处理 */
  outputDir?: string;
  /** 是否把 moov 移到文件头；开启会让大文件耗时翻倍，默认 false */
  faststart?: boolean;
  /** 截断后是否覆盖原文件（直接替换源文件），默认 true */
  overwrite?: boolean;
};

/** 截断配置（设置保存用） */
export type TrimConfig = {
  /** 预设秒数列表（快捷选项） */
  Presets: number[];
  DefaultSeconds: number;
  Mode: 'copy' | 'encode';
  Suffix: string;
  Crf: number;
  Concurrency: number;
  /** encode 模式编码速度档 */
  Preset: string;
  /** 是否把 moov 移到文件头（便于网络边下边播）；开启会让大文件耗时翻倍 */
  Faststart: boolean;
  /** 输出目录（null = 与源文件同目录） */
  OutputDir: string | null;
  /** 截断后是否覆盖原文件（直接替换源文件），默认 true */
  Overwrite: boolean;
};

/** 任务统计（task:stats 返回） */
export type TaskStatBucket = {
  total: number; pending: number; running: number;
  completed: number; failed: number; canceled: number;
};

export type TaskStats = TaskStatBucket & {
  byKind: Record<'scan' | 'scrape' | 'download' | 'screenshot' | 'compress' | 'trim', TaskStatBucket>;
};

/** 演员信息数据源配置项（设置页「演员信息数据源」增删改查模型） */
export type ActorSourceSetting = {
  /** 站点标识：minnano / gfriends / theporndb / javdb / wikidata / r18 */
  name: string;
  /** 站点根地址（可换镜像） */
  baseUrl: string;
  /** 是否参与演员信息同步 */
  enabled: boolean;
  /** 源能力：profile=档案字段 / image=头像 */
  capabilities: ('profile' | 'image')[];
  /** 需要鉴权站点的 Token（如 theporndb） */
  apiToken?: string;
  /** 备注 */
  note?: string;
  /** 连通性检测结果：-1 不可用 / 1 可用 / 2 测试中 / 0 未检测（默认） */
  available?: number;
  /** 是否设为默认演员源（同步演员信息时优先） */
  isDefault?: boolean;
  /** 地址来源：accel=跟随站点加速最快节点（可被自动更新）；manual=用户手改锁定。缺省视为 accel */
  baseSource?: 'accel' | 'manual';
  /** 最近一次自动同步到最快地址的时间（ISO），仅供设置页展示 */
  autoSyncedAt?: string;
};

/** 外接磁盘在线状态 */
export interface DriveStatus { root: string; online: boolean; count: number; allRestored?: boolean }

/** 重复影片分组（查重结果） */
export interface DuplicateItem {
  DataID: number; DBId: number; Title: string; Path: string;
  Size: number; Hash: string; VID: string; Scraped: boolean;
}

export interface DuplicateGroup {
  key: string; reason: 'vid' | 'hash'; items: DuplicateItem[]; totalSize: number;
}

  /** 自动扫描状态（后台定时扫描） */
  export interface AutoScanStatus {
    enabled: boolean;
    mode: 'daily' | 'interval';
    /** daily 模式触发时间 HH:mm */
    time: string;
    intervalHours: number;
    autoSync: boolean;
    lastRunAt: string;
    lastResult: string;
    lastError: string;
    nextRunAt: string;
    running: boolean;
    folderCount: number;
  }

// ============================ 契约本体 ============================
// 结构按「一个 IPC 命名空间 = 一个字段」分组，与 preload.ts 的对象字面量逐块对应。
export interface ApiContract {
  // ========== 应用级：版本 / 自动更新 / 日志 ==========
  app: {
    version: () => Promise<IpcResult<{
      version: string; packaged: boolean; platform: string;
      electron: string; chrome: string; node: string;
    }>>;
    checkUpdate: () => Promise<IpcResult<{ version: string }>>;
    downloadUpdate: () => Promise<IpcResult<boolean>>;
    installUpdate: () => Promise<IpcResult<boolean>>;
    openLogDir: () => Promise<IpcResult<boolean>>;
    /** 清理压缩/截断残留的临时文件，返回清理数量 */
    clearTemp: () => Promise<IpcResult<{ removed: number; failed: number }>>;
    openExternal: (url: string) => Promise<IpcResult<boolean>>;
    onUpdateEvent: (callback: (e: {
      type: 'checking' | 'available' | 'not-available' | 'progress' | 'downloaded' | 'error';
      version?: string; releaseNotes?: string; percent?: number; message?: string;
    }) => void) => () => void;
  };
  // ========== 外接磁盘（拔盘自动隐藏 / 插回自动恢复）==========
  drive: {
    status: () => Promise<IpcResult<DriveStatus[]>>;
    refresh: () => Promise<IpcResult<DriveStatus[]>>;
    /** 运行时开关：开启/关闭「外接磁盘自动隐藏」 */
    setAutoHide: (val: boolean) => Promise<IpcResult<boolean>>;
    onDriveChanged: (callback: (e: { root: string; online: boolean; count: number; allRestored?: boolean }) => void) => () => void;
  };
  // ========== 托盘动作（托盘菜单点击 → 渲染层执行；主进程 windows/tray.ts 推送）==========
  tray: {
    onAction: (callback: (e: { action: 'open-task-panel' }) => void) => () => void;
  };
  // ========== 窗口控制 ==========
  window: {
    minimize: () => Promise<boolean>;
    toggleMaximize: () => Promise<boolean>;
    /**
     * 切换全屏。
     * 注意返回值语义混合：播放器窗口是「手动全屏」，返回切换后的布尔状态；
     * 主窗口/详情窗口用原生 setFullScreen，返回 false 也可能是 `w.isDestroyed()` 的保底值。
     */
    toggleFullScreen: () => Promise<boolean>;
    isMaximized: () => Promise<boolean>;
    /** 当前是否已进入播放器全屏（手动全屏：透明窗口的 setFullScreen 不可靠，见 main.ts） */
    isFullScreen: () => Promise<boolean>;
    close: () => Promise<boolean>;
    startDrag: () => Promise<void>;
    /** 按屏幕增量移动窗口（播放器控制层：transparent 子窗口的可靠拖动方式） */
    dragBy: (d: { dx: number; dy: number }) => Promise<boolean>;
    resizeStartUp: () => Promise<boolean>;
    resizeMain: () => Promise<boolean>;
    onStateChange: (callback: (state: WindowStateChange) => void) => () => void;
    /** 播放器续播进度实时推送（主页卡片即时更新，无需刷新页面） */
    onPlayerProgress: (callback: (p: {
      Path: string; PositionSec: number; DurationSec: number; Finished: number;
    }) => void) => () => void;
    /** 已观看状态回传（播放进度首次 >0 写库后广播，主窗口就地更新卡片角标） */
    onVideoWatched: (callback: (p: {
      DataID: number; ViewCount: number; ViewDate: string;
    }) => void) => () => void;
    /** 详情窗口点击演员 → 通知主窗口聚焦并筛选该演员作品（send） */
    showActorFromDetail: (name: string) => void;
    /** 详情窗口点击导演/系列/工作室/发行商/类型/标签 → 通知主窗口按该值筛选（send） */
    showFilterFromDetail: (payload: { kind: string; value: string }) => void;
    /** 主窗口订阅：详情窗口转发的「按演员筛选」指令 */
    onNavActor: (callback: (payload: { actorId: number | null; name: string }) => void) => () => void;
    /** 主窗口订阅：详情窗口转发的「按字段筛选」指令（kind 为后端 classify 名） */
    onNavFilter: (callback: (payload: { kind: string; value: string }) => void) => () => void;
    /**
     * 详情窗口订阅：主窗口点击其它影片时切换当前详情（复用同一窗口，不整页重载）。
     *
     * 载荷有两种形态，取决于主进程 win.webContents.send('details:navigate', ...) 传的是什么：
     *   - 裸 vid（string | number）
     *   - { id, edit: true } —— edit 表示要求详情窗口直接进编辑态
     * 契约原先只写了裸 vid，照它写的代码会在「带 edit 的跳转」上拿到一个对象当 id 用。
     */
    onDetailsNavigate: (
      callback: (payload: string | number | { id: string | number; edit?: boolean }) => void,
    ) => () => void;
    /** 动态切换标题栏叠加层配色（暗色/亮色），让右上角控制钮底色跟随主题 */
    setTitleBarOverlay: (dark: boolean) => Promise<boolean>;
    /** 打开视频详情独立窗口（全局单实例，已存在则复用并切换影片）；
     *  opts.listQuery 带上主窗口网格当前的排序/筛选，详情翻页会严格跟随该顺序 */
    /**
     * 打开详情窗口（全局单实例）。
     * opts.listQuery 让翻页序列复现主窗口网格；opts.edit 打开即进入编辑态。
     */
    openDetails: (videoId: string | number, opts?: { listQuery?: any; edit?: boolean }) =>
      Promise<IpcResult<{ id?: number; reused?: boolean }>>;
    /** 主窗口同步当前网格的排序/筛选给主进程（供详情窗口翻页定位，send 通道） */
    setDetailScope: (listQuery: any) => void;
    /** 打开内置播放器窗口（全局单实例）；payload 为 { path, dataId } */
    openPlayer: (payload: { path: string; dataId?: number | string }) =>
      Promise<IpcResult<{ id?: number; reused?: boolean }>>;
    /** 播放器窗口订阅：复用窗口时切换片源（send 通道） */
    onPlayerOpen?: (callback: (payload: { path: string; dataId?: number | string }) => void) => () => void;
    /** 打开预告片独立窗口（脚本 3.1.2 的 standalone player）；单实例复用 */
    openTrailer: (payload: TrailerOpenPayload) => Promise<IpcResult<{ id?: number; reused?: boolean }>>;
    /** 预告片独立窗口订阅完整载荷（含 details 链接线索） */
    onTrailerOpen: (callback: (payload: TrailerOpenPayload) => void) => () => void;
    /** 预告片独立窗口关闭自己 */
    closeTrailer: () => void;
  };

  db: {
    // ⚠ 这四个都返回标准信封 `{ ok, data, error }`（见 database.ipc.ts 的 ipcOk/ipcErr）。
    // 此前契约把它们写成裸类型（Promise<any[]> / Promise<boolean>），渲染层按声明写
    // `const list = await api.db.list()` 拿到的是**整个信封**而不是数组，
    // `const ok = await api.db.delete(id)` 拿到的是对象 → 恒为真（`!!{}` === true），
    // 于是「删除失败」会被当成成功。改成 IpcResult 后这两类错法都会被 tsc 挡住。
    list: () => Promise<IpcResult<any[]>>;
    open: (dbId: string) => Promise<IpcResult<any>>;
    create: (c: any) => Promise<IpcResult<{
      DBId: number; Name: string; DataType: number; ScanPath: string;
    }>>;
    delete: (i: string) => Promise<IpcResult<boolean>>;
    /** 更新库元信息（Name / ScanPath / Hide）；设置页扫描目录落盘用 */
    update: (i: string | number, fields: { Name?: string; ScanPath?: string | string[]; Hide?: number }) =>
      Promise<IpcResult<any>>;
  };
  video: {
    list: (p: any) => Promise<IpcResult<{ total: number; list: any[] }>>;
    get: (i: string) => Promise<IpcResult<any>>;
    /** 详情页本地图片清单（file:// URL）：海报/缩略图/预览图/截图/GIF */
    images: (i: string) => Promise<IpcResult<{
      big: string; small: string; extra: string[]; screenshot: string[]; gif: string;
    }>>;
    /** 详情页上一部/下一部 + 当前序号/总数（供顶部翻页器显示进度） */
    neighbors: (i: string) => Promise<IpcResult<{
      prev: { DataID: number; VID?: string; Title?: string } | null;
      next: { DataID: number; VID?: string; Title?: string } | null;
      index?: number; total?: number;
      /** true = 顺序来自主窗口网格当前的排序/筛选；false = 回退为「同库按入库顺序」 */
      scoped?: boolean;
    }>>;
    /** 跳至第 N 部（按 DataID 顺序，1-based），返回 { DataID, index } */
    atIndex: (i: string, index: number) => Promise<IpcResult<{ DataID: number; index: number }>>;
    update: (i: string, d: any) => Promise<IpcResult<any>>;
    delete: (i: string | number | (string | number)[]) => Promise<IpcResult>;
    /** 查重：按番号/Hash 分组返回重复条目（只查不改） */
    findDuplicates: (p?: { dbId?: number; mode?: 'vid' | 'hash' | 'both' }) =>
      Promise<IpcResult<DuplicateGroup[]>>;
    /** 同步切换「hide」标记并刷新视频统计，不做整条 metadata 回写 */
    setHideSync: (id: string | number, hide: boolean) => Promise<IpcResult<any>>;
    /** 分类浏览聚合：{ name, count }[]（类型/系列/工作室/导演/标签） */
    classify: (params: any) => Promise<IpcResult<any>>;
    insert: (d: any) => Promise<IpcResult<any>>;
    /** 设置影片的标签（全量覆盖 metadata_to_label） */
    setLabels: (i: string, labels: string[]) => Promise<IpcResult<any>>;
    /** 加入「清单」（custom_list 表持久化） */
    addToList: (i: string, listName: string) => Promise<IpcResult<any>>;
    /** 移出「清单」 */
    removeFromList: (i: string, listName: string) => Promise<IpcResult<any>>;
    /** 库内所有清单：{ name, count }[] */
    listLists: (p?: { dbId?: number }) => Promise<IpcResult<{ name: string; count: number }[]>>;
    /** 新建空清单（占一条 DataID=0 的哨兵行） */
    createList: (name: string) => Promise<IpcResult<any>>;
    /** 某部影片所在的全部清单名 */
    listsOf: (i: string) => Promise<IpcResult<string[]>>;
    /** 重命名清单 */
    renameList: (oldName: string, newName: string) => Promise<IpcResult<{ changed: number }>>;
    /** 删除清单（只解除关联，不删影片） */
    deleteList: (name: string) => Promise<IpcResult<{ removed: number }>>;
    /**
     * 手动标记已观看（ViewCount+1 / ViewDate=今天），data 是写库后读回的真实值。
     * ⚠ 自动链路不调它：内置播放器起播且进度 >0 时由主进程直接写并广播本事件。
     */
    markWatched: (i: string | number) => Promise<IpcResult<{
      DataID: number; ViewCount: number; ViewDate: string;
    }>>;
    /** 收藏 / 取消收藏（写库，FavoriteCount 作 0/1 标记） */
    toggleFavorite: (i: string | number, fav: boolean) => Promise<IpcResult<boolean>>;
  };
  /** 影片自定义标签（存 metadata_to_label，LabelName 直接存字符串） */
  label: {
    /** 库内已有标签（去重 + 各自影片数），供详情页添加标签时复用 */
    list: (p?: { dbId?: number }) => Promise<IpcResult<{ name: string; count: number }[]>>;
  };
  /** 侧栏导航项真实计数（由主进程对整库 SQL 聚合） */
  stats: {
    side: (p: { dbId: number }) => Promise<IpcResult<{
      AllVideoCount: number; FavoriteVideoCount: number; RecentWatchCount: number;
      AllActorCount: number; AllLabelCount: number; AllGenreCount: number;
      AllSeriesCount: number; AllStudioCount: number; AllDirectorCount: number;
    }>>;
  };
  /** 演员列表（带每位演员的作品数 _count） */
  actor: {
    list: (p: {
      dbId?: number; keyword?: string; page?: number; pageSize?: number;
      /** 排序字段：名称 / 作品数 / 年龄 */
      sortField?: 'name' | 'works' | 'age';
      /** true = 正序（A→Z / 少→多） */
      sortAsc?: boolean;
    }) => Promise<IpcResult<{ total: number; list: any[] }>>;
    /** 同步演员信息：逐演员抓取资料 → 写库 → 下载头像 */
    sync: (p: {
      dbId?: number;
      actorIds?: number[];
      site?: string;
      onlyMissing?: boolean;
      options?: { site?: string; downloadImage?: boolean; overrideInfo?: boolean };
    }) => Promise<IpcResult<{
      total: number; success: number; failed: number; skipped: number;
      updatedFields: number; imageCount: number; results: any[]; canceled?: boolean;
    }>>;
    /** 取消正在进行的演员同步（主循环检测后停止） */
    cancel: () => Promise<IpcResult<any>>;
    /** 演员详情：基本信息 + ImagePath（本地头像路径）+ VideoCount */
    get: (p: { actorId: number; dbId?: number }) => Promise<IpcResult<any>>;
    /** 新增演员（手动录入，重名时报错并回传已存在的 actorId） */
    create: (p: Record<string, any>) => Promise<IpcResult<any>>;
    /** 编辑演员信息（白名单字段） */
    update: (p: { actorId: number; fields: Record<string, any> }) => Promise<IpcResult<any>>;
    /** 删除演员（同时解除影片关联） */
    remove: (p: { actorIds: number[] }) => Promise<IpcResult<{ deleted: number }>>;
    /** 演员参演影片列表 */
    videos: (p: { actorId: number; dbId?: number; page?: number; pageSize?: number }) =>
      Promise<IpcResult<{ total: number; list: any[] }>>;
    /** 修复本地图片路径：磁盘已有但库里没记录的，补写进库 */
    syncLocalPaths: (p?: { dbId?: number; dataIds?: number[]; force?: boolean; actors?: boolean }) =>
      Promise<IpcResult<{
        videos: { total: number; updated: number; big: number; small: number; actorPaths: number; actorsWithImage: number };
        actors?: { total: number; updated: number; withImage: number };
      }>>;
    /**
     * 演员信息数据源配置（设置页增删改查）
     * - sources()：与内置默认项合并后的完整列表
     * - setSources()：保存后立即对后续同步生效
     */
    sources: () => Promise<IpcResult<ActorSourceSetting[]>>;
    setSources: (list: ActorSourceSetting[]) => Promise<IpcResult<ActorSourceSetting[]>>;
    /** 演员数据源连通性检测：返回 { ok, status, latencyMs, error } */
    testSource: (p: { name?: string; baseUrl?: string; cookies?: string }) => Promise<IpcResult<{ ok: boolean; status: number; latencyMs: number; error?: string }>>;
    /** 订阅演员同步进度事件（真实事件驱动，不轮询） */
    onSyncProgress: (cb: (p: {
      phase: 'start' | 'fetch' | 'item' | 'done' | 'error' | 'canceled';
      current?: number; total?: number; name?: string; ok?: boolean; message?: string;
    }) => void) => () => void;
  };
  scan: {
    start: (p: any) => Promise<IpcResult<{ taskId?: string }>>;
    /** 扫描新增：仅库内未同步影片 → 自动同步（无需目录） */
    new: (p: {
      dbId: number;
      site?: string;
      overrideInfo?: boolean;
      downloadPreview?: boolean;
      limit?: number;
      /** 是否把「已放弃同步（连续失败）但信息仍残缺」的影片重新放回队列 */
      retryAbandoned?: boolean;
    }) => Promise<IpcResult<{ syncedQueued?: number }>>;
    cancel: () => Promise<boolean>;
    /** 已扫描目录列表（记录扫描过的文件夹） */
    folders: (p: { dbId: number }) => Promise<IpcResult<any[]>>;
    /** 移除一条已扫描目录记录 */
    folderRemove: (p: { dbId: number; folder: string }) => Promise<IpcResult<any>>;
    /** 批量设置「自动扫描」标记（folders 为空 = 该库全部目录） */
    folderAuto: (p: { dbId: number; folders: string[]; auto: boolean }) => Promise<IpcResult<{ changed: number }>>;
    /** 自动扫描状态（配置 + 上次/下次运行 + 是否运行中） */
    autoStatus: () => Promise<IpcResult<AutoScanStatus>>;
    /** 某库勾选了「自动扫描」的目录列表（含未扫描过、仅勾选的配置目录） */
    autoFolders: (p: { dbId: number }) => Promise<IpcResult<string[]>>;
    /** 更新自动扫描配置 */
    autoConfig: (p: {
      enabled?: boolean; mode?: 'daily' | 'interval'; time?: string;
      intervalHours?: number; autoSync?: boolean;
    }) => Promise<IpcResult<AutoScanStatus>>;
    /** 立即执行一次后台自动扫描 */
    autoRun: () => Promise<IpcResult<AutoScanStatus>>;
    /** 重复记录：同 VID / 同 Hash 下存在多个不同本地路径的影片 */
    duplicates: (p: { dbId: number }) => Promise<IpcResult<{ key: string; vid?: string; hash?: string; size: number; candidates: any[]; keepDataId: number }[]>>;
    /** 选择保留哪个重复项 */
    resolveDuplicate: (p: { dbId: number; keepDataId: number; otherDataIds: number[]; keepPath?: string }) => Promise<IpcResult<any>>;
    /** 批量解决重复记录（「应用全部」）：单次事务处理多组 */
    resolveDuplicates: (p: { dbId: number; items: { keepDataId: number; otherDataIds: number[] }[] }) => Promise<IpcResult<{ resolved?: number }>>;
    /** 校验本地文件：检查磁盘文件是否还在 */
    verify: (p: { dbId: number }) => Promise<IpcResult<{ checked: number; exist: number; missing: number; recovered: number }>>;
    /** 清理失效路径：清空已丢失文件的 Path（信息保留，重新扫描可再次关联） */
    clearMissing: (p: { dbId: number }) => Promise<IpcResult<{ checked: number; missing: number; cleared: number }>>;
    onProgress: (cb: (p: any) => void) => () => void;
    onComplete: (cb: (r: any) => void) => () => void;
    /** 自动扫描状态推送 */
    onAutoStatus: (cb: (s: AutoScanStatus) => void) => () => void;
  };
  crawler: {
    fetch: (p: any) => Promise<IpcResult<any>>;
    batch: (p: any) => Promise<IpcResult<any[]>>;
    sites: () => Promise<IpcResult<any[]>>;
    /** 影片刮削站点连通性检测：返回 { ok, status, latencyMs, error } */
    testServer: (p: { url?: string; cookies?: string }) => Promise<IpcResult<{ ok: boolean; status: number; latencyMs: number; error?: string }>>;
    onProgress: (cb: (p: any) => void) => () => void;
  };
  /**
   * 刮削全链路：抓取 → 入库 → 下载图片 → 演员 → 预览图
   * 只抓信息不入库请用 crawler.*
   */
  scrape: {
    /** 单条：{ dataId } 或 { vid, dbId }；返回 { ok, taskId, dataId } */
    start: (p: {
      dataId?: number; vid?: string; dbId?: number;
      site?: string; webType?: string;
      overrideInfo?: boolean; downloadPreview?: boolean;
    }) => Promise<IpcResult<{ taskId: string; dataId: number }>>;
    /** 批量：{ dbId, onlyMissing, site } 或 { dataIds } */
    batch: (p: {
      dbId?: number; dataIds?: number[];
      site?: string; webType?: string;
      onlyMissing?: boolean; overrideInfo?: boolean;
      downloadPreview?: boolean; limit?: number;
    }) => Promise<IpcResult<{ taskIds: string[]; count: number; message?: string; elapsedMs?: number }>>;
    list: () => Promise<IpcResult<any[]>>;
    cancel: (p: { taskId?: string; all?: boolean }) => Promise<IpcResult<boolean>>;
    /** 运行中实时调整同步（补全）并发数（1~16） */
    setConcurrency: (n: number) => Promise<IpcResult<{ concurrency: number }>>;
    onProgress: (cb: (s: any) => void) => () => void;
    onInfoSaved: (cb: (p: { dataId: number }) => void) => () => void;
    onDone: (cb: (s: any) => void) => () => void;
  };
  ffmpeg: {
    screenshot: (p: any) => Promise<IpcResult<string[]>>;
    gif: (p: any) => Promise<IpcResult<string>>;
    info: (f: string) => Promise<IpcResult<any>>;
    /** 环境自检：ffmpeg/ffprobe 路径、来源、版本、可用编码器 */
    check: () => Promise<IpcResult<{
      ok: boolean; ffmpeg: string; ffprobe: string;
      source: 'system' | 'bundled' | 'custom' | 'unknown';
      version: string;
      encoders: { libx264: boolean; libx265: boolean; aac: boolean };
      hw: {
        declared: Array<'nvenc' | 'qsv' | 'amf'>;
        available: Array<'nvenc' | 'qsv' | 'amf'>;
        recommendedPresetId: string;
        gpuName: string;
        tested: boolean;
        failures?: Record<string, string>;
        driver?: string;
      };
      error?: string;
    }>>;
    /** 探测可用硬件编码器 */
    hwencoders: (force?: boolean) => Promise<IpcResult<{
      declared: Array<'nvenc' | 'qsv' | 'amf'>;
      available: Array<'nvenc' | 'qsv' | 'amf'>;
      recommendedPresetId: string;
      gpuName: string;
      tested: boolean;
      failures?: Record<string, string>;
      driver?: string;
    }>>;
    /** 压缩预设 */
    presets: () => Promise<IpcResult<Array<{
      id: string; name: string; desc: string; lossless: boolean;
      videoCodec: string; crf: number;
      preset: string; audio: 'copy' | 'aac192' | 'aac128'; keepSubtitles: boolean;
      hw?: 'nvenc' | 'qsv' | 'amf'; group?: 'lossless' | 'cpu' | 'gpu';
    }>>>;
    /** 生成截图（后台任务） */
    screenshotTask: (o?: { dataId?: number; videoPath?: string; count?: number; force?: boolean; random?: boolean }) =>
      Promise<IpcResult<{ taskId: string; outputDir: string }>>;
    /** 生成 GIF（后台任务） */
    gifTask: (o?: { dataId?: number; videoPath?: string; duration?: number; width?: number; height?: number }) =>
      Promise<IpcResult<{ taskId: string; outputFile: string }>>;
    /** 单部压缩（后台任务，返回 taskId） */
    compress: (o: CompressTaskPayload) => Promise<IpcResult<{ taskId: string }>>;
    /** 批量压缩 */
    compressBatch: (list: CompressTaskPayload[], concurrency?: number) =>
      Promise<IpcResult<{ taskIds: string[]; count: number }>>;
    /** 设置并发（1~4） */
    compressConcurrency: (n: number) => Promise<IpcResult<{ concurrency: number }>>;
    /** 批量压缩的候选影片：直接查库返回带路径的条目 */
    compressCandidates: (o?: { dbId?: number; minSizeMB?: number; limit?: number }) =>
      Promise<IpcResult<Array<{ DataID: number; VID: string; Title: string; Path: string; Size: number }>>>;

    /** 单部截断：去掉片头 N 秒，同目录另存新文件（后台任务，返回 taskId） */
    trim: (o: TrimTaskPayload) => Promise<IpcResult<{ taskId: string }>>;
    /** 批量截断 */
    trimBatch: (list: TrimTaskPayload[], concurrency?: number) =>
      Promise<IpcResult<{ taskIds: string[]; count: number }>>;
    /** 读截断配置 */
    trimConfig: () => Promise<IpcResult<TrimConfig>>;
    /** 写截断配置 */
    setTrimConfig: (cfg: Partial<TrimConfig>) => Promise<IpcResult<TrimConfig>>;
  };
  /**
   * 通用配置读写。
   * 【契约修正】这里原先写成 `get: Promise<any>` / `set: Promise<boolean>`，
   * 但 settings.ipc.ts 两个 handler 都走 ipcHandle，返回的是 `{ok,data}` 信封
   * —— 照 `Promise<boolean>` 写 `if (!await api.config.set(...)) return`，
   * `{ok:false,error}` 也是真值，失败会被当成成功。类型必须与实际形状一致。
   */
  config: {
    get: (k: string) => Promise<IpcResult<any>>;
    set: (k: string, v: any) => Promise<IpcResult<void>>;
    getAll: () => Promise<IpcResult<Record<string, any>>>;
  };
  /** 离线字幕生成（ASR 转写 + 离线翻译，批量走任务队列） */
  subtitle: {
    checkEnv: () => Promise<IpcResult<any>>;
    /** 一次性体检：缺什么、该怎么办 */
    diagnose: () => Promise<IpcResult<any>>;
    /** 模型直链清单 */
    models: () => Promise<IpcResult<{ catalog: any[]; page: string; dir: string }>>;
    /** 从本地 whisper 预编译包提取引擎 */
    installEngine: (p: { zipPath: string }) => Promise<IpcResult<any>>;
    /** 生成离线翻译脚本并写入配置 */
    setupTranslate: () => Promise<IpcResult<any>>;
    /** 在资源管理器中定位文件 */
    reveal: (filePath: string) => Promise<IpcResult<any>>;
    /** 弹出文件选择框挑一批本地字幕文件（SubtitlePanel「选择本地字幕」入口） */
    pickFiles: () => Promise<IpcResult<string[]>>;
    /** 把选中的字幕文件批量翻译成中文 */
    translateFiles: (p: { files: string[] }) => Promise<IpcResult<any>>;
    /** 翻译进度：文件级（subtitle:fileProgress） */
    onFileProgress: (cb: (data: any) => void) => () => void;
    /** 翻译进度：行级（subtitle:fileLine） */
    onFileLine: (cb: (data: any) => void) => () => void;
    /** 翻译实时日志（subtitle:fileLog） */
    onFileLog: (cb: (data: any) => void) => () => void;
    list: () => Promise<IpcResult<any[]>>;
    generate: (p: { videoPath: string; dataId?: number }) => Promise<IpcResult<any>>;
    batch: (p: { dataIds?: number[]; videoPaths?: string[] }) => Promise<IpcResult<{ taskIds: string[]; count: number }>>;
    cancel: (p?: { taskId?: string; all?: boolean }) => Promise<IpcResult<boolean>>;
    setConcurrency: (n: number) => Promise<IpcResult<{ concurrency: number }>>;
    outputPath: (videoPath: string) => Promise<IpcResult<string>>;
    onProgress: (cb: (s: any) => void) => () => void;
    onDone: (cb: (s: any) => void) => () => void;
  };
  /** 文件名规范化：扫描「文件名 ≠ 番号」的条目并批量改名（含库内地址同步） */
  filenameFix: {
    scan: (p?: { dbId?: number }) => Promise<IpcResult<any[]>>;
    apply: (items: { dataId: number; oldPath: string; newPath: string }[]) => Promise<IpcResult<any[]>>;
  };
  magnet: {
    copy: (l: string) => Promise<IpcResult<boolean>>;
    list: (vidOrDataId: string | number) => Promise<IpcResult<any[]>>;
    parse: (l: string) => Promise<IpcResult<any>>;
  };
  // ========== r18 PostgreSQL 镜像数据源 ==========
  r18: {
    test: (cfg?: any) => Promise<{ ok: boolean; schema?: any; stats?: any; error?: string }>;
    lookup: (vid: string) => Promise<{ ok: boolean; result?: any; error?: string }>;
  };
  download: {
    image: (p: any) => Promise<IpcResult<boolean>>;
    queue: (p: any) => Promise<IpcResult<{ taskId: string }>>;
    list: () => Promise<IpcResult<any[]>>;
    cancel: (taskId: string) => Promise<IpcResult<boolean>>;
    wait: (p: any) => Promise<IpcResult<boolean>>;
    /**
     * 下载任意外链文件（封面 / 预告片等）到本地，外链走浏览器栈代理。
     * 返回落盘绝对路径（渲染层可用 toFileUrl 转 file:// 交给 <video>/<img>）。
     * 同名非空文件默认直接复用，skipExist:false 可强制重下。
     */
    file: (p: { url: string; name?: string; vid?: string; subDir?: string; timeout?: number; skipExist?: boolean }) => Promise<IpcResult<string>>;
    onProgress: (cb: (list: any[]) => void) => () => void;
    /** 【⑯】网页另存（download:file）的真进度推送：{ url, name, loaded, total } */
    onFileProgress: (cb: (p: { url: string; name: string; loaded: number; total: number }) => void) => () => void;
  };
  /** 任务状态桶：各状态计数 */
  task: {
    list: () => Promise<{ ok: boolean; data?: any[]; error?: string }>;
    /** 批量移除已完成任务记录（TaskPanel「清除已完成」走的就是它） */
    remove: (taskIds: string[]) => Promise<{ ok: boolean; error?: string }>;
    cancel: (i: string) => Promise<{ ok: boolean; error?: string }>;
    restart: (i: string) => Promise<{ ok: boolean; error?: string }>;
    /** 继续任务（断点续传 / 重新入队）：kind = scan | scrape | download | screenshot */
    resume: (kind: string, taskId: string) => Promise<{ ok: boolean; error?: string }>;
    /** 全量统计 */
    stats: () => Promise<IpcResult<TaskStats>>;
    /** 取消全部进行中/等待中的任务 */
    cancelAll: () => Promise<IpcResult<boolean>>;
    /** 清空已完成/失败/取消的历史记录 */
    clearFinished: () => Promise<IpcResult<{ cleared: number }>>;
    /** 任务日志 */
    logs: (i: string) => Promise<IpcResult<string[]>>;
  };
  // ========== 内置播放器（自研播放器）==========
  player: {
    /** 本地视频路径 → 可播放 URL（自定义协议，支持 Range 拖动） */
    mediaUrl: (filePath: string) => Promise<IpcResult<string>>;
    getProgress: (filePath: string) => Promise<IpcResult<{
      Path: string; DataID: number; DBId: number;
      PositionSec: number; DurationSec: number; Finished: number; UpdateDate: string;
    } | null>>;
    saveProgress: (p: {
      path: string; dataId?: number; dbId?: number;
      positionSec: number; durationSec: number; finished?: boolean;
    }) => Promise<IpcResult<boolean>>;
    addHistory: (p: {
      path: string; dataId?: number; dbId?: number;
      title?: string; vid?: string; durationSec?: number;
    }) => Promise<IpcResult<boolean>>;
    history: (limit?: number) => Promise<IpcResult<{
      Id: number; Path: string; DataID: number; DBId: number;
      Title: string; VID: string; DurationSec: number; PlayDate: string;
    }[]>>;
    clearHistory: () => Promise<IpcResult<boolean>>;
    removeHistory: (id: number) => Promise<IpcResult<boolean>>;
    /** 批量查询播放进度（列表页一次性取本页进度；同时是「已看」角标的唯一真源，含已看完记录） */
    progressMap: (paths: string[]) => Promise<IpcResult<Record<string, {
      PositionSec: number; DurationSec: number; Finished: boolean;
    }>>>;
    /** 读本地字幕文本文件（srt/vtt/ass，限 2MB） */
    readTextFile: (filePath: string) => Promise<IpcResult<string>>;
    clearProgress: (filePath: string) => Promise<IpcResult<boolean>>;
    /** 强制用外部播放器打开（降级通路，始终可用） */
    playExternal: (filePath: string) => Promise<IpcResult<boolean>>;
    // ---- 字幕搜索/预览/下载（other-func2 迅雷字幕接口）----
    subtitleSearch: (videoPath: string) => Promise<IpcResult<{ code: string; items: Array<{ name: string; ext: string; url: string; size?: string }> }>>;
    subtitleDownload: (p: { videoPath: string; name: string; ext: string; url: string }) => Promise<IpcResult<{ file: string; reused: boolean }>>;
    subtitlePreview: (p: { name: string; ext: string; url: string }) => Promise<IpcResult<{ lines: string[] }>>;
  };
  // ========== mpv 播放内核（内置播放器的画面引擎）==========
  mpv: {
    ready: () => Promise<IpcResult<boolean> & { running?: boolean }>;
    load: (p: {
      path: string; dataId?: number; dbId?: number;
      startSec?: number; durationSec?: number;      /** 拉流 HTTP 头（正片 HLS 需 Referer/Origin；值内不得含逗号） */
      headers?: Record<string, string>;
    }) => Promise<IpcResult<boolean>>;
    play: () => Promise<IpcResult<boolean>>;
    pause: () => Promise<IpcResult<boolean>>;
    toggle: () => Promise<IpcResult<boolean>>;
    seek: (sec: number, mode?: 'absolute' | 'relative') => Promise<IpcResult<boolean>>;
    volume: (v: number) => Promise<IpcResult<boolean>>;
    mute: (m: boolean) => Promise<IpcResult<boolean>>;
    speed: (r: number) => Promise<IpcResult<boolean>>;
    /** 停止并释放文件句柄（截断 / 移动文件前必须调用） */
    stop: () => Promise<IpcResult<boolean>>;
    /** 加载外挂字幕（mpv 原生渲染） */
    subtitle: (file: string) => Promise<IpcResult<boolean>>;
    /** 主动拉取当前播放状态（UI 挂载后拉一次，避免初始播放态不同步） */
    state: () => Promise<IpcResult<{
      paused: boolean; volume?: number; mute: boolean;
      speed?: number; timePos?: number; duration?: number;
    }>>;
    /** 设置字幕属性（白名单 sub-*：visibility/delay/pos/scale/font/color） */
    setProp: (p: { name: string; value: any }) => Promise<IpcResult<boolean>>;
    snapshot: () => Promise<IpcResult<{ pos: number; duration: number; ended: boolean }>>;
    onProp: (callback: (p: { name: string; value: any }) => void) => () => void;
    onEvent: (callback: (ev: any) => void) => () => void;
  };
  // ========== 视频操作 ==========
  videoOps: {
    play: (videoPath: string) => Promise<boolean>;
/** 复制影片文件到系统剪贴板（VideoCard「复制文件」）。文件不存在时退化为复制路径文本 */
    copyFile: (videoPath: string) => Promise<boolean>;
    /** 复制字符串（路径等）到剪贴板 */
    copyPath: (filePath: string) => Promise<IpcResult<any>>;
/** 在资源管理器里打开该影片的图片目录；找不到图片返回 false 而不是抛错 */
    openImageFolder: (dataID: string | number) => Promise<boolean>;
    openPath: (type: number, dataID: string) => Promise<boolean>;
    openWeb: (url: string) => Promise<boolean>;
    deleteInfo: (dataID: string | number) => Promise<boolean>;
    /** 删除视频文件：ok 为结果，error 为可展示的失败原因，trashed 表示已改走回收站 */
    deleteFile: (filePath: string, dataId?: string | number) => Promise<{
      ok: boolean; error?: string; code?: string; trashed?: boolean; alreadyGone?: boolean;
    }>;
    /** 另存图片：src 支持 file:// URL / 本地路径 / http(s) 远程地址 */
    saveImage: (src: string, targetPath: string) => Promise<IpcResult<string>>;
    /** 批量移动视频文件到目标目录并同步更新库内 Path；data.failed 为失败明细 */
    moveFiles: (items: { dataId: number | string; from: string }[], targetDir: string) =>
      Promise<IpcResult<{ moved: string[]; failed: { dataId: number | string; from: string; error: string }[] }>>;
  };
  // ========== 发现栏目（JavLibrary 在线榜单）==========
  discovery: {
    /** 演员排行榜：force=true 忽略缓存强制重新抓取；返回含 fetchedAt（本次内容获取时间） */
    actorRanking: (p?: { force?: boolean; baseUrl?: string }) =>
      Promise<IpcResult<DiscoveryPayload<ActorRankItem>>>;
    /** 影片榜单：高评价 / 新发行；mode=month 上个月 / all 全部；page 从 1 起 */
    videoRanking: (p?: {
      kind?: 'bestRated' | 'newRelease';
      mode?: 'month' | 'all';
      page?: number;
      force?: boolean;
      baseUrl?: string;
    }) => Promise<IpcResult<DiscoveryPayload<VideoRankItem>>>;
    /** 影片详情（应用内展示：核心信息 + 预览图 + 下载/预览链接）；videoId 优先，force=true 忽略缓存 */
    videoDetail: (p?: {
      videoId?: string; url?: string; force?: boolean; baseUrl?: string;
      /** 种子信息（列表页已知字段）：JavDB 详情解析失败/缺字段时兜底补齐 vid/title/cover */
      seed?: { vid?: string; title?: string; cover?: string; score?: number; date?: string };
    }) => Promise<IpcResult<VideoDetailPayload>>;
    /** 演员作品页（应用内查看该演员全部作品）；starId 优先，mode=comments/all，page 从 1 起 */
    actorWorks: (p?: {
      starId?: string; url?: string; name?: string;
      mode?: 'comments' | 'all'; page?: number; force?: boolean; baseUrl?: string;
    }) => Promise<IpcResult<ActorWorksPayload>>;
    /** 单个演员头像：本地优先，本地缺失则从演员数据源抓取并落盘 */
    actorAvatar: (p?: { name?: string; remoteUrl?: string }) => Promise<IpcResult<{
      name: string;
      localAvatarPath: string;
      actorId: number;
      inLibrary: boolean;
      source: 'local' | 'fetched';
    }>>;
    /** 批量补全演员头像（逐项结果 + 事件进度） */
    actorAvatars: (p?: { names?: { name: string; remoteUrl?: string }[] }) => Promise<IpcResult<{
      total: number; success: number; failed: number; canceled?: boolean;
      results: { name: string; ok: boolean; localAvatarPath?: string; actorId?: number; inLibrary?: boolean; error?: string }[];
    }>>;
    /** 取消头像批量补全 */
    cancelAvatars: () => Promise<IpcResult<boolean>>;
    /** 头像补全进度事件 */
    onAvatarProgress: (cb: (p: {
      name?: string; current?: number; total?: number; phase?: 'fetch' | 'item' | 'done' | 'canceled';
      ok?: boolean; localAvatarPath?: string; actorId?: number; inLibrary?: boolean; error?: string;
    }) => void) => () => void;
    /** 当前生效的 JavLibrary 站点根地址 */
    libraryBaseUrl: () => Promise<IpcResult<string>>;
    // ---- 意向收藏（发现栏目的远程影片「想看」清单） ----
    /** 清单（收藏时间倒序），已实时回填本地库命中 */
    wishlistList: () => Promise<IpcResult<{ items: WishItem[]; total: number }>>;
    /** 某番号是否已收藏 */
    wishlistHas: (p?: WishInput) => Promise<IpcResult<{ has: boolean; key: string }>>;
    /** 加入收藏（已存在则刷新快照，added=false） */
    wishlistAdd: (p?: WishInput) => Promise<IpcResult<{ item: WishItem; added: boolean }>>;
    /** 取消收藏 */
    wishlistRemove: (p?: WishInput) => Promise<IpcResult<{ removed: boolean }>>;
    /** 改备注 */
    wishlistNote: (p?: WishInput & { note?: string }) => Promise<IpcResult<{ updated: boolean }>>;
    /** 清空清单，返回清掉的数量 */
    wishlistClear: () => Promise<IpcResult<{ cleared: number }>>;
    // ---- 在线影片「不感兴趣」（独立清单，不影响收藏与推荐画像） ----
    /** 查询某部在线影片是否已标记 */
    uninterestedHas: (p?: UninterestedInput) => Promise<IpcResult<{ has: boolean; key: string }>>;
    /** 设置 / 撤销标记；value 省略视为 true */
    uninterestedSet: (p?: UninterestedInput & { value?: boolean }) => Promise<IpcResult<{ has: boolean; changed: boolean }>>;
    // ---- 在线查看历史（发现 → 在线查看 tab） ----
    /** 分页列出已在线查看的影片；历史详情缓存会在首次查询时自动回填 */
    viewedList: (p?: ViewHistoryListParams) => Promise<IpcResult<ViewHistoryList>>;
    // ---- T2 在线片源探测 ----
    /**
     * 给定番号探测各在线片源：{ name, url, found, status, resultLink?, tags?, error? }[]。
     * 逻辑：缓存 24h 内直接返回；force=true 重探但沿用 24h 内已成功的站点；
     * retrySites 只重探指定站点；onlyNew 增量模式（已有站点全部沿用，只探新勾选的）；
     * 过期则全量探全部启用站点。预算按站点数自适应（上限 90s）。
     */
    probeStreaming: (p: { vid: string; disabled?: string[]; hideFailed?: boolean; multipleNavi?: boolean; force?: boolean; retrySites?: string[]; onlyNew?: boolean }) => Promise<IpcResult<Array<{ name: string; url: string; found: boolean; status?: 'ok' | 'miss' | 'error' | 'skipped'; resultLink?: string; tags?: string; error?: string; multipleRes?: boolean }>>>;
    /** 探测进度实时推送（start 带站点名单，之后每站开始/完成一条），UI 卡片逐个点亮 */
    onStreamingProgress: (callback: (ev: { vid: string; name?: string; status: 'start' | 'probing' | 'ok' | 'miss' | 'error' | 'skipped'; sites?: string[]; error?: string; done: number; total: number }) => void) => () => void;
    /** Netflav 主页 SWR 后台刷新完成推送（新 payload 或旧缓存+stale/error）——渲染层静默替换，不闪骨架 */
    onNetflavHomeUpdated: (callback: (p: {
      recommended: Array<{ videoId: string; title: string; date: string; cover: string; desc?: string; code?: string; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      actresses: Array<{ name: string; listPath: string; avatar?: string; videoCount?: number }>;
      censored: Array<{ videoId: string; title: string; date: string; cover: string; missav?: boolean; code?: string; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      uncensored: Array<{ videoId: string; title: string; date: string; cover: string; missav?: boolean; code?: string; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      chineseSub: Array<{ videoId: string; title: string; date: string; cover: string; missav?: boolean; code?: string; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      years: string[];
      fetchedAt: number;
      stale?: boolean;
      error?: string;
    }) => void) => () => void;
    /** Netflav 年度页封面后台补全完成推送（{year}）——渲染层静默重拉拿完整封面数据 */
    onNetflavYearCovers: (callback: (p: { year: string }) => void) => () => void;
    /** Netflav 列表（女优/片单/分类）后台分页合并+封面补全完成推送（{path}）——静默重拉拿全量 */
    onNetflavListUpdated: (callback: (p: { path: string }) => void) => () => void;
    /** 影片详情 SWR 后台刷新完成推送（{key, payload, videoId, url}）——渲染层静默替换当前详情，不再显示骨架 */
    onDetailUpdated: (callback: (p: { key: string; payload: VideoDetailPayload; videoId?: string; url?: string }) => void) => () => void;
    /** 在线片源站点清单（含默认隐藏标记与信誉统计，按启用/未勾选分组排序） */
    streamingSites: () => Promise<IpcResult<Array<{ name: string; disabledByDefault: boolean; ok: number; fail: number; timeout: number }>>>;
    /**
     * 磁力聚合搜索（other-func2 六引擎）：结果**入库持久化**（datas 库
     * magnet_search_results 表，(VID,Engine,Hash) 唯一增量 upsert）。
     * 本地优先：库里有该番号数据时直接返回（fromLocal=true，零网络）；
     * force=true 联网重搜，结果**增量合并**入库（旧数据保留）。
     * rows 为每引擎原始行（分源 tab 数据源），engines 为各引擎统计。
     */
    magnetSearch: (p: { vid: string; force?: boolean }) => Promise<IpcResult<{
      rows: Array<{ title: string; maglink: string; size: string; date: string; src: string; files?: string; engine: string; hash: string; updatedAt: number }>;
      engines: Array<{ name: string; url: string; status: 'ok' | 'empty' | 'error' | 'skipped' | 'pending' | 'loading'; count: number; error?: string }>;
      fromLocal: boolean;
      searchedAt: number;
    }>>;
    /**
     * 完整正片播放：解析 MissAV 正片流（HLS）。返回 mpv 拉流地址与所需 HTTP 头，
     * 渲染层拿到后调 mpv.load({ path: url, headers }) 播放。
     */
    fullVideoResolve: (p: { vid: string; preference?: 'censored' | 'uncensored' | 'chinese-subtitle' | '' }) => Promise<IpcResult<{
      url: string;
      headers: { Referer: string; Origin: string };
      slug: string;
      alternatives: string[];
    }>>;
    /**
     * Netflav 浏览：主页聚合（推薦給你轮播 / 熱門女優 / 三分类影片）。
     * 入库持久化（discovery_netflav_cache），7 天本地优先（fromLocal=true 零网络）。
     */
    netflavHome: (p: { force?: boolean }) => Promise<IpcResult<{
      recommended: Array<{ videoId: string; title: string; date: string; cover: string; desc?: string; code?: string; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      actresses: Array<{ name: string; listPath: string; avatar?: string; videoCount?: number }>;
      censored: Array<{ videoId: string; title: string; date: string; cover: string; missav?: boolean; code?: string; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      uncensored: Array<{ videoId: string; title: string; date: string; cover: string; missav?: boolean; code?: string; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      chineseSub: Array<{ videoId: string; title: string; date: string; cover: string; missav?: boolean; code?: string; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      years: string[];
      fetchedAt: number;
      /** 缓存先回 + 后台刷新中；界面显示「后台更新中」标签 */
      revalidating?: boolean;
      /** 后台抓取失败，数据仍是旧缓存 */
      stale?: boolean;
      error?: string;
    }>>;
    /** Netflav 图片代理（影片封面 / 女优头像）：主进程二进制拉取 → imgcache 本地持久化 → 本地文件路径。
     *  videoId 传 'actress:{listPath}' 时主进程会哈希成安全文件名。 */
    netflavImage: (p: { videoId: string; url: string }) => Promise<IpcResult<{ file: string }>>;
    /** Netflav 图片批量预检：一次返回所有已缓存且有效的本地路径（key→file），未命中的 key 不在结果里。
     *  渲染层据此先把命中的设成 file://，只对 miss 的逐张走 netflavImage 下载 —— 应用重启后秒开。 */
    netflavImageBatch: (p: { items: Array<{ key: string; url: string }> }) => Promise<IpcResult<{ files: Array<{ key: string; file: string }> }>>;
    /** Netflav 列表页（分类 / 女優影片页）解析 */
    netflavList: (p: { path: string; title?: string; force?: boolean }) => Promise<IpcResult<{
      path: string; title: string;
      cards: Array<{ videoId: string; title: string; date: string; cover: string; missav?: boolean; code?: string; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      fromLocal: boolean; fetchedAt: number;
    }>>;
    /** Netflav 年度精選：抓站点 /{year} 页面（force 绕过 7 天缓存）。
     *  布局同站点年度页：片单横排 + 有碼影片 + 中文字幕影片三个区块（演员 tab 已移除，
     *  topActresses 仍随数据返回但渲染层不展示） */
    netflavYear: (p: { year: string; force?: boolean }) => Promise<IpcResult<{
      path: string; title: string;
      topActresses: Array<{ name: string; listPath: string; avatar?: string; videoCount?: number }>;
      playlists: Array<{ code: string; href: string; covers: string[] }>;
      censored: Array<{ videoId: string; title: string; date: string; cover: string; missav?: boolean; code?: string; sources?: string[]; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      chineseSub: Array<{ videoId: string; title: string; date: string; cover: string; missav?: boolean; code?: string; sources?: string[]; disliked?: boolean; viewed?: boolean; cached?: boolean }>;
      fromLocal: boolean; fetchedAt: number;
    }>>;
    // ========== JavDB 列表（发现栏 DB tab / 新片速递，javdb580.com 固定 tab 解析） ==========
    /** 固定 tab（全部/有码/欧美）+ 筛选档（vft）+ 站点排序档（vst）：首屏 1 页，
     *  触底 more:true 按会话逐页续抓（真无限滚动），24h 本地优先。
     *  vst 仅含磁链(1/2)/可播放(3/1)/中字可播放(3/1)生效，其余档忽略。 */
    javdbTab: (p: { tab: string; filter?: string; vst?: number; force?: boolean; more?: boolean }) => Promise<IpcResult<{
      tab: string; label: string; path: string; filter: string; vst?: number; pages: number;
      cards: Array<{
        videoId: string; vid: string; title: string; cover: string;
        score: number; votes: number; date: string;
        canPlay?: boolean; cnSub?: boolean; hasMagnet?: boolean; freshTag?: string;
        /** 与高评价榜单同口径：意向收藏 / 本地库命中（每次 IPC 实时比对，不写进列表缓存） */
        wished?: boolean; disliked?: boolean; viewed?: boolean; cached?: boolean; inLibrary?: boolean; dataId?: number; localCoverPath?: string;
      }>;
      fromLocal: boolean; fetchedAt: number; hasMore: boolean;
    }>>;
    // ========== JavBus 列表（发现栏 JavBus tab，javsee.bond 固定分类解析） ==========
    /** 四分类（有码/无码/高清/字幕）：首屏 3 页，more:true 按会话逐页续抓（真无限滚动）；
     *  24h 本地优先；封面复用 javdbImage 通道（key 前缀 jb_ 隔离）。 */
    javbusTab: (p: { tab: string; force?: boolean; more?: boolean }) => Promise<IpcResult<{
      tab: string; label: string; path: string; pages: number;
      cards: Array<{
        videoId: string; vid: string; title: string; cover: string;
        date: string; freshTag?: string; baseUrl?: string;
        /** 与高评价榜单同口径：意向收藏 / 本地库命中（每次 IPC 实时比对，不写进列表缓存） */
        wished?: boolean; disliked?: boolean; viewed?: boolean; cached?: boolean; inLibrary?: boolean; dataId?: number; localCoverPath?: string;
      }>;
      fromLocal: boolean; fetchedAt: number; hasMore: boolean; baseUrl?: string;
    }>>;
    /** 封面代理（c0.jdbstatic.com 被墙）→ imgcache/javdb/ 落盘 → file:// */
    javdbImage: (p: { videoId: string; url: string }) => Promise<IpcResult<{ file: string }>>;
    /** 批量预检：一次返回全部「已缓存且有效」的本地路径，miss 的才进下载队列 */
    javdbImageBatch: (p: { items: Array<{ key: string; url: string }> }) => Promise<IpcResult<{ files: Array<{ key: string; file: string }> }>>;
    /** 磁力聚合搜索进度推送（每引擎状态变化一条） */
    onMagnetProgress: (callback: (ev: { vid: string; engine: string; status: string; count?: number; error?: string; done?: number; total?: number }) => void) => () => void;
    // ========== 在线预览（三源预览大图，对齐 other-func2.js v3.0.7） ==========
    /** 依次尝试 javfree → projectjav → javstore 抽取预览大图；三源都无图返回 null（会话内缓存） */
    previewImage: (p: { vid: string }) => Promise<IpcResult<{ url: string; source: string } | null>>;
    /**
     * 预告片取源（照搬 other-func.js TrailerResolver.get / fallbackJavxyResult）。
     * 首次调用只传 vid；播放失败后把「已失败来源名」放进 skip 再调一次，
     * 主进程会按脚本规则带 source=JavTrailers,JavDB + purpose=playback-fallback。
     * 返回的是单个结构化 result（含画质表），不是平铺的候选 URL 列表。
     */
    trailerSources: (p: {
      vid: string;
      links?: Array<{ url: string; kind?: string }>;
      force?: boolean;
      skip?: string[];
      /** 来源偏好：记忆失效重查带记忆来源、信任源重查带当前来源，主进程透传给 API */
      source?: string[];
      playbackFallback?: boolean;
      proxyPlayback?: boolean;
      requestID?: string;
      /** 3.4 JavDB 兜底：当前详情来自 JavDB 时传详情页 URL */
      javdbUrl?: string;
      /** 上次记忆成功的地址本次播放失败 → 主进程清除该记忆再重新查询 */
      staleUrl?: string;
    }) => Promise<IpcResult<{
      result: TrailerPlaybackResult | null;
      diagnostics: string[];
      /** 来自「上次播放成功」记忆，本次零网络请求 */
      fromSuccess?: boolean;
      /** 本次结果来源在其他影片上成功过：播放失败时对它至少校验 3 次才弃用 */
      trustedSource?: string;
      /** 记忆来源的原始名：记忆地址失效重查时带 source 偏好拿同源新地址 */
      rememberedSource?: string;
    }>>;
    /**
     * 成功源记忆：起播确认后回报（result 为本次结构化结果，url 为实际播放地址）。
     * forget=true 或不传 url 时清除该番号记忆。
     * sourceFail：某来源重查 3 次仍不可播被弃用 → 源级统计记一次失败。
     */
    trailerSuccess: (p: {
      vid: string;
      url?: string;
      result?: TrailerPlaybackResult;
      forget?: boolean;
      sourceFail?: string;
    }) => Promise<IpcResult<{ remembered: boolean; vid: string }>>;
    /**
     * HLS 播放列表 / 分片请求：自定义 Hls loader 的跨域兜底通道
     * （等价于 other-func.js 的 GM_xmlhttpRequest，由主进程发请求）。
     * binary=true 时返回 bytes（Uint8Array），否则返回 text。
     */
    trailerFetch: (p: {
      url: string;
      binary?: boolean;
      timeout?: number;
      headers?: Record<string, string>;
    }) => Promise<IpcResult<{
      ok: boolean;
      status?: number;
      url?: string;
      text?: string;
      bytes?: Uint8Array;
      error?: string;
    }>>;
    /**
     * 把「当前播放地址」另存到本地 + 校验（播放通道不依赖它）。
     * 单源失败是业务结果而非异常，故信封恒为 ok:true，明细在 data.reason。
     */
    prepareTrailer: (p: {
      vid: string;
      url?: string;
      force?: boolean;
    }) => Promise<IpcResult<{
      ok: boolean;
      filePath?: string;
      label?: string;
      source?: string;
      reason?: string;
    }>>;
    // ---- 3.4 Javxy 个人口令 / 账号状态 ----
    /** 读口令状态：是否设置 + 账号验证结果（不含口令明文） */
    javxyAccount: () => Promise<IpcResult<{
      hasToken: boolean;
      accountUrl: string;
      status: { state: string; displayName?: string; checkedAt: number } | null;
    }>>;
    /** 保存并验证口令；传 token 时先 GET /api/user/me 校验再落盘 */
    javxySetToken: (p: { token: string }) => Promise<IpcResult<{
      ok: boolean; displayName?: string; error?: string;
    }>>;
    /** 清除本地口令 */
    javxyClearToken: () => Promise<IpcResult<{ ok: boolean }>>;
    /** 探测服务端预告中转开关（需要口令 + 中转权限） */
    javxyProxyStatus: () => Promise<IpcResult<{
      available: boolean; closed: boolean; banned?: boolean; reason?: string;
    }>>;
    // ---- T3 演员黑名单 ----
    /** 已屏蔽演员名单 */
    blacklistActors: () => Promise<IpcResult<{ names: string[] }>>;
    /** 切换某演员屏蔽态，返回 { blacklisted, list } */
    toggleActorBlacklist: (p: { name: string; starId?: string }) => Promise<IpcResult<{ blacklisted: boolean; list: string[] }>>;
    // ---- 站点访问加速（方案 A 镜像池 / B DoH / C IP 兜底）----
    /** 读加速配置：dohMode 默认 off；mirrors 为空则用内置默认；ipMapEnabled 默认 false */
    siteAccelConfig: () => Promise<IpcResult<{
      dohMode: 'off' | 'automatic' | 'secure';
      dohServers: string[];
      mirrors: Record<string, string[]>;
      ipMapEnabled: boolean;
      autoIpCollect: boolean;
    }>>;
    /** 写加速配置（浅合并）。DoH/镜像即时生效；IP 映射需重启 */
    setSiteAccelConfig: (p: {
      dohMode?: 'off' | 'automatic' | 'secure';
      dohServers?: string[];
      mirrors?: Record<string, string[]>;
      ipMapEnabled?: boolean;
      autoIpCollect?: boolean;
    }) => Promise<IpcResult<{
      dohMode: 'off' | 'automatic' | 'secure';
      dohServers: string[];
      mirrors: Record<string, string[]>;
      ipMapEnabled: boolean;
      autoIpCollect: boolean;
    }>>;
    /** 读 IP 映射（域名→IP，多 IP 逗号分隔） */
    siteIpMap: () => Promise<IpcResult<Record<string, string>>>;
    /** 写 IP 映射（含启用开关）：命令行开关需重启，返回 needsRestart */
    setSiteIpMap: (p: { map: Record<string, string>; enabled?: boolean }) => Promise<IpcResult<{ count: number; needsRestart: boolean }>>;
    /** 域名健康快照（供 UI 展示镜像冷却状态；failures 为本次启动累计，成功不清零） */
    siteHealth: () => Promise<IpcResult<Array<{
      family: string; host: string; failures: number; coolingMs: number; latencyMs: number;
      ewmaMs?: number; noMirror?: boolean; preferred?: boolean;
      lastFailureAt?: number; lastError?: string;
    }>>>;
    /** 直连下自动收集的 IP 池：{ host: { ip: { hits, at } } } */
    autoIpPool: () => Promise<IpcResult<Record<string, Record<string, { hits: number; at: number }>>>>;
    /** 清空自动 IP 池（不影响手动映射） */
    clearAutoIp: () => Promise<IpcResult<boolean>>;
    /** 把自动池达阈值 IP 合并进手动映射并启用 → 重启生效 */
    applyAutoIp: () => Promise<IpcResult<{ count: number; needsRestart: boolean; applied: number }>>;
    /** 地址配置页跟随站点加速：把预热选出的最快地址写回 Servers（只读展示用 serverBaseRecommend） */
    serverBaseSync: () => Promise<IpcResult<{
      updated: Array<{ pluginID: string; from: string; to: string }>;
      /** 演员数据源 javdb 行跟随同一份最快地址的变更明细 */
      actorUpdated: Array<{ name: string; from: string; to: string }>;
      preferred: Record<string, string>;
    }>>;
    /** 只读：三族当前最快地址（含 fallback，未预热时可能为空），供设置页展示「加速推荐」 */
    serverBaseRecommend: () => Promise<IpcResult<Record<string, string>>>;
  };
  // ========== 发现 → JavDB 内嵌网页 ==========
  javdb: {
    /** 系统配置里的 JavDB 域名与 Cookie */
    config: () => Promise<IpcResult<{ url: string; cookies: string }>>;
    /** 挂载 WebContentsView 到主窗口（首次顺带加载站点首页） */
    attach: (params: {
      bounds: { x: number; y: number; width: number; height: number };
      url?: string;
    }) => Promise<IpcResult<JavDbNavState>>;
    /** 同步视图矩形（高频，无返回值） */
    bounds: (b: { x: number; y: number; width: number; height: number }) => void;
    /** 被弹层遮挡时隐藏视图 */
    visible: (v: boolean) => void;
    /** 切走标签页时摘下视图 */
    detach: () => void;
    /** 导航到指定地址 */
    load: (url: string) => Promise<IpcResult<boolean> & { aborted?: boolean }>;
    /** 工具栏动作：back / forward / reload / stop */
    command: (action: 'back' | 'forward' | 'reload' | 'stop') => Promise<IpcResult<boolean>>;
    /** 当前导航状态 */
    state: () => Promise<IpcResult<JavDbNavState>>;
    /** 用系统默认浏览器打开（不传则用配置域名） */
    openExternal: (url?: string) => Promise<IpcResult<boolean>>;
    /** 订阅视图事件 */
    onViewEvent: (callback: (e: JavDbViewEvent) => void) => () => void;
  };
  // ========== 在线片源 → 程序内观看（独立 BrowserWindow） ==========
  onlinewatch: {
    /** 打开（或聚焦）观看窗口并加载目标站点地址；失败时渲染层回退系统浏览器 */
    open: (p: { url: string; name?: string }) => Promise<IpcResult<{ ok: boolean; focused?: boolean }>>;
    /** 兜底出口：交给系统浏览器打开 */
    openExternal: (url: string) => Promise<IpcResult<boolean>>;
  };
  // ========== NFO 导入/导出 ==========
  nfo: {
    parseFile: (filePath: string) => Promise<any | null>;
    parseXml: (xml: string) => Promise<any>;
    save: (filePath: string, data: any) => Promise<boolean>;
    exportByDataId: (dataID: string) => Promise<boolean>;
    mapWebType: (source: string) => Promise<string>;
  };
  // ========== 重命名 ==========
  rename: {
    applyTemplate: (cfg: any, vars: any) => Promise<string>;
    detectSubsection: (fileNameNoExt: string) => Promise<string>;
    getDefaultConfig: () => Promise<any>;
    listVariables: () => Promise<readonly string[]>;
    previewBatch: (dataIDs: (string | number)[], cfg: any) => Promise<any[]>;
    executeBatch: (items: any[]) => Promise<any[]>;
  };
  // ========== 系统对话框 ==========
  dialog: {
    openDirectory: (opts?: { title?: string; defaultPath?: string }) => Promise<IpcResult<string | null>>;
    openDirectories: (opts?: { title?: string; defaultPath?: string }) => Promise<IpcResult<string[]>>;
    openFile: (opts?: { title?: string; defaultPath?: string; filters?: any[]; multi?: boolean }) => Promise<IpcResult<any>>;
    saveFile: (opts?: any) => Promise<IpcResult<string | null>>;
  };
  // ========== 旧库导入 ==========
  importLegacy: {
    /** 自动检测旧版安装目录（可能返回 null） */
    detect: () => Promise<IpcResult<{ datasPath: string; configPath: string } | null>>;
    start: (opts: { datasPath: string; configsPath?: string; mode?: 'copy' | 'reference' }) => Promise<IpcResult<any>>;
  };
  migrateLegacy: {
    start: (opts: { datasPath: string; targetDbId?: number }) => Promise<IpcResult<any>>;
  };

  // ========== 猜你喜欢（本机单用户、零网络、窄接口）==========
  recommend: {
    /** 打开/刷新/翻页；刷新或筛选变化生成新 snapshotId，翻页沿用原快照 */
    load: (p: RecommendLoadParams) => Promise<IpcResult<RecommendSnapshotDTO>>;
    /** 画像与可选特征（偏好设置用） */
    profile: (p: { dbId: number }) => Promise<IpcResult<RecommendProfileDTO>>;
    /** 设置/移除显式特征偏好；value=0 表示移除；prevValue=写入前的现值（撤销恢复用） */
    setPref: (p: RecommendPrefParams) => Promise<IpcResult<{ ok: true; revision: number; prevValue: 0 | 1 | -1 }>>;
    /** 标记不感兴趣 / 撤销 */
    setDislike: (p: RecommendDislikeParams) => Promise<IpcResult<{ ok: true; revision: number }>>;
    /** 曝光记录（同快照同影片幂等，时间由主进程生成） */
    recordExposure: (p: RecommendExposureParams) => Promise<IpcResult<{ recorded: boolean }>>;
    /** 详情浏览上报（v1.8）：打开详情时尽力而为记录，弱兴趣信号 */
    recordBrowse: (p: { dataId: number }) => Promise<IpcResult<{ recorded: boolean }>>;
    /** 二次确认后清除本功能数据 */
    clear: (p?: { opId?: string }) => Promise<IpcResult<{ prefs: number; dislikes: number; exposures: number }>>;
  };

  // ========== 磁盘分析（统计只读；删除只删源文件，保留 scrape 信息）==========
  disk: {
    /** 逐个 stat 影片源文件，返回实时占用、评分、分布与汇总 */
    analyze: (p: DiskAnalyzeParams) => Promise<IpcResult<DiskAnalyzeDTO>>;
    /** 批量删除源文件；仅全部文件成功后清空 Path/PathExist，库内刮削信息保留 */
    delete: (p: DiskDeleteParams) => Promise<IpcResult<DiskDeleteResult>>;
  };

  // ========== 磁盘归档：影片集中搬运（视频/字幕/nfo/图片目录）+ 路径回写 + 进度迁移 ==========
  archive: {
    /** 当前库可归档影片清单（渲染层按源目录分组） */
    list: (p: { dbId: number }) => Promise<IpcResult<ArchiveListDTO>>;
    /** 生成归档计划（只读探测），计划 30 分钟内有效 */
    plan: (p: ArchivePlanParams) => Promise<IpcResult<ArchivePlanDTO>>;
    /** 执行归档（后台任务，进度走 onProgress / 完成走 onComplete） */
    execute: (p: ArchiveExecuteParams) => Promise<IpcResult<ArchiveExecuteAccepted>>;
    /** 归档进度推送；phase='done' 且 progress=100 表示全部结束 */
    onProgress: (cb: (p: ArchiveProgress) => void) => () => void;
    /** 归档结束推送（含完整结果或失败原因） */
    onComplete: (cb: (r: { ok: boolean; result?: ArchiveExecuteResult; error?: string }) => void) => () => void;
  };

  // ========== 关键资源目录（旧契约漏掉的一块）==========
  /**
   * 数据库 / 刮削图片 / 发现缓存 / 日志 四项所在目录。
   * 默认全挂在 C 盘 userData 下，这里支持改路径并把已有数据搬过去。
   *
   * 【补这块的原因】改位置时写 preload 的人忘了同步 vite-env 那份手抄的类型，
   * 而渲染层拿到的 api 又是 any（见 use-api.ts），于是这一整块早在契约里消失也没人发现。
   * 迁移到单一契约后，satisfies 立刻把它报了出来。
   */
  resource: {
    /** 当前生效路径 + 各项体积统计；传 { stats: false } 只取路径（大目录时先秒开再补体积） */
    get: (opts?: { stats?: boolean }) => Promise<IpcResult<any>>;
    /** 打开系统目录选择框（取消返回 null） */
    pickDir: (opts?: { title?: string; defaultPath?: string }) => Promise<IpcResult<string | null>>;
    /** 只改路径、不搬文件 */
    set: (patch: Record<string, string>) => Promise<IpcResult<any>>;
    /** 一键设定：四项统一挂到同一个根目录（不搬文件） */
    setRoot: (root: string) => Promise<IpcResult<any>>;
    /** 迁移单项：搬运旧目录内容到新目录并持久化 */
    migrate: (patch: Record<string, string>) => Promise<IpcResult<any>>;
    /** 一键迁移：四项挂到同一根目录**并把已有数据搬过去**（必须走这个，不能 setRoot + migrate 拼） */
    migrateRoot: (root: string) => Promise<IpcResult<any>>;
    /** 在资源管理器里打开某项资源目录 */
    openDir: (kind: string) => Promise<IpcResult<any>>;
  };
}
