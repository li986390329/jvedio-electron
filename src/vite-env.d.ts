/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

export type WindowStateChange = { maximized?: boolean; fullscreen?: boolean };
export type IpcResult<T = any> = { ok: boolean; data?: T; error?: string };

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
  };

  db: {
    list: () => Promise<any[]>;
    open: (dbId: string) => Promise<boolean>;
    create: (c: any) => Promise<IpcResult<string>>;
    delete: (i: string) => Promise<boolean>;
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
  };
  scan: {
    start: (p: any) => Promise<void>;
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
  download: {
    image: (p: any) => Promise<IpcResult<boolean>>;
    queue: (p: any) => Promise<IpcResult<{ taskId: string }>>;
    list: () => Promise<IpcResult<any[]>>;
    cancel: (taskId: string) => Promise<IpcResult<boolean>>;
    wait: (p: any) => Promise<IpcResult<boolean>>;
    onProgress: (cb: (list: any[]) => void) => () => void;
  };
  task: {
    list: () => Promise<any[]>;
    cancel: (i: string) => Promise<boolean>;
    restart: (i: string) => Promise<boolean>;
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
}
declare global {
  interface Window { api: ApiWindow; }
}
export {};
