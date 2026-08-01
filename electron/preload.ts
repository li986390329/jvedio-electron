import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('api', {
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
  scan: {
    start: (params: any) => ipcRenderer.invoke('scan:start', params),
    cancel: () => ipcRenderer.invoke('scan:cancel'),
    onProgress: (callback: (progress: any) => void) => {
      ipcRenderer.on('scan:progress', (_e, data) => callback(data));
    },
    onComplete: (callback: (result: any) => void) => {
      ipcRenderer.on('scan:complete', (_e, data) => callback(data));
    }
  },
  crawler: {
    fetch: (params: any) => ipcRenderer.invoke('crawler:fetch', params),
    batch: (params: any) => ipcRenderer.invoke('crawler:batch', params),
    onProgress: (callback: (progress: any) => void) => {
      ipcRenderer.on('crawler:progress', (_e, data) => callback(data));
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
    copy: (magnetLink: string) => ipcRenderer.invoke('magnet:copy', magnetLink)
  },
  task: {
    list: () => ipcRenderer.invoke('task:list'),
    cancel: (taskId: string) => ipcRenderer.invoke('task:cancel', taskId),
    restart: (taskId: string) => ipcRenderer.invoke('task:restart', taskId)
  }
});

export {};
