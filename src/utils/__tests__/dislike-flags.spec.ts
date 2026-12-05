/** 发现栏卡片角标：详情面板标记后，各列表要按同一套键口径即时更新 */
import { describe, it, expect } from 'vitest';
import { applyDislikeFlag, sameDislikeTarget } from '../dislike-flags';

describe('不感兴趣角标即时同步', () => {
  it('番号宽松匹配 + 站点 ID 匹配都能命中卡片', () => {
    const cards = [
      { videoId: 'javdb01', vid: 'ABC-123', disliked: false },
      { videoId: 'other', vid: 'ZZZ-999', disliked: false },
    ];
    applyDislikeFlag(cards, { vid: 'abc123', disliked: true });
    expect(cards[0].disliked).toBe(true);
    expect(cards[1].disliked).toBe(false);

    applyDislikeFlag(cards, { videoId: 'OTHER', disliked: false });
    expect(cards[1].disliked).toBe(false);
  });

  it('Netflav 卡片番号在 code 里，也能被 vid 变更命中', () => {
    const cards = [{ videoId: 'nfhash', code: 'ABCD-123', disliked: false }];
    applyDislikeFlag(cards, { vid: 'ABCD123', disliked: true });
    expect(cards[0].disliked).toBe(true);
    expect(sameDislikeTarget(cards[0], { videoId: 'NFHASH' })).toBe(true);
  });

  it('空键不会误伤其它卡片', () => {
    const cards = [{ videoId: 'x', disliked: false }];
    applyDislikeFlag(cards, { disliked: true });
    expect(cards[0].disliked).toBe(false);
  });
});
