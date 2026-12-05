/**
 * 回归：发现栏「演员排行榜」点头像 → 搜索条件必须真正进入视频筛选。
 * 旧实现只调用 onSearch()（现在只记历史），Tab 又只带 scope，列表因此退回默认随机结果。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

// useApi() 在 node 测试环境需要 window 存在（没有 window.api 时会走 hasApi=false 兜底）
(globalThis as any).window = (globalThis as any).window || {};

const { useVideoStore } = await import('../video.store');

describe('搜索型视频 Tab 的筛选应用', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('演员头像点击：keyword + actor 字段写入筛选，旧 actorId/页码被清掉', () => {
    const store = useVideoStore();
    store.filters.keyword = '旧关键词';
    store.filters.searchField = 'title';
    store.filters.actorId = 7;
    store.filters.page = 4;

    store.applyTabFilters({ scope: 'AllVideos', keyword: '新演员', searchField: 'actor' });

    expect(store.filters.keyword).toBe('新演员');
    expect(store.filters.searchField).toBe('actor');
    expect(store.filters.actorId).toBeNull();
    expect(store.filters.page).toBe(1);
  });

  it('非法字段回退番号，关键字仍生效；切回同一个 Tab 可复现同一口径', () => {
    const store = useVideoStore();
    store.applyTabFilters({ keyword: '  ABC-123  ', searchField: 'unknown' });
    expect(store.filters.keyword).toBe('ABC-123');
    expect(store.filters.searchField).toBe('code');

    store.filters.keyword = '被用户改过';
    store.applyTabFilters({ scope: 'AllVideos', keyword: 'ABC-123', searchField: 'code' });
    expect(store.filters.keyword).toBe('ABC-123');
  });
});
