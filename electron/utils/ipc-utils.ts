// ipc-utils.ts：IPC 通道辅助工具
// - 安全序列化：对返回值做 JSON round-trip，剔除所有不可结构化克隆的字段
//   （better-sqlite3 原始结果、类方法、循环引用等）
// - 统一错误归一化
export type SafeJson =
  | string
  | number
  | boolean
  | null
  | SafeJson[]
  | { [k: string]: SafeJson }

/**
 * 对任意值做安全序列化，保证能通过 Electron IPC structured clone
 * - 去除 undefined 字段；
 * - 去除 Function/Symbol/BigInt；
 * - 打断循环引用（通过 try-catch + 降级路径）
 */
export function safeSerialize<T = any>(input: T): SafeJson {
  if (input === null || input === undefined) return null as any
  if (typeof input !== 'object') {
    // 基本类型直接返回（剔除 BigInt/Symbol/Function）
    if (typeof input === 'bigint') return input.toString() as any
    if (typeof input === 'symbol' || typeof input === 'function') return null as any
    return input as any
  }
  try {
    return JSON.parse(JSON.stringify(input))
  } catch (e) {
    // JSON.stringify 失败时（如循环引用），手动提取第一层
    try {
      if (Array.isArray(input)) return (input as any[]).map(x => safeSerialize(x))
      const out: Record<string, SafeJson> = {}
      for (const k of Object.keys(input as object)) {
        try { out[k] = safeSerialize((input as any)[k]) } catch { out[k] = null }
      }
      return out as any
    } catch {
      return null as any
    }
  }
}

/** 将 Error 归一化为字符串，避免 IPC 传递时无法克隆 */
export function errorString(e: any): string {
  if (e == null) return ''
  if (typeof e === 'string') return e
  if (typeof e === 'object') {
    if ('message' in e && typeof (e as any).message === 'string') {
      const stack = 'stack' in e ? `\n${(e as any).stack}` : ''
      return `${(e as any).message}${stack}`
    }
  }
  try { return String(e) } catch { return 'Unknown error' }
}

/** Ipc 返回包（成功/失败 + 数据/错误） */
export interface IpcResult<T = any> {
  ok: boolean
  data?: T
  error?: string
}

export function ipcOk<T>(data: T): IpcResult<T> {
  return { ok: true, data: safeSerialize(data) as T }
}
export function ipcErr(error: any): IpcResult<null> {
  return { ok: false, error: errorString(error) }
}
