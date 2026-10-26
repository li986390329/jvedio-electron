/**
 * 图片地址工具
 *
 * 【P0 修复】封面/缩略图/演员头像一律「优先本地路径，本地不存在再回退远程」：
 * - 本地路径：库里记录的落盘绝对路径（*_local / ImagePath），转成 file:// URL 交给 <img>
 *   （main.ts 已设 webSecurity:false，渲染层可直接加载）
 * - 远程地址：仅作为兜底，避免防盗链站点 403 时整页空白
 */

/**
 * 「这张图能不能真的显示出来」的白名单。
 *
 * 注意它和主进程的扫描白名单 electron/utils/media-extensions.ts PICTURE_EXT
 * **不是同一回事**：那边决定「哪些文件算图片、可以扫入库」（含 tif/tiff），
 * 这边决定「Chromium 能不能解码」—— TIFF 不在 Chromium 的图片解码器支持范围内
 * （支持的是 PNG/JPEG/GIF/WebP/AVIF/BMP/ICO/SVG）。
 * 所以图片库把 tif 扫进来后，条目能建，但直接塞给 <img> 只会得到一张破图，
 * 破图的兜底交给调用方的 `@error`（详情见 image-decodable 的调用点）。
 */
const EXT_LISTS = {
  /** 能塞进 <img src> 且能被解码 */
  decodable: /\.(png|jpe?g|bmp|ico|gif|webp|avif|apng|svg)(\?|#|$)/i,
  /** 保存图片时可沿用的扩展名（含 tif：虽不能显示，但作为下载文件名是合法的） */
  saveable: /\.(png|jpe?g|bmp|ico|gif|webp|avif|apng|svg|tiff?)(\?|#|$)/i,
} as const

/** 文件名/URL 已带可识别的图片扩展名（用于「另存为」时不再硬补一个 .jpg） */
export function hasImageExt(name: string): boolean {
  return EXT_LISTS.saveable.test(String(name || ''))
}

/** 本地文件能否被 <img> 直接解码（远程地址无从判断，一律按「可以」放行） */
export function isDecodableImage(src?: string | null): boolean {
  const s = String(src ?? '').trim()
  if (!s) return false
  if (/^(https?:|data:|blob:)/i.test(s)) return true
  return EXT_LISTS.decodable.test(s)
}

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

/* ============================================================
   这里原本有一套「图片真实宽高比探测」（cachedRatio / measureRatio / rememberRatio +
   模块级 ratioCache）。它为零调用：卡片封面早就改成固定 16/10 横框 + object-fit:cover，
   不再需要按真实比例留白。整套删掉 —— 留着只是让 check:dead 一直报警。
   ============================================================ */
