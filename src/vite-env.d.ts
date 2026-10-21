/// <reference types="vite/client" />

// ============================================================================
// 这个文件现在只剩两件事：
//   1. *.vue 的模块声明（Vite 需要）
//   2. 把 Window.api 挂到契约类型上
//
// 原先在这里手抄了一整套 window.api 的类型（旧的 ApiWindow 接口），和 preload.ts 里
// 真正 expose 出来的对象是两份互不相干的副本 —— 不同步时编译照样过，运行时才塌。
// 真源已迁到 electron/shared/api-contract.ts；下面这串 re-export 是为了照顾
// @/vite-env 这个既有导入路径（JavDbViewEvent、ActorSourceSetting 等），
// 新代码请直接从 api-contract 引。
// ============================================================================

import type { ApiContract } from '../electron/shared/api-contract';

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

/** 兼容旧导入路径（真源：electron/shared/api-contract.ts） */
export type {
  ApiContract,
  WindowStateChange, IpcResult,
  JavDbNavState, JavDbViewEvent,
  CompressTaskPayload, TrimTaskPayload, TrimConfig,
  TaskStatBucket, TaskStats,
  ActorSourceSetting,
  DriveStatus, DuplicateItem, DuplicateGroup,
  AutoScanStatus,
} from '../electron/shared/api-contract';

declare global {
  interface Window { api: ApiContract; }
}

export {};
