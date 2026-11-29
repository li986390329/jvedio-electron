/**
 * 猜你喜欢 · 无限滚动累积行为的回归测试。
 *
 * 主进程探针（probe-recommend.cjs）只覆盖公式与 DB，覆盖不到 store 的
 * 「逐页追加 / 刷新回第一页 / 不重复」——这三点是无限滚动最容易写歪的地方：
 * 续页把旧列表替换成中间某页、刷新后停在上次页数、重复触底导致同一影片出现两次。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { RecommendItemDTO, RecommendSnapshotDTO } from '@/types/recommend';

const PAGE_SIZE = 20;
const TOTAL = 45;
const harness = vi.hoisted(() => ({ calls: [] as Array<{ page?: number; refresh?: boolean }> }));

vi.mock('@/composables/use-api', () => ({
  useApi: () => ({
    hasApi: true,
    api: {
      recommend: {
        load: async (p: { page?: number; refresh?: boolean }) => {
          harness.calls.push({ page: p.page, refresh: p.refresh });
          const page = p.page ?? 1;
          const from = (page - 1) * PAGE_SIZE + 1;
          const items: RecommendItemDTO[] = [];
          for (let id = from; id <= Math.min(TOTAL, page * PAGE_SIZE); id += 1) {
            items.push({
              dataId: id,
              video: {} as RecommendItemDTO['video'],
              matchScore: TOTAL - id,
              confidence: 'high',
              reasons: [],
              isRecent: false,
            });
          }
          const data: RecommendSnapshotDTO = {
            snapshotId: 'snap-1', revision: 1, generatedAt: Date.now(), stale: false,
            coldStart: false, status: 'ok', dbId: 1,
            includeWatched: false, showRecent: false,
            page, pageCount: Math.ceil(TOTAL / PAGE_SIZE), pageSize: PAGE_SIZE,
            total: TOTAL, items, message: '',
          };
          return { ok: true, data };
        },
        setPref: async () => ({ ok: true, data: { ok: true, revision: 2 } }),
        setDislike: async () => ({ ok: true, data: { ok: true, revision: 2 } }),
        recordExposure: async () => ({ ok: true, data: { recorded: true } }),
        profile: async () => ({ ok: true, data: null }),
        clear: async () => ({ ok: true, data: { prefs: 0, dislikes: 0, exposures: 0 } }),
      },
    },
  }),
}));

import { useRecommendStore } from '@/stores/recommend.store';

describe('recommend store · 无限滚动累积', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    harness.calls.length = 0;
  });

  it('首屏只放开第一页，hasMore 由 total 决定', async () => {
    const store = useRecommendStore();
    await store.load(1);
    expect(store.loadedItems.map(i => i.dataId)).toEqual(Array.from({ length: PAGE_SIZE }, (_, i) => i + 1));
    expect(store.hasMore).toBe(true);
    expect(store.loadingMore).toBe(false);
    expect(harness.calls.at(-1)?.page).toBe(1);
  });

  it('逐页触底累积全部候选，无重复、无丢失、顺序稳定', async () => {
    const store = useRecommendStore();
    await store.load(1);
    await store.loadMore(1);
    expect(store.loadedItems).toHaveLength(PAGE_SIZE * 2);
    expect(store.page).toBe(2);

    await store.loadMore(1);
    const ids = store.loadedItems.map(i => i.dataId);
    expect(ids).toEqual(Array.from({ length: TOTAL }, (_, i) => i + 1));
    expect(new Set(ids).size).toBe(TOTAL);
    expect(store.hasMore).toBe(false);

    // 已全部加载后再触底不应发请求
    const before = harness.calls.length;
    await store.loadMore(1);
    expect(harness.calls).toHaveLength(before);
  });

  it('刷新与非追加 load 都回第一页，不把列表替换成中间某页', async () => {
    const store = useRecommendStore();
    await store.load(1);
    await store.loadMore(1);
    expect(store.page).toBe(2);

    await store.load(1, { refresh: true });
    expect(store.loadedItems).toHaveLength(PAGE_SIZE);
    expect(store.loadedItems[0].dataId).toBe(1);
    expect(store.page).toBe(1);
    expect(harness.calls.at(-1)).toMatchObject({ page: 1, refresh: true });
  });

  it('反馈后的默认 load 也从第一页重算', async () => {
    const store = useRecommendStore();
    await store.load(1);
    await store.loadMore(1);
    await store.setDislike({ dbId: 1, dataId: 3, action: 'set' });
    expect(store.page).toBe(1);
    expect(store.loadedItems.map(i => i.dataId)).toEqual(Array.from({ length: PAGE_SIZE }, (_, i) => i + 1));
  });

  it('reset 清空累积态，下次进入重新从第一页开始', async () => {
    const store = useRecommendStore();
    await store.load(1);
    await store.loadMore(1);
    store.reset();
    expect(store.loadedItems).toHaveLength(0);
    expect(store.hasMore).toBe(false);
    expect(store.page).toBe(1);
    await store.load(1);
    expect(store.loadedItems).toHaveLength(PAGE_SIZE);
  });
});
