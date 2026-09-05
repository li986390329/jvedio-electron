/**
 * 图片地址工具
 *
 * 【P0 修复】封面/缩略图/演员头像一律「优先本地路径，本地不存在再回退远程」：
 * - 本地路径：库里记录的落盘绝对路径（*_local / ImagePath），转成 file:// URL 交给 <img>
 *   （main.ts 已设 webSecurity:false，渲染层可直接加载）
 * - 远程地址：仅作为兜底，避免防盗链站点 403 时整页空白
 */

/** 本地绝对路径 → file:// URL；已是 http/file/data 协议的原样返回 */
export function toFileUrl(p?: string | null): string {
  const s = String(p ?? '').trim()
  if (!s) return ''
  if (/^(file:|https?:|data:|blob:)/i.test(s)) return s
  return 'file:///' + encodeURI(s.replace(/\\/g, '/')).replace(/#/g, '%23')
}

/** 判断是否为可直接用于 <img src> 的远程地址 */
export function isRemoteUrl(u?: string | null): boolean {
  return /^(https?:|data:|blob:)/i.test(String(u ?? '').trim())
}

/** 优先本地路径，本地缺失才回落远程 */
export function pickImage(localPath?: string | null, remoteUrl?: string | null): string {
  const local = toFileUrl(localPath)
  if (local) return local
  const remote = String(remoteUrl ?? '').trim()
  return isRemoteUrl(remote) ? remote : ''
}

/** 从 ImageUrls JSON 中解析出「本地优先」的封面 / 缩略图 */
export interface ImageUrlsShape {
  bigimage_local?: string
  smallimage_local?: string
  bigimage?: string
  BigImageUrl?: string
  smallimage?: string
  SmallImageUrl?: string
  actor_local?: Record<string, string>
  /** 演员头像远程地址数组（C# ActressImageUrl） */
  actress?: string[]
  actor?: string[]
}

export function parseImageUrls(raw: unknown): ImageUrlsShape {
  if (!raw) return {}
  if (typeof raw === 'object') return raw as ImageUrlsShape
  try {
    const o = JSON.parse(String(raw))
    return o && typeof o === 'object' ? (o as ImageUrlsShape) : {}
  } catch {
    return {}
  }
}

/** 本地优先的封面地址 */
export function coverUrl(o: ImageUrlsShape): string {
  return pickImage(o.bigimage_local, o.bigimage || o.BigImageUrl)
}

/** 本地优先的缩略图地址 */
export function thumbUrl(o: ImageUrlsShape): string {
  return pickImage(o.smallimage_local, o.smallimage || o.SmallImageUrl)
}
