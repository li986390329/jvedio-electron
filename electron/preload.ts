import { contextBridge, ipcRenderer } from 'electron';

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

contextBridge.exposeInMainWorld('api', {
  // ========== 窗口控制 ==========
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    close: () => ipcRenderer.invoke('window:close'),
    startDrag: () => ipcRenderer.invoke('window:startDrag'),
    resizeStartUp: () => ipcRenderer.invoke('window:resizeStartUp'),
    resizeMain: () => ipcRenderer.invoke('window:resizeMain'),
    /** 打开视频详情独立 BrowserWindow，入参 videoId，返回 {ok,id,error} */
    openDetails: (videoId: string | number) => invokeSafe('window:openDetails', videoId),
    onStateChange: (callback: (state: { maximized?: boolean; fullscreen?: boolean }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('window:stateChange', handler);
      return () => ipcRenderer.removeListener('window:stateChange', handler);
    }
  },

  // ========== 数据库 ==========
  db: {
    list: () => invokeSafe('db:list'),
    open: (dbId: string) => invokeSafe('db:open', dbId),
    create: (config: any) => invokeSafe('db:create', config),
    delete: (dbId: string) => invokeSafe('db:delete', dbId)
  },
  video: {
    list: (params: any) => invokeSafe('video:list', params),
    get: (id: string) => invokeSafe('video:get', id),
    update: (id: string, data: any) => invokeSafe('video:update', id, data),
    delete: (id: string) => invokeSafe('video:delete', id),
    insert: (data: any) => invokeSafe('video:insert', data)
  },
  // ========== 扫描 ==========
  scan: {
    start: (params: any) => invokeSafe('scan:start', params),
    cancel: () => invokeSafe('scan:cancel'),
    onProgress: (callback: (progress: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('scan:progress', handler);
      return () => ipcRenderer.removeListener('scan:progress', handler);
    },
    onComplete: (callback: (result: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('scan:complete', handler);
      return () => ipcRenderer.removeListener('scan:complete', handler);
    }
  },
  crawler: {
    fetch: (params: any) => invokeSafe('crawler:fetch', params),
    batch: (params: any) => invokeSafe('crawler:batch', params),
    sites: () => invokeSafe('crawler:sites'),
    onProgress: (callback: (progress: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('crawler:progress', handler);
      return () => ipcRenderer.removeListener('crawler:progress', handler);
    }
  },
  ffmpeg: {
    screenshot: (params: any) => invokeSafe('ffmpeg:screenshot', params),
    gif: (params: any) => invokeSafe('ffmpeg:gif', params),
    info: (filePath: string) => invokeSafe('ffmpeg:info', filePath)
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
  // ========== 下载 ==========
  download: {
    image: (params: any) => invokeSafe('download:image', params),
    queue: (params: any) => invokeSafe('download:queue', params),
    list: () => invokeSafe('download:list'),
    cancel: (taskId: string) => invokeSafe('download:cancel', taskId),
    wait: (params: any) => invokeSafe('download:wait', params),
    onProgress: (callback: (list: any[]) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('download:progress', handler);
      return () => ipcRenderer.removeListener('download:progress', handler);
    }
  },
  task: {
    list: () => invokeSafe('task:list'),
    cancel: (taskId: string) => invokeSafe('task:cancel', taskId),
    restart: (taskId: string) => invokeSafe('task:restart', taskId)
  },
  // ========== 视频操作（播放/路径/复制/删除） ==========
  videoOps: {
    play: (videoPath: string) => invokeSafe('videoOps:play', videoPath),
    openPath: (type: number, dataID: string) => invokeSafe('videoOps:openPath', type, dataID),
    openWeb: (url: string) => invokeSafe('videoOps:openWeb', url),
    deleteInfo: (dataID: string) => invokeSafe('videoOps:deleteInfo', dataID),
    deleteFile: (filePath: string) => invokeSafe('videoOps:deleteFile', filePath)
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
  // ========== 系统对话框 ==========
  dialog: {
    openDirectory: (opts?: any) => invokeSafe('dialog:openDirectory', opts),
    openDirectories: (opts?: any) => invokeSafe('dialog:openDirectories', opts),
    openFile: (opts?: any) => invokeSafe('dialog:openFile', opts),
    saveFile: (opts?: any) => invokeSafe('dialog:saveFile', opts)
  },
  // ========== 旧库导入 ==========
  importLegacy: {
    start: (opts: any) => invokeSafe('db:importLegacy', opts)
  }
});

export {};
