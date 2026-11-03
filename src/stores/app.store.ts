/* ============================================================
   AppStore - 对应 VieModel_Main + WindowConfig.Main
   02-主界面重构.md §B11
   ============================================================ */
import { defineStore } from 'pinia';
import { reactive, ref, computed } from 'vue';
import type { TabItem, TabType } from '@/types';
import { applyThemeToDom, readStoredTheme, writeStoredTheme } from '@/utils/theme';
import type { ThemeAccent } from '@/utils/theme';
import { useDatabaseStore } from './database.store';

export const useAppStore = defineStore('app', () => {
  // 当前库由 database.store 独占持有（见下方 currentDbId / databases 的注释）
  const dbStore = useDatabaseStore();

  /* ---------- state ---------- */
  const isLoading = ref(false);
  const appVersion = ref('0.1.0');
  const appReady = ref(false);
  const hasLegacyData = ref(false);

  // 窗口配置
  const sideGridWidth = ref(200);   // Window_Main SideGridWidth，默认200
  const showFilter = ref(true);     // FilterConfig 显示筛选
  const showStatusBar = ref(true);  // Main.DisplayStatusBar
  const themeDark = ref(true);      // 默认暗色主题（与 main.ts 启动时打的 html.dark 保持一致）
  const themeAccent = ref<ThemeAccent>('blue');  // 主题色，写入 <html data-accent>
  const currentLanguage = ref('zh-CN');

  // 主界面 UI 状态
  const showSoft = ref(true);       // 空状态/欢迎页（无数据库时）
  const dragInFile = ref(false);    // 拖入遮罩
  const waiting = ref(false);       // 等待遮罩
  const waitingMsg = ref('');
  const showFirstRun = ref(false);  // 首次扫描提示
  // 【问题 1】从主页面 EmptyDbHint 跳启动页时，告诉 StartUpView 自动打开新建数据库对话框
  const startupAutoOpenCreate = ref(false);

  // Tab 系统（TabItemManager）
  const tabItems = ref<TabItem[]>([]);
  const currentTabIndex = ref(-1);

  /* ---------- 数据库选择：转发到 database.store（不再自己存一份） ----------
   * 这两项原本在本 store 与 database.store 里各有一份，靠 5 处写入点手工双写
   * （SideBar / DataBaseView / MainView / StartUpView / router 守卫），
   * 读取侧则普遍写 `appStore.currentDbId || dbStore.currentDbId` 兜底 ——
   * 说明连调用方都不确定哪份是准的。漏掉一次双写就会出现
   * 「侧栏显示 A 库、video.store 仍按 B 库查」的错位。
   *
   * 这里改成可写 computed 转发：写 `appStore.currentDbId = v` 仍然生效，
   * 但真身只有一个（database.store），不存在同步问题。
   * Pinia 的 setup store 是 reactive 对象，Vue 对「已存在的 ref 赋值」会走
   * `oldValue.value = value`，因此可写 computed 的 setter 会被正常调用。
   */
  const currentDbId = computed<number>({
    get: () => dbStore.currentDbId,
    set: (v: number) => { dbStore.currentDbId = v; },
  });
  /** @see currentDbId —— 同样是转发，不是副本 */
  const databases = computed<any[]>({
    get: () => dbStore.databases as any[],
    set: (v: any[]) => { dbStore.databases = (v || []) as any; },
  });

  /* ---------- 设置（Element Plus / WindowConfig.Settings / VideoConfig / FilterConfig 的子集） ---------- */
  /** 供 UI 层快速读取的设置快照（对应 settings.store + IPC 配置） */
  const setting = reactive<{
    blurThumbnail: boolean;
    enableScroll: boolean;
    showWatermark: boolean;
    allowWpfInterop: boolean;
    scanOnStart: boolean;
  }>({
    blurThumbnail: false,
    enableScroll: true,
    showWatermark: false,
    allowWpfInterop: true,
    scanOnStart: false,
  });

  /* ---------- computed ---------- */
  const currentTab = computed<TabItem | null>(
    () => (currentTabIndex.value >= 0 && tabItems.value[currentTabIndex.value]) || null
  );

  /* ---------- 窗口行为 ---------- */
  function setLoading(val: boolean) { isLoading.value = val; }
  function markReady() { appReady.value = true; }

  /** 把当前主题（深/浅 + 主题色）写入 DOM 并持久化 */
  function applyTheme(): void {
    applyThemeToDom(themeDark.value, themeAccent.value);
    writeStoredTheme(themeDark.value, themeAccent.value);
  }

  /** 启动时恢复上次选择（main.ts 在挂载前已同步应用过一次，这里只同步 store 状态） */
  function initTheme(): void {
    const saved = readStoredTheme();
    themeDark.value = saved.dark;
    themeAccent.value = saved.accent;
    applyTheme();
  }

  function setThemeMode(dark: boolean): void {
    themeDark.value = dark;
    applyTheme();
  }

  function setThemeAccent(accent: ThemeAccent): void {
    themeAccent.value = accent;
    applyTheme();
  }

  function toggleTheme(dark?: boolean): void {
    setThemeMode(typeof dark === 'boolean' ? dark : !themeDark.value);
    try {
      if (window.api?.config) {
        window.api.config.set('WindowConfig.Settings.CurrentLanguage', currentLanguage.value);
      }
    } catch {}
  }

  /* ---------- TabManager 方法（对应 TabItemManager.cs） ---------- */
  function genTabId(): string {
    return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  }

  /** 新增 Tab（同名同类型的已存在则选中） */
  function addTab(type: TabType, name: string, payload?: Record<string, any>, opts: { select?: boolean; pin?: boolean } = {}): number {
    // 去重查找
    const existIdx = tabItems.value.findIndex(t =>
      t.type === type && t.name === name && JSON.stringify(t.payload || {}) === JSON.stringify(payload || {})
    );
    if (existIdx >= 0) {
      if (opts.select !== false) selectTab(existIdx);
      return existIdx;
    }
    const newItem: TabItem = {
      id: genTabId(),
      type, name,
      selected: false,
      pinned: !!opts.pin,
      loading: false,
      payload: payload || {},
      createAt: Date.now(),
    };
    // Pinned 插入到 pinned 区域末尾，普通插入尾部
    if (opts.pin) {
      const lastPinned = [...tabItems.value].reverse().findIndex(t => t.pinned);
      const insertIdx = lastPinned === -1 ? 0 : (tabItems.value.length - 1 - lastPinned + 1);
      tabItems.value.splice(insertIdx, 0, newItem);
    } else {
      tabItems.value.push(newItem);
    }
    if (opts.select !== false) selectTab(tabItems.value.indexOf(newItem));
    return tabItems.value.indexOf(newItem);
  }

  function selectTab(index: number): void {
    if (index < 0 || index >= tabItems.value.length) return;
    tabItems.value.forEach((t, i) => (t.selected = i === index));
    currentTabIndex.value = index;
  }

  function closeTab(index: number): void {
    if (index < 0 || index >= tabItems.value.length) return;
    const tab = tabItems.value[index];
    if (tab.pinned) return;  // 固定不能关
    tabItems.value.splice(index, 1);
    // 重选
    if (currentTabIndex.value >= tabItems.value.length) {
      currentTabIndex.value = tabItems.value.length - 1;
    }
    tabItems.value.forEach((t, i) => (t.selected = i === currentTabIndex.value));
    if (tabItems.value.length === 0) {
      currentTabIndex.value = -1;
      showSoft.value = databases.value.length === 0;  // 没Tab且没库则显示欢迎页
    }
  }

  function pinTab(index: number): void {
    const t = tabItems.value[index];
    if (!t) return;
    t.pinned = !t.pinned;
  }

  /** 关闭除 pinned 和当前 index 之外的 Tab */
  function closeOtherTabs(index: number): void {
    const keep = tabItems.value[index];
    tabItems.value = tabItems.value.filter((t, i) => t.pinned || i === index);
    if (keep) selectTab(tabItems.value.indexOf(keep));
  }

  /**
   * 重排 tabItems 后重算选中态（H4 修复）：
   *  原选中 Tab 仍在 → 保留它；否则选中 anchor（被操作的 Tab）；
   *  再否则选首个；全部关闭则清空选中并视情况显示欢迎页。
   * 不调用此函数会导致 currentTabIndex/selected 失步 → 内容区空白。
   */
  function applyReorderedTabs(next: TabItem[], anchor?: TabItem): void {
    const prevSelected = tabItems.value[currentTabIndex.value];
    tabItems.value = next;
    const prevIdx = prevSelected ? next.indexOf(prevSelected) : -1;
    if (prevIdx >= 0) { selectTab(prevIdx); return; }
    const anchorIdx = anchor ? next.indexOf(anchor) : -1;
    if (anchorIdx >= 0) { selectTab(anchorIdx); return; }
    if (next.length) { selectTab(0); return; }
    currentTabIndex.value = -1;
    showSoft.value = databases.value.length === 0;
  }

  function closeLeftTabs(index: number): void {
    const anchor = tabItems.value[index];
    const keep = tabItems.value.slice(index);
    const pinnedBefore = tabItems.value.slice(0, index).filter(t => t.pinned);
    applyReorderedTabs([...pinnedBefore, ...keep], anchor);
  }

  function closeRightTabs(index: number): void {
    const anchor = tabItems.value[index];
    applyReorderedTabs(
      tabItems.value.slice(0, index + 1).concat(
        tabItems.value.slice(index + 1).filter(t => t.pinned)
      ),
      anchor
    );
  }

  function closeAllTabs(): void {
    tabItems.value = tabItems.value.filter(t => t.pinned);
    currentTabIndex.value = tabItems.value.length > 0 ? 0 : -1;
    tabItems.value.forEach((t, i) => (t.selected = i === currentTabIndex.value));
  }

  /**
   * 重排后把 currentTabIndex 对齐到真正选中的 Tab（H4 同类修复）。
   * 仅重排不改变任何 Tab 的 selected 标记，因此只需要在新数组里找回 selected 的下标。
   */
  function syncCurrentTabIndex(): void {
    const selIdx = tabItems.value.findIndex(t => t.selected);
    currentTabIndex.value = selIdx;
  }

  function moveTabToFirst(index: number): void {
    if (index <= 0) return;
    const t = tabItems.value[index];
    if (!t) return;
    if (t.pinned) {
      // 固定项只能停留在固定区（最左），不能越界到非固定区
      if (index === 0) return;
      tabItems.value.splice(index, 1);
      tabItems.value.unshift(t);
    } else {
      const insertAfter = tabItems.value.filter(x => x.pinned).length;
      if (index <= insertAfter) return; // 已在非固定区第一位，无需移动
      tabItems.value.splice(index, 1);
      tabItems.value.splice(insertAfter, 0, t);
    }
    syncCurrentTabIndex();
  }

  function moveTabToLast(index: number): void {
    if (index >= tabItems.value.length - 1) return;
    const t = tabItems.value[index];
    if (!t) return;
    tabItems.value.splice(index, 1);
    tabItems.value.push(t);
    syncCurrentTabIndex();
  }

  /** 交换两个 Tab 位置（拖拽排序） */
  function swapTabs(fromIdx: number, toIdx: number): void {
    if (fromIdx === toIdx) return;
    if (toIdx < 0 || toIdx >= tabItems.value.length) return;
    // Pinned 区域不可越界（简单处理：若from是pinned，to必须也为pinned）
    const from = tabItems.value[fromIdx];
    const to = tabItems.value[toIdx];
    if (from.pinned !== to.pinned) return;
    const [item] = tabItems.value.splice(fromIdx, 1);
    tabItems.value.splice(toIdx, 0, item);
    // 重新定位 selected 的索引
    const selIdx = tabItems.value.findIndex(t => t.selected);
    currentTabIndex.value = selIdx;
  }

  /* ---------- 侧边栏 ---------- */
  function setSideWidth(px: number): void {
    sideGridWidth.value = Math.min(500, Math.max(120, Math.round(px)));
  }

  return {
    // state
    isLoading, appVersion, appReady, hasLegacyData,
    sideGridWidth, showFilter, showStatusBar, themeDark, themeAccent, currentLanguage,
    showSoft, dragInFile, waiting, waitingMsg, showFirstRun, startupAutoOpenCreate,
    tabItems, currentTabIndex, currentDbId, databases,
    setting,
    // computed
    currentTab,
    // actions
    setLoading, markReady, toggleTheme, initTheme, setThemeMode, setThemeAccent,
    addTab, selectTab, closeTab, pinTab,
    closeOtherTabs, closeLeftTabs, closeRightTabs, closeAllTabs,
    moveTabToFirst, moveTabToLast, swapTabs,
    setSideWidth,
  };
});
