/* ============================================================
   SelectionStore - 主页面批量选择中心
   ------------------------------------------------------------
   为什么独立成 store：
    - 旧的选中集存在 VideoGrid 内部（reactive Set），组件被 `v-if` 卸载
      （切到任务面板 Tab / 换页）就整体丢失，用户勾了 30 条翻页后只剩 0 条；
    - 工具栏、批量条、扫描后自动刷新都要读写同一份选中集。
   这里用 DataID（库主键）作为选中单元，跨页/跨筛选/跨 Tab 保持。
   ============================================================ */
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

export const useSelectionStore = defineStore('selection', () => {
  /** 处于批量选择模式（显示勾选框 / 批量操作条） */
  const active = ref(false);
  /** 选中的 DataID 集合 */
  const selected = ref<Set<number>>(new Set());
  /** 上一次点击的卡片索引（Shift 区间多选的锚点） */
  const anchorIndex = ref<number>(-1);

  const count = computed(() => selected.value.size);
  const isEmpty = computed(() => selected.value.size === 0);

  function isSelected(id: number): boolean {
    return selected.value.has(Number(id));
  }

  function select(id: number): void {
    selected.value.add(Number(id));
    touch();
  }
  function deselect(id: number): void {
    selected.value.delete(Number(id));
    touch();
  }
  function toggle(id: number, force?: boolean): void {
    const n = Number(id);
    const next = typeof force === 'boolean' ? force : !selected.value.has(n);
    if (next) selected.value.add(n); else selected.value.delete(n);
    touch();
  }

  /** 全选给定的 id 列表（通常是本页） */
  function selectAll(ids: number[]): void {
    for (const i of ids) selected.value.add(Number(i));
    touch();
  }
  /** 反选：在给定 id 列表范围内取反 */
  function invert(ids: number[]): void {
    for (const i of ids) {
      const n = Number(i);
      if (selected.value.has(n)) selected.value.delete(n);
      else selected.value.add(n);
    }
    touch();
  }
  /** 取消选中给定列表（反选的对称操作） */
  function deselectAll(ids: number[]): void {
    for (const i of ids) selected.value.delete(Number(i));
    touch();
  }
  function clear(): void {
    selected.value.clear();
    anchorIndex.value = -1;
    touch();
  }

  /** 用 id 列表替换当前选中集（批量同步完成后清理已处理项等场景） */
  function setIds(ids: number[]): void {
    selected.value = new Set(ids.map(Number));
    touch();
  }

  function ids(): number[] {
    return Array.from(selected.value);
  }

  function setActive(v: boolean): void {
    active.value = !!v;
    if (!v) clear();
  }

  function setAnchor(index: number): void {
    anchorIndex.value = index;
  }

  /**
   * Shift 区间多选：把 [anchor, current] 之间的项设为选中
   * @param orderedIds 当前视图顺序的 id 列表
   * @param currentIndex 本次点击的索引
   */
  function selectRange(orderedIds: number[], currentIndex: number): void {
    const from = anchorIndex.value >= 0 ? anchorIndex.value : currentIndex;
    const [s, e] = from <= currentIndex ? [from, currentIndex] : [currentIndex, from];
    for (let i = s; i <= e && i < orderedIds.length; i++) {
      if (i >= 0) selected.value.add(Number(orderedIds[i]));
    }
    touch();
  }

  /**
   * Set 是响应式的（Vue 3 reactive 支持 Set），但直接 new Set() 赋值后
   * 依赖它的 computed 需要重新求值；这里做一次浅拷贝触发更新。
   */
  function touch(): void {
    selected.value = new Set(selected.value);
  }

  return {
    active, selected, anchorIndex, count, isEmpty,
    isSelected, select, deselect, toggle, selectAll, invert, deselectAll,
    clear, setIds, ids, setActive, setAnchor, selectRange,
  };
});
