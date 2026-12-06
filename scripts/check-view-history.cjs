/**
 * check:view-history —— 发现栏「在线查看」tab 的常驻静态断言
 *
 * 这条链路跨主进程 / preload / 契约 / 四个 Vue 面板，任何一环漏接都会
 * 表现为「详情页看过了但列表里认不出来」。这里把关键约定钉死在源码级：
 * 表结构、写入点、IPC 通道、五个列表角标、侧栏入口、无限滚动与分页展示。
 */
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ok   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')) }
}
function read(rel) {
  const p = path.join(root, rel)
  if (!fs.existsSync(p)) { ok(false, `文件存在 ${rel}`); return '' }
  return fs.readFileSync(p, 'utf-8')
}
function has(src, needle, label) { ok(src.includes(needle), label) }

const schema = read('electron/db/schema.ts')
const store = read('electron/services/discovery-view-history.ts')
const repo = read('electron/db/repositories/discovery-view-history.repo.ts')
const service = read('electron/services/discovery-service.ts')
const ipc = read('electron/ipc/discovery.ipc.ts')
const preload = read('electron/preload.ts')
const contract = read('electron/shared/api-contract.ts')
const sidebar = read('src/components/layout/SideBar.vue')
const tabbar = read('src/components/layout/TabBar.vue')
const discover = read('src/views/DiscoverView.vue')
const panel = read('src/components/discover/OnlineViewedPanel.vue')
const types = read('src/types/index.ts')

console.log('— 持久化与回填 —')
has(schema, 'discovery_view_history:', 'schema 注册 discovery_view_history 表')
has(schema, 'DedupeKey TEXT PRIMARY KEY', '历史按 DedupeKey 去重')
has(schema, 'ViewedAt INTEGER NOT NULL', '历史保存最近查看时间')
has(store, 'seedFromDetailCache', '首次查询从 detail 缓存回填历史')
has(store, 'd.sourceUrl', '历史回填读取 VideoDetail.sourceUrl（不是不存在的 d.url）')
has(repo, 'INSERT OR IGNORE INTO discovery_view_history', '回填不覆盖后来的查看时间')
has(repo, 'ON CONFLICT(DedupeKey) DO UPDATE SET', '重复查看只刷新 ViewedAt')
has(repo, 'h.Site = @site', '来源筛选在 SQL 层生效')
has(repo, 'EXISTS (SELECT 1 FROM discovery_detail_cache', '缓存筛选与 cached 标记同源')
has(repo, "LIKE @kw ESCAPE '\\\\'", '关键词搜索转义 LIKE 通配符')
has(repo, 'h.FirstViewedAt DESC', '支持按首次查看时间排序')
ok(!store.includes('.prepare('), 'SQL 留在 db 仓储层，服务层无裸 SQL')
has(store, 'markViewed(', '提供 markViewed 写入口')
has(store, 'list(params: ViewHistoryListParams = {})', '提供带筛选 / 搜索的分页列表')
has(store, 'hasMany(inputs: ViewHistoryInput[])', '提供批量 viewed 查询')
has(store, 'cachedMany(inputs: ViewHistoryInput[])', '提供批量 detail 缓存查询')
has(store, "`nf-${raw}`", 'Netflav 缓存键前缀与详情页一致')
has(store, "`jdb-v2-${raw}`", 'JavDB 缓存键前缀与详情页一致')
has(store, "`jbus-${raw}`", 'JavBus 缓存键前缀与详情页一致')

console.log('— 详情写入点 —')
has(service, "import { discoveryViewHistory", 'discovery-service 引入历史服务')
has(service, 'const recordView = (payload?: VideoDetailPayload): void =>', '详情读取路径定义统一写入函数')
has(service, 'recordView(usableCached)', '缓存命中也计入查看历史')
has(service, 'recordView(result)', '新抓取成功也计入查看历史')
console.log('— 详情站点隔离（jdb-v2-BzQymA 事故回归） —')
has(service, 'detailUrlOfSite(site: ViewHistorySite', '缺 url 时按站点恢复详情地址')
has(service, 'sourceUrlMatchesSite(', '识别缓存 sourceUrl 与站点串台')
has(service, 'sourceMismatch', '跨站污染缓存不进入 SWR 命中路径')
has(service, 'seed: opts.seed, site', '抓取分派把 site 传给 doFetchDetail')
has(service, 'site === \'javdb\' ? await fetchJavdbVideoDetail', 'JavDB 缓存走 JavDB 解析器')
has(service, 'detail.sourceUrl = url', '抓取结果回填权威 sourceUrl')
ok(!service.includes('抓取分支只看 url'), '不再按 url 二次猜测抓取站点')
has(service, 'callerSite === \'javlib\'', '只有调用方缺省/老 library 地址才探测分站缓存')
has(service, 'callerMismatch', '调用方跨站 URL 也必须过同站校验')
has(service, 'const callerMismatch = !!callerUrl', '跨站调用方地址不参与权威 URL 取值')
has(store, 'function crossSiteUrl(', '历史回填/读取时识别明显跨站的脏 sourceUrl')
has(store, 'crossSiteUrl(prefixSite,', '回填时不把跨站 sourceUrl 写进历史')
has(store, 'crossSiteUrl((row.Site', '读取历史时过滤跨站脏地址')

console.log('— IPC / 契约 / preload —')
has(ipc, "ipcHandle(ipcMain, 'discovery:viewedList'", 'IPC 注册 viewedList')
has(ipc, "cards: enrichLocalStatus(r.cards, 'javdb')", '新片速递回填 viewed/cached')
has(ipc, "cards: enrichLocalStatus(r.cards, 'javbus')", 'JavBus 回填 viewed/cached')
has(ipc, "markViewedStatus(data.list || [], 'javlib')", '高评价 / 新发行回填 viewed/cached')
has(ipc, "viewInputs(all, 'netflav')", 'Netflav 回填 viewed/cached')
has(preload, 'viewedList: (params?: ViewHistoryListParams)', 'preload 暴露 viewedList')
has(contract, 'viewedList: (p?: ViewHistoryListParams)', '契约声明 viewedList')
has(types, 'export interface ViewHistoryListParams', '渲染层声明列表查询参数')
has(types, "export type DiscoverKind =", '渲染层 DiscoverKind 存在')
has(types, "'onlineViewed'", '渲染层包含 onlineViewed 子栏目')

console.log('— 侧栏入口与面板 —')
const jdbAt = sidebar.indexOf("label: '新片速递'")
const viewedAt = sidebar.indexOf("label: '在线查看'")
ok(jdbAt >= 0 && viewedAt > jdbAt, '在线查看位于新片速递下方', { jdbAt, viewedAt })
has(sidebar, "tabPayload: { kind: 'onlineViewed' }", '在线查看打开 GeoDiscover/onlineViewed')
has(sidebar, "onlineViewed: 'OnlineViewed'", '侧栏高亮映射包含在线查看')
has(tabbar, 'onlineViewed: ICONS.Clock', 'TabBar 图标映射包含在线查看')
has(discover, 'OnlineViewedPanel', 'DiscoverView 渲染在线查看面板')
has(panel, 'api.discovery.viewedList', '面板调用分页历史接口')
has(panel, '@scroll="onScroll"', '面板滚动触底加载')
has(panel, '第 {{ page }} / {{ pages }} 页', '面板展示当前页 / 总页数')
has(panel, 'class="grid"', '面板采用新片速递同款网格卡片')
has(panel, 'class="filter-bar"', '面板提供独立筛选工具条')
has(panel, 'v-model="searchInput"', '面板提供关键词搜索框')
has(panel, 'onSiteChange', '面板支持按来源过滤')
has(panel, 'onCacheChange', '面板支持按缓存状态过滤')
has(panel, 'onSortChange', '面板支持排序切换')

console.log('— 五个在线列表标记 —')
const lists = {
  '高评价/新发行': 'src/components/discover/BestRatedPanel.vue',
  JavBus: 'src/components/discover/JavBusPanel.vue',
  '新片速递': 'src/components/discover/JavDbListPanel.vue',
  Netflav: 'src/components/discover/NetflavPanel.vue',
}
for (const [name, rel] of Object.entries(lists)) {
  const src = read(rel)
  ok(src.includes('item.viewed') || src.includes('m.viewed'), `${name}：显示「已查看」角标`)
  ok(src.includes('item.cached') || src.includes('m.cached'), `${name}：显示「已缓存」角标`)
}

console.log(`\n结果 ${pass}/${pass + fail}`)
process.exit(fail ? 1 : 0)
