import type { ApiContract } from '../../electron/shared/api-contract';

/**
 * useApi() - 渲染进程访问 Electron IPC 的统一入口
 *
 * 【关键防御】contextBridge.exposeInMainWorld 的函数参数在跨隔离世界时
 * 会立即触发 Electron structured clone。若参数中包含 Vue Proxy/Ref/Reactive、
 * 函数、Symbol、循环引用等，会直接抛出 "An object could not be cloned"，
 * 且此时 preload 内部的包装逻辑（如 invokeSafe）还没机会执行。
 * 因此必须在 Renderer 侧、调用 window.api.* 之前就把参数转为纯 JSON 对象。
 */

/* ---------- 安全序列化（Renderer 版） ---------- */

type SafeJson =
  | string | number | boolean | null
  | SafeJson[]
  | { [k: string]: SafeJson };

/**
 * 将任意值转换为可安全通过 contextBridge / IPC 克隆的纯 JSON 对象
 * - 剥离 Vue Proxy / Ref / Reactive
 * - 剔除 Function / Symbol / undefined / BigInt(→string)
 * - 打断循环引用（try-catch 降级手动递归）
 */
export function toPlain<T = any>(val: T): T {
  if (val === null || val === undefined) return val as any;
  const t = typeof val;
  if (t !== 'object') {
    if (t === 'bigint') return (val as any).toString() as any;
    if (t === 'symbol' || t === 'function') return null as any;
    return val;
  }
  try {
    // JSON round-trip：同时解决 Proxy 包装、undefined 字段、循环引用报错
    return JSON.parse(JSON.stringify(val));
  } catch {
    // JSON 失败（循环引用等）时手动降级递归提取
    try {
      if (Array.isArray(val)) return (val as any[]).map(x => toPlain(x)) as any;
      const out: Record<string, any> = {};
      for (const k of Object.keys(val as object)) {
        try { out[k] = toPlain((val as any)[k]); } catch { out[k] = null; }
      }
      return out as T;
    } catch {
      return null as any;
    }
  }
}

/* ---------- 深代理包装器：递归遍历 api，给每个叶子函数包一层 toPlain ---------- */

function wrapApiObject(obj: any): any {
  if (obj == null) return obj;
  // 函数：对参数做「智能安全化」
  //   - 【问题 A 关键修复】callback 函数类型参数（订阅型 onProgress/onStateChange）必须原样保留
  //     不能走 toPlain，否则 toPlain(function) 返回 null → preload 报 "callback is not a function"
  //   - 非函数参数（Vue Proxy/Ref/Reactive 对象）照常 toPlain 剥离包装
  if (typeof obj === 'function') {
    return function (this: any, ...args: any[]) {
      const safeArgs = args.map(a => (typeof a === 'function' ? a : toPlain(a)));
      return obj.apply(this, safeArgs);
    };
  }
  // 对象/数组：递归
  if (typeof obj === 'object') {
    if (Array.isArray(obj)) return obj.map(x => wrapApiObject(x));
    const wrapped: Record<string, any> = {};
    for (const k of Object.keys(obj)) {
      wrapped[k] = wrapApiObject(obj[k]);
    }
    return wrapped;
  }
  return obj;
}

/* ---------- 对外 API ---------- */

let cachedWrappedApi: ApiContract | null = null;

/**
 * 访问 window.api 的唯一入口。
 *
 * 【以前这里返回 any】整个渲染层的 IPC 调用因此完全没有类型 —— 调用不存在的方法、
 * 取错 res.data 上的字段名，编译都发现不了，只能等用户点了那一下才知道。
 * （契约初版落地时就是靠这一处 any，掩盖了好几个「契约里有、preload 里没实现」的方法。）
 * 现在返回 ApiContract：api.xxx 拼错、返回值字段写错都会直接在编译时报错。
 */
export function useApi(): { api: ApiContract; hasApi: boolean } {
  const raw = (window as any).api as ApiContract | undefined;
  if (!raw) {
    console.warn('[useApi] window.api not available — running in pure browser?');
    return { api: null as unknown as ApiContract, hasApi: false };
  }
  // 包装一次即可缓存：window.api 的结构是静态的
  if (!cachedWrappedApi) {
    cachedWrappedApi = wrapApiObject(raw) as ApiContract;
  }
  return { api: cachedWrappedApi, hasApi: true };
}
