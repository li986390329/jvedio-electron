/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

interface ApiWindow {
  db: { list: () => Promise<any[]>; open: (dbId: string) => Promise<boolean>; create: (c: any) => Promise<string>; delete: (i: string) => Promise<boolean>; };
  video: { list: (p: any) => Promise<{ total: number; list: any[] }>; get: (i: string) => Promise<any>; update: (i: string, d: any) => Promise<boolean>; delete: (i: string) => Promise<boolean>; insert: (d: any) => Promise<string>; };
  scan: { start: (p: any) => Promise<void>; cancel: () => Promise<boolean>; onProgress: (cb: (p: any) => void) => void; onComplete: (cb: (r: any) => void) => void; };
  crawler: { fetch: (p: any) => Promise<any>; batch: (p: any) => Promise<any[]>; onProgress: (cb: (p: any) => void) => void; };
  ffmpeg: { screenshot: (p: any) => Promise<string[]>; gif: (p: any) => Promise<string>; info: (f: string) => Promise<any>; };
  config: { get: (k: string) => Promise<any>; set: (k: string, v: any) => Promise<boolean>; getAll: () => Promise<Record<string, any>>; };
  magnet: { copy: (l: string) => Promise<boolean>; };
  task: { list: () => Promise<any[]>; cancel: (i: string) => Promise<boolean>; restart: (i: string) => Promise<boolean>; };
}
declare global {
  interface Window { api: ApiWindow; }
}
export {};
