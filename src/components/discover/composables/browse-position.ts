/**
 * browse-position —— 发现页「浏览位置记忆」（无限滚动跨会话恢复）
 * ----------------------------------------------------------------------------
 * 背景：发现栏各列表页都是无限滚动（高评价/新发行/JavBus/新片速递/演员作品），
 * 切 tab（DiscoverView v-if 卸载重挂）或重启应用后一律从第 1 页重来，
 * 上次翻到第 5 页只能一页页滚回去。这里只记**小状态**（页码 / scrollTop /
 * visibleCount），列表数据本身不另存——恢复时重驱既有的加载机：
 *   · 榜单类按页磁盘缓存（loadWithCache 24h）→ 顺序重抓 2..N 页秒回；
 *   · JavBus/新片速递主进程会话本就随 24h 缓存回传全部累积卡片，纯客户端恢复。
 *
 * 存储：localStorage 单根键 KV（与 streaming prefs / 字幕设置 / theme 同惯例）。
 * slot 由各面板自拼（如 `rank:bestRated:month`），换 mode/tab/筛选即换 slot，
 * 旧 slot 记忆保留 —— 切回该组合再次挂载时仍可恢复。
 */
const ROOT_KEY = 'discovery.browsePos.v1';

export interface BrowsePosition {
  /** 已加载到的页码（榜单类按页加载的机器在 load() 成功后写入） */
  page?: number;
  /** 列表滚动位置 px */
  scrollTop?: number;
  /** 已放开显示的条数（JavBus 的客户端 30 条/批切片） */
  visibleCount?: number;
  savedAt: number;
}

function readAll(): Record<string, BrowsePosition> {
  if (typeof localStorage === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(ROOT_KEY) || '{}') || {};
  } catch { return {}; }
}

function writeAll(map: Record<string, BrowsePosition>): void {
  if (typeof localStorage === 'undefined') return;
  try { localStorage.setItem(ROOT_KEY, JSON.stringify(map)); } catch { /* 配额/隐私模式：静默降级为无记忆 */ }
}

export function loadBrowsePos(slot: string): BrowsePosition | null {
  if (!slot) return null;
  const pos = readAll()[slot];
  return pos && typeof pos.savedAt === 'number' ? pos : null;
}

/** 每 slot 一份待写 patch + 一个防抖计时器：滚动事件高频触发，只落最后一次。
 *  【patch 必须提存在 Map 而非闭包里】用户滚动后 400ms 内关掉应用，定时器随
 *  渲染进程销毁，闭包里的数据就丢了 —— pagehide/beforeunload 时靠 flushBrowsePos
 *  同步落盘，前提是待写内容在闭包外可取。 */
const pendingPatches = new Map<string, Partial<Omit<BrowsePosition, 'savedAt'>>>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const SAVE_DEBOUNCE_MS = 400;

export function saveBrowsePos(slot: string, patch: Partial<Omit<BrowsePosition, 'savedAt'>>): void {
  if (!slot) return;
  ensureUnloadHook();
  pendingPatches.set(slot, { ...pendingPatches.get(slot), ...patch });
  const timer = saveTimers.get(slot);
  if (timer) clearTimeout(timer);
  saveTimers.set(slot, setTimeout(() => {
    saveTimers.delete(slot);
    writePending(slot);
  }, SAVE_DEBOUNCE_MS));
}

/** 把某 slot 的待写 patch 合并进 localStorage 并清空待写区 */
function writePending(slot: string): void {
  const patch = pendingPatches.get(slot);
  if (!patch) return;
  pendingPatches.delete(slot);
  const map = readAll();
  map[slot] = { ...map[slot], ...patch, savedAt: Date.now() };
  writeAll(map);
}

/** 立即落盘所有尚在防抖中的保存。应用关闭/刷新前调用（模块底部已自挂
 *  pagehide/beforeunload），否则最后一次滚动位置会随定时器一起丢。 */
export function flushBrowsePos(): void {
  for (const slot of [...saveTimers.keys()]) {
    clearTimeout(saveTimers.get(slot));
    saveTimers.delete(slot);
    writePending(slot);
  }
}

// 关闭应用 / 重载窗口时同步兜底落盘（幂等：无待写时是 no-op）。
// Electron 关窗走 beforeunload；pagehide 兜住 reload/导航场景。
// 【懒注册】首次 save 时才安装 —— 保证本模块在无 window 的环境
// （单测 / check:composables 的打包沙箱）能干净导入：项目约定
// composables 必须可脱离浏览器直接跑，模块顶层不许碰 window。
let unloadHooked = false;
function ensureUnloadHook(): void {
  if (unloadHooked) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  unloadHooked = true;
  window.addEventListener('pagehide', flushBrowsePos);
  window.addEventListener('beforeunload', flushBrowsePos);
}

/** 立即清空某 slot 的记忆（强制刷新 = 明确从头读） */
export function clearBrowsePos(slot: string): void {
  if (!slot) return;
  const timer = saveTimers.get(slot);
  if (timer) { clearTimeout(timer); saveTimers.delete(slot); }
  pendingPatches.delete(slot);            // 待写区一并清，防 flush 复活已删记忆
  const map = readAll();
  if (map[slot]) {
    delete map[slot];
    writeAll(map);
  }
}
