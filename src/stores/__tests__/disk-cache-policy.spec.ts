/**
 * 磁盘分析「切 Tab 不重扫」策略回归。
 * 场景来自用户反馈：每次点磁盘分析 Tab 都卡一下 —— 组件重建触发全库 statSync。
 */
import { describe, it, expect } from 'vitest';
import { shouldScan } from '../disk-cache-policy';

describe('磁盘分析快照缓存策略', () => {
  it('同库已有快照：切 Tab 回来不再重扫（消除卡顿）', () => {
    expect(shouldScan(1, 1, false)).toBe(false);
  });

  it('用户点「重新扫描」：同库也强制重扫', () => {
    expect(shouldScan(1, 1, true)).toBe(true);
  });

  it('换库：无论是否 force 都必须重扫', () => {
    expect(shouldScan(1, 2, false)).toBe(true);
    expect(shouldScan(1, 2, true)).toBe(true);
  });

  it('首次进入（无快照）：必须重扫', () => {
    expect(shouldScan(null, 1, false)).toBe(true);
  });
});
