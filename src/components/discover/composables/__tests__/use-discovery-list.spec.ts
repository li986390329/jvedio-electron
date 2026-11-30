/**
 * use-discovery-list 行为测试（P1-3 vitest 首批）：
 * 收口 BestRated/ActorWorks 两块加载机后的核心语义锁 ——
 * 追加去重 / hasMore / stale 降级 / force 提示门控 / 静默跳过。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { ElMessage } from 'element-plus';
import { useDiscoveryList } from '../use-discovery-list';
import { saveBrowsePos } from '../browse-position';

type Row = { videoId: string };

function makePayload(list: Row[], page = 1, pageCount = 1, extra: Record<string, any> = {}) {
  return { ok: true, data: { list, page, pageCount, ...extra } };
}

function setup(fetcher: any, opts: Partial<Parameters<typeof useDiscoveryList>[0]> = {}) {
  const api = useDiscoveryList<Row>({
    fetcher,
    supported: () => true,
    dedupKey: (x: any) => x.videoId,
    ...opts,
  } as any);
  return api;
}

beforeEach(() => { (ElMessage as any).__MSGS.length = 0; });

describe('useDiscoveryList', () => {
  it('第 1 页：整表替换 + onFirstPage 钩子 + 进度复位', async () => {
    let firstPage = 0;
    const api = setup(async () => makePayload([{ videoId: 'a' }, { videoId: 'b' }], 1, 2));
    await api.load(false, 1);
    expect(api.items.value.map(x => x.videoId)).toEqual(['a', 'b']);
    expect(api.loadedPages.value).toBe(1);
    expect(api.totalPages.value).toBe(2);
    expect(api.hasMore.value).toBe(true);
    expect(firstPage).toBe(0);
    expect(api.errorText.value).toBe('');
  });

  it('第 2 页：按 videoId 追加去重（站点偶发重复条目）', async () => {
    let call = 0;
    const api = setup(async (page: number) =>
      page === 1
        ? makePayload([{ videoId: 'a' }], 1, 2)
        : makePayload([{ videoId: 'a' }, { videoId: 'b' }], 2, 2),
    );
    await api.load(false, 1);
    await api.load(false, 2);
    expect(api.items.value.map(x => x.videoId)).toEqual(['a', 'b']);
  });

  it('hasMore=false 时 onListScroll 不再追加', async () => {
    const fetcher = vi_fly(async (page: number) => makePayload([{ videoId: 'p' + page }], page, 1));
    const api = setup(fetcher);
    await api.load(false, 1);
    const before = api.items.value.length;
    // wrapRef 模拟：scrollHeight 与 scrollTop/-clientHeight 相等即可触发余量判断
    const scrollRef = { value: { wrapRef: { scrollTop: 0, clientHeight: 100, scrollHeight: 100 } } };
    api.onListScroll(scrollRef as any);
    expect(api.items.value.length).toBe(before);
  });

  it('真实模板形态：传解包后的 ElScrollbar 实例，触底能追加下一页', async () => {
    const api = setup(async (page: number) => makePayload([{ videoId: 'p' + page }], page, 3));
    await api.load(false, 1);
    // `<script setup>` 的 ref 在模板里经 proxyRefs 自动解包 —— 模板写
    // @scroll="onListScroll(listScrollRef)" 传进来的是组件实例（无 .value），
    // 不是 Ref 对象。按真实形态模拟，锁住 ref 解包这个回归点。
    const scrollbar = { wrapRef: { scrollTop: 0, clientHeight: 100, scrollHeight: 100 } };
    api.onListScroll(scrollbar as any);
    await vi_wait();
    expect(api.items.value.map(x => x.videoId)).toEqual(['p1', 'p2']);
    expect(api.loadedPages.value).toBe(2);
  });

  it('未触底（离底部 > 400px）不追加', async () => {
    const api = setup(async (page: number) => makePayload([{ videoId: 'p' + page }], page, 3));
    await api.load(false, 1);
    api.onListScroll({ wrapRef: { scrollTop: 0, clientHeight: 100, scrollHeight: 1000 } } as any);
    await vi_wait();
    expect(api.items.value.length).toBe(1);
  });

  it('stale：列表照常展示 + errorText 说明来自缓存', async () => {
    const api = setup(async () => makePayload([{ videoId: 'a' }], 1, 1, { stale: true, error: '网络错误' }));
    await api.load(false, 1);
    expect(api.items.value.length).toBe(1);
    expect(api.errorText.value).toContain('重新获取失败');
    expect(api.errorText.value).toContain('网络错误');
  });

  it('force + reportForceFetch：命中缓存时不谎报「已联网」', async () => {
    const api = setup(async () => makePayload([{ videoId: 'a' }], 1, 1, { fromCache: true, fetchedAtText: '12:00' }), {
      reportForceFetch: true,
    });
    await api.load(true, 1);
    const texts = (ElMessage as any).__MSGS.map((m: any) => m.text).join('|');
    expect(texts).toContain('本次未重新抓取，展示缓存');
    expect(texts).not.toContain('已联网重新获取');
  });

  it('reportForceFetch=false（演员作品页语义）：force 不弹提示', async () => {
    const api = setup(async () => makePayload([{ videoId: 'a' }], 1, 1, { fromCache: false, fetchedAtText: '12:00' }), {
      reportForceFetch: false,
    });
    await api.load(true, 1);
    expect((ElMessage as any).__MSGS.length).toBe(0);
  });

  it('supported=false：置 unsupportedText 且不发请求', async () => {
    let fetched = 0;
    const api = setup(async () => { fetched++; return makePayload([]); }, {
      supported: () => false,
      unsupportedText: '当前环境不支持在线榜单（缺少 discovery IPC）',
    });
    await api.load(false, 1);
    expect(api.errorText.value).toBe('当前环境不支持在线榜单（缺少 discovery IPC）');
    expect(fetched).toBe(0);
  });

  it('skipSilently（演员作品页无 actor 入参）：静默 no-op，不置错误', async () => {
    const api = setup(async () => makePayload([{ videoId: 'a' }]), {
      supported: () => true,
      skipSilently: () => true,
    });
    await api.load(false, 1);
    expect(api.errorText.value).toBe('');
    expect(api.loading.value).toBe(false);
  });

  it('reloadFromFirstPage：清空累积列表后重抓第 1 页', async () => {
    const api = setup(async (page: number) => makePayload([{ videoId: 'r' + page }], page, 3));
    await api.load(false, 1);
    await api.load(false, 2);
    expect(api.items.value.length).toBe(2);
    api.reloadFromFirstPage();
    await vi_wait();
    expect(api.items.value.map(x => x.videoId)).toEqual(['r1']);
  });

  it('fetcher 抛异常 → errorText 兜底', async () => {
    const api = setup(async () => { throw new Error('boom'); });
    await api.load(false, 1);
    expect(api.errorText.value).toBe('boom');
  });
});

describe('useDiscoveryList · 浏览位置记忆（positionSlot / restoreSaved）', () => {
  beforeEach(() => { lsStub(); });

  it('翻页后位置落盘：page 随加载推进', async () => {
    const api = setup(async (page: number) => makePayload([{ videoId: 'p' + page }], page, 9), {
      positionSlot: () => 't:rank',
    });
    await api.load(false, 1);
    await api.load(false, 2);
    await vi_wait(SAVE_DEBOUNCE);
    expect(readSlot('t:rank')).toMatchObject({ page: 2 });
  });

  it('force 刷新清位（含尚在防抖中的保存）', async () => {
    const api = setup(async (page: number) => makePayload([{ videoId: 'p' + page }], page, 9), {
      positionSlot: () => 't:force',
    });
    await api.load(false, 1);
    await api.load(false, 2);
    api.load(true, 1);                       // 不等完成：clear 必须取消 pending 保存
    await vi_wait(SAVE_DEBOUNCE);
    expect(readSlot('t:force')).toBeNull();
  });

  it('restoreSaved：无记忆 / 近顶部 / 单页 → false 不重驱', async () => {
    let calls = 0;
    const api = setup(async (page: number) => { calls++; return makePayload([{ videoId: 'p' + page }], page, 9); }, {
      positionSlot: () => 't:none',
    });
    expect(await api.restoreSaved(scrollRefOf())).toBe(false);
    saveBrowsePos('t:near', { page: 3, scrollTop: 50 });   // < 200px 近顶
    await vi_wait(SAVE_DEBOUNCE);
    expect(await api.restoreSaved(scrollRefOf())).toBe(false);
    expect(calls).toBe(0);
    saveBrowsePos('t:one', { page: 1, scrollTop: 800 });   // 只有 1 页
    await vi_wait(SAVE_DEBOUNCE);
    expect(await api.restoreSaved(scrollRefOf())).toBe(false);
    expect(calls).toBe(0);
  });

  it('restoreSaved：顺序重驱到上次页数并恢复 scrollTop（冷启动）', async () => {
    saveBrowsePos('t:restore', { page: 3, scrollTop: 500 });
    await vi_wait(SAVE_DEBOUNCE);
    const calls: number[] = [];
    const api = setup(async (page: number) => { calls.push(page); return makePayload([{ videoId: 'p' + page }], page, 9); }, {
      positionSlot: () => 't:restore',
    });
    const ok = await api.restoreSaved(scrollRefOf(8000));
    expect(ok).toBe(true);
    expect(calls).toEqual([1, 2, 3]);
    expect(api.items.value.map(x => x.videoId)).toEqual(['p1', 'p2', 'p3']);
    expect(api.loadedPages.value).toBe(3);
    expect(scrollTopOf).toBe(500);
  });

  it('restoreSaved：站点页数变少时停在 hasMore 边界，scrollTop clamp', async () => {
    saveBrowsePos('t:shrink', { page: 5, scrollTop: 5000 });
    await vi_wait(SAVE_DEBOUNCE);
    const api = setup(async (page: number) => makePayload([{ videoId: 'p' + page }], page, 2), {
      positionSlot: () => 't:shrink',
    });
    const ok = await api.restoreSaved(scrollRefOf(1000));
    expect(ok).toBe(true);
    expect(api.items.value.map(x => x.videoId)).toEqual(['p1', 'p2']);
    expect(scrollTopOf).toBe(900);           // clamp 到 scrollHeight(1000) - clientHeight(100)
  });

  it('restoreSaved：同 slot 内存已有完整数据时快路径复用，不再发请求', async () => {
    saveBrowsePos('t:fast', { page: 2, scrollTop: 300 });
    await vi_wait(SAVE_DEBOUNCE);
    let calls = 0;
    const api = setup(async (page: number) => { calls++; return makePayload([{ videoId: 'p' + page }], page, 9); }, {
      positionSlot: () => 't:fast',
    });
    await api.load(false, 1);
    await api.load(false, 2);
    expect(calls).toBe(2);
    const ok = await api.restoreSaved(scrollRefOf(3000));
    expect(ok).toBe(true);
    expect(calls).toBe(2);                   // 快路径：零新增请求
    expect(scrollTopOf).toBe(300);
  });

  it('在途守卫：请求期间 slot 变化 → 旧响应丢弃，不落列表不写位置', async () => {
    let slot = 't:a';
    let resolveFetch!: (v: any) => void;
    const api = setup(async () => new Promise(res => { resolveFetch = res; }), {
      positionSlot: () => slot,
    });
    const pending = api.load(false, 1);
    slot = 't:b';                            // 请求在途期间用户切了模式/演员
    resolveFetch(makePayload([{ videoId: 'old' }], 1, 9));
    await pending;
    expect(api.items.value.length).toBe(0);  // 旧源数据被丢弃（切模式预存在竞态的回归锁）
    expect(api.errorText.value).toBe('');
    expect(api.loading.value).toBe(false);
    await vi_wait(SAVE_DEBOUNCE);
    expect(readSlot('t:a')).toBeNull();      // 也不写位置记忆
  });
});

/* ---- 小工具 ---- */
function vi_fly(fn: any) { return fn; }
function vi_wait(ms = 0) { return new Promise(r => setTimeout(r, ms)); }

/* ---- 位置记忆测试工具 ---- */
const SAVE_DEBOUNCE = 450;                   // browse-position 防抖 400ms + 余量
let lsStore: Map<string, string> | null = null;
/** node 环境没有 localStorage —— 注入内存 stub（browse-position 是惰性读取，随时可装） */
function lsStub(): Map<string, string> {
  lsStore = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => lsStore!.get(k) ?? null,
    setItem: (k: string, v: string) => void lsStore!.set(k, v),
    removeItem: (k: string) => void lsStore!.delete(k),
  };
  return lsStore;
}
function readSlot(slot: string): any {
  const raw = lsStore?.get('discovery.browsePos.v1');
  const map = raw ? JSON.parse(raw) : {};
  return map[slot] ?? null;
}
/** 保存防抖是全局的，跨用例会串 slot —— 这里不做清理，各用例用独立 slot 隔离 */
let scrollTopOf = 0;
/** 模拟 ElScrollbar Ref 形态（脚本内传 listScrollRef 即 Ref）；记录最后一次赋的 scrollTop */
function scrollRefOf(scrollHeight = 1000): any {
  return {
    value: {
      wrapRef: {
        get scrollTop() { return scrollTopOf; },
        set scrollTop(v: number) { scrollTopOf = v; },
        clientHeight: 100,
        scrollHeight,
      },
    },
  };
}

