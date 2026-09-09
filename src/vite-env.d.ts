/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

export type WindowStateChange = { maximized?: boolean; fullscreen?: boolean };
export type IpcResult<T = any> = { ok: boolean; data?: T; error?: string };

/** 任务统计（task:stats 返回） */
export type TaskStatBucket = {
  total: number; pending: number; running: number;
  completed: number; failed: number; canceled: number;
};
export type TaskStats = TaskStatBucket & {
  byKind: Record<'scan' | 'scrape' | 'download' | 'screenshot', TaskStatBucket>;
};

/** 演员信息数据源配置项（设置页「演员信息数据源」增删改查模型） */
export type ActorSourceSetting = {
  /** 站点标识：minnano / gfriends / theporndb / javdb / wikidata */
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
};

interface ApiWindow {
  // ========== 窗口控制 ==========
  window: {
    minimize: () => Promise<boolean>;
    toggleMaximize: () => Promise<boolean>;
    isMaximized: () => Promise<boolean>;
    close: () => Promise<boolean>;
    startDrag: () => Promise<void>;
    resizeStartUp: () => Promise<boolean>;
    resizeMain: () => Promise<boolean>;
    onStateChange: (callback: (state: WindowStateChange) => void) => () => void;
    /** 详情窗口点击演员 → 通知主窗口聚焦并筛选该演员作品（send） */
    showActorFromDetail: (name: string) => void;
    /** 主窗口订阅：详情窗口转发的「按演员筛选」指令 */
    onNavActor: (callback: (payload: { actorId: number | null; name: string }) => void) => () => void;
    /** 详情窗口订阅：主窗口点击其它影片时切换当前详情（复用同一窗口，不整页重载） */
    onDetailsNavigate: (callback: (id: string | number) => void) => () => void;
    /** 动态切换标题栏叠加层配色（暗色/亮色），让右上角控制钮底色跟随主题 */
    setTitleBarOverlay: (dark: boolean) => Promise<boolean>;
  };

  db: {
    list: () => Promise<any[]>;
    open: (dbId: string) => Promise<boolean>;
    create: (c: any) => Promise<IpcResult<string>>;
    delete: (i: string) => Promise<boolean>;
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
    /** 详情页上一部/下一部 */
    neighbors: (i: string) => Promise<IpcResult<{
      prev: { DataID: number } | null; next: { DataID: number } | null;
    }>>;
    update: (i: string, d: any) => Promise<IpcResult<any>>;
    delete: (i: string) => Promise<IpcResult>;
    insert: (d: any) => Promise<IpcResult<any>>;
    /** 设置影片的标签（全量覆盖 metadata_to_label） */
    setLabels: (i: string, labels: string[]) => Promise<IpcResult<any>>;
    /** 加入/移出「清单」（基于 config 持久化的自定义清单） */
    addToList: (i: string, listName: string) => Promise<IpcResult<any>>;
    /** 标记已观看（写入 ViewDate，供「最近观看」使用） */
    markWatched: (i: string | number) => Promise<IpcResult<any>>;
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
    list: (p: { dbId?: number; keyword?: string; page?: number; pageSize?: number }) =>
      Promise<IpcResult<{ total: number; list: any[] }>>;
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
    }) => Promise<IpcResult<{ syncedQueued?: number }>>;
    cancel: () => Promise<boolean>;
    onProgress: (cb: (p: any) => void) => () => void;
    onComplete: (cb: (r: any) => void) => () => void;
  };
  crawler: {
    fetch: (p: any) => Promise<IpcResult<any>>;
    batch: (p: any) => Promise<IpcResult<any[]>>;
    sites: () => Promise<IpcResult<any[]>>;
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
    }) => Promise<IpcResult<{ taskIds: string[]; count: number; message?: string }>>;
    list: () => Promise<IpcResult<any[]>>;
    cancel: (p: { taskId?: string; all?: boolean }) => Promise<IpcResult<boolean>>;
    onProgress: (cb: (s: any) => void) => () => void;
    onInfoSaved: (cb: (p: { dataId: number }) => void) => () => void;
    onDone: (cb: (s: any) => void) => () => void;
  };
  ffmpeg: {
    screenshot: (p: any) => Promise<IpcResult<string[]>>;
    gif: (p: any) => Promise<IpcResult<string>>;
    info: (f: string) => Promise<IpcResult<any>>;
  };
  config: {
    get: (k: string) => Promise<any>;
    set: (k: string, v: any) => Promise<boolean>;
    getAll: () => Promise<Record<string, any>>;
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
    onProgress: (cb: (list: any[]) => void) => () => void;
  };
  /** 任务状态桶：各状态计数 */
  task: {
    list: () => Promise<{ ok: boolean; data?: any[]; error?: string }>;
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
  // ========== 视频操作 ==========
  videoOps: {
    play: (videoPath: string) => Promise<boolean>;
    openPath: (type: number, dataID: string) => Promise<boolean>;
    openWeb: (url: string) => Promise<boolean>;
    deleteInfo: (dataID: string) => Promise<boolean>;
    deleteFile: (filePath: string) => Promise<boolean>;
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
    start: (opts: { datasPath: string; configsPath?: string; mode?: 'copy' | 'reference' }) => Promise<IpcResult<any>>;
  };
  migrateLegacy: {
    start: (opts: { datasPath: string; targetDbId?: number }) => Promise<IpcResult<any>>;
  };
}
declare global {
  interface Window { api: ApiWindow; }
}
export {};
