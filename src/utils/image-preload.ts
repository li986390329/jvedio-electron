/* ============================================================
   图片预加载
   ------------------------------------------------------------
   发现栏目的详情面板动辄十几张远程预览图。它们全靠 <img loading="lazy">，
   滚到哪才开始下载 —— 于是「往下滚一格，白块停两秒」反复出现，
   点开大图更是每张都要重新等一次。

   这个工具在**数据到手的那一刻**就把图悄悄下载到浏览器 HTTP 缓存里，
   之后 <img> 渲染时直接命中缓存，视觉上就是瞬间出现。

   【为什么用 Image 而不是 fetch】
   fetch 下来的 Blob 还得自己管释放/过期；用 Image 走的就是浏览器自己的
   解码 + 缓存链路，跟 <img> 渲染命中同一份缓存，且不用手动 revoke URL。

   【三个必须记住的点】
   1. referrerPolicy 要跟页面上的 <img> 保持一致（本项目统一 no-referrer）。
      两处不一致会让同一个 URL 变成两份不同的缓存条目 —— 等于白预加载。
   2. 加载失败必须吞掉：预加载只是加速手段，失败不影响主线（真渲染时还会再试）。
   3. 会话级去重：预加载过的 URL 不再重复请求。同一 improving URL 反复入队
      （例如滚动触发、父组件重渲染）不会真的发出第二次网络请求。
      需要强制重来时用 resetPreloadCache()。
   ============================================================ */

export interface PreloadProgress {
  /** 已尝试（成功 + 失败） */
  done: number;
  total: number;
  ok: number;
  failed: number;
}

export interface PreloadOptions {
  /** 并发上限。站点的图床多半弱，别一次性全怼上去 */
  concurrency?: number;
  /** 单张超时（ms）。挂住的图不能拖住整条队列 */
  timeoutMs?: number;
  /**
   * 和模板里 <img> 的 referrerpolicy 保持一致。
   * 默认 no-referrer（本站路径：远程图床带了 referrer 会被拒）
   */
  referrerPolicy?: string;
  /** 取消信号：换了一部片子 / 面板关了，上一批就该停 */
  signal?: AbortSignal;
  onProgress?: (p: PreloadProgress) => void;
}

/** 会话内已尝试过的 URL。命中即跳过 */
const attempted = new Set<string>();

/** 清空去重记录（图片本身不会失效，只影响「是否重复发起请求」） */
export function resetPreloadCache(): void {
  attempted.clear();
}

/** 归一化：空地址丢掉，同一批里重复的也只留一个 */
function clean(urls: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const u of urls || []) {
    const s = String(u ?? '').trim();
    if (!s || s.startsWith('data:')) continue;
    if (out.includes(s)) continue;
    out.push(s);
  }
  return out;
}

/**
 * 预加载单张图。
 * 无论成功/失败都 resolve —— 调用方的进度条只关心「这张处理完了」。
 */
export function preloadImage(url: string, opts: PreloadOptions = {}): Promise<boolean> {
  const src = String(url || '').trim();
  if (!src) return Promise.resolve(false);
  if (attempted.has(src)) return Promise.resolve(true);
  // Node（沙箱单测 / SSR 场景）没有 Image：直接跳过，不能让调用链崩掉
  if (typeof Image === 'undefined') return Promise.resolve(false);
  if (opts.signal?.aborted) return Promise.resolve(false);

  return new Promise<boolean>((resolve) => {
    const img = new Image();
    let settled = false;
    const timer = setTimeout(() => finish(false), opts.timeoutMs ?? 20_000);

    function finish(ok: boolean): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) attempted.add(src);
      img.onload = null;
      img.onerror = null;
      // 失败也要把 src 清掉，避免 Chrome 在后台继续重试已超时的请求
      if (!ok) { try { img.src = '' } catch { /* ignore */ } }
      resolve(ok);
    }

    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    try {
      if (opts.referrerPolicy) img.referrerPolicy = opts.referrerPolicy as any;
      else img.referrerPolicy = 'no-referrer';
    } catch { /* 老浏览器不支持这个属性：忽略，请求照发 */ }
    img.decoding = 'async';
    img.src = src;
  });
}

/**
 * 按给定顺序预加载一批图片（**保序**：前面的先下）。
 *
 * @example
 * const p = await preloadImages(thumbs, { concurrency: 4, onProgress: p => c.count = p.done })
 */
export async function preloadImages(
  urls: (string | null | undefined)[],
  opts: PreloadOptions = {},
): Promise<PreloadProgress> {
  const list = clean(urls);
  const stat: PreloadProgress = { done: 0, total: list.length, ok: 0, failed: 0 };
  if (!list.length) return stat;

  const size = Math.max(1, Math.min(opts.concurrency ?? 4, list.length));
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      if (opts.signal?.aborted) return;
      const i = cursor++;
      if (i >= list.length) return;
      const ok = await preloadImage(list[i], opts);
      if (opts.signal?.aborted) return;
      stat.done++;
      if (ok) stat.ok++; else stat.failed++;
      opts.onProgress?.(stat);
    }
  };

  await Promise.all(Array.from({ length: size }, () => worker()));
  return stat;
}
