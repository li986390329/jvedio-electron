# 主窗口其他页面 · 分类回归 + 代码审查报告

> 日期：2026-11-01 ｜ 范围：主窗口除"主视频网格"(MainView grid，已于 `docs/mainview-qa.md` 完成 H1–H6/M1–M11) 之外的所有页面与常驻组件。
> 方法：静态审查（沙箱无法启动 Electron）+ 主进程 `tsc -p tsconfig.electron.json --noEmit` 通过。高危项均经人工抽样交叉验证。
> 约定基线：IPC 标准信封 `{ok,data}`（`runAction`/`unwrap` 消费）；裸 boolean 老接口 `videoOps.deleteInfo`/`exportByDataId`/`openWeb`/`copyFile`/`openPath`/`openImageFolder`（直接判布尔，不取 `.ok`）；`player.playExternal` 是信封（data 才是布尔）。

---

## 0. 本轮已修复 BUG（发现页详情缓存 TTL 失效）

**现象**：昨天缓存过的影片详情，今天点击仍实时重抓，再点一次才命中缓存；7/15 天逻辑完全不生效。
**根因**：`discovery-service.ts` 读取侧 `loadWithCache` 按 `maxAgeMs`(7/15 天) 判有效期本就正确，但 `writeJsonCache` 每次写详情缓存都调 `pruneSubCache`，旧实现把**所有 `mtime < 今天 0 点` 的文件物理删除**——文件活不到 TTL 就被清掉，等于失效。
**修复**：`pruneSubCache(dir, max, ageMs?)` 新增截止线；详情档写缓存传 `pruneAgeMs: WISHED_DETAIL_TTL_MS`(15 天) 按 TTL 删，作品页仍"只保留今天"。主进程 tsc 通过（EXIT=0）。刷新按钮 `force=true` 绕过缓存逻辑本就正确，无需改。
**回归结论**：详情缓存 TTL 修复后确认生效（跨天命中、收藏变更随 7/15 天、force 绕过均正确）。详见 `2026-11-01.md`。

---

## 1. 功能分类总览

| 页面 / 模块 | 入口 | 回归结论 |
|---|---|---|
| 发现页（榜单/详情/作品/lightbox/hero/收藏/本地库比对） | `DiscoverView.vue` + `components/discover/*` | 中危 3 + 低危 4（详见 §2） |
| 侧栏 SideBar（清单增删改/树/右键/扫描入口） | `components/layout/SideBar.vue` | 低危 3（§3） |
| 标签栏 TabBar（切换/关闭/拖拽/移到两端/右键） | `components/layout/TabBar.vue` + `app.store` | **中危 1（错位）+ 低危 1**（§3） |
| 弹窗（Scan/Progress/BatchSync/CustomList/LabelManage/MultiScan/About/Duplicates） | `components/dialog/*` | 低危 1（DuplicatesDialog，§3） |
| 筛选/排序/分页（Toolbar↔MainView↔video.store） | `components/video/*` + `video.store` | 全链路通过（§3） |
| 详情窗 DetailsView | `views/DetailsView.vue` | 低危 4（§4） |
| 编辑窗 EditView（不可达死窗体） | `views/EditView.vue` + `/edit` 路由 | **高危 3(潜在) + 中危 2 + 低危 4**（§4） |
| 演员页 ActorView | `views/ActorView.vue` | 中危 1 + 低危 1（§5） |
| 设置页 SettingsView | `views/SettingsView.vue` + `components/settings/*` | 中危 1 + 低危 1（§5） |
| 数据库页 DataBaseView | `views/DataBaseView.vue` | **高危 2**（§5） |
| 播放器 PlayerView/VideoPlayer | `views/PlayerView.vue` + `components/player/*` | 中危 1 + 低危 2（§6） |
| 图片查看器 ImageViewerView | `views/ImageViewerView.vue` | **中危 2** + 低危 1（§6） |

> 上轮已覆盖且本次不复测：H1–H6、M1–M11（主视频网格/侧栏新建清单/标签栏右键刷新/二次右键/状态栏/NAS 死校验/CPU 死 UI/外部播放/打开网页）。

---

## 2. 发现页（DiscoverView）— 中危 3 + 低危 4

- **[中危] DISC-1** `src/views/DiscoverView.vue:37` 子栏目切换 `<Transition mode="out-in">` → 违反渲染层硬约束，切换瞬间整片空白。建议去掉 `mode="out-in"`，仅用面板自身上浮淡入。
- **[中危] DISC-2** `src/components/discover/VideoDetailPanel.vue:770` 刷新时 `if (force || !payload.value) payload.value = null` 把旧详情清空 → 闪骨架。建议仅 `!payload.value` 时清空，`force` 时保留（与榜单面板一致）。
- **[中危] DISC-3** `src/components/discover/ActorWorksPanel.vue:280` 同上，刷新清空作品列表。建议同 DISC-2。
- **[低危] DISC-4** `VideoDetailPanel.vue:119` hero 背景 `backgroundImage: url(&quot;...&quot;)` 中 `&quot;` 是 HTML 实体，JS 字符串里不被解析 → 非法 CSS，模糊背景加载失败（前景封面不受影响）。改为 `url("${coverSrc}")`。
- **[低危] DISC-5** `discovery-service.ts:413` 详情 TTL 的 `wished` 判定只用 `videoId`（`discoveryWishlist.has({ videoId })`），若收藏项仅以 `vid` 入库则逻辑 TTL 退化 7 天。建议与 `enrichDetail` 对齐用 `{ videoId, vid }`。功能不中断，仅缓存期偏短。
- **[低危] DISC-6** `ActorRankingPanel.vue:223-249` `load()` 手写信封判断未走 `runAction`。功能无误，风格不一致易回归。
- **[低危] DISC-7** `BestRatedPanel.vue:288` 切换 bestRated↔newRelease 时 `payload.value=null` 闪一下。可保留旧 payload 直到新数据到达。

**已确认无缺陷**：榜单抓取/缓存降级/头像三级候选/翻页/已在库角标、WishlistPanel（envelope 收口正确）、本地库比对角标（番号+演员名双键宽松匹配）、`image-preload.ts`/`use-image-fallback.ts`/`open-external.ts`、JavDbPanel、各面板 `onMounted` IPC 的 try/catch、右键菜单（发现页无右键菜单，约束不适用）。

---

## 3. 侧栏 / 标签栏 / 弹窗 / 筛选排序分页

### 侧栏 SideBar
- **[低危] SB-1** `SideBar.vue:283-285` 删除"当前正作为视频 Tab 打开、按该清单过滤"的清单后，未清 `videoStore.filters.listName` → 内容区仍按已删清单取数显示空白、Tab 标题不变。建议删除后若 `filters.listName===it.tag` 则 `applyTabFilters({})` 并清对应 Tab payload。
- **[低危] SB-2** `SideBar.vue:314-320` 发现组 5 个入口 `:count="0"` 硬编码，badge 永远不显示（前轮 L6）。无计数源则移除绑定。
- **[低危] SB-3** 设置菜单"扫描新增(ID)"走 SideBar 内 `<ScanDialog>` 简化版 `onScanNewStart`（`:487-494`），不弹 `ScanProgressDialog`、不订阅 `scan:progress/complete`；与工具栏入口行为分裂。建议统一走 MainView 的进度订阅逻辑。
- 已确认无缺陷：清单增删改 IPC 取值/信封处理、`onDbChange` 双写可写 computed、切库重取统计。

### 标签栏 TabBar
- **[中危] TAB-1** `src/stores/app.store.ts:235-246` `moveTabToFirst`/`moveTabToLast` splice 后**未重算 `currentTabIndex`**（对照 `swapTabs:260` 已重算）→ 右键"移到最前/最后"后高亮(TabBar 用 `tab.selected`)与内容区(MainView 用 `currentTabIndex`)错位，用户"点了一个功能内容却跳到别的分类"。修复：`splice` 重插后 `currentTabIndex.value = tabItems.value.findIndex(x=>x.selected)`；并加 pinned 守卫。
- **[低危] TAB-2** `TabBar.vue:158-161` `onDragStart` 未 `setData`。Firefox 下拖拽可能不触发（HTML5 DnD 要求 `dragstart` 时 `setData` + `effectAllowed`）。建议补 `e.dataTransfer?.setData('text/plain', String(idx))`。
- 已确认无缺陷（上轮已修并复测）：切换/关闭/右键刷新/关闭其他、拖拽排序落点、`refreshAt` 仅 GeoVideo 刷新、二次右键自关、订阅句柄清理。

### 弹窗
- **[低危] DUP-1** `src/components/dialog/DuplicatesDialog.vue:170-177` 批量移除 `await api.videoOps?.deleteInfo?.(id)` 后**未判裸 boolean 返回值**，`done++` 无条件自增 → 失败也计入"已移除 N 条"（前轮已点名）。建议 `const ok = await api.videoOps.deleteInfo(id)`，仅 `ok` 时 `done++`，失败 `ElMessage.warning`。
- 已确认无缺陷：Scan/ScanProgress/BatchSync/CustomList/LabelManage/MultiScan/About 的信封处理、订阅清理（`onBeforeUnmount`）、`listToken` 并发去重。

### 筛选 / 排序 / 分页
全链路通过（Toolbar→MainView→`video.store.buildQuery` 一致；分页重复事件由 `listToken` 去重，无双加载；视图模式双向 watch 有相等判定无死循环）。

---

## 4. 详情窗 DetailsView / 编辑窗 EditView

### 详情窗 DetailsView（低危 4）
- **[低危] DV-1** `DetailsView.vue:1360-1364` `onSyncInfo` 的 `api.scrape.onDone` 取消句柄 `off` 仅局部存在，`onBeforeUnmount` 漏清理 → 同步中关窗后可能回调已卸载实例。建议提升为模块级 `offSync` 并在卸载时 `offSync?.()`。
- **[低危] DV-2** `DetailsView.vue:712` `loadDetail` 拿到数据即 `markWatched(id)`；保存/翻页会重载，每次重载计数 +1 → 观看数与"最近观看"被异常膨胀。建议 markWatched 仅在窗口首次打开或实际播放时调用。
- **[低危] DV-3** `DetailsView.vue:809` `videoInfo.value = r?.data ?? r ?? {}`；当 `r.ok=false` 且 `data` 为空时回退到整个信封 → `hasMediaInfo` 误判为真，渲染空 kv 而非"未读取到媒体信息"提示。改为 `(r && r.ok && r.data) ? r.data : {}`。
- **[低危] DV-4** 编辑落库后 `saveEdit` 仅自刷新 `loadDetail()`，未按约定 `bumpStats()` 刷新主窗口网格/侧栏统计。建议经主进程发 `nav:*`/`stats` 事件，主窗口订阅后 `bumpStats()`。
- 已确认合规：`openPath` 裸 boolean 用法正确（非缺陷）；详情窗→主窗口的演员/分类跳转链路已接通。

### 编辑窗 EditView（高危 3 潜在 + 中危 2 + 低危 4）
> **[高危·前置] EV-6** `EditView.vue` + 路由 `/edit`（`router/index.ts:31`）**全代码库无任何导航入口**（grep `name:'Edit'` 仅路由定义；其余 `openEdit` 是设置页编辑服务器/源的局部函数）。实际"修改信息"走 DetailsView 内联编辑 → EditView 是**不可达死窗体**。下述 EV-1~EV-5 一旦启用或作为入口即必现，对既有数据有丢失/错位风险。
- **[高危] EV-1** `EditView.vue:251-252` `loadById` 直接 `Object.assign(form, r.data)`；但 `api.video.get` 返回 flat 行（`VID`/`ActorNames`/`Genre`…），表单绑定视图模型（`form.Code`/`ActorList`/`GenreList`）。漏了 DetailsView 用的 `VideoUtils.toViewModel` → 番号/演员/分类显示为空、保存全错。
- **[高危] EV-2** `EditView.vue:268` `api.video.update(id, {...form})` 透传 `{...form}`；后端 `metadataRepo.update` 白名单只认 `VID`/`Genre`(逗号串)，**不认** `Code`/`GenreList`/`ActorList`/`LabelList` → 番号/演员/分类/标签改动**全不落库**。
- **[高危] EV-3** `EditView.vue:267` 新建 `api.video.insert({ meta:{...form, DBId:1}, video:{...form} })` 硬编码 `DBId:1`（应为 `appStore.currentDbId`），且字段名同 EV-2 错误 → 入错库且关键字段为空。
- **[中危] EV-4** `EditView.vue:254-255` `form.Rating = rawR/2` 把 10 分制缩放成 5 分制，`onSave` 又原样写回 `Rating` → 库中 Rating 被减半。
- **[中危] EV-5** 全文件演员/标签编辑无持久化 IPC（无 `setLabels`/演员关联调用），添加后保存即丢失。
- **[低危] EV-7** `EditView.vue:101` "添加分段"按钮无 `@click`，点击无反应。
- **[低危] EV-8** `EditView.vue:275` 重置按钮仅 `ElMessage.info` 不重置表单。
- **[低危] EV-9** `EditView.vue:203-205` 添加标签硬编码字面量"新标签"且必丢失。
- **[低危] EV-10** `EditView.vue:211-221` 演员搜索是 mock（`watch(actorKeyword)` 直接回显键入文本）。
- **建议**：二选一——① 删除 EditView 与 `/edit` 路由，统一 DetailsView 内联编辑；② 保留则修 EV-1~EV-5 并接导航入口。**优先 EV-6 决策**。

---

## 5. 演员页 / 设置页 / 数据库页

### 演员页 ActorView
- **[中危] ACT-1** `ActorView.vue:791-824` `loadDetail`/`loadVideos` 拿到 IPC 响应后**无条件整体覆盖** `current.value`/`videos.value`，无 actorId 守卫 → 快速先后点两位演员时并发请求慢者覆盖快者，显示错演员档案（同文件 `startInlineEdit:523` 已有守卫，此处漏）。建议赋值前 `if (current.value?.ActorID !== actorId) return` 或请求序号令牌。
- **[低危] ACT-2** `ActorView.vue:804-813` 加载失败整段 `catch` 静默吞掉，无提示。建议失败分支 `ElMessage.error`。
- 已确认无缺陷：列表/搜索/排序/增量渲染、头像降级、参演作品、就地编辑保存、同步(含进度)、新增/删除/发现页聚焦、修复本地路径。

### 设置页 SettingsView
- **[中危] SET-1** `SettingsView.vue:62,143,273` + `GeneralPanel.vue:62` + `config-service.ts:173-212` "卡片宽度"滑块 `v-model="general.cardWidth"` 既不进 `onSave` 保存批次（`WindowSettingsConfig` 无 `CardWidth` 字段），也不被任何 UI 读取生效 → 保存后回 200、主界面卡片宽度不变（形同虚设）。建议映射到 `VideoConfig.GlobalImageWidth` 并 `api.config.set('VideoConfig', { GlobalImageWidth })`，或移除滑块。
- **[低危] SET-2** `SettingsView.vue:273` `uiState.general.dark` 声明后从未使用（主题由 `appStore.setThemeMode` 独立持久化），可删。
- 已确认无缺陷：配置读取/保存闭环（key 与 `CONFIG_DEFAULTS`/`splitConfigKey` 一致）、资源路径迁移 `resource:migrateRoot` 单接口正确。

### 数据库页 DataBaseView — **高危 2**
- **[高危] DB-1** `DataBaseView.vue:128-137` + `database.store.ts`（缺 `updateDatabase`）+ DataBaseView 未 `import useApi`：`onToggleHide`/`onRename` 只改 `row.Hide`/`row.Name` 内存字段，从未调写库接口（`api.db.update` 契约存在，见 `ScanSourcePanel.vue:695`），`database.store` 也未暴露 update 方法 → **刷新页面/切 Tab 再回，隐藏与改名全部丢失**，且弹"已重命名/已隐藏"假成功。`filteredList` 用 `visibleDatabases` 还让隐藏行"瞬间消失"造成已生效假象（中危同源）。建议：`database.store` 增 `updateDatabase(dbId, {Name?, Hide?, ScanPath?})`（`runAction(api.db.update)` 后 `loadDatabases()`），`onToggleHide/onRename` 改为 `await dbStore.updateDatabase(...)` 并失败提示。
- **[高危] DB-2** `DataBaseView.vue:80-93, 163-172` "导入旧版数据"对话框**完全是空壳/演示**：第 86 行"选择数据库文件..."按钮**无 `@click`**（点击无反应）；`onAutoDetect` 用 `setTimeout` 伪造 0→100 进度；`onStartImport` 仅弹"导入任务已入队（演示）"无 IPC。而后端迁移 `electron/db/migration/legacy-clean-migrator.ts`（兼容老 4 表/升级 21 表、剔除失效图片/脏数据、无路径影片置空）已实现，契约 `importLegacy.start`/`migrateLegacy.start` 已备，前端未接。建议：`onAutoDetect`→`api.importLegacy.detect()`；"选择文件"补 `@click` 调 `api.dialog.openFile`；`onStartImport`→`api.migrateLegacy.start({datasPath, targetDbId})` 接 `onProgress` 回填并 `loadDatabases()`。
- **老库迁移逻辑专项结论**：后端迁移实现未发现高/中危缺陷（schema 分支、幂等去重、失效图片/路径脏数据剔除、无路径影片由 `HAS_PATH_SQL` 作用域自动排除均已落实）；唯一阻断点是前端导入对话框未接线（DB-2）。

---

## 6. 播放器 / 图片查看器

### 播放器 PlayerView / VideoPlayer
- **[中危] PV-1** `VideoPlayer.vue:349-359` `applySubToMpv()` 只 set 字幕渲染属性，**从不调 `api.mpv.subtitle(file)` 把文件 load 进 mpv**（`addSubtitle` 仅 `pickSubtitle` 里调一次）；`loadfile replace` 清空已加载轨道，`onEvent('file-loaded')` 回调只 `pullState`+`updateVideoMargin` 未重新挂载 `subSettings.file` → 持久化字幕在重开/切播放记录后静默消失（UI 仍显示"已开启"）。建议在 `file-loaded`/`start-file` 且 `subSettings.file` 可读时重新 `api.mpv.subtitle(file)`（去重避免重复 add），随后 `applySubToMpv()`。
- **[低危] PV-2** `PlayerView.vue:864-874` `api.mpv.load({path, dataId, ...})` 不传 `dbId` → 播放记录 `DBId` 恒为 0，多库场景记录归属丢失（`VideoPlayer.props.dbId` 已存在但父级未提供）。建议从 `window:openPlayer`→路由 query→PlayerView→`api.mpv.load` 一路透传 `dbId`。
- **[低危] PV-3** `VideoPlayer.vue:633` 注释称主进程对 `time-pos` 节流 ~4Hz，但 `mpv-service.ts` 无节流 → 原生频率无节流推送，低端机可能抖动。建议在 `mpv-service` 或 `onProp` 侧对 `time-pos` 节流并修正注释。
- 已确认无缺陷：mpv `--wid` 嵌入/命名管道/进程长驻/初始 `mpv:state` 主动拉取/续播 seek 延后、透明 overlay+`windowForSender`+手动全屏+`--vp-*`/`-pv-*` 在 `:root`+浮层避让+贴边 32px 热区+自动隐藏"一次性期限"、主进程/预载/preload 通道一致性。

### 图片查看器 ImageViewerView
- **[中危] IV-1** `ImageViewerView.vue:176-182` 打开时 `list` 来自 `route.query.list`，但**所有打开入口**（`DetailsView.vue:996` `onOpenThumb`、`:1274` `onOpenImageViewer`）都只 `router.push({name:'ImageViewer', query:{src}})` 从不带 `list` → `list` 恒为 `[src]`、`curIdx` 恒 0，翻页/缩略图带/预加载全部失效。建议打开时把同组画廊（封面/预览图/截图/动图完整 URL 数组）作为 `list` 传入。
- **[中危] IV-2** `ImageViewerView.vue:6,167-174` `@keydown` 绑在根 div，但根 div 无 `tabindex` 也不 `autofocus` → 焦点不在其可聚焦子元素时 `keydown` 不冒泡到 `.iv-root`，←/→/Esc/+/-/0 全部失效。建议挂到 `window`（并在 `onBeforeUnmount` 移除）或 `onMounted` 给根 div `tabindex="-1"` 并 `focus()`（参照 VideoPlayer 用 `window.addEventListener`）。
- **[低危] IV-3** `ImageViewerView.vue:179` 若将来调用方把 `list` 以逗号分隔字符串传入，`(route.query.list as string[])` 实为字符串会被拆成单字符数组。建议对 `list` 做"字符串→按逗号归一化"防御。
- 已确认无缺陷：单张显示/TIFF 不支持占位、缩放/旋转/平移、`onDownload` 走 `saveFile`+`saveImage` 取消分支不误报（手写 `if(!r?.ok||!r.data) return` 符合信封约定）。

---

## 7. 修复优先级建议

**P0（高危，功能完全不可用 / 数据安全）**
1. ~~DB-2 导入旧版对话框接线~~ ✅ 已修复（§8，待真机验）。
2. ~~DB-1 隐藏/重命名持久化~~ ✅ 已修复（§8，待真机验）。
3. ~~EV-6 决策 EditView 去留~~ ✅ 已删除死窗体（§8）。

**P1（中危，交互错乱 / 规格缺口）**
- ~~TAB-1 标签栏移到两端错位~~ ✅ 已修复（§8）。
- ~~DISC-1 子栏目切换 `out-in` 整片空白；DISC-2/DISC-3 刷新闪屏~~ ✅ 已修复（§8）。
- ~~ACT-1 演员快速切换竞态显示错演员~~ ✅ 已修复（§8）。
- ~~SET-1 卡片宽度滑块不生效~~ ✅ 已修复（§8）。
- ~~PV-1 字幕持久化回灌；IV-1 看图 `list` 透传；IV-2 看图键盘焦点~~ ✅ 已修复（§8）。

**P2（低危，打磨 / 潜在）**
- SB-1/SB-2/SB-3、TAB-2、DUP-1、DV-1~DV-4、ACT-2、SET-2、PV-2/PV-3、IV-3、DISC-4~DISC-7、EV-7~EV-10、DISC-5。

**验证方式**：渲染层 `node node_modules/vue-tsc/bin/vue-tsc.js --noEmit`；主进程 `tsc -p tsconfig.electron.json --noEmit`；纯逻辑改动优先用 `git archive HEAD electron | tar -x -C _probe/base` + esbuild 探针对拍（见 MEMORY §7）。高危 DB/EV 项需真机点测（沙箱无法启动 Electron）。

---

## 8. 本轮 P0/P1 修复记录（2026-11-01）

> 全部 P0/P1 已落地。渲染层 `vue-tsc --noEmit` 与主进程 `tsc -p tsconfig.electron.json --noEmit` 均 EXIT=0。DB-1/DB-2/EV-6 属高危且依赖真机点测，已代码修复但**未做真机验证**（沙箱无法启动 Electron），发版前请在真机走一遍 §8 回归清单。

### P0

**DB-1 隐藏/重命名持久化**
- 根因：`DataBaseView.vue` 的 `onToggleHide`/`onRename` 只改本地 `row` 并弹假成功，未调用任何落库通道；后端 `db:update`（`database.ipc.ts:71-99`）早已实现但前端无入口。
- 修复：
  1. `database.store.ts` 新增 `updateDatabase(dbId, fields)`（裸字段走 `api.db.update` → `runAction` → `loadDatabases()` 重载真值）。
  2. `DataBaseView.vue` 两处改为乐观更新 + 失败回滚（`row.Hide`/`row.Name` 还原）+ 错误提示。
- 验证：tsc 通过；真机验证见下方清单。

**DB-2 导入旧版对话框接线**
- 根因：导入对话框「自动检测」用 `setTimeout` 造假进度、「选择数据库文件」按钮无 `@click`、「开始导入」只弹"已入队（演示）"，整块是 mock；且报告建议的 `api.importLegacy.detect()` 当时不存在。
- 修复：
  1. 主进程新增 `db:detectLegacy`（`database.ipc.ts`），调用既有 `LegacyImporter.detect()`；`api-contract.ts` 与 `preload.ts` 补 `importLegacy.detect`。
  2. `DataBaseView.vue` 接线：`onAutoDetect` 调 `importLegacy.detect`（返回 `{datasPath,configPath}|null`）；`onPickFile` 调 `api.dialog.openFile` 选 `app_datas.sqlite`；`onStartImport` 调 `importLegacy.start({datasPath,configsPath,mode:'copy'})` → 成功后 `loadDatabases()` 并自动关弹窗；进度条/错误提示真实联动。

**EV-6 删除死窗体 EditView**
- 决策：用户确认删除（全代码库无导航入口，启用有数据错位风险）。
- 修复：`router/index.ts` 删除 `/edit/:id?` 路由；物理删除 `src/views/EditView.vue`；`DetailsView.vue:1049` 历史注释同步更新（编辑能力统一收敛到详情页就地编辑）。

### P1

**TAB-1 移到两端错位**
- 根因：`moveTabToFirst`/`moveTabToLast` splice 重插后未重算 `currentTabIndex`（对照 `swapTabs` 已重算）。
- 修复：`app.store.ts` 新增 `syncCurrentTabIndex()`（找回 `selected` 下标）；两函数重排后调用；并加 pinned 守卫（固定项只在第一位，非固定项不过越固定区）。

**DISC-1 子栏目切换整片空白**
- 根因：`<Transition mode="out-in">` 离场完成才进新面板 → 切换瞬间空白。
- 修复：`DiscoverView.vue` 去掉 `mode="out-in"`，`.discover-body` 设 `position:relative`，离场面板 `position:absolute; inset:0` 让进场面板即时占位，交叉淡入无间隙。

**DISC-2 / DISC-3 刷新闪屏**
- 根因：刷新 `if (force || !payload.value) payload.value=null` 把旧内容清空 → 闪骨架。
- 修复：`VideoDetailPanel.vue` 与 `ActorWorksPanel.vue` 改为仅 `!payload.value` 时清空，`force` 时保留旧内容后台重载。

**ACT-1 演员快速切换竞态**
- 根因：`loadDetail`/`loadVideos` 拿到 IPC 响应后无条件覆盖 `current.value`/`videos.value`，无 actorId 守卫。
- 修复：`ActorView.vue` 两函数 await 后加 `if (current.value?.ActorID !== actorId) return`，丢弃过期响应。

**SET-1 卡片宽度滑块不生效**
- 根因：滑块绑 `general.cardWidth` 既不保存（无对应字段）也不被网格读取；真实槽是 `VideoConfig.GlobalImageWidth`。
- 修复：
  1. `SettingsView.vue` 加载时读 `VideoConfig.GlobalImageWidth` → `general.cardWidth` 且 `videoStore.setImageWidth`；滑块 change 防抖（400ms）经**点路径** `api.config.set('VideoConfig.GlobalImageWidth', w)` 落盘（注意：整体键 `VideoConfig` 是替换非合并，必须写子键否则清掉其余字段）+ 即时 `setImageWidth` 让网格实时改列宽。
  2. `VideoGrid.vue` 给 `.grid-inner` 绑 `--card-width: videoStore.globalImageWidth+'px'`，列宽 `minmax(var(--card-width,224px),1fr)`（紧凑模式回退 184px）。

**PV-1 字幕切文件后消失**
- 根因：`onEvent('file-loaded'|'start-file')` 只 `pullState`+`updateVideoMargin`，未重新挂载 `subSettings.file`，而换片清空外部轨道。
- 修复：`VideoPlayer.vue` 新增 `reinjectSubtitle()`（重入锁 + `api.mpv.subtitle(file)` + `applySubToMpv()`），在 `file-loaded` 后调用。

**IV-1 看图 `list` 不传 / IV-2 键盘焦点死**
- 根因：打开入口只带 `src` 不带 `list`；`@keydown` 绑在不可聚焦的根 div。
- 修复：
  1. `DetailsView.vue` 新增 `galleryList` 汇总本片所有本地图（封面+预览图+截图+动图，去重去坏图），`openImageViewer(src)` 多图时把整组作为 `list`（路由数组 → `?list=a&list=b`，`route.query.list` 还原为 `string[]`）传入。
  2. `ImageViewerView.vue` 解析 `list` 时兼容「数组 / 单字符串 / 逗号串」三种形态；键盘监听从根 div 移到 `window.addEventListener('keydown', onKey)` 并在 `onBeforeUnmount` 移除。

### 发版前真机回归清单（高危 DB/EV 已修待验）
1. 数据库页：隐藏某库→刷新→确认仍隐藏；重命名→刷新→确认新名持久化。
2. 导入旧版：点「自动检测」能列出旧 sqlite 路径；「选择文件」能选库；「开始导入」成功后数据库列表出现新库。
3. 确认 `/edit` 路由已不可达、EditView 已删除（全局搜索 `Edit` 无残留入口）。
4. 设置→卡片宽度滑块拖动时主界面网格列宽即时变化；重开应用后列宽仍为上次设定。
5. 播放器：加载字幕后切换上/下一部（或重载），字幕仍在。
6. 详情页双击大图 / 点缩略图打开看图器：←/→ 可跨类别翻看全部本地图，Esc 关闭，键盘缩放/旋转生效。
