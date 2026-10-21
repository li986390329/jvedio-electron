# Jvedio-Electron 架构优化分析

> 扫描时间：2026-10-19 · 范围：`electron/**/*.ts`（118 文件 / 31,034 行）、`src/**/*.{ts,vue}`（34,388 行）
> 方法：静态扫描 + 依赖图 + 交叉引用统计。所有结论均带 `file:line`，可复核。

---

## 一、健康度速览

| 维度 | 现状 | 评价 |
|---|---|---|
| 分层 | services / task / db(repositories) / ipc 四层，方向基本单向 | 🟢 良好 |
| 依赖环 | ~~7 个~~ **0 个**（2026-10-20 抽 `crawlers/contract.ts` 打破） | 🟢 已清除 |
| IPC 契约 | 224 通道 → **单一真源 `electron/shared/api-contract.ts`**，双向 `satisfies` 校验 | 🟢 已收口 |
| 错误处理 | 218 个 handler 全量走 `ipcHandle()`，异常一律归一为 `{ok:false,error}` | 🟢 已收敛 |
| 复用度 | 格式化收口为 1 份、媒体扩展名收口为 1 份；图片降级 9 处、进程执行 10 处、目录遍历 8 处 | 🟠 重复 |
| 单文件体积 | 主进程 6 个 >1000 行；渲染层 3 个 >1600 行；`createWindow()` 单函数 627 行 | 🟠 偏大 |
| 自动化测试 | `*.test.ts` 仍为 0；新增 2 个**可复跑的一致性检查**（`npm run check:channels` / `check:media`），共 84 条断言 | 🟠 有雏形 |

### 已落地（2026-10-19 当晚）

| 项 | 内容 | 验证 |
|---|---|---|
| S0-1 | 新建 `src/utils/format.ts`，8 份 formatBytes / 4 份秒→时钟 / 3 份 formatDate 收口成 11 个纯函数；删掉 `video.utils` 里零调用的 `formatBytes`/`formatDuration` | 旧实现 vs 新实现逐输入对照 **64/64**；顺带修掉 `initials` 用 `slice(0,1)` 切碎 emoji 代理对的 bug |
| S0-2 | 删 `http-client` 零调用的扩展名集合与 `isVideoFile/isImageFile` | tsc 全绿 |
| S0-3 | `httpsText` 改为 `HttpClient.post`；`oneNetRequest` 补 `Content-Length` | 打桩 `electron.net` 沙箱 **14/14** |
| S0-4 | ffmpeg 路径改由服务自己读配置（修「没开设置页就静默忽略自定义路径」） | 依赖图复查：仍 7 环，未新增 |
| S1-部分 | `ipc-utils` 新增 `ipcHandle()`，**218 个 handler 全量迁移**（含 `main.ts` 内联的 23 个） | 沙箱 **12/12**；`vue-tsc` + `tsc -p tsconfig.electron.json` 全绿 |

> `ipcHandle` 的关键是**成功路径原样透传**，只把异常归一化成 `{ok:false,error}`
> —— 若像 `ipcOk` 那样套一层，218 个已返回 `{ok:true,data}` 的通道会变成
> `{ok:true,data:{ok:true}}`，渲染层的 `r.ok` 判断会全部失效。

### 已落地（2026-10-20）

| 项 | 内容 | 验证 |
|---|---|---|
| 功能补全 | `PICTURE_EXT` 补 **webp / tif / tiff**（相对 C# 仅此三项），并把散在三处的扩展名集合收口为 `electron/utils/media-extensions.ts` | 与 C# `ScanTask.cs` 逐项比对 + 双集合一致性，**42/42** |
| 收口线 1 | `useApi()` 不再是 `any`，返回 `ApiContract`；`preload` 对象加 `satisfies ApiContract`；`vite-env.d.ts` 只保留 `Window.api` 挂接 + 旧路径转出 | 双端 tsc 全绿；一次性暴露并修掉 8 处契约漂移 |
| 收口线 2 | 新 `electron/shared/api-contract.ts`（739 行）成为唯一契约；preload 的订阅型回调载荷改为**从契约取**（`ListenerArg<'javdb','onViewEvent'>`） | 同上 |
| 解环 | 新 `electron/crawlers/contract.ts`（零依赖）承载 `WebType`/`CrawlerHeader`/`CrawlerResult`/`ActorCrawlResult`/`CrawlerPlugin`/`BatchProgress`；`crawler-service` 改为「引用 + 原样转出」 | 依赖环 **7 → 0**；插件注册表沙箱 **38/38** |
| 回归防线 | 新增 `scripts/check-ipc-channels.cjs`（240 通道双向一致）与 `check-media-extensions.cjs`（42 断言），注册为 `npm run check:channels` / `check:media` | 当前全绿 |

#### 契约统一后挖出的真 Bug（此前被「契约两份 + useApi 返回 any」双重掩盖）

| # | 位置 | 症状 | 处理 |
|---|---|---|---|
| 1 | `SyncPanel.vue:66` → `api.scrape.setConcurrency` | preload **从未暴露**该方法，而设置页一直在调；异常被 `.catch(() => {})` 吞掉 → 用户改并发度**从未生效** | preload 补暴露（`scrape:setConcurrency` handler 早就在） |
| 2 | `VideoCard.vue:575` `scrape.start({ force })` | 服务端只认 `overrideInfo`，`force` 被忽略 → 「强制重新刮削」无效 | 改传 `overrideInfo` |
| 3 | `VideoCompressPanel.vue:333` `openFile({ properties })` | 该 handler 无此入参，传了也没用 | 删除无效入参 |
| 4 | 契约 vs 实现 | `resource` 整个命名空间、`video.setHideSync`、`task.remove`、`videoOps.copyFile/copyPath/openImageFolder`、`subtitle.pickFiles/translateFiles` 等 **12 个方法**在实现里有、契约里失踪 | 补进契约 |
| 5 | `window.onDetailsNavigate` | 契约写 `(id) => void`，实际主进程会发 `{ id, edit: true }`（`main.ts:663`）→ 照契约写代码会在「带 edit 的跳转」上把对象当 id 用 | 契约改为联合载荷 |

> 这几类问题在 `any` 之下**全部不可见**。把它们一次性排掉，是这次收口最大的实际收益。

---

## 二、发现清单（按重构收益排序）

### P0-1 · IPC 错误语义双轨，统一信封工具被架空

**证据**
- `electron/utils/ipc-utils.ts` 已提供 `ipcOk()` / `ipcErr()` / `safeSerialize()`。
- 实际使用：`ipcOk` **6 次**、`ipcErr` **15 次**；而手写 `ok: true` **183 处**、`ok: false` **265 处**。
- 扫描 193 个 `ipcMain.handle`：**42 个无 try/catch**、**56 个没有失败分支**。

**影响**：异常时一部分通道返回 `{ok:false,error}`，另一部分直接让 `invoke` reject（如 `actor:sync`、`actor:get`、`mpv:play`、`nfo:parseFile`、`discovery:actorAvatar`）。渲染层必须同时写 `.catch()` 和 `if(!res?.ok)` 两套兜底，任何一处漏写就是静默失败——这与既有笔记「ok=false 时很多调用方静默清空」是同一个根因的上下游。

**建议**：给 `ipc-utils.ts` 增加注册包装器，统一收敛：

```ts
export function handle<T>(ipcMain: IpcMain, ch: string, fn: (e: any, ...a: any[]) => Promise<T> | T) {
  ipcMain.handle(ch, async (e, ...a) => {
    try { return ipcOk(await fn(e, ...a)) }
    catch (err) { return ipcErr(err) }
  })
}
```

逐步把手写分支替换为 `handle()`。**影响面**：`electron/ipc/*.ts` 24 个文件 + `main.ts`，可逐文件增量推进，无 UI 变更。

---

### ✅ P0-2 · API 契约三处手工维护（**已解决 2026-10-20**）

**原证据**
- `electron/preload.ts`（739 行）内含 **243 个通道字符串**，`const api = {...}` **无 `satisfies` / 类型标注**。
- `src/vite-env.d.ts`（728 行）手写声明 **约 192 个方法键**，与 preload 的 243 个不一一对应。
- 二者之间没有任何强制同步机制：preload 新增通道而 `vite-env.d.ts` 漏声明 → 编译不报错，运行时 `api.xxx` 为 `undefined`。

**更严重的一层**：`src/composables/use-api.ts` 里 `const raw = (window as any).api` → **`useApi()` 返回 `any`**。也就是说那 728 行手写类型根本没进渲染层，整个渲染侧的 IPC 调用处在完全裸奔状态。这是所有遗漏能长期存活的根本原因。

**已落地**
1. 新 `electron/shared/api-contract.ts`：契约唯一真源（30 个命名空间 / 240 个通道）。
2. `preload.ts`：`const api = {...} satisfies ApiContract` —— 少实现 / 拼错方法名 = 编译错误。
   - 坑：`satisfies` 写在 `exposeInMainWorld('api', {...} satisfies ...)` 的实参位时，TS 会把嵌套层的 excess-property 误报成"不存在于 ApiContract"（`contextBridge.exposeInMainWorld` 的第二参是 `any`，干扰了推断）。改成先 `const api = {...} satisfies ApiContract` 再传入即可正常报错。
3. `useApi(): { api: ApiContract; hasApi: boolean }` —— 渲染层终于有类型。
4. `vite-env.d.ts` 728 行 → 44 行（只留 `*.vue` 声明、`Window.api` 挂接、旧路径 `export type {...}` 兼容转出）。
5. 订阅型回调的载荷类型改为**反向引用契约**（`ListenerArg<'namespace','method'>`），杜绝第二次漂移。

**代价与收获**：补全过程中暴露并修掉 8 处漂移 + 3 个真 Bug（见开头「契约统一后挖出的真 Bug」表）。

---

### ✅ P0-3 · 爬虫区循环依赖（**已解决 2026-10-20**）

**原证据**（依赖图 DFS，118 文件 / 361 条边）

```
crawlers/bus.plugin → services/crawler-service → crawlers/index → crawlers/bus.plugin
services/crawler-service → crawlers/index → crawlers/{db,fc2,library,r18}.plugin → services/crawler-service
services/crawler-service → crawlers/index → r18.plugin → services/r18/index → services/r18/mapper → services/crawler-service
```

**影响**：插件 ↔ 容器互相 import，模块初始化顺序敏感；任何一边改成同步副作用就会变成 `undefined` 运行时错误（这类 bug 极难复现）。

**已落地**：新 `electron/crawlers/contract.ts`（零依赖，仅类型）承载 `WebType` / `CrawlerHeader` / `CrawlerResult` / `ActorCrawlResult` / `CrawlerPlugin` / `BatchProgress`。
- `crawlers/*.plugin.ts` 与 `crawlers/index.ts` 改为 `from './contract'`
- `crawler-service.ts` 改为 `import type {...} from '../crawlers/contract'` 并 `export type {...}` **原样转出** —— 外部 `import type { WebType } from './crawler-service'` 的写法不受影响，不需要改调用方
- 依赖图复查：**7 环 → 0 环**（121 文件）

**验证**：
- `tsc -p tsconfig.electron.json` + `vue-tsc` 全绿
- 插件注册表沙箱（esbuild 打包 + electron 打桩）**38/38**：5 个插件顺序/类型、契约方法齐全、`isAvailable` 空值拒绝与正常番号放行正常，确认解环没把注册表跑空
- `vite build` 冒烟通过

---

### P1-1 · 进程执行层有 10 份各自实现

**证据**
| 实现 | 位置 |
|---|---|
| `execFile`（Promise 化，maxBuffer 10MB） | `ffmpeg-service.ts:58` |
| `execFile`（**第二份**，maxBuffer 32MB） | `subtitle-service.ts:337` |
| `probeExecutable`（spawn + 8s timeout） | `ffmpeg-service.ts:74` |
| `createProgressParser` | `ffmpeg-service.ts:382` |
| `compress()` 内联 `runOnce` | `ffmpeg-service.ts:973–1028` |
| `runWithProgress` | `ffmpeg-service.ts:1052–1143` |
| `runWhisper`（双流按行 + 正则） | `subtitle-service.ts:448–519` |
| `spawnSync(--help)` + 正则 | `subtitle-engine.ts:194` |
| `execFileSync` python 探测 | `subtitle-engine.ts:409/716` |
| `spawn` mpv / 外部播放器 | `mpv-service.ts:132`、`video-service.ts:28` |

**最明确的重复**：`runOnce`（973–1028）与 `runWithProgress`（1052–1143）近乎逐行同构——同样的 `-progress pipe:1 -nostats`、同样的 400ms `setInterval` 轮询取消 + `SIGKILL`、同样的 stderr 截断 8000、同样的百分比钳制（:1007 vs :1121）。`compress()` 可直接复用 `runWithProgress`。

**建议**：抽 `electron/utils/process-runner.ts`（`exec()` / `spawnWithProgress()` / `parseProgress()` / 取消 / stderr 截断 / 看门狗），各服务复用。**净减约 350 行**，并统一「取消后进程是否真被 kill」这一语义（当前 10 处行为不一致）。

**影响面**：8 个文件。

---

### P1-2 · trim / compress 两个 manager 约 250 行同构复制 + 同层横向依赖

**证据**（`electron/services/task/`）

| 逻辑 | compress-manager | trim-manager |
|---|---|---|
| `tempOutputFor` | :65 | :67 |
| `fallbackTempFor` | :90 | :90 |
| `isBusyError` | :196 | :109（**完全相同**） |
| `prepareTemp` | :232 | :147（**逐行相同**） |
| `tryReuseTemp` / `markTempReady` / `clearTempMarker` | :260/:284/:303 | :165/:189/:207 |
| `isCanceled` | :526 | :479（**完全相同**） |

横向依赖：`trim-manager.ts:18` 从 `./compress-manager` 导入 `formatBytes/isOutputWriteError/placeFile/placeFileAsync`；`download-manager.ts:9` 也从 `./compress-manager` 导入 `formatBytes`。这些都是通用文件工具，堵在任务模块之间。

**建议**：抽 `task/file-pipeline.ts`（临时文件命名/续作标记/落盘/容量格式化）+ `utils/file-utils.ts`（`formatBytes`/`placeFile`/`isBusyError`）。

**影响面**：3 个文件（+ 工具类调用方）。

---

### P1-3 · `scan-service.ts`（1263 行）混入了非扫描业务

**证据**
| 行区间 | 职责 | 与「扫描入库」的关系 |
|---|---|---|
| 98–310 | 目录遍历 + 分段识别 | ✅ 本职 |
| **312–652** | 扫描目录历史 CRUD、查重分组、本地文件校验 | ❌ 属于设置页 + 重复检测 |
| 654–959 | 去重入库 | ✅ |
| **961–1055** | 刮削队列筛选 | ❌ |
| 1166–1210 | `run()` 七阶段编排 | ⚠️ 与 `task/scan-manager.ts:119–247` 重复（**:1165 注释中作者已自认「实际应由 scanManager.start 驱动」**） |

另：`scan-service.ts` 类内 **约 25 处裸 SQL** 绕过 repository（:319,342,463,487,535,603,634,928…）。

**建议**：拆出 `scan-folder-store.ts`（312–652）+ `scrape-queue.ts`（961–1055），删掉 `run()` 的重复编排。文件可降至约 600 行。

**影响面**：`scan-service.ts`、`ipc/scan.ipc.ts`（9 处调用）、`task/scan-manager.ts`、`auto-scan-scheduler.ts`。

---

### P1-4 · 渲染层错误处理样板：34 + 85 + 178

**证据**
- `!res?.ok` 显式判断 **34 处**（`MainView.vue:762/887`、`DetailsView.vue:804/939/970/1187/1273`、`ActorView.vue:562/937/1043`、`ResourcePathsPanel.vue:180/222/239/259/274`、`ScanSourcePanel.vue:322/341/745`…）
- `catch` 块 106 处，其中 **85 处紧跟 `ElMessage.error`**
- `ElMessage.error` 全库 **178 次**

**建议**：`useAsyncAction()`（统一 loading / 成功提示 / 失败提示 / 并发令牌），配合 P0-1 之后错误语义就只有一条路径。

**影响面**：45+ 个 `.vue`，纯替换、零 UI 变更，可分批推进。

---

### ✅ P1-5 · 格式化函数 8 份（**已收口 2026-10-19** → `src/utils/format.ts`）

**证据**
- 公共 `src/utils/video.utils.ts:119 formatBytes` / `:128 formatDuration` —— **全项目零调用（死代码）**
- 私有重复：`formatSize` ×4（`DetailsView.vue:675`、`EditView.vue:221`、`CompressDialog.vue:225`、`VideoCompressPanel.vue:348`）、`fmtSize`（`ResourcePathsPanel.vue:162`）、`formatBytes`（`DuplicatesDialog.vue:129`）
- 秒→时分秒 3 份：`PlayerView.vue:426 dur`、`VideoPlayer.vue:422 fmt`、`VideoCard.vue:299 fmt`；外加 `VideoGrid.vue:580`、`TaskPanelPlaceholder.vue:333` 两处内联
- `formatDate` 两份（`DetailsView.vue:667`、`VideoCard.vue:397`，实现有细微差异）

**建议**：建 `src/utils/format.ts` 收口，删掉 `video.utils.ts` 里的死实现。

**影响面**：12 个文件，回归风险最低，建议**第一个动手**。

---

### P2-1 · 图片降级链 9 处、三态块 11 处、右键菜单 3 套

**证据**
- 降级链：`VideoCard.vue:338`、`DetailsView.vue:1004`、`VideoDetailPanel.vue:420/429/434/477/482`（5 个 broken Map）、`ActorView.vue:679`、`ActorRankingPanel.vue:101`、`ActorWorksPanel.vue:34/147`、`BestRatedPanel.vue:88`、`ImageViewerView.vue:34`
- 三态：`VideoGrid.vue:10`、`ActorView.vue:76`、`BestRatedPanel.vue:53`、`ActorRankingPanel.vue:65`、`ActorWorksPanel.vue:124`、`JavDbPanel.vue:25`、`LabelBrowser.vue:105`…（配套 `.skeleton` CSS 也各写一份）
- 右键菜单：`VideoContextMenu.vue`（独立组件）vs `ActorView.vue:870–914`（自建）vs `PlayerView.vue:349–401`（自建）

**建议**：`<StateBlock>` 三态容器 + `useImageFallback()` 降级 hook + 统一 `useContextMenu()`。

---

### P2-2 · store 状态重复：`currentDbId` 存在双真源

**证据**：`app.store.ts:40 currentDbId` 与 `database.store.ts:31 currentDbId` 各存一份，`databases` 列表同样双份（:41 / :30）。`ActorView.vue:608` 因此要写 `appStore.currentDbId || dbStore.currentDbId || 0` 兜底。5 个 store 各写一遍 `loading`。

**建议**：以 `database.store` 为唯一真源，`app.store` 改为 getter 代理。

---

### P2-3 · `main.ts` 的 `createWindow()` 是 627 行神函数

**证据**：`createWindow()` 位于 `main.ts:339–966`。内部同时：创建主窗口 + 内联注册 **26 个** `window:*` / `app:*` / `drive:*` handler（:88–581）+ 创建详情窗（:332–393）+ 创建播放窗（:421–497）+ 窗口拖拽/缩放 handler（:498–581）。

**建议**：拆 `electron/ipc/window.ipc.ts`（把 26 个内联 handler 迁出，与其余 198 个统一注册方式）+ `windows/detail-window.ts` / `windows/player-window.ts`。

---

### P2-4 · 死代码与遗留

- ~~`utils/http-client.ts:604–623`：`VIDEO_EXTENSIONS` / `IMAGE_EXTENSIONS` / `isVideoFile` / `isImageFile` 全项目零调用~~
  **已删**；图片集合的差异（7 项 vs 10 项）已在 `media-extensions.ts` 里并成一份（保留 webp/tif/tiff）。
- `db/repositories/` 下 **9 个 repo 只有 barrel 导出、无实例化点**：Association / Comic / CommonImage / Game / Label / Magnet / Picture / SearchHistory / Translation（C# 版多 DataType 遗留）。
- 主进程 **38 个零引用导出**（含 `utils/hash.ts` 的 `md5Buffer`/`md5String`、`types/enums.ts` 6 个枚举、`ffmpeg-service.ts` 的 `SPEED_LABELS`/`HW_VENDOR_LABEL`）。注：`services/actor/sites/*` 的**类**在用（`index.ts:22–29` 注册），只是同名小写单例别名无人引用。
- ~~`config-service.ts:41 FFmpegConfig.Path` 与 `:268 CompressConfig.FFmpegPath` 双字段只有一处消费~~
  **勘误**：两个字段其实都消费了（`ffmpeg.ipc.ts:77–78`，压缩页优先、下载页兜底）。
  真正的问题是**这段注入只在 `ffmpeg:check` 里执行**，而 `setFFmpegPath()` 全项目只有这一个调用点 ——
  用户配了自定义 ffmpeg 却没打开过设置页（直接去压缩/截图/生成字幕）时，配置被静默忽略、退回系统 ffmpeg。
  **处理（已完成）**：优先级判断收进 `ffmpeg-service.resolveConfiguredFfmpegPath()`，
  服务在 `resolveExecutables()` 首次探测时自己读配置；ipc 层只保留「设置页改完立即生效」的显式覆盖。

---

### P2-5 · `httpsText` 自建请求栈（~~绕过代理~~ 已核实为误判）

> **勘误**：初版报告写「绕过 HttpClient 代理 → 在线翻译不走代理」，**该判断是错的**。
> `configureNetProxy()` 在 `main.ts:979` 把代理应用到 `session.defaultSession` 这一**会话级**对象，
> 裸 `net.request` 同样走这个会话，所以代理是生效的。不能凭「没调用 HttpClient」就断定不走代理。

**实际问题只剩两条**：
1. 与 `oneNetRequest`/`netFetch` 重复实现了一遍（超时、分块拼接、错误包装），且**没有重试**——翻译端点偶发 5xx 就直接失败。
2. 它显式补了 `Content-Length`，而共享层 `oneNetRequest` 没有。这个差异被原注释记为「POST 不带 Content-Length 会被 Electron 丢 body」，说明这是必要处理，只是只在一处做了。

**处理（已完成）**：`HttpClient` 新增 `post()`（文本 POST，与 `get` 对称），`oneNetRequest` 补上按 `Buffer.byteLength` 计算的 `Content-Length`（调用方已给则不覆盖），`httpsText` 退化为 `HttpClient.post` 的薄封装。顺带删掉 `subtitle-service` 里从未使用的 `import { app, net }`。

---

## 三、重构路线图

| 阶段 | 内容 | 状态 |
|---|---|---|
| **S0 速赢** | `src/utils/format.ts` 收口格式化；删 `http-client` 死扩展名；`httpsText` 走 HttpClient；ffmpeg 配置优先级收进服务 | ✅ 已完成（64/64 + 14/14） |
| **S1 契约** | `api-contract.ts` + preload `satisfies` + `useApi` 去 any + `ipcHandle()` 218 通道 | ✅ 已完成（顺带修 3 个真 Bug） |
| **S2 解环** | `crawlers/contract.ts` + 注册表 | ✅ 已完成（7 环 → 0，38/38） |
| **S3 主进程去重** | `utils/process-runner.ts`；`task/file-pipeline.ts`；拆分 `scan-service` | ⬜ 待做（2 天，中风险） |
| **S4 渲染层收敛** | `useAsyncAction`、`useImageFallback`、`<StateBlock>`、`useContextMenu`；store 真源归一 | ⬜ 待做（2–3 天，中风险） |
| **S5 补测试网** | 每抽一个模块补一组沙箱断言 | 🟡 进行中：`scripts/check-ipc-channels.cjs` / `check-media-extensions.cjs` 已可作为回归网跑；**`*.test.ts` 仍为 0**，缺单测框架，建议引入 vitest |

**下一步建议的顺序**：先 S3 的 `process-runner.ts`（10 份进程执行去重，收益最大且纯内部重构），再抽 P1-4 的渲染层样板（此时 `useApi` 已有类型，抽 `useAsyncAction` 的签名能落到实处）。

> 注意 execution order：S3/S4 每一处抽取后，务必先用已有的两个 check 脚本 + 双端 tsc 兜一遍再继续。

---

## 四、暂不建议动的部分

| 对象 | 理由 |
|---|---|
| `subtitle-engine.ts` 与 `subtitle-service.ts` 合并 | 二者是**清晰的上下游单向分层**（engine = 引擎供给，service = 流水线编排，service:23–25 单向 import engine），不该合并。只需把 engine 内嵌的 ~470 行 Python（:425–666、:808–894，占文件 44%）外置为 `resources/*.py`。 |
| `base-manager.ts` | 职责单一（任务生命周期 + 持久化），无 DB、无 electron、无业务，设计良好。 |
| `src/styles/*` | `main.css:1–12` 已用 `@import` 统一收敛（variables / theme / design-system / settings / overlay），无遗漏。 |
| `use-player.ts` 播放入口 | 已是唯一收口，无需改动。 |
