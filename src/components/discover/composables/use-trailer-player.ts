/**
 * use-trailer-player —— 「预告片播放器」岛（从 VideoDetailPanel.vue 原样迁出）
 * ----------------------------------------------------------------------------
 * 拆分说明（2026-11-22，架构评审 P0-2 第一阶段：脚本岛 → composable）：
 * 本文件是 VideoDetailPanel.vue 2025-2830 + 2861-2871 的**逐行搬运**，不改任何行为；
 * 浮层模板与 tp-* 样式仍留在面板里（第二阶段再拆子组件）。
 *
 * 逐行还原 other-func.js 的 TrailerResolver + 播放器
 *   脚本真实链路（2026-11-05 还原，勿再自行设计）：
 *     get() → fromJavxyCcCd()（主站优先 / 8s 超时 / 结构化 result）
 *     → showTrailerOverlay({url,type,source,qualities,quality,urls,javxySource,fallbackResolver})
 *     → initTrailerVideo() → isHlsSource() ? attachM3u8Src() : attachMp4Src()
 *     → attachM3u8Src()：new Hls({loader:GMHlsLoader, ...LoadPolicy}) + loadSource + attachMedia
 *       （hls.js 通过 MediaSource 把 video.src 变成用户看到的 blob:https://…）
 *     → 播放失败 handlePlaybackFailure()：先切 urls 备用线路，再 fallbackResolver
 *       重新查询 skip=DMM&source=JavTrailers,JavDB（并把 DMM 标记 30 分钟跳过）
 *   Electron 等价：GM_xmlhttpRequest → TrailerHlsLoader（渲染层 fetch 优先，
 *   失败回退主进程 discovery:trailerFetch，同样不受同源策略限制）。
 *   <video> 元素在弹层里只创建一次、切源复用，避免 Vue v-if/key 把 blob src 覆盖。
 *
 * 注入契约：
 *   getVid()   —— 当前影片番号（入口显示与取源参数）
 *   getLinks() —— 详情评论区链接（传给主进程做预告片线索）
 *
 * 自持生命周期：守护定时器 / hls.js 实例的销毁挂在 composable 自己的
 * onBeforeUnmount 上，不再依赖面板传入。
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useApi } from '@/composables/use-api';
import { runActionData } from '@/composables/use-async-action';

export interface TrailerPlayerOptions {
  getVid: () => string;
  getLinks: () => Array<{ url: string; kind: string }>;
  /** 3.4 JavDB 兜底源：当前详情的来源页地址（JavDB /v/ 链接时用于 preview_url） */
  getSourceUrl?: () => string;
}

interface TrailerPlaybackResult {
  url: string; source: string; javxySource: string; type: 'hls' | 'video';
  qualities: Record<string, string>; quality: string | null; urls: string[];
  directUrl: string; proxied: boolean; requiresJP: boolean;
  fallbackSources: string[]; requestID: string; endpoint: string;
}
interface TrailerAttempt { url: string; reason: string }
interface TrailerState {
  open: boolean;
  title: string;
  loading: boolean;
  loadingText: string;
  error: string;
  playing: boolean;
  result: TrailerPlaybackResult | null;
  /** 当前尝试的播放地址（脚本 F） */
  url: string;
  type: 'hls' | 'video';
  source: string;
  javxySource: string;
  qualities: Record<string, string>;
  quality: string | null;
  /** 备用画质 / 线路（脚本 Ae） */
  urls: string[];
  urlIndex: number;
  currentUrl: string;
  playableUrl: string;
  endpoint: string;
  gen: number;
  status: Record<number, 'ok' | 'fail' | ''>;
  showSources: boolean;
  attempts: TrailerAttempt[];
  diagnostics: string[];
  /** 已播放失败的来源名（脚本 he），回落查询时作为 skip 传给主进程 */
  failedSources: string[];
  statusText: string;
  startedAt: number;
  force: boolean;
  /** 本次结果来自「上次播放成功」记忆，未重新查询 */
  fromSuccess: boolean;
  /** 记忆里的原始地址（切过线路后仍要拿它去精确清除记忆） */
  memoryUrl: string;
  /** 【修复3】记忆来源的 javxySource：记忆地址失效重查时带它做 source 偏好，
   *  直接拿同源的新签名地址，而不是盲目换源从零开始 */
  memorySource: string;
  /** 【修复2】本次结果来源在其他影片上成功过（主进程判定）：
   *  播放失败时对它至少校验 3 次才允许弃用 */
  trustedSource: string;
  /** 【修复2】信任源同源重查计数（本窗口内），key=javxySource */
  sourceVerify: Record<string, number>;
  /** 【最小化】浮层缩成右下角小条：解析/播放后台继续，主页面可操作 */
  minimized: boolean;
  /** 脚本 3.1.2：自动播放被浏览器拒绝后静音重试成功，提示用户点音量键开声 */
  mutedAutoplay: boolean;
}

export function useTrailerPlayer(opts: TrailerPlayerOptions) {
  const { getVid, getLinks, getSourceUrl } = opts;
  const { api } = useApi();

  function initialTrailer(): TrailerState {
    return {
      open: false, title: '预告片', loading: false, loadingText: '', error: '',
      playing: false, result: null, url: '', type: 'video', source: '', javxySource: '',
      qualities: {}, quality: null, urls: [], urlIndex: 0, currentUrl: '',
      playableUrl: '', endpoint: '', gen: 0, status: {},
      // 默认收起：备用线路列表展开会把舞台压成中间一小块
      showSources: false,
    /** 【最小化】预告片浮层缩成右下角小条：解析/播放后台继续，主页面可操作 */
    minimized: false,
      mutedAutoplay: false,
      attempts: [], diagnostics: [], failedSources: [], statusText: '',
      startedAt: 0, force: false, fromSuccess: false, memoryUrl: '',
      memorySource: '', trustedSource: '', sourceVerify: {},
    };
  }

  function createLoaderStats(): any {
    return {
      aborted: false, loaded: 0, retry: 0, total: 0, chunkCount: 0, bwEstimate: 0,
      trequest: 0, tfirst: 0, tload: 0,
      loading: { start: 0, first: 0, end: 0 },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, first: 0, end: 0 },
    };
  }

  /** 脚本 GMHlsLoader 的 Electron 版：先走渲染层 fetch（webSecurity:false 已放开
   *  同源策略），失败再走主进程 net 请求，等价 GM_xmlhttpRequest 的跨域能力。 */
  class TrailerHlsLoader {
    config: any;
    context: any = null;
    callbacks: any = null;
    stats: any;
    requestId = 0;
    private controller: AbortController | null = null;

    constructor(config: any) { this.config = config; this.stats = createLoaderStats(); }
    destroy(): void { this.abort(); }
    abort(): void {
      if (this.stats) this.stats.aborted = true;
      this.requestId += 1;
      try { this.controller?.abort(); } catch { /* ignore */ }
      this.controller = null;
    }
    load(context: any, cfg: any, callbacks: any): void {
      const id = ++this.requestId;
      this.context = context;
      this.callbacks = callbacks;
      const url = String(context?.url || '');
      // hls.js 1.7 的 LoaderContext 有 responseType / type；分片也可能是无扩展名的 URL，
      // 所以三种判据并用，避免把二进制分片当文本读。
      const binary = context?.responseType === 'arraybuffer'
        || context?.type === 'media-fragment' || context?.type === 'key'
        || /\.(?:ts|m4s|mp4|key)(?:[?#]|$)/i.test(url);
      const stats = this.stats = createLoaderStats();
      stats.retry = Number(cfg?.retryCount ?? cfg?.retry ?? 0);
      const t0 = performance.now();
      stats.trequest = t0; stats.tfirst = t0; stats.tload = t0; stats.loading.start = t0;
      const isCurrent = (): boolean => id === this.requestId && !stats.aborted;
      const timeoutMs = Number(cfg?.maxLoadTimeMs ?? cfg?.timeout) || 20_000;
      const headers: Record<string, string> = {
        Accept: binary ? '*/*' : 'application/vnd.apple.mpegurl, application/x-mpegURL, */*',
        ...(context?.headers || {}),
      };
      const ctrl = this.controller = new AbortController();
      let timedOut = false;
      const timer = window.setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
      const finish = (r: { status: number; data: ArrayBuffer | string; finalUrl: string } | null, err?: string): void => {
        window.clearTimeout(timer);
        if (!isCurrent()) return;
        stats.tload = performance.now();
        stats.loading.end = stats.tload;
        if (!r) {
          if (timedOut) callbacks.onTimeout?.(stats, context, null);
          else callbacks.onError?.({ code: 0, text: err || 'network error', url }, context, null, stats);
          return;
        }
        const details = { code: r.status, text: '', url: r.finalUrl };
        if (r.status < 200 || r.status >= 300) {
          callbacks.onError?.(details, context, null, stats);
          return;
        }
        stats.loaded = typeof r.data === 'string' ? r.data.length : r.data.byteLength;
        stats.total = stats.loaded;
        stats.loading.first = stats.loading.first || stats.tload;
        callbacks.onSuccess?.({ data: r.data, url: r.finalUrl }, stats, context, details);
      };
      void fetch(url, { method: 'GET', headers, signal: ctrl.signal })
        .then(async res => {
          const data = binary ? await res.arrayBuffer() : await res.text();
          finish({ status: res.status, data, finalUrl: res.url || url });
        })
        .catch(async (e: any) => {
          if (!isCurrent()) return;
          if (timedOut) { finish(null); return; }
          try {
            const rr = await runActionData(
              () => api.discovery.trailerFetch({
                url, binary, timeout: Math.ceil(timeoutMs / 1000), headers,
              }),
              { label: 'HLS 分片', silent: true },
            );
            if (!rr?.ok) { finish(null, rr?.error || '主进程请求失败'); return; }
            const data: ArrayBuffer | string = binary
              ? (rr.bytes ? new Uint8Array(rr.bytes).buffer : new ArrayBuffer(0))
              : String(rr.text || '');
            finish({ status: rr.status || 200, data, finalUrl: rr.url || url });
          } catch (err: any) {
            finish(null, String(err?.message || err || e));
          }
        });
    }
  }

  /** 脚本 Hls 构造里三套 LoadPolicy 的共同形状 */
  function hlsLoadPolicy(firstByteMs: number, maxLoadMs: number): any {
    return {
      maxTimeToFirstByteMs: firstByteMs, maxLoadTimeMs: maxLoadMs,
      timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
      errorRetry: { maxNumRetry: 1, retryDelayMs: 300, maxRetryDelayMs: 1000, backoff: 'linear' },
    };
  }

  const QUALITY_TEXT: Record<string, string> = {
    '4k': '4K', hhb: '1080P', '1080p': '1080P', hmb: '720P', '720p': '720P',
    mhb: '576P', '540p': '540P', mmb: '432P', '480p': '480P', '396p': '396P',
    dmb_w: '360P', dmb: '360P', '360p': '360P', dm_w: '288P', dm: '288P',
    sm_w: '240P', sm: '240P', '240p': '240P',
  };
  const TRAILER_TOTAL_BUDGET_MS = 90_000;
  const trailer = reactive<TrailerState>(initialTrailer());
  const trailerVideoEl = ref<HTMLVideoElement | null>(null);

  /** 入口只要有番号就显示，不依赖评论区碰巧贴了 mp4 */
  const hasTrailerEntry = computed(() => !!getVid());
  function isHlsUrl(url: string): boolean {
    // 脚本 We(Se) = /\.m3u8/.test(Se) || V === 'hls'：type 是「本次来源」的全局属性，
    // 所以只要 result.type='hls'，该来源的所有备用线路都按 HLS 处理。
    return trailer.type === 'hls' || /\.m3u8(?:[?#]|$)/i.test(String(url || ''));
  }
  const currentIsHls = computed(() => isHlsUrl(trailer.url));
  const qualityOptions = computed(() => Object.keys(trailer.qualities)
    .filter(k => !!trailer.qualities[k])
    .map(k => ({ key: k, label: QUALITY_TEXT[k.toLowerCase()] || k.toUpperCase() })));
  const trailerState = computed(() => {
    if (trailer.error) return 'error' as const;
    if (trailer.playing) return 'ok' as const;
    if (trailer.loading) return 'loading' as const;
    return 'trying' as const;
  });
  const trailerStateText = computed(() => ({
    loading: '解析源中', trying: '加载中', ok: '可播放', error: '播放失败',
  } as Record<string, string>)[trailerState.value]);

  function shortUrl(url: string): string {
    try {
      const u = new URL(url);
      return `${u.host}${u.pathname}${u.search ? '?…' : ''}`;
    } catch { return url; }
  }
  function lineLabel(url: string): string {
    const hit = Object.entries(trailer.qualities).find(([, v]) => v === url);
    return hit ? QUALITY_TEXT[hit[0].toLowerCase()] || hit[0].toUpperCase() : '备用线路';
  }
  function sourceStatus(i: number): 'ok' | 'fail' | '' { return trailer.status[i] || ''; }
  function sourceStatusText(i: number): string {
    if (trailer.playableUrl && trailer.urls[i] === trailer.playableUrl) return '可播放';
    if (sourceStatus(i) === 'fail') return '失败';
    if (i === trailer.urlIndex && !trailer.error && !trailer.loading) return '尝试中';
    return '待尝试';
  }

  let trailerGuard: number | undefined;
  let trailerGen = 0;
  let hlsInstance: any = null;
  let hlsRetryCount = 0;
  let hlsMediaRecovered = false;
  let hlsActivity = false;
  /** 守护超时后若仍在收数据，最多再续 3 轮，避免「进度条都出来了却直接判全失败」 */
  let guardExtensions = 0;
  let fallbackInFlight = false;
  /** 成功源已回报过，避免 timeupdate 每帧都发 IPC */
  let successReported = false;
  /** 切源瞬间 removeAttribute('src') / hls.destroy() 会让媒体元素抛伪 error，短暂忽略 */
  let muteVideoErrorUntil = 0;
  function clearTrailerGuard(): void {
    if (trailerGuard !== undefined) { window.clearTimeout(trailerGuard); trailerGuard = undefined; }
  }
  /** 切源 / 关闭 / 卸载时销毁 hls.js，避免旧实例继续拉分片拖死网络 */
  function destroyHls(): void {
    if (!hlsInstance) return;
    try { hlsInstance.destroy(); } catch { /* ignore */ }
    hlsInstance = null;
  }
  /** 只处理当前这一代 <video> 的事件，避免切源后旧元素回调误触发 */
  function isCurrentVideo(e: Event): boolean {
    const el = e.currentTarget as HTMLVideoElement | null;
    return !!el && el.dataset.gen === String(trailer.gen);
  }
  /**
   * 脚本 3.1.2 requestPlayback：首次 play() 被 NotAllowedError 拒绝时静音重试一次，
   * 并提示「已静音自动播放，点击音量按钮开启声音」。所有播放入口统一走这里，
   * 不能在 HLS/MP4 分支各写一份 `.play().catch(() => {})`，否则静音回落不会生效。
   */
  function requestPlayback(): void {
    const el = trailerVideoEl.value;
    if (!el) return;
    void el.play().catch((err: any) => {
      if (err?.name !== 'NotAllowedError' || el.muted) return;
      trailer.mutedAutoplay = true;
      el.muted = true;
      trailer.statusText = '已静音自动播放，点击音量按钮开启声音';
      scheduleGuard(trailer.gen);
      void el.play().catch(() => { /* 用户点播放键即可 */ });
    });
  }
  /** 用户手动开声后清掉静音提示（脚本 volume 按钮里的 ye=!1 分支） */
  function onTrailerVolumeChange(e: Event): void {
    const el = e.currentTarget as HTMLVideoElement | null;
    if (el && !el.muted && trailer.mutedAutoplay) {
      trailer.mutedAutoplay = false;
      if (trailer.statusText === '已静音自动播放，点击音量按钮开启声音') trailer.statusText = '';
    }
  }

  function markTrailerFail(url: string, reason: string): void {
    const i = trailer.urls.indexOf(url);
    if (i >= 0) trailer.status[i] = 'fail';
    trailer.attempts.push({ url, reason });
    trailer.diagnostics.push(`${shortUrl(url)}：${reason}`);
  }
  function trailerFail(message: string): void {
    clearTrailerGuard();
    destroyHls();
    muteVideoErrorUntil = Date.now() + 800;
    try { trailerVideoEl.value?.pause(); } catch { /* ignore */ }
    trailer.loading = false;
    trailer.url = '';
    trailer.error = message;
  }

  /** 脚本 useResultSource(we)：把一次解析结果装进播放器状态 */
  function applyResult(r: TrailerPlaybackResult): void {
    trailer.result = r;
    trailer.url = r.url;
    trailer.currentUrl = r.url;
    trailer.type = r.type;
    trailer.source = r.source;
    trailer.javxySource = r.javxySource;
    trailer.qualities = { ...(r.qualities || {}) };
    trailer.quality = r.quality;
    trailer.urls = Array.from(new Set((r.urls || []).filter(Boolean)));
    if (!trailer.urls.includes(r.url)) trailer.urls.unshift(r.url);
    trailer.urlIndex = Math.max(0, trailer.urls.indexOf(r.url));
    trailer.endpoint = r.endpoint;
    trailer.gen = ++trailerGen;
    trailer.playing = false;
    trailer.playableUrl = '';
    trailer.error = '';
    trailer.status = {};
    trailer.statusText = '';
    // 回落得到的 result 不是「记忆源」；openTrailer 会在首次结果后按需改回 true
    trailer.fromSuccess = false;
    trailer.memoryUrl = '';
    // 新结果取代旧记忆上下文；memorySource 只在 openTrailer 的记忆命中分支重新赋值
    trailer.memorySource = '';
  }

  async function openTrailer(force = false): Promise<void> {
    clearTrailerGuard();
    destroyHls();
    trailerGen++;
    fallbackInFlight = false;
    guardExtensions = 0;
    successReported = false;
    Object.assign(trailer, initialTrailer(), {
      open: true,
      force,
      gen: trailerGen,
      startedAt: Date.now(),
      loading: true,
      minimized: false,
      loadingText: '正在解析预告片来源（Javxy 主站 → Worker）…',
      title: `${getVid()} 预告片`.trim(),
    });
    const gen = trailer.gen;
    const vid = getVid();
    if (!vid) {
      trailer.loading = false;
      trailer.error = '没有番号，无法解析预告片';
      return;
    }
    const r = await runActionData(
      () => api.discovery.trailerSources({ vid, links: getLinks(), force, javdbUrl: getSourceUrl?.() }),
      { label: '预告片取源', silent: true },
    );
    if (gen !== trailer.gen || !trailer.open) return;
    trailer.loading = false;
    if (!r) { trailer.error = '预告片取源失败（主进程无响应）'; return; }
    trailer.diagnostics = r.diagnostics || [];
    if (!r.result) {
      trailer.error = '该番号暂时没有可用的预告片来源（各线路诊断见下方）';
      return;
    }
    applyResult(r.result);
    trailer.fromSuccess = !!r.fromSuccess;
    trailer.memoryUrl = r.fromSuccess ? r.result.url : '';
    // 【修复3】记住记忆来源：地址失效重查时按同源优先拿新签名地址，不再盲目换源
    trailer.memorySource = r.fromSuccess ? (r.result.javxySource || '') : '';
    // 【修复2】信任源：其他影片验证可播的来源，播放失败时至少校验 3 次才弃用
    trailer.trustedSource = r.trustedSource || '';
    await nextTick();
    // 注意：applyResult() 会推进 gen，这里不能用打开时记下的旧 gen 比较，否则恒返回
    if (!trailer.open) return;
    await attachVideoSrc(trailer.url);
  }

  /**
   * 独立播放窗口的「带 url 直达」分支（脚本 3.1.2 boot() 里 xi.open({code,url,...})）。
   * 不重新查询源，直接把外部传入的地址装成一次结构化结果并挂载播放；
   * 只有 code 时仍走 openTrailer() 的完整解析链。
   */
  async function openDirectTrailer(o: {
    code?: string; url: string; source?: string; type?: 'hls' | 'video';
  }): Promise<void> {
    const url = String(o?.url || '').trim();
    if (!url) return;
    clearTrailerGuard();
    destroyHls();
    trailerGen++;
    fallbackInFlight = false;
    guardExtensions = 0;
    successReported = false;
    const code = String(o?.code || '').trim() || getVid();
    Object.assign(trailer, initialTrailer(), {
      open: true,
      gen: trailerGen,
      startedAt: Date.now(),
      loading: true,
      loadingText: '正在加载预告片…',
      title: `${code} 预告片`.trim(),
    });
    const type: 'hls' | 'video' = o.type === 'hls' || o.type === 'video'
      ? o.type
      : (/\.m3u8(?:[?#].*)?$/i.test(url) ? 'hls' : 'video');
    const source = String(o?.source || '').trim() || 'Javxy';
    const result: TrailerPlaybackResult = {
      url, source, javxySource: source, type,
      qualities: {}, quality: null, urls: [url], directUrl: url,
      proxied: false, requiresJP: false, fallbackSources: [], requestID: '', endpoint: '',
    };
    applyResult(result);
    trailer.loading = false;
    await nextTick();
    if (!trailer.open) return;
    await attachVideoSrc(trailer.url);
  }

  /**
   * 脚本 attachM3u8Src(va)：hls.js 通过 MediaSource 把 <video>.src 变成 blob:URL，
   * 这正是网页脚本成功播放时 video 标签的状态。构造参数逐项对齐 other-func.js。
   */
  async function attachM3u8Src(url: string, gen: number, el: HTMLVideoElement): Promise<void> {
    let Hls: any;
    try {
      const mod = await import('hls.js');
      Hls = mod.default;
    } catch (e: any) {
      if (gen !== trailer.gen) return;
      markTrailerFail(url, `hls.js 加载失败：${e?.message || e}`);
      await handlePlaybackFailure();
      return;
    }
    if (gen !== trailer.gen || !trailer.open) return;
    if (!Hls?.isSupported?.()) {
      // 脚本 tryNativeHlsFallback：原生 HLS 能力（Chromium 一般没有）
      if (el.canPlayType('application/vnd.apple.mpegurl')) {
        el.src = url;
        requestPlayback();
        return;
      }
      markTrailerFail(url, '当前环境不支持 HLS(MediaSource)');
      await handlePlaybackFailure();
      return;
    }
    const hls = new Hls({
      enableWorker: false,
      lowLatencyMode: false,
      loader: TrailerHlsLoader as any,
      autoStartLoad: true,
      startPosition: 0,
      startFragPrefetch: true,
      capLevelToPlayerSize: true,
      testBandwidth: false,
      preferManagedMediaSource: false,
      maxBufferLength: 12,
      maxMaxBufferLength: 24,
      backBufferLength: 30,
      maxBufferHole: .5,
      nudgeOffset: .1,
      manifestLoadPolicy: { default: hlsLoadPolicy(5000, 10000) },
      playlistLoadPolicy: { default: hlsLoadPolicy(5000, 10000) },
      fragLoadPolicy: { default: hlsLoadPolicy(5000, 15000) },
      appendErrorMaxRetry: 3,
      appendTimeout: 8000,
      abrSwitchInterval: 2,
      errorPenaltyExpireMs: 10000,
      abrEwmaFastLive: 3,
      abrEwmaSlowLive: 9,
    });
    hlsInstance = hls;
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (gen !== trailer.gen) return;
      trailer.statusText = 'HLS 清单已解析，正在加载首片…';
      try { hls.startLoad(0); } catch { /* ignore */ }
      requestPlayback();
    });
    const markActivity = (): void => {
      if (gen !== trailer.gen) return;
      hlsActivity = true;
      hlsRetryCount = 0;
      scheduleGuard(gen);
    };
    [Hls.Events.FRAG_LOAD_PROGRESS, Hls.Events.FRAG_LOADED, Hls.Events.FRAG_BUFFERED]
      .forEach(ev => { if (ev) hls.on(ev, markActivity); });
    hls.on(Hls.Events.ERROR, (_evt: any, data: any) => {
      if (gen !== trailer.gen || !trailer.open || !data?.fatal) return;
      const fragError = data.type === Hls.ErrorTypes.NETWORK_ERROR
        && (data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR
          || String(data.details || '').includes('fragLoad'));
      if (fragError && hlsRetryCount < 2) {
        hlsRetryCount += 1;
        trailer.statusText = `分片加载失败，正在重试 (${hlsRetryCount}/2)…`;
        try {
          hls.stopLoad();
          window.setTimeout(() => {
            if (gen !== trailer.gen) return;
            try { hls.startLoad(-1); requestPlayback(); } catch { /* ignore */ }
            scheduleGuard(gen);
          }, hlsRetryCount * 1000);
        } catch { /* ignore */ }
        return;
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !hlsMediaRecovered) {
        hlsMediaRecovered = true;
        try {
          hls.recoverMediaError();
          hls.startLoad(-1);
          requestPlayback();
          scheduleGuard(gen);
          return;
        } catch { /* 落到切源 */ }
      }
      clearTrailerGuard();
      markTrailerFail(url, `HLS 加载失败（${data.type} / ${data.details || '未知原因'}）`);
      void handlePlaybackFailure();
    });
    try {
      hls.loadSource(url);
      hls.attachMedia(el);
    } catch (e: any) {
      if (gen !== trailer.gen) return;
      markTrailerFail(url, `hls.js 初始化失败：${e?.message || e}`);
      await handlePlaybackFailure();
    }
  }

  /** 脚本 attachVideoSrc(Ca) + initTrailerVideo(ut)：MP4 原生 src / HLS 挂 hls.js */
  async function attachVideoSrc(url: string): Promise<void> {
    if (!trailer.open || !url) return;
    clearTrailerGuard();
    destroyHls();
    const gen = ++trailerGen;
    trailer.gen = gen;
    trailer.url = url;
    trailer.currentUrl = url;
    trailer.playing = false;
    trailer.error = '';
    trailer.statusText = `正在加载线路 ${trailer.urlIndex + 1}/${trailer.urls.length}（${isHlsUrl(url) ? 'HLS' : 'MP4'}）…`;
    hlsRetryCount = 0;
    hlsMediaRecovered = false;
    hlsActivity = false;
    guardExtensions = 0;
    successReported = false;
    const el = trailerVideoEl.value;
    if (!el) return;
    // 命令式同步写入：Vue 的 :data-gen patch 是异步的，若等它，紧随其后的
    // loadeddata/error 会拿到旧 gen，被 isCurrentVideo 全部误过滤掉 → 永远判不了起播。
    el.dataset.gen = String(gen);
    muteVideoErrorUntil = Date.now() + 400;
    try { el.removeAttribute('src'); } catch { /* ignore */ }
    if (isHlsUrl(url)) await attachM3u8Src(url, gen, el);
    else {
      el.src = url;
      requestPlayback();
    }
    scheduleGuard(gen);
  }

  /** 画面是否已经有真实数据；有数据就绝不能判「全失败」 */
  function videoHasPicture(el: HTMLVideoElement | null): boolean {
    // 必须确认当前这一路确实挂了 src：复用同一个 <video> 时，切源瞬间的
    // readyState/buffered 可能还残留上一个源的数据，不能据此判「新源可播」。
    if (!el || !(el.currentSrc || el.src)) return false;
    if (el.readyState >= 2 || (el.currentTime || 0) > 0) return true;
    try {
      return el.buffered.length > 0 && el.buffered.end(el.buffered.length - 1) > 0;
    } catch { return false; }
  }
  /** 脚本 schedulePlaybackGuard(je)：HLS 有分片活动给 6s，否则 12s；MP4 给 8s */
  function scheduleGuard(gen: number): void {
    clearTrailerGuard();
    const wait = isHlsUrl(trailer.url) ? (hlsActivity ? 6_000 : 12_000) : 8_000;
    trailerGuard = window.setTimeout(() => {
      if (gen !== trailer.gen || trailer.playing || !trailer.open || fallbackInFlight) return;
      // ① 已经有画面/缓冲：直接判可播，别再折腾切源
      if (videoHasPicture(trailerVideoEl.value)) { markPlaybackReady(gen); return; }
      // ② 期间仍在收到分片/进度数据：续一轮守护，而不是立刻弹「全失败」
      if (guardExtensions < 3 && hlsActivity) {
        guardExtensions += 1;
        hlsActivity = false;
        trailer.statusText = `仍在加载数据，继续等待（第 ${guardExtensions}/3 次延长）…`;
        scheduleGuard(gen);
        return;
      }
      markTrailerFail(trailer.currentUrl, `${Math.round(wait / 1000)} 秒内未加载出画面`);
      void handlePlaybackFailure();
    }, wait);
  }

  /** 重查结果：applied=已换新源重挂；empty=没拿到新地址（可继续降级）；error=已 trailerFail 收尾 */
  type RequeryOutcome = 'applied' | 'empty' | 'error';

  /**
   * 【修复2/3】统一重查入口：
   *   - staleUrl → 主进程清记忆，带 source=记忆来源重查：直接拿同源新签名地址
   *   - source   → 信任源同源重查（拿新地址），或 skip 换源
   * isFallback 判定在主进程按 skip/playbackFallback 区分，带 source 偏好仍是首查语义（读写缓存）。
   */
  async function requeryTrailerSources(req: {
    staleUrl?: string;
    source?: string[];
    skip?: string[];
    label: string;
    loadingText: string;
  }): Promise<RequeryOutcome> {
    const isSkipQuery = !!req.skip?.length;
    fallbackInFlight = true;
    trailer.loading = true;
    trailer.loadingText = req.loadingText;
    try {
      const r = await runActionData(
        () => api.discovery.trailerSources({
          vid: getVid(),
          links: getLinks(),
          force: (req.staleUrl || req.source?.length) ? true : undefined,
          staleUrl: req.staleUrl,
          source: req.source,
          skip: req.skip,
          playbackFallback: isSkipQuery || undefined,
          requestID: isSkipQuery ? trailer.result?.requestID : undefined,
          javdbUrl: getSourceUrl?.(),
        }),
        { label: req.label, silent: true },
      );
      if (!trailer.open) return 'error';
      trailer.diagnostics.push(...(r?.diagnostics || []));
      if (r?.result && r.result.url !== trailer.currentUrl) {
        applyResult(r.result);
        // 新结果带主进程的最新信任源判定（重查后来源可能已变）
        trailer.trustedSource = r.trustedSource || '';
        trailer.statusText = `已切换到 ${r.result.source}`;
        await nextTick();
        if (!trailer.open) return 'error';
        await attachVideoSrc(trailer.url);
        return 'applied';
      }
      return 'empty';
    } catch (e: any) {
      trailerFail(`${req.label}失败：${e?.message || e}`);
      return 'error';
    } finally {
      fallbackInFlight = false;
      if (trailer.open) trailer.loading = false;
    }
  }

  /**
   * 脚本 handlePlaybackFailure(Ee) 的失败处理，四级降级：
   *   ① 非 JavTrailers 来源 → 先在本来源的 urls 里切备用画质/线路
   *   ② 【修复3】记忆地址失效 → 按「记忆来源」同源重查（签名过期是常态，
   *      一次通常就恢复；URL 失效 ≠ 源失效，不计源级失败）
   *   ③ 【修复2】信任源（其他影片成功过的源）→ 同源重查校验，至少 3 次才允许弃用
   *   ④ 都不行才换源：先向主进程回报源级失败，再带 skip 重新查询
   */
  async function handlePlaybackFailure(): Promise<void> {
    if (!trailer.open || fallbackInFlight) return;
    clearTrailerGuard();
    // 最后一刻画面其实已经出来了：别误杀，直接判可播
    if (videoHasPicture(trailerVideoEl.value) && !trailer.error) {
      markPlaybackReady(trailer.gen);
      return;
    }
    destroyHls();
    if (Date.now() - trailer.startedAt > TRAILER_TOTAL_BUDGET_MS) {
      trailerFail(`已尝试 ${trailer.attempts.length} 次、耗时超过 90 秒，停止尝试`);
      return;
    }
    // ① 本来源剩下的备用画质 / 线路先试完（JavTrailers 也一样，别一失败就换来源）
    const next = trailer.urlIndex + 1;
    if (next < trailer.urls.length && sourceStatus(next) !== 'fail') {
      trailer.urlIndex = next;
      trailer.statusText = `当前线路加载失败，正在切换备用线路 ${next + 1}/${trailer.urls.length}…`;
      await attachVideoSrc(trailer.urls[next]);
      return;
    }
    // ② 记忆源失效：用「记忆里的原始地址」精确清除（切过备用线路后 currentUrl
    //    已不是记忆地址，不能拿它去比对），并按同源优先重新查询拿新签名地址
    const staleUrl = trailer.memoryUrl || undefined;
    if (staleUrl) {
      trailer.memoryUrl = '';
      trailer.fromSuccess = false;
      const same = trailer.memorySource || undefined;
      const out = await requeryTrailerSources({
        staleUrl,
        source: same ? [same] : undefined,
        label: '记忆源重查',
        loadingText: '记住的地址已失效，正在按同源优先重新查询…',
      });
      if (out !== 'empty') return;
      // 同源重查也没拿到新地址 → 继续走信任源校验（memorySource 保留，trustedSource 就是它）
    }
    // ③ 【修复2】信任源校验：其他影片验证可播的来源，失败重查最多 3 次才算它失败，
    //    防止偶发网络抖动/临时签名问题直接弃掉好源。每轮校验重置总预算，
    //    否则 90s 会在备用线路阶段耗尽，3 次校验形同虚设。
    const cur = trailer.javxySource;
    if (cur && cur === trailer.trustedSource && (trailer.sourceVerify[cur] || 0) < 3) {
      trailer.sourceVerify[cur] = (trailer.sourceVerify[cur] || 0) + 1;
      const n = trailer.sourceVerify[cur];
      trailer.startedAt = Date.now();
      const out = await requeryTrailerSources({
        source: [cur],
        label: '信任源校验',
        loadingText: `${cur} 在其他影片验证过可播，重新校验（${n}/3）…`,
      });
      if (out !== 'empty') return;
    }
    // ④ 真正换源：先对弃用源记一次源级失败（之后取源不再优先它），再 skip 重查
    const failed = Array.from(new Set(
      [...trailer.failedSources, trailer.javxySource].filter(Boolean),
    ));
    trailer.failedSources = failed;
    if (cur) {
      void runActionData(
        () => api.discovery.trailerSuccess({ vid: getVid(), sourceFail: cur }),
        { label: '记录来源失败', silent: true },
      );
    }
    const out = await requeryTrailerSources({
      skip: failed,
      label: '预告片备用来源',
      loadingText: `正在切换备用来源（已失败：${failed.join(', ') || '未知'}）…`,
    });
    if (out !== 'empty') return;
    trailerFail('已尝试所有备用线路与备用来源，均无法播放（逐次原因见下方）');
  }

  /** 手动点备用线路：从该线路重新尝试（重置总预算） */
  async function switchTrailerLine(index: number): Promise<void> {
    if (!trailer.open || index < 0 || index >= trailer.urls.length) return;
    trailer.error = '';
    trailer.startedAt = Date.now();
    trailer.urlIndex = index;
    await attachVideoSrc(trailer.urls[index]);
  }
  /** 画质下拉：脚本 trailer-quality-select，切换时重新挂载同一画质源 */
  async function onQualityChange(key: string): Promise<void> {
    const url = trailer.qualities[key];
    if (!url || !trailer.open) return;
    trailer.error = '';
    trailer.startedAt = Date.now();
    const i = trailer.urls.indexOf(url);
    if (i >= 0) trailer.urlIndex = i;
    else { trailer.urls.unshift(url); trailer.urlIndex = 0; }
    await attachVideoSrc(url);
  }

  /** 起播成功后把「实际可播地址 + 结构化结果」回报主进程，落盘供下次零请求复用 */
  function rememberTrailerSuccess(): void {
    if (successReported || !trailer.result || !trailer.playableUrl) return;
    successReported = true;
    // 本源刚被验证可播：之后失败降级按信任源处理（同源重查 3 次才弃用）
    if (trailer.javxySource) trailer.trustedSource = trailer.javxySource;
    void runActionData(
      () => api.discovery.trailerSuccess({
        vid: getVid(),
        url: trailer.playableUrl,
        result: trailer.result as TrailerPlaybackResult,
      }),
      { label: '记录成功源', silent: true },
    );
  }
  /** 脚本 markPlaybackReady(Fe)：loadedmetadata / loadeddata / canplay / playing / timeupdate>0.15 都算起播 */
  function markPlaybackReady(gen: number): void {
    if (gen !== trailer.gen || trailer.playing || !trailer.open) return;
    clearTrailerGuard();
    trailer.playing = true;
    trailer.playableUrl = trailer.currentUrl;
    trailer.status[trailer.urlIndex] = 'ok';
    trailer.statusText = trailer.mutedAutoplay ? '已静音自动播放，点击音量按钮开启声音' : '';
    trailer.error = '';
    trailer.loading = false;
    rememberTrailerSuccess();
  }
  function onTrailerLoaded(e: Event): void {
    if (!isCurrentVideo(e) || !trailer.url) return;
    markPlaybackReady(trailer.gen);
  }
  function onTrailerPlaying(e: Event): void {
    if (!isCurrentVideo(e) || !trailer.url) return;
    markPlaybackReady(trailer.gen);
  }
  /** 有数据到达就续守护：HLS 拉分片慢、或用户还没点播放时，别把「正在加载」判成失败 */
  function onTrailerProgress(e: Event): void {
    if (!trailer.open || trailer.playing || !trailer.url || !isCurrentVideo(e)) return;
    hlsActivity = true;
    scheduleGuard(trailer.gen);
  }
  /** MSE(HLS) 下原生 loop 常常不生效，播到末尾手动回到开头并恢复拉流 */
  function restartTrailer(el: HTMLVideoElement): void {
    try {
      // MSE(HLS) 播到结尾后 hls.js 常停在 ended 状态，loop 属性拉不回来；
      // 显式回到 0 并重新起载，避免画面卡在原生转圈样式。
      if (hlsInstance) {
        try { hlsInstance.startLoad(0); } catch { /* ignore */ }
      }
      el.currentTime = 0;
      requestPlayback();
    } catch { /* ignore */ }
  }
  function onTrailerTimeUpdate(e: Event): void {
    const el = e.currentTarget as HTMLVideoElement | null;
    if (!isCurrentVideo(e) || !trailer.url || !el) return;
    const t = el.currentTime || 0;
    const d = el.duration || 0;
    if (d > 0 && Number.isFinite(d) && t >= d - 0.35) { restartTrailer(el); return; }
    if (t > .15) markPlaybackReady(trailer.gen);
  }
  function onTrailerEnded(e: Event): void {
    const el = e.currentTarget as HTMLVideoElement | null;
    if (!el || !trailer.open) return;
    restartTrailer(el);
  }
  function onTrailerError(e: Event): void {
    if (!trailer.open || trailer.loading || !isCurrentVideo(e)) return;
    if (Date.now() < muteVideoErrorUntil) return;
    // 已经有画面再抛 error 多为切源瞬间的伪错误 / 解码抖动，别切走
    if (videoHasPicture(trailerVideoEl.value)) { markPlaybackReady(trailer.gen); return; }
    clearTrailerGuard();
    markTrailerFail(trailer.currentUrl, '视频元素加载失败（连接被拒 / 超时 / 编码不支持）');
    void handlePlaybackFailure();
  }
  /** 「忘记此源」：清掉该番号的成功源记忆，下次重新查 */
  async function forgetTrailerSource(): Promise<void> {
    const r = await runActionData(
      () => api.discovery.trailerSuccess({ vid: getVid(), forget: true }),
      { label: '清除成功源记忆', silent: true },
    );
    trailer.fromSuccess = false;
    trailer.memoryUrl = '';
    if (r) ElMessage.success('已清除该番号的成功源记忆');
    else ElMessage.warning('清除失败，请稍后重试');
  }

  async function copyUrl(url: string): Promise<void> {
    if (!url) return;
    if (!navigator.clipboard?.writeText) {
      ElMessage.warning('当前环境不支持剪贴板');
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      ElMessage.success('已复制源地址');
    } catch {
      ElMessage.warning('复制失败');
    }
  }

  /** 另存当前「已验证可播放」的原始地址；HLS 是播放列表，主进程会明确拒绝 */
  async function downloadTrailer(): Promise<void> {
    const url = trailer.playableUrl || trailer.currentUrl;
    if (!url) return;
    const r = await runActionData(
      () => api.discovery.prepareTrailer({ vid: getVid(), url }),
      { label: '下载预告片' },
    );
    if (!r) return;
    if (r.ok && r.filePath) ElMessage.success(`已保存到 ${r.filePath}`);
    else ElMessage.warning(r.reason || '另存失败');
  }

  function resetTrailer(): void {
    clearTrailerGuard();
    destroyHls();
    muteVideoErrorUntil = Date.now() + 800;
    try { trailerVideoEl.value?.pause(); } catch { /* ignore */ }
    trailerGen++;
    fallbackInFlight = false;
    guardExtensions = 0;
    successReported = false;
    Object.assign(trailer, initialTrailer());
  }

  // 卸载时掐掉守护定时器与 hls.js，避免旧实例继续拉分片拖死网络
  onBeforeUnmount(() => {
    clearTrailerGuard();
    destroyHls();
  });

  return {
    /** 播放器全部状态（open/loading/urls/quality/attempts…），模板直接读 */
    trailer,
    /** <video> 元素 ref（弹层里只创建一次、切源复用） */
    trailerVideoEl,
    hasTrailerEntry,
    currentIsHls,
    qualityOptions,
    trailerState,
    trailerStateText,
    openTrailer,
    openDirectTrailer,
    requestPlayback,
    resetTrailer,
    forgetTrailerSource,
    downloadTrailer,
    copyUrl,
    onQualityChange,
    switchTrailerLine,
    shortUrl,
    lineLabel,
    sourceStatus,
    sourceStatusText,
    isHlsUrl,
    onTrailerVolumeChange,
    onTrailerLoaded,
    onTrailerPlaying,
    onTrailerProgress,
    onTrailerTimeUpdate,
    onTrailerEnded,
    onTrailerError,
  };
}
