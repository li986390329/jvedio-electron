/**
 * 发现栏「不感兴趣」角标的渲染层补丁工具。
 * 后端在每次列表 IPC 时批量回填 disliked；用户在详情面板切换标记后，
 * 父面板用这里按同一套键口径即时改本地卡片，避免为了一个角标重抓整页。
 */
import type { UninterestedInput } from '@/types';

export type DislikeChange = UninterestedInput & { disliked: boolean };

type FlagCard = {
  videoId?: string
  vid?: string
  /** Netflav 卡片把番号放在 code 里 */
  code?: string
  disliked?: boolean
};

/** 与后端 vidLooseKey / keysOf 同口径（空格、连字符、下划线不区分大小写） */
function keysOf(input: UninterestedInput | FlagCard): string[] {
  const out: string[] = [];
  const vid = String((input as any)?.vid || (input as any)?.code || '').trim();
  if (vid) out.push(`vid:${vid.toUpperCase().replace(/[\s\-_]/g, '')}`);
  const videoId = String((input as any)?.videoId || '').trim();
  if (videoId) out.push(`id:${videoId.toUpperCase()}`);
  return out;
}

export function sameDislikeTarget(a: UninterestedInput | FlagCard, b: UninterestedInput | FlagCard): boolean {
  const keys = keysOf(a);
  if (!keys.length) return false;
  const other = new Set(keysOf(b));
  return keys.some(k => other.has(k));
}

/** 把一次标记变更应用到列表副本；命中 0 条也无害（卡片可能已被翻页卸载） */
export function applyDislikeFlag<T extends FlagCard>(list: T[] | undefined | null, change: DislikeChange): void {
  if (!Array.isArray(list)) return;
  for (const card of list) {
    if (sameDislikeTarget(card, change)) card.disliked = change.disliked;
  }
}
