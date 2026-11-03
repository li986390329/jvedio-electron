# 主页面功能测试用例 & 代码审查报告

> 生成时间：2026-10-31 · 范围：主窗口 `MainView.vue` 及其直接子组件（**不含启动页 `StartUpView`**）
> 方法：逐文件静态代码审查 + IPC 契约（`api-contract.ts`）比对 + 功能分类 + 用例设计。
> 说明：第四节「功能测试用例」为**人工执行清单**（本项目 `*.test.ts` = 0，沙箱内无法启动 Electron）。

---

## 一、被测对象

| 文件 | 行数 | 职责 |
|---|---|---|
| `src/views/MainView.vue` | 1289 | 主布局编排、Tab 切换、批量操作、外部联动、快捷键 |
| `src/components/video/VideoCard.vue` | 1229 | 单卡片渲染 + 14 个 emit + 23 项右键动作 |
| `src/components/video/VideoGrid.vue` | 792 | 四视图容器、增量挂载、多选、右键对话框 |
| `src/components/layout/SideBar.vue` | 747 | 左侧导航分组与计数 |
| `src/components/video/VideoToolbar.vue` | 678 | 搜索 / 视图 / 排序 / 筛选 / 操作 |
| `src/components/video/VideoContextMenu.vue` | 484 | 右键菜单 |
| `src/components/layout/TabBar.vue` | — | 多标签页、右键菜单、拖拽排序 |
| `src/components/layout/StatusBar.vue` | — | 总数 / 任务计数 / 离线磁盘 / 主题 |
| `src/components/video/EmptyState.vue`、`VideoPagination.vue` | — | 空状态、分页 |
| `ScanDialog` / `ScanProgressDialog` / `BatchSyncDialog` / `CustomListDialog` / `LabelManageDialog` | — | 主页面承载的弹窗 |

---

## 二、功能分类清单

| 一级分类 | 二级功能 | 承载位置 | 关键入口 |
|---|---|---|---|
| **A 窗口布局** | 标题栏库切换 / 设置入口 | `MainView.vue:11-27` | 库名下拉 |
| | 侧栏导航（分类 / 清单 / 演员 / 标签 / 发现） | `SideBar.vue` | 点击导航项 |
| | 侧栏宽度拖拽（140–500，双击复位） | `MainView.vue:307-335` | 分隔条 |
| | 多标签页（新建 / 切换 / 关闭 / 拖拽排序 / 右键） | `TabBar.vue` | 页签 |
| | 状态栏（总数 / 任务计数 / 离线磁盘 / 主题） | `StatusBar.vue` | 底部条 |
| **B 搜索** | 字段下拉（番号 / 标题 / 演员…）+ 关键词 | `VideoToolbar.vue:19-51` | Enter 即搜 |
| | 搜索历史与建议下拉 | `VideoToolbar.vue:487-499` | 聚焦输入 |
| **C 视图与排序** | 网格 / 紧凑 / 列表 / 时间线 四视图 | `VideoGrid.vue:34-139` | 单选组 |
| | 排序字段 + 升降序 | `VideoToolbar.vue:62-67` | 下拉 + 按钮 |
| **D 筛选** | 观看 / 收藏 / 评分 / 类型 / 刮削 | `VideoToolbar.vue:76-124` | 筛选面板 |
| | 发行时间（年 + 月）/ 时长 / 文件大小 | `VideoToolbar.vue:129-184` | 筛选面板 |
| | 激活计数徽标 + 清空筛选 | `VideoToolbar.vue:439-472` | 筛选按钮 |
| **E 列表展示** | 骨架屏 / 空状态（空 / 搜索 / 分类 / 错误） | `VideoGrid.vue:10-17,145-153` | — |
| | 增量挂载（CHUNK=80）+ 哨兵 / 滚动兜底 | `VideoGrid.vue:245-342` | 滚动到底 |
| | 分页 | `VideoPagination.vue` | 底部分页 |
| **F 卡片交互** | 封面加载与降级、标题、评分、收藏星标、进度条 | `VideoCard.vue` | — |
| | 单击开详情 / 播放 / 收藏切换 | `MainView.vue:587-667` | 卡片 |
| | 编辑态勾选（Shift 区间、Ctrl 追加、框选） | `VideoGrid.vue:397-411` | 勾选框 |
| **G 右键菜单** | 播放 / 外播 / 同步 / 字幕 / 修改信息 | `VideoCard.vue:479-597` | 右键 |
| | 扩展功能（NFO / 复制路径 / 打开位置） | `VideoCard.vue:716-748` | 右键 |
| | FFmpeg（压缩 / 截断 / 截图 / GIF / 媒体信息） | `VideoGrid.vue:443-592` | 右键 |
| | 清单 / 标签 / 打开网页 / 复制文件 / 清空 / 删除 / 标记不同步 | `VideoCard.vue:599-715` | 右键 |
| **H 批量操作** | 全选 / 反选 / 选未同步 / 清空 | `MainView.vue:939-947` | 选择条 |
| | 同步 / 截图 / 打标 / 收藏 / 移动 / 删除 | `MainView.vue:928-937` | 选择条 |
| **I 外部联动** | 详情窗口回调（演员 / 分类筛选） | `MainView.vue:971-1018` | `nav:actor` / `nav:filter` |
| | 播放器续播进度回传 | `MainView.vue:1140-1146` | `window:onPlayerProgress` |
| | 刮削写库后列表刷新 | `MainView.vue:1131-1137` | `scrape:onInfoSaved` |
| | 外接磁盘上下线自动隐藏/恢复 | `MainView.vue:1169-1190` | `drive:onDriveChanged` |
| | 发现栏目跳转演员 / 番号 | `MainView.vue:389-413` | 卡片点击 |
| **J 快捷键** | Ctrl+F 搜索 / Ctrl+E 编辑 / F5 刷新 / Esc | `MainView.vue:1070-1089` | 全局 |

---

## 三、代码审查缺陷清单

> 严重程度：**高** = 功能不可用 / 数据错误 / 入口不可达；**中** = 行为错误或失败静默；**低** = 死代码与体验问题。
> 全部条目已比对 `electron/shared/api-contract.ts` 契约确认，非猜测。

### 高

| # | 位置 | 问题 | 根因 | 复现 |
|---|---|---|---|---|
| H1 | `VideoCard.vue:717-721` | **生成 NFO 恒提示失败** | `exportByDataId` 契约（`api-contract.ts:789`）返回 **裸 boolean**，代码却判 `if (r?.ok)`，布尔值取 `.ok` 恒为 `undefined` | 右键 → 扩展功能 → 生成 NFO → 即使 .nfo 已写出也弹「生成 NFO 失败：未知错误」 |
| H2 | `VideoCard.vue:684-697` | **清空信息假成功** | `api.video.update(...)`（第 688 行）**未 await、未判返回值**，第 689 行无条件 `ElMessage.success` | 右键 → 清空信息 → 写库失败仍提示成功，随后 `emit('scraped')` 整表重取，数据原样回来，出现「成功但没变」 |
| H3 | `MainView.vue:830` | **批量收藏覆盖已有评分** | 单条收藏（`MainView.vue:637`）是 `if (!item.Grade) item.Grade = 4`（仅在无评分时补 4），批量却无条件写 `Grade: 4` | 给一部评分 5 星的片子批量收藏 → 评分被改写为 4，数据丢失且不可恢复 |
| H4 | `TabBar.vue:109-113` + `app.store.ts:194-204` | **「关闭左侧/右侧」后无选中 Tab → 内容区空白** | `closeLeftTabs/closeRightTabs` 只重排数组，**不重设 selected**（`closeTab`/`closeOtherTabs` 都有重选） | 开 3 个 Tab，选中第 1 个 → 右键第 3 个 → 关闭左侧 → 无页签高亮，`MainView.vue:338` `currentTab=null` → 渲染 `EmptyTabHint`、工具栏消失 |
| H5 | `MainView.vue:948-964` | **按演员筛选漏重置分页 → 列表为空** | `onChooseActor` 清了 keyword/fav/watched/classify 等，**唯独没有 `page = 1`**（对比 `onSelectClassify` 第 1015 行有） | 翻到第 5 页 → 详情窗口点演员跳回主界面 → 筛选已换但停在第 5 页 → 空列表 |
| H6 | `SideBar.vue:61-67` | **「新建清单」入口不可达** | `+` 按钮被包在 `<template v-if="listItems.length">` 内，新库无清单时整组（含 `+`）不渲染 | 使用从未建过清单的库 → 侧栏无「我的清单」、无任何新建入口，`onCreateList` 永不触发 |

### 中

| # | 位置 | 问题 | 根因 / 复现 |
|---|---|---|---|
| M1 | `VideoCard.vue:466-471` | **勾选框 Shift 区间多选永不生效** | `el-checkbox` 的 `change` 载荷是**布尔值**，第 469 行 `!!e?.shiftKey` 恒 `undefined→false`。卡片主体/封面的 Shift 正常（那里是真实 MouseEvent），**只有勾选框这条路径失效**，故不易被发现 |
| M2 | `MainView.vue:914` | **批量移动失败静默** | `await api.videoOps.moveFiles(...)` 无 try/catch，且经 `void onBatchMove()` 调用 → 失败时既无提示，还可能产生 unhandled rejection |
| M3 | `MainView.vue:1131-1137` vs `1221-1245` | **`scrape:onInfoSaved` 订阅泄漏** | 订阅句柄**未保存**，`onBeforeUnmount` 清理了 taskStore/scanSubs/progress/drive/navActor/navFilter，**唯独没有它**；内部的 `reloadTimer` 也未清理 → 重复挂载后回调累积、卸载后仍可能触发 `loadList` |
| M4 | `MainView.vue:1074` | **Ctrl+F 快捷键失效** | `document.querySelector('.searchbar .el-input__inner')` —— 全仓**不存在 `.searchbar` 类**（SearchBar 已合并进 VideoToolbar，现为 `.search-group` / `.kw-input`）→ `el` 恒为 null，快捷键无响应 |
| M5 | `StatusBar.vue:33-48` + `MainView.vue:187-197,1032-1040` | **状态栏任务计数与点击提示自相矛盾** | StatusBar 用 `countByKind`（含已完成/失败），点击后提示用 `activeCountByKind`（仅进行中）→ 显示「压缩 2」却弹「无进行中的任务」，且计数不随任务结束回落 |
| M6 | `TabBar.vue:107` | **右键「刷新」刷错对象** | `refreshAt` 无条件 `videoStore.loadList()`；对「演员列表 / 标签 / 发现 / 任务」Tab 同样可用，但数据源不是 videoStore → 刷了无关列表还多一次 IPC |
| M7 | `TabBar.vue:118-123` | **二次右键菜单 50ms 后被自己关掉** | 每次右键注册 `{once:true}` 的 mousedown 监听；二次右键先触发 mousedown 排了个 50ms 定时器，菜单显示后随即被 `hideMenu()` 关掉 |
| M8 | `SideBar.vue:520-531` | **NAS 路径校验分支恒不执行** | `(api as any)?.path?.exists` —— 契约与 preload **没有 `path` 命名空间**，`api.path` 恒 undefined → 永远走 fallback，无效路径直接进扫描任务 |
| M9 | `StatusBar.vue:41-48` | **CPU/内存 永不显示** | `cpuPct`/`memMb` 有值才渲染，但 MainView **从未传入**，项目也无采集源 → 该段 UI 与对应响应式规则是死的 |
| M10 | `VideoCard.vue:488-491` | **外部播放器打开失败无反馈** | `player.playExternal()` 的 boolean 返回值被丢弃（`use-player.ts` 内部 `catch{return false}` 吞掉所有失败）→ 路径无效时完全无提示 |
| M11 | `VideoCard.vue:641-646` | **打开网页无反馈** | `api.videoOps.openWeb(url)`（契约 `:688` → `Promise<boolean>`）未 await、未判值，URL 无效时静默 |
| M12 | `VideoGrid.vue:262-342` | **增量挂载追加机制时序风险（需运行时确认）** | `setupObserver` 在 `watch` 的微任务里执行，早于 DOM 更新 → `sentinelRef` 可能为 null；`onMounted` 的 scroll 兜底在「首屏骨架 → 数据到达」路径下 `gridInnerRef` 为 null 也未挂上。两条都挂不上时，大库滚到底部不再追加（只能看到前 80 条） |

### 低（死代码 / 体验）

| # | 位置 | 问题 |
|---|---|---|
| L1 | `MainView.vue:305` | `actorList` 声明后零引用 |
| L2 | `MainView.vue:514` | `applyTabPayloadToFilters` 无调用点（仅 `SideBar.vue:185` 注释提及） |
| L3 | `MainView.vue:582` | `_sel` 只写不读 |
| L4 | `VideoCard.vue:497` | `export type WebType` 全项目零引用 |
| L5 | `VideoCard.vue:506` | `ctxSubtitle` 内 `myDataId` 声明后未使用 |
| L6 | `SideBar.vue:83` | 发现组 5 项 `:count="0"` 硬编码 → badge 恒不显示 |
| L7 | `SideBar.vue:455-473` | `startScan` 的 `'byId'` 分支已不可达（现走 ScanDialog），`title` 三元恒为「多目录扫描」 |
| L8 | `SideBar.vue:283` | 删除当前清单后只清 `activeTag`，Tab 的 `filters.listName` 未清 → 仍按已删清单筛选显示空 |
| L9 | `SideBar.vue:465,522,532` | 无 `window.api` 时 `api.scan.start` 同步抛 TypeError，缺 `hasApi` 守卫 |
| L10 | `TabBar.vue:73,130,142,148` | `computed` 导入未用；`beginDrag`/`onDragLeave` 空函数；`:148` 与初值相同是 no-op |
| L11 | `TabBar.vue:120,131-134` | document once 监听无 `onBeforeUnmount` 清理；`onDragStart` 未 `setData`（Firefox 拖拽可能不启动） |
| L12 | `StatusBar.vue:73-75,90-92` | `screenshotCount`/`scanCount`/`downloadCount` 三个 props 声明后未使用 |
| L13 | `EmptyState.vue:61` + `MainView.vue:357-362` | `classifyKey` 被传成「标签：黑丝」，模板再拼成「标签：黑丝下暂无内容」→ 冒号重复、语义错位 |
| L14 | `VideoPagination.vue:45-51` | `@size-change` 与 `@current-change` 共用 handler → 改每页条数可能连发两次 `loadList` |
| L15 | `VideoContextMenu.vue:16` | `@keydown.esc` 永不触发（遮罩无 tabindex、不迁移焦点）；实际由 window 全局监听接管 |
| L16 | `VideoContextMenu.vue:338,365,393-398` | `close` emit 无消费者；**每张卡片常驻一个 window keydown 监听**（增量挂载下 N 张卡 = N 个回调） |
| L17 | `VideoCard.vue:668,680` | `ctxToggleHideSync` 的 `.then()` 闭包持有旧 `props.video`，请求往返期间列表被重取则写回已丢弃对象 |

---

## 四、功能测试用例

> 优先级：**P0** 核心链路/阻断项 · **P1** 重要功能 · **P2** 一般与边界
> 标注 **[缺陷]** 的用例对应第三节条目，执行时应重点验证。

### A. 布局与导航

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| A01 | 已选库且有数据 | 进入主界面 | 三栏布局：侧栏 + 分隔条 + 内容区；内容区自上而下 TabBar / 工具栏 / 网格 / 分页 / 状态栏 | P0 |
| A02 | 库存在但 Count=0 | 进入主界面 | 显示空库引导卡片（扫描新增 / 新建库 / 去启动页），三个入口均有响应 | P0 |
| A03 | 已选库、Tab 列表为空 | 进入主界面 | 自动创建「全部视频」Tab 并选中（不出现全空内容区） | P0 |
| A04 | 有数据 | 无 Tab 时点空状态四个入口（全部/收藏/演员/标签） | 各自新建对应 Tab 并加载数据，「全部视频」与「我的收藏」先清残留筛选 | P0 |
| A05 | 有数据 | 点侧栏各导航项 | 打开/复用对应 Tab，计数与列表一致 | P0 |
| A06 | **从未建过清单的库** | 侧栏找「新建清单」入口 | **[缺陷 H6]** 应能找到 `+` 入口；当前预期为「不可见」即缺陷复现 | P1 |
| A07 | 主界面 | 拖分隔条 | 侧栏宽度在 140–500 间连续变化，松手保持 | P2 |
| A08 | 拖过分隔条 | 双击分隔条 | 宽度复位到 200 | P2 |
| A09 | 多个 Tab | 切换 Tab | 内容即时切换（**不得出现整片空白**）；视图切换无 `out-in` 过渡空窗 | P0 |
| A10 | 开 3 个 Tab，选中第 1 个 | 右键第 3 个 → 关闭左侧 | **[缺陷 H4]** 应仍有一个 Tab 处于选中态；当前预期为「无页签高亮 + 内容区变空」即缺陷复现 | P0 |
| A11 | 打开「演员列表」Tab | 右键页签 → 刷新 | **[缺陷 M6]** 演员页数据应刷新；当前预期为「演员页无变化」即缺陷复现 | P1 |
| A12 | 已右键打开菜单 | 不点别处，直接右键另一个 Tab | **[缺陷 M7]** 菜单正常停留；当前预期为「闪一下即消失」即缺陷复现 | P2 |
| A13 | 有进行中任务 | 看状态栏任务 chip | 数字与实际进行中任务一致 | P1 |
| A14 | 有已完成 + 进行中任务 | 看状态栏计数并点击 | **[缺陷 M5]** 数字与「共 N 个进行中的任务」提示应一致；不一致即缺陷复现 | P1 |
| A15 | 任意 | 看状态栏右侧 | **[缺陷 M9]** CPU/内存 应显示或已移除；始终不显示即缺陷复现 | P2 |

### B. 搜索

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| B01 | 有数据 | 字段选「番号」，输入番号回车 | 命中该番号影片，分页重置为 1 | P0 |
| B02 | 有数据 | 字段选「标题」，输入关键词回车 | 命中标题包含关键词的影片 | P0 |
| B03 | 有数据 | 切换字段后重搜 | 按新字段搜索，结果与字段语义一致 | P1 |
| B04 | 搜索无结果 | 点空状态「清除搜索条件」 | 关键词清空、回到全集、分页重置 | P1 |
| B05 | 有搜索历史 | 聚焦输入框 | 下拉显示历史（最多 5 条），点击即搜 | P2 |
| B06 | 有建议源 | 输入部分字符 | 下拉显示历史 + 建议（上限 10 条） | P2 |
| B07 | 搜不存在的词 | 回车 | 显示「搜索」空状态（**不得显示「数据库是空的」**） | P1 |
| B08 | 主界面 | 按 Ctrl+F | **[缺陷 M4]** 搜索框应聚焦并全选；无反应即缺陷复现 | P1 |

### C. 视图与排序

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| C01 | 有数据 | 依次切四种视图 | 网格 / 紧凑 / 列表 / 时间线 正确渲染，无布局塌陷 | P0 |
| C02 | 切到列表视图 | 重启或切 Tab 再回来 | 视图模式保持（已同步到 `videoStore.showImageMode`） | P1 |
| C03 | 有数据 | 换排序字段 | 列表按新字段重排，分页重置 | P0 |
| C04 | 有数据 | 点升降序按钮 | 顺序反转，图标与 tooltip 同步 | P1 |
| C05 | 大库（>200 条） | 网格视图滚到底部 | **[缺陷 M12]** 持续追加后续卡片，直至全部；停在 80 条即缺陷复现 | P0 |
| C06 | 大库 | 翻到第 2 页 | 滚动位置归零（不被上一页偏移挡住） | P1 |
| C07 | 列表视图 | 滚到底部 | 追加后续行；`el-scrollbar` 内部滚动也能触发 | P1 |
| C08 | 有数据 | 快速连点四种视图 | 无报错、无空白 | P2 |

### D. 筛选

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| D01 | 有已看/未看数据 | 筛选「已看」/「未看」 | 结果符合，计数徽标 +1 | P0 |
| D02 | 有收藏数据 | 筛选「仅收藏」/「未收藏」 | 结果符合 | P0 |
| D03 | 有评分数据 | 选「3~4 星」等区间 | 结果符合（与详情评分同源） | P1 |
| D04 | 有类型数据 | 选「无码 / 有码 / 欧美」 | 结果符合 | P1 |
| D05 | 有已刮削/未刮削 | 选「有刮削 / 无刮削」 | 结果符合 | P1 |
| D06 | 有发行日期 | 选年份区间 | 结果符合；只填年份 = 整年 | P1 |
| D07 | 已选年份+月份 | 清空年份 | 月份自动清空并下发（**不残留「看着生效实际没生效」的月份**） | P1 |
| D08 | 有数据 | 填时长区间 | 结果符合 | P2 |
| D09 | 有数据 | 填大小区间 | 结果符合 | P2 |
| D10 | 设多个筛选 | 看筛选按钮 | 显示「筛选 · N」，N = 实际激活项数 | P2 |
| D11 | 已设多个筛选 | 点「清空筛选」 | 全部筛选清空并重取，排序/每页条数保留 | P0 |
| D12 | 已设筛选 | 再输入关键词搜索 | 筛选与搜索叠加生效 | P1 |

### E. 卡片交互

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| E01 | 有封面缺失的片 | 浏览列表 | 缺图走降级链，不出现裂图 | P1 |
| E02 | 有数据 | 单击卡片封面 | 打开独立详情窗口（1120×760） | P0 |
| E03 | 列表视图 | 双击行 | 打开详情窗口 | P1 |
| E04 | 有本地路径的片 | 点播放 | 按设置走内置/外部播放器；无路径时提示「没有本地播放路径」 | P0 |
| E05 | 有数据 | 点收藏星标 | 星标即时变化，侧栏「我的收藏」计数同步 | P0 |
| E06 | 有数据 | 收藏后重启应用 | 收藏状态持久化 | P0 |
| E07 | 断网/IPC 故障 | 点收藏 | 乐观更新回滚 + 明确错误提示（**不出现「界面成功但库里没写」**） | P1 |
| E08 | 编辑模式 | 点卡片勾选框 | 勾选生效，计数更新 | P0 |
| E09 | 编辑模式 | Shift + 点卡片**主体** | 区间多选生效 | P1 |
| E10 | 编辑模式 | Shift + 点卡片**勾选框** | **[缺陷 M1]** 应区间多选；实际只勾选单张即缺陷复现 | P1 |
| E11 | 分类下无结果 | 点「标签：黑丝」分类 | 空状态说「该作用域下无条目」（**不说「数据库是空的」**） | P1 |
| E12 | 播放过某片 | 关闭播放器 | 卡片进度条实时更新（无需手动刷新） | P2 |

### F. 右键菜单

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| F01 | 有数据 | 右键 → 播放 | 播放该片 | P0 |
| F02 | 片已配置外部播放器、路径无效 | 右键 → 用外部播放器打开 | **[缺陷 M10]** 应提示失败；完全无反应即缺陷复现 | P1 |
| F03 | 有番号的片 | 右键 → 同步信息 | 走完整链路（抓取→入库→下载图片），完成后列表刷新、卡片显示新标题/封面 | P0 |
| F04 | 已刮削过的片 | 右键 → 高级同步（强制重刮） | `overrideInfo` 生效，信息被覆盖 | P1 |
| F05 | 有本地路径 | 右键 → 生成中文字幕 | 入队成功提示；重复入队提示「已有任务，未重复添加」（与「入队失败」区分开） | P1 |
| F06 | 有数据 | 右键 → 修改信息 | 详情窗口**打开即编辑态**（无需再点一次编辑） | P0 |
| F07 | 有数据 | 右键 → 加入清单 | 清单对话框弹出，保存后侧栏清单计数刷新 | P1 |
| F08 | 有数据 | 右键 → 标签管理 | 弹窗预填现有标签，保存后就地更新该条 + 侧栏标签计数 | P1 |
| F09 | 已入库的片 | 右键 → 扩展功能 → 生成 NFO | **[缺陷 H1]** 应提示「NFO 已生成」且文件存在；恒提示「失败：未知错误」即缺陷复现 | P0 |
| F10 | 有数据 | 右键 → 扩展功能 → 复制路径 | 路径进剪贴板，成功提示 | P2 |
| F11 | 有本地文件 | 右键 → 打开所在位置 | 资源管理器定位；无文件时区分「缺图片」还是「缺视频」提示 | P1 |
| F12 | 有 WebUrl 的片 | 右键 → 打开网页 | 浏览器打开；URL 无效时 **[缺陷 M11]** 应提示，静默即缺陷复现 | P2 |
| F13 | 有本地文件 | 右键 → 复制文件 | 文件进剪贴板（可粘贴进资源管理器） | P2 |
| F14 | 有数据 | 右键 → 清空信息 → 确认 | **[缺陷 H2]** 写库失败应提示失败；恒提示「已清空信息」但数据未变即缺陷复现 | P0 |
| F15 | 有数据 | 右键 → 删除信息 → 确认 | 从库移除（不删源文件），列表刷新移除该条 | P0 |
| F16 | 有数据 | 右键 → 标记不需要同步 | 标记成功并就地更新（**不整表重取**，避免滚动弹回顶部） | P2 |
| F17 | 有本地路径 | 右键 → FFmpeg 五项（压缩/截断/截图/GIF/媒体信息） | 各项可用；无路径时明确提示「没有本地文件路径」 | P1 |
| F18 | 多选若干（含无路径的片） | 右键 → 压缩 | 只处理有路径的，并提示「已跳过 N 部」 | P2 |

### G. 批量操作

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| G01 | 有数据 | 点「批量选择」/ Ctrl+E | 进入编辑模式，出现选择条；退出时清空选中集 | P0 |
| G02 | 编辑模式 | 依次点全选 / 反选 / 选未同步 / 清空 | 选中集按语义变化，计数正确 | P0 |
| G03 | 勾选若干 | 点「同步」 | 弹出范围对话框（选中/本页未同步/全库），确认后入队并提示条数 | P0 |
| G04 | 编辑模式 | 选「全库未同步」并确认 | 按 `onlyMissing` 入队，提示条数 | P1 |
| G05 | 勾选若干 | 点「截图」 | 逐条提交截图任务，无路径的跳过并提示 | P1 |
| G06 | 勾选若干 | 点「打标」→ 输入标签 | **追加合并**到现有标签（不覆盖），逐条提示成功/失败计数 | P1 |
| G07 | 勾选**已有评分**的片 | 点「收藏」 | **[缺陷 H3]** 评分应保持不变；被改写为 4 即缺陷复现 | P0 |
| G08 | 勾选若干 | 点「移动」→ 选目录 → 确认 | 文件移动且库内 Path 更新；失败时 **[缺陷 M2]** 应提示，静默即缺陷复现 | P0 |
| G09 | 勾选若干 | 点「删除」→ 确认 | 仅从库移除，列表刷新 | P0 |
| G10 | 编辑模式、未勾选 | 看批量按钮 | 全部禁用（除选择类） | P1 |
| G11 | 跨页勾选 | 翻到下一页再勾选 | 选中集跨页保持 | P1 |
| G12 | 编辑模式 | 框选拖一片 | 批量勾选（Ctrl 追加 / Alt 排除 / Esc 取消） | P2 |

### H. 弹窗与浮层

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| H01 | 已选库 | 点「扫描新增」 | 打开配置对话框（站点/覆盖/预览/重试/上限） | P0 |
| H02 | 扫描启动 | 观察进度框 | 首帧进度不丢失（先订阅后发起），完成提示入队条数并跳任务面板 | P0 |
| H03 | 库中均已同步 | 扫描新增 | 提示「没有需要同步的影片」 | P1 |
| H04 | 扫描入队失败 | 观察 | 订阅被清理，不残留进度框 | P2 |
| H05 | 有清单 | 加入清单对话框保存 | 侧栏清单分组与计数刷新 | P1 |
| H06 | 有数据 | 标签管理保存 | 就地更新该条 + 侧栏计数 | P1 |
| H07 | 任意弹窗 | 点取消/关闭 | 不产生任何写操作 | P0 |
| H08 | 卡片悬停 | 打开卡片上的浮层/下拉 | 不闪烁、不被裁切（浮层上提容器层 + append-to-body） | P1 |

### I. 数据与外部联动

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| I01 | 多库 | 切换数据库 | 列表与统计按新库刷新，自动保证有默认 Tab | P0 |
| I02 | 已点过「标签：黑丝」 | 点顶部已存在的「全部视频」Tab | 筛选被重设为该 Tab 的作用域（**不残留黑丝**） | P0 |
| I03 | 动态 Tab（搜索结果） | 在 Tab 内改筛选后切走再切回 | 保留用户当前筛选（payload 为空的 Tab） | P1 |
| I04 | 有刮削任务 | 等待单条刮削完成 | 列表自动刷新，卡片显示新标题/封面（防抖 800ms） | P1 |
| I05 | 列表接口失败 | 观察内容区 | 显示**错误态**与真实原因（不是「库是空的」），「重试」可用 | P0 |
| I06 | 外接磁盘 | 拔出 U 盘 | 该盘影片自动隐藏 + 明确提示 + 侧栏计数更新 | P1 |
| I07 | 已隐藏 | 插回 U 盘 | 自动恢复并提示，分页重置 | P1 |
| I08 | 详情窗口打开 | 点演员名跳回主界面 | **[缺陷 H5]** 应显示该演员作品；若当前不在第 1 页则显示空列表即缺陷复现 | P0 |
| I09 | 详情窗口打开 | 点导演/系列/类型等 | 主界面按该分类精确筛选 | P1 |
| I10 | 发现栏目 | 点演员卡「全部作品」/ 榜单影片 | 跳转视频列表并按演员名/番号搜索 | P1 |

### J. 快捷键

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| J01 | 主界面 | Ctrl+F | **[缺陷 M4]** 搜索框聚焦并全选 | P1 |
| J02 | 主界面 | Ctrl+E | 切换批量选择模式 | P1 |
| J03 | 主界面 | F5 | 刷新库列表 + 视频列表，成功提示 | P1 |
| J04 | 编辑模式 | Esc | 退出编辑模式（不关 Tab） | P1 |
| J05 | 非编辑模式、有 Tab | Esc | 关闭当前选中 Tab（**不应误关最后一个/固定 Tab**） | P2 |

### K. 异常与边界

| ID | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|
| K01 | 断网/IPC 异常 | 切 Tab / 刷新 | 错误提示且不卡死（watcher 不被打死，后续 Tab 仍能刷新） | P0 |
| K02 | 纯浏览器环境（无 `window.api`） | 操作各功能 | 降级提示，不抛未捕获异常 | P1 |
| K03 | 大库（数千条） | 首屏 + 滚动 | 骨架屏 → 卡片；滚动持续追加（**[缺陷 M12]** 需重点验证） | P0 |
| K04 | 多个 Tab | 快速连续切换 | 并发令牌生效，最终显示当前 Tab 数据（不出现旧响应覆盖） | P1 |
| K05 | 空库 | 进入主界面 | 引导卡片，不报错 | P1 |
| K06 | 筛选无结果 | 观察空状态 | 说明是「该作用域/筛选无结果」，不是「库空」 | P1 |
| K07 | 删除后 | 观察列表与统计 | 条目移除、总数更新 | P1 |
| K08 | 无本地路径的片 | 播放 / 压缩 / 截断 / 截图 | 明确提示「没有本地文件路径」，不静默 | P1 |
| K09 | 清单 Tab 打开 | 删除该清单 | **[缺陷 L8]** 不应停留在按已删清单筛选的空列表 | P2 |
| K10 | 窗口缩放 | 拖窄主窗口 | 工具栏按容器查询降级为可预测的两行，不出现四行堆叠 | P2 |

---

### L. 修复复现用例（M5–M11，修复后应全绿）

> 对应第三节中危条目；修复后重跑以下 ID 应全部通过（不再复现缺陷）。

| ID | 对应 | 前置条件 | 操作步骤 | 预期结果 | 优先级 |
|---|---|---|---|---|---|
| L01 | M5 | 有若干「进行中」与「已完成」的压缩任务 | 看状态栏「压缩」chip 数字，点它 | 数字 = 进行中任务数（不含已完成），提示「共 N 个进行中的任务」且 N 与 chip 一致；任务全部完成后 chip 归 0 | P1 |
| L02 | M6 | 打开一个「演员列表」或「标签」Tab | 右键该 Tab → 刷新 | 演员/标签数据刷新；不应触发 videoStore 的无关刷新（网络面板无多余 IPC） | P1 |
| L03 | M7 | 已打开一个 Tab 右键菜单 | 不关菜单，直接在另一个 Tab 上右键 | 菜单应平滑切到新位置并停留（闪一下即消失即复现） | P2 |
| L04 | M8 | 侧栏「NAS 扫描」输入一个不可达路径（如 `\\不存在\video`） | 开始扫描 | 不再走「永远为假」的本地校验分支；由扫描任务自身报「路径不可访问/无法连接」 | P2 |
| L05 | M9 | 任意 | 看状态栏右侧 | 不再有「CPU x% / x MB」死段；主题切换按钮正常 | P2 |
| L06 | M10 | 选一部本地路径**已失效/被删**的影片 | 右键 → 用外部播放器打开 | 明确提示「无法用外部播放器打开：文件不存在或播放器未配置」（不再无任何反应） | P1 |
| L07 | M11 | 选一部 `WebUrl` **无效/为空**的影片 | 右键 → 打开网页 | URL 无效时提示「无法打开网页：URL 无效或系统未关联浏览器」；有效 URL 提示「已在浏览器打开」 | P2 |
| L08 | M4 | 勾选若干含无路径的影片 | 点「移动」→ 选目录 → 确认，且主进程返回一个「部分失败」结果 | 提示失败原因（如「已移动 X 个，失败 Y 个：…」），不静默 | P0 |

## 五、回归结论与建议

### 结论

- 主页面**骨架链路是通的**：MainView 经 `VideoGrid` 调用的 7 个方法（`getUnsyncedIds`/`selectAll`/`invert`/`selectUnsynced`/`clearSelection`/`batchScreenshot`）**全部已 `defineExpose`**，不存在「点了没反应」的静默空转；`EmptyState` 的 4 个出口、`StatusBar` 的两个入口均有监听；右键 23 项动作全部有对应 handler。
- **真正的问题集中在「返回值形状判错」和「入口不可达」**：6 项高危里，2 项是 IPC 返回 boolean 却按信封判 `.ok`（H1）或根本不判（H2），2 项是状态未重置导致空列表/无选中（H5、H4），1 项是数据被覆盖（H3），1 项是入口被 `v-if` 包死（H6）。
- 中危以**失败静默**（M2/M10/M11）与**订阅泄漏**（M3）为主，用户遇到问题时得不到任何反馈。

### 建议修复顺序

| 顺序 | 条目 | 理由 |
|---|---|---|
| 1 | H1、H2 | 改法最小（判返回值即可），但直接影响用户对「NFO / 清空信息」的信任 |
| 2 | H3 | 已有评分被覆盖属**数据丢失**，不可恢复 |
| 3 | H4、H5、H6 | 均表现为「点了之后一片空白 / 找不到入口」，用户无法自行绕开 |
| 4 | M1、M4 | 快捷键与多选是高频操作，失效体验差但可绕开 |
| 5 | M2、M3、M10、M11 | 失败静默与订阅泄漏，建议统一补判返回值 + 保存订阅句柄 |
| 6 | M5、M6、M7、M8、M9 | 计数口径 / 刷新对象 / 竞态 / 死 UI，建议一并收口 |
| 7 | L1–L17 | 死代码与文案，可随下轮清理 |

### 建议补的两条静态拦截

1. **IPC 返回值形状**：新增检查脚本，禁止对「契约声明为裸 boolean 的通道」判 `.ok` —— 本项目已出现过 `deleteInfo` / `exportByDataId` / `openWeb` 三处同类误判。
2. **事件订阅必须保存句柄**：禁止直接丢弃 `api.*.onXxx()` 的返回值（M3 即由此产生）。

---

> 本文档由静态审查生成，第四节约 100 条用例需人工在桌面端执行；
> 标注 **[缺陷]** 的用例用于复现第三节条目，修复后应重跑对应 ID 确认关闭。

---

## 修复记录（2026-11-01）

渲染层 `vue-tsc --noEmit` 通过（exit=0）。以下为已落地的修复，[缺陷] 用例修复后可重跑对应 ID 关闭。

### 高危（6/6 已修复）

| 条目 | 文件:行 | 修复内容 |
|---|---|---|
| H1 | `src/components/video/VideoCard.vue:716` | `nfo.exportByDataId` 契约返回裸 `boolean`（api-contract.ts:789），原代码判 `r?.ok`（恒 undefined）导致文件写出也报失败；改为直接判 `ok`。 |
| H2 | `src/components/video/VideoCard.vue:684` | `ctxClearInfo` 原来未 await、未判返回值即提示成功；改为 `await api.video.update` 并判 `r?.ok`，失败提示「清空信息失败」，成功才 emit `scraped` 刷新。 |
| H3 | `src/views/MainView.vue:822` | 批量收藏原无条件写 `Grade:4`，与单条收藏「无评分才补 4」口径矛盾，覆盖已有评分；改为仅当当前无评分（`!cur?.Grade`）时补 `Grade:4`，否则不带 Grade 字段。 |
| H4 | `src/stores/app.store.ts:194` | `closeLeftTabs`/`closeRightTabs` 重排数组后既不更新 `currentTabIndex` 也不重算 `selected`，导致无选中 Tab → 内容区空白；新增 `applyReorderedTabs(next, anchor)`，优先保留原选中、否则选中 anchor、否则首个，全清则清空并显示欢迎页。 |
| H5 | `src/views/MainView.vue:948` | `onChooseActor` 清筛选但漏 `page=1` 重置（对比 `onSelectClassify:1015` 有），导致停在第 N 页、结果仅一页时列表空白；补 `videoStore.filters.page = 1`。 |
| H6 | `src/components/layout/SideBar.vue:60` | 「我的清单」标题与 `+` 新建按钮被 `v-if="listItems.length"` 包裹，空清单时整块不渲染、无法创建第一个清单；将标题与 `+` 移出 `v-if`，仅列表项在无清单时不渲染。 |

### 中危（M1–M4 已修复，见上轮）

| 条目 | 文件:行 | 修复内容 |
|---|---|---|
| M1 | `src/components/video/VideoCard.vue:466` | `el-checkbox` 的 `@change` 载荷是布尔值而非鼠标事件，`e?.shiftKey` 恒 undefined，直接点勾选框无法 Shift 区间多选；改为在 label 的 `@mousedown` 记录 `lastCheckboxShift`，`onCheckedChange` 读取该 ref。 |
| M2 | `src/views/MainView.vue:1136` | 刮削写库刷新订阅 `api.scrape.onInfoSaved(...)` 返回值被丢弃（契约返回卸载函数），组件重挂载会重复订阅；补 `infoSavedUnsub` 声明、赋值与 `onBeforeUnmount` 清理。 |
| M3 | `src/views/MainView.vue:1079` | `Ctrl+F` 聚焦搜索框用了已不存在的 `.searchbar` 类选择器，永远找不到元素；改为真实输入框类 `.kw-input .el-input__inner`。 |
| M4 | `src/views/MainView.vue:918` | 批量移动在整体失败时（`r.ok=false` 且 `r.data` 为空）误报「已移动 0 个文件」成功；改为先判 `r?.ok`，失败提示错误并可退出。 |

### 中危（M5–M11 已修复，本轮 2026-11-01）

| 条目 | 文件:行 | 修复内容 |
|---|---|---|
| M5 | `src/views/MainView.vue:190-193` | 状态栏任务计数原用 `taskStore.countByKind`（含已完成/失败），而点击提示用 `activeCountByKind`（仅进行中），导致「压缩 2」却弹「无进行中的任务」且计数不随任务结束回落；统一改为 `activeCountByKind`，使 chip 数字与点击提示口径一致并随任务结束归零。 |
| M6 | `src/components/layout/TabBar.vue:107` | 右键「刷新」原无条件 `videoStore.loadList()`，对演员/标签/发现/任务 Tab 刷了无关列表还多一次 IPC；改为仅当 `tab.type === 'GeoVideo'` 时才刷新视频列表。 |
| M7 | `src/components/layout/TabBar.vue:118-123` | 二次右键菜单 50ms 后被自关：原每次右键注册 `{once:true}` 的 `mousedown` 监听，下一右键的右键 `mousedown` 先触发旧监听排了 50ms 定时器把刚打开的菜单关掉；改为保存监听句柄、右键时先移除残留、并对 `button===2` 直接忽略，并加 `onBeforeUnmount` 清理。 |
| M8 | `src/components/layout/SideBar.vue:521-533` | NAS 路径校验分支恒不执行：`(api as any)?.path?.exists` 契约与 preload 均无此命名空间，`api.path` 恒 undefined；删除这段永远走不到的死分支（含 `as any` 转型），直接交给扫描任务自身报错。 |
| M9 | `src/components/layout/StatusBar.vue` | CPU/内存 UI 段（`cpuPct`/`memMb`）因 `MainView` 从未传入且无采集源（契约无 `resource.cpu/mem`）而恒不显示，属死代码；移除该段 UI、对应 `cpuColor` 计算、`cpuPct`/`memMb` props 及响应式规则，避免误导。若要恢复需先新增资源监控 IPC。 |
| M10 | `src/components/video/VideoCard.vue:491-495` | 外部播放器打开失败无反馈：`player.playExternal()` 的布尔返回值被丢弃（内部 `catch` 吞掉失败）；改为 `await` 并判返回值，失败时 `ElMessage.error`，无 `window.api` 时降级提示「演示」。 |
| M11 | `src/components/video/VideoCard.vue:644-653` | 打开网页无反馈：`api.videoOps.openWeb(url)` 契约返回裸 `boolean`，原未 await、未判值；改为 `await` 并判值，成功提示「已在浏览器打开」、失败提示原因。 |

### 本轮扩展扫描（主页面 5 个弹窗 + 全仓两件反模式）

- **主页面弹窗**：`ScanDialog` / `ScanProgressDialog` / `BatchSyncDialog` / `CustomListDialog` / `LabelManageDialog` 全部审查——均正确走 `{ok,data}` 信封或 `runAction`，未发现新的高/中危缺陷。`ScanProgressDialog.finish()` 对 `scan:complete` 的 `{ok, result}` 扁平载荷（`result.syncedQueued` 等）读取正确；`CustomListDialog`/`LabelManageDialog` 均已逐一判 `r.ok`，无静默失败。
- **裸 boolean IPC 反模式全仓扫描**：除已修复的 VideoCard 7 处外，全仓仅剩 3 处「返回值被丢弃」属同类但**不在主页面范围**，列为低危观察项（不本轮修）：
  - `src/utils/open-external.ts:17` `void api.videoOps.openWeb(u)`（外部/发现页链接，fire-and-forget）
  - `src/components/dialog/DuplicatesDialog.vue:172` `await api.videoOps.deleteInfo(...)` 布尔返回值未判（重复项清理循环内）
  - `src/views/DetailsView.vue:1277` `api.videoOps.openPath(0, ...)` 未 await/未判（详情页「打开所在位置」）
  - 注：`PlayerView.vue:886` 的 `runAction(() => api.player.playExternal(...))` **不是 bug**——`api-contract.ts:647` 声明 `playExternal` 返回 `IpcResult<boolean>`（信封），runAction 正确解包。
- **事件订阅句柄反模式扫描**：`api.*.onXxx()` 返回值现已全部保存并清理（含 M3 补的 `infoSavedUnsub`）；主进程 `task.store.ts:405-424`、各 View 的 `unsub*`、`onBeforeUnmount` 均到位，无残留泄漏。

> 仍待运行时确认：M12（VideoGrid 增量挂载时序，沙箱无法启动 Electron，需真机滚动大库验证 C05/K03）；L1–L17 死代码随下轮清理。
