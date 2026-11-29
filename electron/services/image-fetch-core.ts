/**
 * image-fetch-core —— 图片网络取源的公共底座（2026-11-29 站点加速优化）
 * ---------------------------------------------------------------------------------
 * 为什么单独建文件：image-proxy-service 已 import discoveryService（头像批量补全），
 * discovery-service 不能反向 import image-proxy-service（循环依赖）。而「JavBus 图片
 * 镜像重试」此前只写在 discovery-service.cacheDetailThumbs 一处，列表页封面走
 * resolveJavdbImage 完全没有镜像能力 —— 需要两处共用的逻辑必须下沉到无业务依赖的
 * 第三方模块。本模块只依赖 site-gateway / HttpClient / logService。
 *
 * 提供三件事：
 *   ① withImageSlot：全局图片下载并发池（单张代理 3 面板 ×5 + 详情后台 4 路曾经
 *      最多 ~19 路并发抢 net 连接池，解析请求被图片排队）。所有图片网络取源共用
 *      一个信号量，缓存命中快路径不进池（零等待）。
 *   ② javbusMirrorImageUrl：JavBus 族图片的镜像重试核心（从 discovery-service
 *      原样下沉）：host ∈ javbusHosts() 且失败非 HTTP 4xx（4xx=图不存在，
 *      不能连累域名健康）→ 上报网关失败 + 取健康镜像，返回换 host 后的 URL。
 *   ③ fetchImageBuffer：getBuffer 一次尝试 + JavBus 网络层失败换镜像重试一次。
 */
import { HttpClient } from '../utils/http-client'
import { logService } from './log-service'
import { javbusHosts, javbusPreferredBase, siteGateway } from './site-gateway.service'

/** 全局图片下载并发池上限：3 个发现栏面板 + 详情后台下载共用（保住解析请求的连接池份额） */
export const IMAGE_NET_CONCURRENCY = 6

let imageSlotActive = 0
/** 普通队列：列表封面 / 详情缩略图批量下载 */
const imageSlotWaiters: Array<() => void> = []
/** 优先队列：详情封面等「必须先于详情返回就绪」的关键路径图片，插队取下一个空槽 */
const imageSlotPriority: Array<() => void> = []

function acquireImageSlot(priority = false): Promise<void> {
  if (imageSlotActive < IMAGE_NET_CONCURRENCY) {
    imageSlotActive++
    return Promise.resolve()
  }
  return new Promise<void>(resolve => (priority ? imageSlotPriority : imageSlotWaiters).push(resolve))
}

function releaseImageSlot(): void {
  // 直接把槽位交给下一个等待者（active 不减，优先队列先出），队列空了才真正释放
  const next = imageSlotPriority.shift() ?? imageSlotWaiters.shift()
  if (next) next()
  else imageSlotActive = Math.max(0, imageSlotActive - 1)
}

/** 图片网络取源统一入口：所有真正会出网的图片请求都应包在这里面。
 *  priority=true 供关键路径使用（详情封面）：池满时插到普通队列前面取下一个空槽。 */
export async function withImageSlot<T>(fn: () => Promise<T>, priority = false): Promise<T> {
  await acquireImageSlot(priority)
  try {
    return await fn()
  } finally {
    releaseImageSlot()
  }
}

/**
 * JavBus 族图片镜像重试核心（自 discovery-service.cacheDetailThumbs 下沉，行为等价）：
 *  - host 不属于 javbus 族（jdbstatic / DMM 等外部图床）→ null，调用方按原失败处理；
 *  - 失败是 HTTP 4xx → 图片本身不存在，与域名健康无关 → null 且不冷却；
 *  - 其余（超时/Reset/5xx）→ 上报网关（连续 2 次即冷却，后续整批图自动换镜像），
 *    再取当前健康镜像；原域名就是唯一可选项时返回 null。
 * 返回换 host 后的完整 URL（path/query 原样），供调用方重试一次。
 */
export function javbusMirrorImageUrl(url: string, lastErr?: unknown): string | null {
  let u: URL
  try { u = new URL(url) } catch { return null }
  const host = u.hostname.toLowerCase()
  if (!javbusHosts().has(host)) return null
  const errMsg = lastErr instanceof Error ? lastErr.message : String(lastErr || '')
  // HTTP 4xx 说明这张图不存在，不能连累整个域名（与原内联实现一致）
  if (lastErr && /^HTTP 4\d\d$/.test(errMsg)) return null
  if (lastErr) siteGateway.reportFailure('javbus', host, lastErr)
  let alt: URL
  try { alt = new URL(siteGateway.pick('javbus', javbusPreferredBase(), true)) } catch { return null }
  if (!alt.host || alt.host === u.host) return null
  const altUrl = new URL(url)
  altUrl.host = alt.host
  logService.info('ImageFetch', `图片镜像重试：${host} → ${alt.host}（${u.pathname}）`)
  return altUrl.toString()
}

/**
 * 图片取源（二进制）：getBuffer 一次尝试；JavBus 族网络层失败/5xx 换健康镜像重试一次
 * （重试带新 origin 的 Referer，与详情页镜像重试先例一致）。首次尝试的头完全由调用方
 * 决定（jdbstatic 不带 Referer、DMM 由调用方指定），行为与改动前逐字节一致。
 * 返回最终响应（含失败状态码）或 null（抛错且无镜像可切）。
 */
export async function fetchImageBuffer(
  url: string,
  headers: Record<string, string>,
  timeoutSec = 12,
  signal?: AbortSignal,
): Promise<{ status: number; data: Buffer } | null> {
  return withImageSlot(async () => {
    let r: { status: number; data: Buffer } | null = null
    let lastErr: unknown = null
    try {
      r = await HttpClient.getBuffer(url, { timeout: timeoutSec, retries: 0, quiet: true, signal, headers })
    } catch (e) { lastErr = e }
    // 网络层失败或 5xx 才考虑镜像；4xx 是图本身不存在，换域名也一样
    if (r && r.status < 500) return r
    const altUrl = javbusMirrorImageUrl(url, lastErr ?? (r ? new Error(`HTTP ${r.status}`) : undefined))
    if (!altUrl || signal?.aborted) return r
    try {
      return await HttpClient.getBuffer(altUrl, {
        timeout: timeoutSec, retries: 0, quiet: true, signal,
        headers: { ...headers, Referer: `${new URL(altUrl).origin}/` },
      })
    } catch { return r /* 镜像也失败：保留首次结果供调用方判定 */ }
  })
}
