import { contextBridge, ipcRenderer } from 'electron';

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
    onStateChange: (callback: (state: { maximized?: boolean; fullscreen?: boolean }) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('window:stateChange', handler);
      return () => ipcRenderer.removeListener('window:stateChange', handler);
    }
  },

  // ========== 数据库 ==========
  db: {
    list: () => ipcRenderer.invoke('db:list'),
    open: (dbId: string) => ipcRenderer.invoke('db:open', dbId),
    create: (config: any) => ipcRenderer.invoke('db:create', config),
    delete: (dbId: string) => ipcRenderer.invoke('db:delete', dbId)
  },
  video: {
    list: (params: any) => ipcRenderer.invoke('video:list', params),
    get: (id: string) => ipcRenderer.invoke('video:get', id),
    update: (id: string, data: any) => ipcRenderer.invoke('video:update', id, data),
    delete: (id: string) => ipcRenderer.invoke('video:delete', id),
    insert: (data: any) => ipcRenderer.invoke('video:insert', data)
  },
  // ========== 扫描 ==========
  scan: {
    start: (params: any) => ipcRenderer.invoke('scan:start', params),
    cancel: () => ipcRenderer.invoke('scan:cancel'),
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
    fetch: (params: any) => ipcRenderer.invoke('crawler:fetch', params),
    batch: (params: any) => ipcRenderer.invoke('crawler:batch', params),
    sites: () => ipcRenderer.invoke('crawler:sites'),
    onProgress: (callback: (progress: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('crawler:progress', handler);
      return () => ipcRenderer.removeListener('crawler:progress', handler);
    }
  },
  ffmpeg: {
    screenshot: (params: any) => ipcRenderer.invoke('ffmpeg:screenshot', params),
    gif: (params: any) => ipcRenderer.invoke('ffmpeg:gif', params),
    info: (filePath: string) => ipcRenderer.invoke('ffmpeg:info', filePath)
  },
  config: {
    get: (key: string) => ipcRenderer.invoke('config:get', key),
    set: (key: string, value: any) => ipcRenderer.invoke('config:set', key, value),
    getAll: () => ipcRenderer.invoke('config:getAll')
  },
  magnet: {
    copy: (magnetLink: string) => ipcRenderer.invoke('magnet:copy', magnetLink),
    list: (vidOrDataId: string | number) => ipcRenderer.invoke('magnet:list', vidOrDataId),
    parse: (link: string) => ipcRenderer.invoke('magnet:parse', link)
  },
  // ========== 下载 ==========
  download: {
    image: (params: any) => ipcRenderer.invoke('download:image', params),
    queue: (params: any) => ipcRenderer.invoke('download:queue', params),
    list: () => ipcRenderer.invoke('download:list'),
    cancel: (taskId: string) => ipcRenderer.invoke('download:cancel', taskId),
    wait: (params: any) => ipcRenderer.invoke('download:wait', params),
    onProgress: (callback: (list: any[]) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('download:progress', handler);
      return () => ipcRenderer.removeListener('download:progress', handler);
    }
  },
  task: {
    list: () => ipcRenderer.invoke('task:list'),
    cancel: (taskId: string) => ipcRenderer.invoke('task:cancel', taskId),
    restart: (taskId: string) => ipcRenderer.invoke('task:restart', taskId)
  },
  // ========== 视频操作（播放/路径/复制/删除） ==========
  videoOps: {
    play: (videoPath: string) => ipcRenderer.invoke('videoOps:play', videoPath),
    openPath: (type: number, dataID: string) => ipcRenderer.invoke('videoOps:openPath', type, dataID),
    openWeb: (url: string) => ipcRenderer.invoke('videoOps:openWeb', url),
    deleteInfo: (dataID: string) => ipcRenderer.invoke('videoOps:deleteInfo', dataID),
    deleteFile: (filePath: string) => ipcRenderer.invoke('videoOps:deleteFile', filePath)
  },
  // ========== NFO 导入/导出 ==========
  nfo: {
    parseFile: (filePath: string) => ipcRenderer.invoke('nfo:parseFile', filePath),
    parseXml: (xml: string) => ipcRenderer.invoke('nfo:parseXml', xml),
    save: (filePath: string, data: any) => ipcRenderer.invoke('nfo:save', filePath, data),
    exportByDataId: (dataID: string) => ipcRenderer.invoke('nfo:exportByDataId', dataID),
    mapWebType: (source: string) => ipcRenderer.invoke('nfo:mapWebType', source)
  },
  // ========== 重命名 ==========
  rename: {
    applyTemplate: (cfg: any, vars: any) => ipcRenderer.invoke('rename:applyTemplate', cfg, vars),
    detectSubsection: (fileNameNoExt: string) => ipcRenderer.invoke('rename:detectSubsection', fileNameNoExt),
    getDefaultConfig: () => ipcRenderer.invoke('rename:getDefaultConfig'),
    listVariables: () => ipcRenderer.invoke('rename:listVariables'),
    previewBatch: (dataIDs: (string | number)[], cfg: any) => ipcRenderer.invoke('rename:previewBatch', dataIDs, cfg),
    executeBatch: (items: any[]) => ipcRenderer.invoke('rename:executeBatch', items)
  }
});

export {};
