/**
 * use-streaming-probe —— 「在线片源探测」岛（从 VideoDetailPanel.vue 原样迁出）
 * ----------------------------------------------------------------------------
 * 拆分说明（2026-11-22，架构评审 P0-2 第一阶段：脚本岛 → composable）：
 * 本文件是 VideoDetailPanel.vue 1512-1855 + 1936-1975 的**逐行搬运**，
 * 不改任何行为；模板与样式仍留在面板里（第二阶段再拆子组件）。
 *
 * 岛内职责：T2 在线片源探测（四态结果 / 站点开关持久化 / 防抖增量探测 /
 * 探测进度卡片 / MissAV 正片解析播放）。
 *
 * 注入契约：
 *   getVid()        —— 当前影片番号（面板里 detail?.vid || item?.vid 的口径）
 *   getDataId()     —— 本地库 dataId（正片播放进度记录用，可无）
 *   detailChanged   —— 换片触发源（面板传 () => payload.value?.detail）：
 *                      触发时清空上一部结果并按「缓存回显 → 信誉前 5 自动探测」重启
 *   onClose()       —— 正片已加载到播放器后关闭详情面板（可选）
 *
 * 自持生命周期：探测/磁力进度事件订阅与注销由本 composable 自行管理，
 * 不再依赖面板的 onMounted/onBeforeUnmount 传入。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, type WatchSource } from 'vue';
import { ElMessage } from 'element-plus';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { openInBrowser } from '@/utils/open-external';

export interface StreamingProbeOptions {
  getVid: () => string;
  getDataId?: () => string | number | undefined;
  detailChanged: WatchSource<unknown>;
  onClose?: () => void;
}

/* ---------- T2 在线片源探测：按番号探测主流站点，绿=有资源/红=无资源 ----------
   主进程负责：并发 3 / 单站 6s / 总预算 12s / 失败站点熔断 / 30 分钟缓存。
   【2026-11-04】旧实现在 watch(detail) 里自动全站探测，墙内会瞬间挂起几十条
   TLS 连接并刷屏 ERR_CONNECTION_*，用户反馈「程序卡死」。现改为手动触发；
   视图类开关（隐藏无资源 / 多结果回退）纯前端即时生效，不再重发网络请求。 */
interface StreamingResult {
  name: string;
  url: string;
  found: boolean;
  /** 四态结果（主进程明确给出，UI 按它分组）：ok/miss/error/skipped */
  status?: 'ok' | 'miss' | 'error' | 'skipped';
  resultLink?: string;
  tags?: string;
  error?: string;
  multipleRes?: boolean;
}

export function useStreamingProbe(opts: StreamingProbeOptions) {
  const { getVid, getDataId, detailChanged, onClose } = opts;
  const { api, hasApi } = useApi();

  const streaming = reactive({ loading: false, results: [] as StreamingResult[], probed: false, scope: '' as '' | 'auto' | 'full' });
  /**
   * 探测过程：start 事件下发本轮站点名单 → 渲染成卡片网格（排队/探测中），
   * 每站完成立即点亮终态（有资源/无资源/失败），全部完成后收拢成正常结果组。
   */
  const streamingProgress = reactive({
    active: false,
    order: [] as string[],
    items: {} as Record<string, { status: 'queued' | 'probing' | 'ok' | 'miss' | 'error' | 'skipped'; error?: string }>,
  });
  const progressDone = computed(() => streamingProgress.order
    .filter(n => streamingProgress.items[n] && streamingProgress.items[n].status !== 'queued' && streamingProgress.items[n].status !== 'probing').length);
  function onStreamingProgress(ev: any): void {
    // vid 用原始值比对（主进程事件里的 vid 未做规整转换）
    const cur = normalizeVidOf(getVid());
    if (!ev || !ev.vid || String(ev.vid).trim().toLowerCase() !== cur) return;
    if (ev.status === 'start') {
      streamingProgress.active = true;
      streamingProgress.order = Array.isArray(ev.sites) ? [...ev.sites] : [];
      streamingProgress.items = {};
      for (const n of streamingProgress.order) {
        streamingProgress.items[n] = { status: 'queued' };
      }
      return;
    }
    if (!ev.name) return;
    if (!(ev.name in streamingProgress.items)) streamingProgress.order.push(ev.name);
    streamingProgress.items[ev.name] = { status: ev.status || 'probing', error: ev.error };
  }
  /** 与主进程 normalizeVid 对齐的轻量规整（大小写），用于过滤其他影片的进度事件 */
  function normalizeVidOf(raw?: string | null): string {
    return String(raw || '').trim().toLowerCase();
  }
  /** 探测卡片的状态文案 */
  function probeStateText(it?: { status?: string; error?: string }): string {
    const s = it?.status || 'queued';
    if (s === 'queued') return '排队中';
    if (s === 'probing') return '探测中…';
    if (s === 'ok') return '有资源';
    if (s === 'miss') return '无资源';
    if (s === 'skipped') return '已跳过';
    return it?.error || '连接失败';
  }
  /** 非「有资源」组默认收起：点组头展开查看 */
  const groupCollapsed = reactive({ noRes: true, failed: true });
  /** 探测进度监听注销句柄（onMounted 注册） */
  let unsubStreamingProgress: (() => void) | null = null;

  /** 单站重探：只重探指定站点，其余沿用缓存结果（合并后覆盖展示） */
  async function retrySite(r: StreamingResult): Promise<void> {
    const vid = getVid();
    if (!vid) return;
    const seq = ++streamingSeq;
    streaming.loading = true;
    try {
      const res = await runActionData(
        () => api.discovery.probeStreaming({
          vid,
          hideFailed: false,
          multipleNavi: false,
          disabled: streamingSettings.disabled,
          retrySites: [r.name],
        }),
        { silent: true },
      );
      if (res && seq === streamingSeq) {
        streaming.results = res;
        streaming.probed = true;
        streaming.scope = 'full';
      }
    } finally {
      if (seq === streamingSeq) streaming.loading = false;
    }
  }
  /** 未筛选的「有资源」集合：偏好过滤后为空时用于提示「有结果但不匹配」 */
  const streamingFoundAll = computed(() => streaming.results.filter(r => r.found));
  /** 归一四态：旧缓存结果没有 status，按 error 文案推断（未匹配/无节点/HTTP=miss，其余=error） */
  function resultStatus(r: StreamingResult): 'ok' | 'miss' | 'error' | 'skipped' {
    if (r.status) return r.status;
    if (r.found) return 'ok';
    const e = r.error || '';
    return /未匹配|页面无影片|HTTP \d/.test(e) ? 'miss' : 'error';
  }
  /** 偏好筛选（对齐脚本 fullVideoPreference）：只过滤「有资源」组 */
  const PREF_OPTIONS: Array<{ key: 'all' | 'sub' | 'leak'; label: string }> = [
    { key: 'all', label: '全部' },
    { key: 'sub', label: '字幕' },
    { key: 'leak', label: '无码' },
  ];
  const streamingPref = ref<'all' | 'sub' | 'leak'>('all');
  const streamingFound = computed(() => streaming.results.filter(r => r.found && prefMatch(r)));
  /** 无资源：站点可达但该番号没内容（未匹配/404）——可打开搜索页手动找 */
  const streamingNoRes = computed(() => streamingSettings.hideFailed
    ? [] : streaming.results.filter(r => resultStatus(r) === 'miss'));
  /** 连接失败 / 未探测：超时、被重置、熔断跳过——网络问题，点开也可能手动访问 */
  const streamingFailed = computed(() => streamingSettings.hideFailed
    ? [] : streaming.results.filter(r => resultStatus(r) === 'error' || resultStatus(r) === 'skipped'));
  const prefLabel = computed(() => streamingPref.value === 'sub' ? '有字幕' : streamingPref.value === 'leak' ? '无码' : '全部');
  /** 启用站点数：设置里没勾掉的（= 本次探测的目标总数，与外侧结果数同口径） */
  const enabledSiteCount = computed(() => streamingSiteList.value
    .filter(s => !streamingSettings.disabled.includes(s.name)).length);
  /** 本次已扫描数：当前探测结果里属于启用名单的站点数 —— 与外侧「在线片源 N」一致 */
  const probeScopedCount = computed(() => {
    const enabled = new Set(streamingSiteList.value
      .filter(s => !streamingSettings.disabled.includes(s.name)).map(s => s.name));
    return streaming.results.filter(r => enabled.has(r.name)).length;
  });
  function prefMatch(r: StreamingResult): boolean {
    if (streamingPref.value === 'all') return true;
    const tags = r.tags || '';
    return streamingPref.value === 'sub' ? /字幕/i.test(tags) : /无码/i.test(tags);
  }
  /* 设置持久化（对齐脚本的 GM_setValue）：hideFailed / multipleNavi / 站点开关 / 偏好
     都写 localStorage，换片与重启后保留；探测走主进程 30 分钟缓存，不受影响 */
  const SS_PREFS_KEY = 'jvedio.discovery.streaming.prefs.v1';
  const savedPrefs = (() => {
    try {
      const p = JSON.parse(localStorage.getItem(SS_PREFS_KEY) || '{}');
      const disabled: string[] = Array.isArray(p.disabled)
        ? p.disabled.filter((x: any): x is string => typeof x === 'string')
        : [];
      return {
        hideFailed: !!p.hideFailed,
        multipleNavi: p.multipleNavi !== false,
        disabled,
        pref: p.pref === 'sub' || p.pref === 'leak' ? p.pref as 'sub' | 'leak' : 'all' as const,
        /** 片源打开方式：app=程序内独立窗口（默认，失败回退浏览器）；browser=系统浏览器 */
        openMode: p.openMode === 'browser' ? 'browser' as const : 'app' as const,
      };
    } catch {
      return { hideFailed: false, multipleNavi: true, disabled: [] as string[], pref: 'all' as const, openMode: 'app' as const };
    }
  })();
  const streamingSettings = reactive({ hideFailed: savedPrefs.hideFailed, multipleNavi: savedPrefs.multipleNavi, disabled: savedPrefs.disabled, openMode: savedPrefs.openMode });
  streamingPref.value = savedPrefs.pref;
  watch(
    [() => streamingSettings.hideFailed, () => streamingSettings.multipleNavi, () => streamingSettings.disabled, streamingPref, () => streamingSettings.openMode],
    () => {
      try {
        localStorage.setItem(SS_PREFS_KEY, JSON.stringify({
          hideFailed: streamingSettings.hideFailed,
          multipleNavi: streamingSettings.multipleNavi,
          disabled: streamingSettings.disabled,
          pref: streamingPref.value,
          openMode: streamingSettings.openMode,
        }));
      } catch { /* 隐私模式等场景写不进去就算了 */ }
    },
    { deep: true },
  );
  const streamingSiteList = ref<Array<{ name: string; disabledByDefault: boolean; ok: number; fail: number; timeout: number }>>([]);
  const sitesLoaded = ref(false);
  /** 只认最后一次探测的结果，避免换片/连点时旧响应覆盖新结果 */
  let streamingSeq = 0;

  /* ---------- 在线片源打开（按设置选择在哪打开，只打开一次） ----------
     openMode=app：主进程开独立观看窗口，加载失败时窗口保留显示 Chromium
     错误页（可重试），**绝不自动跳浏览器**；
     openMode=browser：直接交给系统浏览器。 */
  async function openEmbeddedWatch(r: StreamingResult): Promise<void> {
    const target = (r.found ? (r.resultLink || r.url) : r.url).trim();
    if (!target) {
      ElMessage.warning('该站点没有可用链接');
      return;
    }
    if (streamingSettings.openMode === 'browser') {
      openInBrowser(target);
      return;
    }
    if (!hasApi || !api?.onlinewatch?.open) {
      openInBrowser(target);
      return;
    }
    const res = await runAction(
      () => api.onlinewatch.open({ url: target, name: r.name }),
      { label: '打开观看窗口', silent: true },
    );
    // 只有窗口本身没能创建才提示；页面加载失败由窗口内的错误页承载
    if (!res.ok || !res.data?.ok) ElMessage.warning(`「${r.name}」观看窗口打开失败，可在设置里切换为浏览器打开`);
  }

  /** 「多结果回退搜索页」是纯视图选项，前端即时生效，不必重探 */
  function streamingLink(r: StreamingResult): string {
    if (r.found && r.multipleRes && streamingSettings.multipleNavi && r.url) return r.url;
    return r.resultLink || r.url;
  }

  async function loadStreamingSites(): Promise<void> {
    const r = await runActionData(() => api.discovery.streamingSites(), { silent: true });
    if (r) {
      // 启用的整组在上、未勾选的整组在下（组内保持主进程的 未探测→信誉 顺序），
      // 勾选面板一眼分两段，不用在一串混排里找
      streamingSiteList.value = [...r].sort((a, b) =>
        (streamingSettings.disabled.includes(a.name) ? 1 : 0)
        - (streamingSettings.disabled.includes(b.name) ? 1 : 0));
      // 仅首次用脚本的默认禁用列表初始化，之后用户勾选的偏好保留（不随换片重置）
      if (!streamingSettings.disabled.length) {
        streamingSettings.disabled = r.filter(s => s.disabledByDefault).map(s => s.name);
      }
      sitesLoaded.value = true;
    }
  }

  async function loadStreaming(force = false, onlyNew = false): Promise<void> {
    const vid = getVid();
    if (!vid) return;
    const seq = ++streamingSeq;
    streaming.loading = true;
    try {
      const r = await runActionData(
        () => api.discovery.probeStreaming({
          vid,
          // 这两个开关只影响展示，统一传 false 让缓存不随开关分裂
          hideFailed: false,
          multipleNavi: false,
          disabled: streamingSettings.disabled,
          // force=true：「重新探测」沿用已成功站点，只重探其余；
          // onlyNew=true：增量扫描（勾选站点用）——已有结果全部沿用，只探新启用的
          force,
          onlyNew,
        }),
        { silent: true },
      );
      if (r && seq === streamingSeq) {
        // 【增量保护】止损轮次可能返回空结果（本轮没有可沿用的）——
        // 保留已有列表，不让一次止损把用户已看到的结果清掉
        if (r.length || !streaming.results.length) streaming.results = r;
        streaming.probed = true;
        streaming.scope = 'full';
      }
    } catch (e: any) {
      console.warn('在线片源探测失败：', e?.message || e);
    } finally {
      if (seq === streamingSeq) streaming.loading = false;
    }
  }

  // 手动触发：首次先拉站点清单（拿默认禁用项），再探测
  async function ensureSitesThenProbe(force: boolean): Promise<void> {
    if (!sitesLoaded.value) await loadStreamingSites();
    await loadStreaming(force);
  }

  /** 勾选防抖：快速连选多个站点时合并成一次增量探测 ——
   *  之前每点一次就发一轮探测，后一轮 abort 前一轮，正探着的站点被掐成「已跳过」 */
  let toggleDebounce = 0;
  /** 批量勾选：all=全部启用 / none=全部禁用 / default=恢复脚本默认名单 */
  function batchSites(mode: 'all' | 'none' | 'default'): void {
    const names = streamingSiteList.value.map(s => s.name);
    if (!names.length) return;
    if (mode === 'all') streamingSettings.disabled = [];
    else if (mode === 'none') streamingSettings.disabled = [...names];
    else streamingSettings.disabled = names.filter(n => {
      const s = streamingSiteList.value.find(x => x.name === n);
      return s?.disabledByDefault;
    });
    // 增量探测：新启用的站点补扫，其余沿用本地数据
    if (streaming.probed) void loadStreaming(false, true);
  }
  function toggleStreamingSite(name: string, v: any): void {
    const has = streamingSettings.disabled.includes(name);
    if (v && has) streamingSettings.disabled = streamingSettings.disabled.filter(n => n !== name);
    else if (!v && !has) streamingSettings.disabled = [...streamingSettings.disabled, name];
    if (streaming.probed) {
      window.clearTimeout(toggleDebounce);
      toggleDebounce = window.setTimeout(() => {
        toggleDebounce = 0;
        // 增量扫描：只探「缓存里没有的站点」（本次勾选的全部新站点），已有结果全部沿用
        void loadStreaming(false, true);
      }, 600);
    }
  }

  /**
   * 打开详情的默认探测（用户定义的逻辑）：
   *   主进程 probeStreaming(force=false)：缓存 24h 内 → 直接返回展示（零网络）；
   *   过期或没有 → 自动探测**设置中全部启用站点**（预算按站点数自适应，上限 40s）。
   * 结果按信誉排序展示：有资源 / 无资源 / 连接失败 三组，失败站点不再隐身。
   * 「重新探测」按钮 = force=true 绕过缓存立即全量重探。
   */
  async function autoProbeStreaming(vid: string): Promise<void> {
    // 站点名单先就绪：探测范围 = 设置中未勾掉的站点
    if (!sitesLoaded.value) await loadStreamingSites();
    const seq = ++streamingSeq;
    streaming.loading = true;
    const r = await runActionData(
      () => api.discovery.probeStreaming({
        vid,
        disabled: streamingSettings.disabled,
        // 这两个开关只影响展示，统一传 false 让缓存不随开关分裂
        hideFailed: false,
        multipleNavi: false,
      }),
      { silent: true },
    );
    if (seq !== streamingSeq) return;
    if (r && r.length) {
      streaming.results = r;
      streaming.probed = true;
      streaming.scope = 'full';
    }
    streaming.loading = false;
  }

  /** 播放正片：解析 MissAV 正片流 → mpv 拉流播放（带 Referer/Origin 头） */
  const fullVideoLoading = ref(false);
  async function playFullVideo(): Promise<void> {
    const vid = getVid();
    if (!vid || !hasApi || !api?.discovery?.fullVideoResolve) {
      ElMessage.warning('当前环境不支持正片播放');
      return;
    }
    fullVideoLoading.value = true;
    try {
      const r = await runActionData(
        () => api.discovery.fullVideoResolve({ vid }),
        { label: '正片解析', silent: true },
      );
      const d = (r as any)?.url ? r : null;
      if (!d?.url) {
        ElMessage.warning(String((r as any)?.error || 'MissAV 暂无该番号的可播放正片'));
        return;
      }
      // 交给 mpv：正片 URL 当 path（进度/播放记录 keyed by URL），带拉流头
      const okLoad = await runActionData(
        () => api.mpv.load({
          path: d.url,
          headers: d.headers,
          dataId: getDataId?.() ? Number(getDataId()) : undefined,
        }),
        { label: '播放正片', silent: true },
      );
      if (okLoad) {
        ElMessage.success('正片已加载到播放器');
        onClose?.();
      } else {
        ElMessage.warning('播放器加载正片失败（mpv 未运行或流不可达）');
      }
    } catch (e: any) {
      ElMessage.warning(String(e?.message || e || '正片解析失败'));
    } finally {
      fullVideoLoading.value = false;
    }
  }

  // 换片：清空上一部片子的结果，再走「缓存回显 → 信誉前 5 自动探测」
  watch(detailChanged, () => {
    streamingSeq++;
    streaming.results = [];
    streaming.probed = false;
    streaming.loading = false;
    streaming.scope = '';
    const vid = getVid();
    if (vid) void autoProbeStreaming(vid);
  });

  /* ---------- 探测进度事件：组件挂载即订阅，随组件销毁注销 ---------- */
  onMounted(() => {
    if (hasApi && api?.discovery?.onStreamingProgress) {
      unsubStreamingProgress = api.discovery.onStreamingProgress(onStreamingProgress);
    }
  });
  onBeforeUnmount(() => {
    if (unsubStreamingProgress) { unsubStreamingProgress(); unsubStreamingProgress = null; }
    window.clearTimeout(toggleDebounce);
  });

  return {
    /** 探测主状态（loading/results/probed/scope） */
    streaming,
    /** 视图设置（隐藏无资源/多结果回搜索页/站点开关/打开方式），localStorage 持久化 */
    streamingSettings,
    /** 偏好筛选（全部/字幕/无码） */
    streamingPref,
    /** 探测过程卡片（排队→探测中→终态） */
    streamingProgress,
    progressDone,
    /** 探测卡片状态文案（排队中/探测中/有资源/无资源/已跳过/失败原因） */
    probeStateText,
    /** 非「有资源」组的收起状态 */
    groupCollapsed,
    streamingFound,
    streamingFoundAll,
    streamingNoRes,
    streamingFailed,
    prefLabel,
    PREF_OPTIONS,
    enabledSiteCount,
    probeScopedCount,
    streamingSiteList,
    ensureSitesThenProbe,
    retrySite,
    streamingLink,
    openEmbeddedWatch,
    batchSites,
    toggleStreamingSite,
    playFullVideo,
    fullVideoLoading,
  };
}
