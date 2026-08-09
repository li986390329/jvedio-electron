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
    update: (i: string, d: any) => Promise<IpcResult<any>>;
    delete: (i: string) => Promise<IpcResult>;
    insert: (d: any) => Promise<IpcResult<any>>;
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
