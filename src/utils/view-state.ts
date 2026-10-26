/**
 * 三态块（加载 / 空 / 错误 / 内容）的状态判定 —— 唯一真源。
 *
 * 背景：发现页 4 个面板各自写了一遍「loading 骨架 / 空态 / 错误态」的 v-if 链，
 * 判据散在模板里，改一处漏三处。这里把**判定**抽成纯函数，组件只负责渲染。
 *
 * 两个容易搞错的点，写死在这里：
 * 1. 「错误」不等于「没数据」。抓取失败但有缓存时，错误只能降级成提示条，
 *    内容照常展示 —— 否则一次网络抖动就把页面整块抹掉，用户看到的是「白了」。
 * 2. loading 且有旧数据时算「内容」（就地刷新），不算「加载中」，
 *    否则每次刷新都会闪回骨架屏。
 */

export type ViewState = 'error' | 'loading' | 'empty' | 'content';

export interface ViewStateInput {
  loading?: boolean;
  /** 错误文案；空串 / undefined 视为无错误 */
  error?: string;
  /** 当前有没有可展示的数据 */
  hasData?: boolean;
  /**
   * 错误且无数据时，是否独占整个视图。
   * - true（默认）：只渲染错误块（无数据可看，给个明确交代）
   * - false：错误降级为提示条，下面照常走 加载 / 空 / 内容
   */
  blocking?: boolean;
}

export function resolveViewState(input: ViewStateInput): ViewState {
  const hasData = !!input.hasData;
  if (input.error && !hasData && input.blocking !== false) return 'error';
  if (input.loading && !hasData) return 'loading';
  if (!hasData) return 'empty';
  return 'content';
}

/** 错误是否需要以「提示条」形式出现（与错误块互斥） */
export function showStateNote(input: ViewStateInput): boolean {
  return !!input.error && resolveViewState(input) !== 'error';
}
