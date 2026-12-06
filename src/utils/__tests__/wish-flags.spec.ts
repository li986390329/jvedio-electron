import { describe, expect, it } from 'vitest';
import { applyWishFlag, sameWishTarget } from '../wish-flags';

describe('applyWishFlag', () => {
  it('按番号宽松键即时改本地卡片', () => {
    const cards = [{ videoId: 'a', vid: 'abc123', wished: false }, { videoId: 'b', vid: 'ZZZ-999' }];
    applyWishFlag(cards, { vid: 'ABC-123', wished: true });
    expect(cards[0].wished).toBe(true);
    expect(cards[1].wished).toBeUndefined();
  });

  it('按站点 videoId 命中（大小写不敏感）', () => {
    const cards = [{ videoId: 'BzQymA', vid: 'CLUB-950', wished: false }];
    applyWishFlag(cards, { videoId: 'bzqyma', wished: true });
    expect(cards[0].wished).toBe(true);
  });

  it('Netflav 用 code 放番号时也能命中', () => {
    const cards = [{ code: 'abc-123', wished: false }];
    applyWishFlag(cards, { vid: 'ABC123', wished: true });
    expect(cards[0].wished).toBe(true);
  });

  it('取消收藏会把角标改回 false，空列表无害', () => {
    const cards = [{ vid: 'ABC123', wished: true }];
    applyWishFlag(cards, { vid: 'abc123', wished: false });
    expect(cards[0].wished).toBe(false);
    expect(() => applyWishFlag(undefined, { vid: 'x', wished: true })).not.toThrow();
  });

  it('空键不误命中', () => {
    expect(sameWishTarget({}, {})).toBe(false);
    const cards: Array<{ vid: string; wished?: boolean }> = [{ vid: 'ABC123' }];
    applyWishFlag(cards, { wished: true });
    expect(cards[0].wished).toBeUndefined();
  });
});
