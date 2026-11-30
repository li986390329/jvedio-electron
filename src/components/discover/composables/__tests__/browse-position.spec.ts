/**
 * browse-position 单测：发现页「浏览位置记忆」的存储层语义锁 ——
 * 存取合并 / 每 slot 防抖只落最后一次 / clear 取消 pending 保存 /
 * 无 localStorage 环境（vitest node / 隐私模式）静默降级。
 */
import { describe, it, expect } from 'vitest';
import { loadBrowsePos, saveBrowsePos, clearBrowsePos, flushBrowsePos } from '../browse-position';

const SLOT = 't:slot';

function lsStub(): Map<string, string> {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  return store;
}
function wait(ms: number) { return new Promise(r => setTimeout(r, ms)); }
const DEBOUNCE = 450;                        // 实现 400ms + 余量

describe('browse-position', () => {
  it('无 localStorage：load 返回 null，save/clear 不抛', () => {
    delete (globalThis as any).localStorage;
    expect(loadBrowsePos(SLOT)).toBeNull();
    expect(() => saveBrowsePos(SLOT, { page: 2 })).not.toThrow();
    expect(() => clearBrowsePos(SLOT)).not.toThrow();
  });

  it('保存经防抖落盘；多次保存只落最后一次', async () => {
    lsStub();
    saveBrowsePos(SLOT, { page: 1 });
    saveBrowsePos(SLOT, { page: 3, scrollTop: 800 });
    expect(loadBrowsePos(SLOT)).toBeNull();  // 防抖窗口内尚不可读
    await wait(DEBOUNCE);
    expect(loadBrowsePos(SLOT)).toMatchObject({ page: 3, scrollTop: 800 });
  });

  it('patch 合并：page 与 scrollTop 可分次写入互不覆盖', async () => {
    lsStub();
    saveBrowsePos(SLOT, { page: 4 });
    await wait(DEBOUNCE);
    saveBrowsePos(SLOT, { scrollTop: 1200 });
    await wait(DEBOUNCE);
    expect(loadBrowsePos(SLOT)).toMatchObject({ page: 4, scrollTop: 1200 });
  });

  it('clear 立即生效并取消尚在防抖中的保存', async () => {
    lsStub();
    saveBrowsePos(SLOT, { page: 2 });
    clearBrowsePos(SLOT);
    expect(loadBrowsePos(SLOT)).toBeNull();
    await wait(DEBOUNCE);
    expect(loadBrowsePos(SLOT)).toBeNull();  // pending 保存已被取消，不会复活
  });

  it('flushBrowsePos：防抖窗口内关闭应用，最后位置同步落盘不丢', () => {
    lsStub();
    saveBrowsePos(SLOT, { page: 5, scrollTop: 9000 });   // 不等防抖，直接模拟 pagehide
    flushBrowsePos();
    expect(loadBrowsePos(SLOT)).toMatchObject({ page: 5, scrollTop: 9000 });
    // flush 后防抖定时器已清，无需再等待也不重复写
  });

  it('clear 后 flush 不复活已删记忆', () => {
    lsStub();
    saveBrowsePos(SLOT, { page: 2 });
    clearBrowsePos(SLOT);
    flushBrowsePos();
    expect(loadBrowsePos(SLOT)).toBeNull();
  });

  it('空 slot / 脏数据：返回 null 不抛', () => {
    const store = lsStub();
    expect(loadBrowsePos('')).toBeNull();
    store.set('discovery.browsePos.v1', '{broken json');
    expect(loadBrowsePos(SLOT)).toBeNull();
    store.set('discovery.browsePos.v1', JSON.stringify({ [SLOT]: { foo: 1 } }));
    expect(loadBrowsePos(SLOT)).toBeNull();  // 缺 savedAt 视为脏数据
  });
});
