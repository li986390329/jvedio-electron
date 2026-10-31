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
| 复用度 | 格式化 / 媒体扩展名 / 进程执行 / 任务产物协议 / 硬件编码展示名 / 右键菜单定位 / 图片降级 / **三态块 / 选项表 / SQL 作用域 / 目录递归遍历 / 扫描入库去重 / 异步样板（已清零，棘轮钉在 0）** 均已收口为 1 份；剩 `readdirSync` 单层读取 15 处（语义各异，不宜强合） | 🟢 基本已清 |
| 单文件体积 | 主进程 5 个 >1000 行（`scan-service` 已 1255 → 938）；渲染层 3 个 >1600 行；`createWindow()` 单函数 627 行 | 🟠 偏大 |
| 死代码 | 主进程零引用导出 37 → **0**（删 19 个，另外 18 个复查后确认在用）；渲染层 24 个纳入扫描后 → 13。**白名单外 0 个**，新增死导出会被 `check:dead` 拦下 | 🟢 已清 |
| 自动化测试 | `*.test.ts` 仍为 0；**10 个可复跑检查**（`check:channels` 42 / `check:media` 58 / `check:labels` 28 / `check:sqlscope` 11 / `check:dirwalk` 10 / `check:scanimport` 27 / `check:composables` 22 / `check:asyncstyle` 3 / `check:dead` 白名单 + `typecheck:main`）合计 159 条断言；重构期另用「改造前后同脚本对照」（累计 43 + 10 + 19 项全等） | 🟠 有雏形 |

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

### 已落地（2026-10-21 ~ 10-22，S3）

| 项 | 内容 | 验证 |
|---|---|---|
| S3-1 | 新建 `electron/utils/process-runner.ts`，收口 10 份进程执行实现（详见 P1-1） | process-runner 断言 **27/27**；ffmpeg 前后对照 **13/13**；subtitle 对照 **11/11 + 1 项有意改进** |
| S3-2 | 新建 `electron/services/task/file-artifact.ts`（任务产物协议）+ `electron/utils/format.ts`（主进程体积格式化），解除 trim/download → compress 的横向依赖（详见 P1-2） | file-artifact 断言 **16/16**；trim/compress 前后对照 **7/7** |
| S3-3 | 拆 `scan-service.ts`：**1255 → 938 行**，目录历史 → `scan-folder-store.ts`、查重与本地校验 → `scan-duplicate-store.ts`，类上保留同名委托、调用方零改动（详见 P1-3） | 真库副本前后对照 **12/12** |

> **本批的验证方法**：项目仍是 0 个 `*.test.ts`，所以每次重构都用「`git archive HEAD` 导出改造前版本 → 同一份脚本跑两个 bundle → 逐字段 diff」代替单测。
> 本批累计 **43 项逐字段全等 + 1 项有意改进**（`detectGpuBackend` 的错误提示），另有 43 条独立断言。
> 全批 `tsc -p tsconfig.electron.json`、`vue-tsc --noEmit`、`check:channels`、`check:media`、`vite build` 均通过。

### 已落地（2026-10-23，S4 第二批 + 补漏）

| 项 | 内容 | 验证 |
|---|---|---|
| **P2-2 store 单一真源** | `app.store` 的 `currentDbId` / `databases` 改为**可写 computed 转发**到 `database.store`，真身只剩一份。清掉 4 处 `appStore.databases = dbStore.databases` 自我赋值与 11 处 `appStore.currentDbId \|\| dbStore.currentDbId` 兜底 | `check:composables` **6/6**；双端 tsc 全绿 |
| **P2-6 展示名四份漂移** | 新建 `electron/shared/hw-labels.ts`（零依赖，主渲共用），收口 `HwVendor` / `SpeedTier` 类型与 3 张中文名表。`ffmpeg-service` 改为「先 import 再 re-export」，调用方零改动 | `check:labels` **18/18**（含文案冻结，确保可见文字一字未变） |
| **P2-1 右键菜单** | 新建 `src/composables/use-context-menu.ts`，ActorView / PlayerView 两套自建实现改为引用。ActorView 原先**硬编码 176×190 估算菜单尺寸**，菜单更高时会被窗口底边截断 —— 提公共件时顺带修掉 | `check:composables` **8/8** |
| **P2-4 死代码** | 删掉 **24 个**全仓零引用导出（`buildStoredPath`、`copyPathToClipboard`、`httpGet`、`md5Buffer/md5String`、`toFileUrl`(主)、`rootLabel`、`splitSubSectionPaths`、`saveR18Config`/`isR18Enabled`、6 个 actor 源小写单例别名、`bailIf`/`useAsyncToken`、3 个图片比例探测函数…）+ 5 个随之失效的 import | `check:dead` **PASS**（白名单外 0 个） |
| **S5 测试网** | 新增 3 个常驻检查并注册为 npm script：`check:labels`、`check:dead`、`check:composables`（esbuild 打包 + element-plus 桩 + **真 Vue**，Node 直跑，不需要浏览器）；`check:all` 串起全部 6 项 | 合计 **148 条断言** |

> **这轮最值得记的一条**：`check:dead` 是把「渲染层 composable 可以脱离浏览器单测」这条路**固化**下来的一次尝试。
> 之前每次重构都在 `_probe/` 里临时写断言、跑完删掉 —— 断言随临时目录一起消失，下次改同一个
> composable 不会有任何东西拦你。现在 `npm run check:composables` 常年可跑（~2s）。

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

### ✅ P1-1 · 进程执行层有 10 份各自实现（**已收口 2026-10-21** → `electron/utils/process-runner.ts`）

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

**已落地**：`electron/utils/process-runner.ts`（259 行）提供五类能力 —— `runFile` / `runFileSync`（永不抛，探测用）/ `canRun`（版本哨兵）/ `spawnStream`（进度·取消·看门狗·行缓冲·stderr 尾剪）/ `runShell`（cmd 引号坑，见文件内注释）。`ffmpeg-service` / `subtitle-service` / `subtitle-engine` 三处已全量迁移，`compress()` 的 `runOnce` 直接委托 `runWithProgress`（节流 0、看门狗 0，保持原语义）。

**不适用（有意保留）**：`mpv-service` 的长期驻留进程、`video-service` 的 detached 外部播放器 —— 它们要握住句柄/脱离父进程，已各自加注释说明为什么不走这里。

**验证**：process-runner 沙箱断言 **27/27**；ffmpeg-service 用 `git archive HEAD` 导出改造前版本做同脚本对照，**13 项逐字段全等**（含 compress/取消/截图/GIF/ffprobe/坏输入）；subtitle-service 对照 **11 项全等 + 1 项有意改进**（见下）。

**顺手修的一个 bug**：`subtitle-engine.detectGpuBackend()` 旧实现忽略 `spawnSync` 的启动错误，exe 路径失效时会静默走到空输出、提示「未能确认是否启用 GPU」——比没提示更误导。现在显式区分「路径不存在」与「启动失败」。这是对照里唯一的行为差异。

**净减约 150 行**（比预估的 350 少：`createProgressParser` 属业务解析未搬，spawn 类保留）。

---

### ✅ P1-2 · 任务产物协议重复 + 同层横向依赖（**已收口 2026-10-22** → `task/file-artifact.ts`）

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

**已落地**：`electron/services/task/file-artifact.ts`（268 行）——临时文件命名、`.ready.json` 续作标记（写/读/清，读时强制校验体积）、落盘（同盘 rename / 跨盘流式拷贝 + 取消）、`isBusyError` / `isOutputWriteError` / `safeSize`。`tempOutputFor` / `fallbackTempFor` 用 `suffix` + `tmpSubDir` 参数兼容两个 manager 的 `.jvtmp` / `.jvtrim` 与不同回退目录。

`formatBytes` 另落到 **`electron/utils/format.ts`**（主进程与渲染层是两个独立 TS 工程，不能互 import，只能同源各存一份；文件头已写明口径必须与 `src/utils/format.ts` 一致）。横向依赖随之解除：trim / download 不再从 compress-manager 取工具。

**修正一处原判**：报告原写「约 250 行同构复制」，实测两个 manager 整体相似度只有 0.34、没有 ≥12 行的逐字共同块 —— 真正的重复是**协议层**（临时文件命名 + 续作标记 + 落盘），不是业务流程。按实际重复面抽，收益比原估计小但更准。

**验证**：file-artifact 沙箱断言 **16/16**（含跨盘取消不留半成品、标记被篡改时拒绝复用）；trim/compress 两个 manager 用改造前版本做同脚本对照，**7 项全等**（含另存/覆盖/取消/参数非法/断点续作写读自洽，跑的是真 ffmpeg 任务）。

**影响面**：3 个文件（+ 工具类调用方）。

---

### ✅ P1-3 · `scan-service.ts` 混入非扫描业务（**已拆 2026-10-22**，1255 → 938 行）

**证据**
| 行区间 | 职责 | 与「扫描入库」的关系 |
|---|---|---|
| 98–310 | 目录遍历 + 分段识别 | ✅ 本职 |
| **312–652** | 扫描目录历史 CRUD、查重分组、本地文件校验 | ❌ 属于设置页 + 重复检测 |
| 654–959 | 去重入库 | ✅ |
| **961–1055** | 刮削队列筛选 | ❌ |
| 1166–1210 | `run()` 七阶段编排 | ⚠️ 与 `task/scan-manager.ts:119–247` 重复（**:1165 注释中作者已自认「实际应由 scanManager.start 驱动」**） |

另：`scan-service.ts` 类内 **约 25 处裸 SQL** 绕过 repository（:319,342,463,487,535,603,634,928…）。

**已落地**：拆出 `scan-folder-store.ts`（175 行，扫描目录历史 CRUD + 自动扫描勾选 + 统计回写）与 `scan-duplicate-store.ts`（249 行，VID/Hash 双线索查重 + 重复解决 + 本地文件校验）。两块都只依赖 `DBConnection`，与文件枚举/入库零耦合。`ScanService` 保留**同名委托方法**、类型 re-export，调用方（`ipc/scan.ipc.ts`、`task/scan-manager.ts`、`auto-scan-scheduler.ts`）**无需改动**。

顺手收口：`validatePath` 与列表页的目录存在性判断合并为 `scan-folder-store.isExistingDir()`。

**验证**：用**真库副本**（`app_datas.sqlite` 复制件，绝不碰用户库）跑同脚本对照，**12 项全等**（含 recordScanFolders/listScanFolders/自动扫描勾选/统计回写/查重分组/verifyLocalFiles/processFile/clearMissingPaths）。

**尚未拆（下一批）**：
- **961–1055 刮削队列筛选**（`filterUnsynced` / `resetAbandonedSync`）→ 建议 `scan-scrape-queue.ts`；
- **1166 附近 `run()` 七阶段编排**与 `task/scan-manager.ts:119–247` 重复（文件内注释已自认「实际应由 scanManager.start 驱动」）—— 删重复编排前要确认 IPC 入口有没有仍在调 `scanService.run()`；
- 类内约 25 处裸 SQL 绕过 repository。

---

### P1-4 · 渲染层错误处理样板：34 + 85 + 178

**证据**
- `!res?.ok` 显式判断 **34 处**（`MainView.vue:762/887`、`DetailsView.vue:804/939/970/1187/1273`、`ActorView.vue:562/937/1043`、`ResourcePathsPanel.vue:180/222/239/259/274`、`ScanSourcePanel.vue:322/341/745`…）
- `catch` 块 106 处，其中 **85 处紧跟 `ElMessage.error`**
- `ElMessage.error` 全库 **178 次**

**建议**：`useAsyncAction()`（统一 loading / 成功提示 / 失败提示 / 并发令牌），配合 P0-1 之后错误语义就只有一条路径。

**影响面**：45+ 个 `.vue`，纯替换、零 UI 变更，可分批推进。

**进展（2026-10-22，第一批）**：`src/composables/use-async-action.ts`（233 行）已落地，已替换 `ScanSourcePanel.vue`（9 处）、`SubtitlePanel.vue`（4 处）。

> **一个必须先定的语义**：`runAction` **不能**直接返回 `data`。大量 handler 成功时就是
> `{ ok: true }`（`folderAuto` / `video.delete` / `db.update`…），若返回 `data`，
> 「成功但没数据」与「失败」都是 `undefined`，`if (!r) return` 会把成功当失败。
> 因此返回值是 `{ ok, data }`；只想要数据的场景用 `runActionData()` 薄封装。
> 这个坑是第一批替换时在 `ScanSourcePanel` 上真实撞到的。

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

**进展（2026-10-22）**：`src/composables/use-image-fallback.ts`（152 行）已落地，**降级链 9 处收口 8 处**
（`VideoDetailPanel` 5 条、`ActorWorksPanel` 2 条、`BestRatedPanel`、`ActorRankingPanel`、`ActorView`、
`VideoCard`、`DetailsView`）。`ImageViewerView` 是「能不能解码」的判定（TIFF 走提示而非换图），
不是降级链，有意保留。

> **收口过程中修掉的三类既有缺陷**（都是四种手写写法各自的边界不一致导致的）：
> ① 本地图挂了会一直返回同一个 `file://` 地址，`broken` 计数无限涨、图始终裂着
> （`BestRatedPanel` / `ActorWorksPanel`）→ 现在会正常退到远程主图；
> ② 换演员 / 换影片时旧的「图挂了」记录连累新条目（`ActorWorksPanel` 头像、
> `VideoDetailPanel` 按下标存的记录）→ 候选链变化自动回到第 0 级；
> ③ `ActorView` 用 `_localBroken` 挂在行对象上，改一次要 `list = [...list]` 重建整表才能触发更新
> → 改为按行对象存层级，不再动列表本身。

**进展 2（2026-10-23）**：`useContextMenu()` 已落地（`src/composables/use-context-menu.ts`，8 条断言）。
收口时修掉一个**既有缺陷**：`ActorView.vue` 用硬编码的 176×190 估算菜单尺寸做边界钳制，
菜单只要比这个高（多一项 / 换行 / 大字号）就会被窗口底边截断且不易察觉；
`PlayerView.vue` 那一套则是 `nextTick` 后量**真实** `offsetWidth/offsetHeight` 再翻转 ——
公共件取的是后者，ActorView 顺带修正。
（`VideoContextMenu.vue` 是带子菜单的独立组件，粒度不同，只复用定位、不合并本体。）

**尚未做**：`<StateBlock>` 三态块（11 处，配套 `.skeleton` CSS 各写一份）。

---

### ✅ P2-2 · store 状态重复：`currentDbId` 存在双真源（**已解决 2026-10-23**）

**证据**：`app.store.ts:40 currentDbId` 与 `database.store.ts:31 currentDbId` 各存一份，`databases` 列表同样双份（:41 / :30）。5 个写入点（SideBar / DataBaseView / MainView / StartUpView / router 守卫）必须**手工双写**，12 个读取点因此要写 `appStore.currentDbId || dbStore.currentDbId` 兜底 —— 连调用方都不确定哪份是准的。

**风险具体是什么**：这 5 处目前都还记着双写，所以线上没炸。但 `MainView.vue:1122` 的写法是
`appStore.currentDbId = ...; dbStore.selectDatabase(appStore.currentDbId);`
—— 顺序一颠倒、`dbStore.selectDatabase` 一漏，就会出现「侧栏显示 A 库、`video.store` 仍按 B 库查」的错位。
这类 bug 不报错、只是数据不对，极难定位。

**处理**：`app.store` 那两项改为**可写 computed 转发**到 `database.store`。
关键点：Pinia 的 setup store 是 `reactive` 对象，Vue 的 set 陷阱对「已存在的 ref」会走
`oldValue.value = value`，所以**可写 computed 的 setter 会被正常调用**，`appStore.currentDbId = v` 照常生效。
这条不能靠推断，已在 `check:composables` 里用 6 条断言锁死（含「只写 appStore 时读 dbStore 也正确」）。
同时清掉 4 处自我赋值、11 处 `||` 兜底。5 个 store 各写一遍 `loading` 未动（见 P2-7）。

---

### P2-3 · `main.ts` 的 `createWindow()` 是 627 行神函数

**证据**：`createWindow()` 位于 `main.ts:339–966`。内部同时：创建主窗口 + 内联注册 **26 个** `window:*` / `app:*` / `drive:*` handler（:88–581）+ 创建详情窗（:332–393）+ 创建播放窗（:421–497）+ 窗口拖拽/缩放 handler（:498–581）。

**建议**：拆 `electron/ipc/window.ipc.ts`（把 26 个内联 handler 迁出，与其余 198 个统一注册方式）+ `windows/detail-window.ts` / `windows/player-window.ts`。

---

### P2-4 · 死代码与遗留

- ~~`utils/http-client.ts:604–623`：`VIDEO_EXTENSIONS` / `IMAGE_EXTENSIONS` / `isVideoFile` / `isImageFile` 全项目零调用~~
  **已删**；图片集合的差异（7 项 vs 10 项）已在 `media-extensions.ts` 里并成一份（保留 webp/tif/tiff）。
- `db/repositories/` 下 **9 个 repo 只有 barrel 导出、无实例化点**：Association / Comic / CommonImage / Game / Label / Magnet / Picture / SearchHistory / Translation（C# 版多 DataType 遗留）。
- ~~主进程 **38 个零引用导出**~~  **已清（2026-10-23）**：逐个在 `electron/** + src/** + scripts/** + tests/** + docs/**`（232 文件）里核实「除自身定义外无任何引用点」后删掉 24 个。其中两个值得单说：
  - `copyPathToClipboard()` 死了，但 `video-ops.ipc.ts:184` 在 handler 里**内联重写了同一件事** —— 属于「抽出来过但没人用」；
  - 删 `saveR18Config()` 之后 `resetR18Database()` 才变成零引用（被自己连带孤立的），一并把注释留在原地说明为何不再需要它。
    剩下 32 个零引用导出**全部登记在 `check:dead` 的白名单里并写明理由**（9 个 C# DataType 对应 repo、6 个领域枚举、`lowerExt` 被回归脚本用等），白名单外为 0。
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

### ✅ P2-6 · 展示名与类型在主进程 / 渲染层各写一份，且**同一项文案不一致**（2026-10-23 新增并已解决）

**证据**：`HwVendor` 这个联合类型被写了 **3 遍**（`ffmpeg-service.ts` + `VideoCompressPanel.vue:252` + `CompressDialog.vue:155`），配套中文名 **4 份**：

| 来源 | nvenc | qsv | amf |
|---|---|---|---|
| `ffmpeg-service.ts` `HW_VENDOR_LABEL`（零引用死代码） | NVIDIA NVENC | Intel 核显 QSV | AMD AMF |
| `VideoCompressPanel.vue:253` `HW_LABEL` | NVIDIA NVENC | Intel QSV | AMD AMF |
| `CompressDialog.vue:162` `HW_LABEL` | NVIDIA | Intel 核显 | AMD |
| `CompressDialog.vue:163` `HWACCEL_NAME` | CUDA | QSV | D3D11VA |

同一个 qsv 有三种写法。这类问题比「重复」更麻烦：**它不报错，只是两个页面的同一个东西叫不同名字**，
而每次改动都只会改到你当前打开的那一处。

**处理**：新建 `electron/shared/hw-labels.ts`（零依赖，与 `crawlers/contract.ts` 同思路），
主渲共用一份；`ffmpeg-service` 用「先 import 再 re-export」保持调用方零改动
（注意 `export ... from` **不会**把名字引入本作用域，而本文件后面还要用 `Record<HwVendor, string>`）。

**取值原则**：以**用户当前实际看到的文案**为准（两个 `.vue` 里在用的值）；主进程那份死代码直接删 ——
它从未显示过，删掉不改变任何可见行为。`check:labels` 把 9 个文案值冻结成断言，改字必须改脚本。

**同源问题（尚未做，见 P2-7）**：`SEARCH_FIELDS` / `SORT_FIELDS` / `VIEW_MODES` / `VIDEO_VIEW_MODES`
这几个选项表导出后零引用 —— 说明 UI 是把选项**内联硬编码**的，属于同一类漂移源。

---

### P2-7 · 渲染层仍未收敛的三处（2026-10-23 新增）

| # | 对象 | 现状 | 状态 |
|---|---|---|---|
| 1 | 异步样板 | `catch(e)→ElMessage.error` **0 处**（74 → 34 → 0）、`!r?.ok` 类显式判断 **0 处**（32 → 13 → 0） | ✅ **已清零（2026-10-27）**，棘轮基线钉在 **0** —— 再加一处手写样板 `check:asyncstyle` 直接失败。<br>第三批吃掉 34 处：`database.store` 3、`SettingsView` 2、`FilenameFixPanel` 2、`video.store` 2、`DetailsView`/`MainView`/`EditView`/`ImageViewerView`/`StartUpView`/`ActorEditDialog`/`DuplicatesDialog`/`LabelManageDialog`/`NewMovieDialog`/`CompressDialog`/`TrimDialog`/`VideoCard`/`ActorRankingPanel`/`ActorSourcePanel`/`ServersPanel`/`ScanSourcePanel`/`SubtitlePanel`/`task.store`/`use-player` 各若干。<br>脚本同时加了**三类豁免判定**（不看 AcceptFile 与否，而是按「所在函数体」判定），豁免清单每轮打印出来共 16 处：文件选择框 10（取消 ≠ 失败）、扁平信封通道 4（由 `check:envelope` 守）、未调 IPC 的流程兜底 2。<br>**副产物：修掉 4 个契约与实际不符** —— `db.list/open/create/delete` 声明成裸 `Promise<any[]>` / `Promise<boolean>`，而 handler 一律走 `ipcOk()` 回信封；照类型写 `await api.db.list()` 拿到的是信封不是数组、`if (await api.db.delete(id))` 恒为真 |
| 2 | 三态块 | 发现页 4 个面板各写一份「loading 骨架 / 空态 / 错误态」，配套 `.skeleton` / `.empty` / `.aw-error` / `.vd-error` / `.aw-note` / `.vd-note` CSS 也各写一份且不一致 | ✅ 已收口（见下方 S4） |
| 3 | 选项表内联 | `SEARCH_FIELDS` / `SORT_FIELDS` / `VIDEO_VIEW_MODES` / `VIEW_MODES` 导出零引用 → UI 里另有硬编码副本 | ✅ 已收口（见下方 L8） |

另：`readdirSync` 在主进程有 **17 个调用点**（`resource-paths.ts` 4、`subtitle-engine.ts` 3、`scan-service.ts` 2…）。
其中**真正重复**的是「递归遍历 + 按扩展名过滤」这 2 份（`scan-service` 的同步递归与异步显式栈，
业务规则逐行重复）—— 已归一；其余 15 处是各自用途不同的单层读取（列目录、找首张图、拷贝目录），
强行统一只会把不同语义揉成一个函数，不做。

---

## 三、重构路线图

| 阶段 | 内容 | 状态 |
|---|---|---|
| **S0 速赢** | `src/utils/format.ts` 收口格式化；删 `http-client` 死扩展名；`httpsText` 走 HttpClient；ffmpeg 配置优先级收进服务 | ✅ 已完成（64/64 + 14/14） |
| **S1 契约** | `api-contract.ts` + preload `satisfies` + `useApi` 去 any + `ipcHandle()` 218 通道 | ✅ 已完成（顺带修 3 个真 Bug） |
| **S2 解环** | `crawlers/contract.ts` + 注册表 | ✅ 已完成（7 环 → 0，38/38） |
| **S3 主进程去重** | `utils/process-runner.ts`；`task/file-artifact.ts` + `utils/format.ts`；`scan-service` 拆出两个 store | ✅ 已完成（43 项前后对照全等 + 43 条断言） |
| **S4 渲染层收敛** | `useAsyncAction`、`useImageFallback`、`<StateBlock>`、`useContextMenu`；store 真源归一 | ✅ **已全部完成（2026-10-27）**：`<StateBlock>` + 三态判定纯函数 + 共用骨架/空态/错误 CSS（8 条断言）+ 选项表收口（10 条断言）+ **异步样板清零（P2-7 #1）**。 |
| **S3 遗留** | `scan-service` 再拆去重入库；删 `run()` 与 `scan-manager` 的重复编排；目录遍历归一 | ✅ **已完成**：<br>① 去重规则搬进 `services/scan-import-writer.ts`（`handleImport` 320 行 → 90 行编排），改造前后 19 个场景逐字节对照，已固化为 `check:scanimport`（27 条断言）；<br>② 删 5 个零引用方法：`run()`（与 `scan-manager` 编排重复）/ `validateScanConfig` / `enumerateFilesUSN`（永远 `[]`）/ `detectSegmentedVideos` / `handleNotImport`（空实现）；<br>③ 目录遍历归一到 `utils/dir-walk.ts`（`check:dirwalk` 10 条断言）。<br>`scan-service` 882 → 470 行 |
| **P2-3 神函数** | `main.ts` `createWindow()` 627 行 → 拆 `ipc/window.ipc.ts` + `windows/detail-window.ts` / `windows/player-window.ts` | 🟡 **手动回归清单已备好（见下节）**，拆分本身待做（中风险：动窗口生命周期） |
| **S5 补测试网** | 每抽一个模块补一组沙箱断言 | 🟡 进行中：已固化 **10 个可复跑检查**（`npm run check:all`，159 条断言：<br>`check:channels` 42 / `check:media` 58 / `check:labels` 28 / `check:sqlscope` 11 / `check:dirwalk` 10 / `check:scanimport` 27 / `check:composables` 22 / `check:asyncstyle` 3 + `check:dead` 白名单 + 双端 tsc）。<br>其中 `check:composables` 走「esbuild + element-plus 桩 + 真 Vue，Node 直跑」；<br>`check:dirwalk` / `check:scanimport` 走「esbuild 打包主进程模块 + 真实 sqlite 建库 + 造真实文件」。<br>**`check:scanimport` 是第一个能验证「点了按钮之后行为对不对」的检查**：它在临时库上跑完 19 个入库场景，再逐字段比对接过的结果。<br>**`*.test.ts` 仍为 0** —— 若要做行为级单测，建议引入 vitest 而不是继续扩 `.cjs` |

**下一步建议的顺序**：① ~~S3 遗留~~（已完成，见上）；
② P2-7 #1 的剩余异步样板 —— `check:asyncstyle` 已经把「还有多少」钉住并给出 Top 8 文件，
每改一处把基线调一格即可，不需要一次性收完；
③ 最后才是 P2-3 的 `createWindow()` 拆分 —— 它动的是窗口生命周期，
在这个项目「打包一次很贵、0 个自动化测试」的现状下，必须配一份手动回归清单再做。

> 注意 execution order：S3/S4 每一处抽取后，务必先用已有的两个 check 脚本 + 双端 tsc 兜一遍再继续。

---

## 四、暂不建议动的部分

| 对象 | 理由 |
|---|---|
| `subtitle-engine.ts` 与 `subtitle-service.ts` 合并 | 二者是**清晰的上下游单向分层**（engine = 引擎供给，service = 流水线编排，service:23–25 单向 import engine），不该合并。只需把 engine 内嵌的 ~470 行 Python（:425–666、:808–894，占文件 44%）外置为 `resources/*.py`。 |
| `base-manager.ts` | 职责单一（任务生命周期 + 持久化），无 DB、无 electron、无业务，设计良好。 |
| `src/styles/*` | `main.css:1–12` 已用 `@import` 统一收敛（variables / theme / design-system / settings / overlay），无遗漏。 |
| `use-player.ts` 播放入口 | 已是唯一收口，无需改动。 |

---

## 五、漏项清单：前面几轮**没扫到**的东西

前四节的清单是靠「读代码 + 交叉引用统计」攒出来的，有几个方向当初没覆盖。2026-10-23 补扫后新增如下：

| # | 漏项 | 怎么发现的 | 状态 |
|---|---|---|---|
| **L1** | **渲染层也有 24 个零引用导出**，之前的死代码扫描只跑了 `electron/` | 把扫描扩到 `src/**/*.{ts,vue}` | ✅ 已清（删 7 个，其余登记进 `check:dead` 白名单） |
| **L2** | **公共件自身也会长出死代码**：`use-async-action.ts` 导出 8 个，实际只有 3 个在用（`bailIf` / `useAsyncToken` 纯属「将来可能要用」） | 同上 | ✅ 删掉 2 个投机 API；`useAsyncAction` 因是下一步 33 个 loading 标志的去处，保留并写明理由 |
| **L3** | **展示名/类型在主渲各写一份** —— 之前只查了「函数重复」，没查「常量表重复」 | 比对 `HwVendor` 的定义点 | ✅ 已收口到 `electron/shared/hw-labels.ts`（P2-6） |
| **L4** | **「抽出来过但没人用」**：`copyPathToClipboard()` 零引用，而 `video-ops.ipc.ts:184` 在同一件事上内联重写了一遍 | 删之前先查「有没有人把同样的事又写了一遍」 | ✅ 死函数删掉，handler 里的内联保留（它带更多上下文） |
| **L5** | **删 A 会孤立 B**：删 `saveR18Config()` 之后 `resetR18Database()` 才变成零引用 | 删完立刻复扫 | ✅ 一并处理，并在原地留注释说明为何不再需要 |
| **L6** | 回归脚本本身会被自己的白名单「救活」：白名单里写着 `AssociationRepo`，语料里就算进脚本自身，所有白名单项都会多一次引用而被判成活的 | `check:dead` 首跑时白名单项全部消失 | ✅ 语料排除 `scripts/`，只被脚本引用的（如 `lowerExt`）在白名单里单列 |
| **L7** | 同一名字在主渲两个 `enums.ts` 各定义一次 → 「定义两遍」被旧判定当成「被引用一次」 | 复核 | ✅ 判定改为「出现次数 ≤ 声明次数」 |
| **L8** | **选项表内联**：`SEARCH_FIELDS` 导出零引用，工具栏自己内联了一份**且漏了 `path`**，而 `video.store` 的字段白名单一直放行 `path` —— 后端支持、界面却选不到 | 比对了 store 白名单、下拉默认值、types 导出三处 | ✅ 三处合一（`check:labels` 10 条断言）。顺带删掉 `SORT_FIELDS.sqlField`：它与 `video.store` 里「字段 + 独立排序方向」的写法矛盾（`'v.VID DESC'` 会被拼成 `DESC DESC`），是**又错又没人用**的第二份 |
| **L9** | **重复 SQL**：「有本地路径」这条业务规则以字面量形式散落 10 处，而 `HAS_PATH_SQL()` 早就在 `video-scope.ts` 里 | 扫 `Path IS NOT NULL` / `Path<>''` | ✅ 全部改为调 `HAS_PATH_SQL` / `HAS_VID_SQL` / `NOT_OFFLINE_SQL`（`check:sqlscope` 11 条断言）。<br>典型一例：`database.ipc.ts` 的 `db:list` 把 `app-databases.repo.updateCount()` 的整条 COUNT **原样复制**了一遍 —— 同库同规则两份代码，现统一走 `repo.countValid()` |
| **L10** | **目录遍历两份 + 图片扩展名两份**：`scan-service` 的同步递归与异步显式栈业务规则逐行重复（排除目录 / 软链去重 / 扩展名过滤）；`video.ipc.ts` 与 `video-ops.ipc.ts` 各内联一个只含 6 项的图片正则，与 `PICTURE_EXT`（10 项）两套口径 | 扫 `readdirSync` 调用点 + 图片扩展名正则 | ✅ 遍历归一到 `utils/dir-walk.ts`（`check:dirwalk` 10 条断言，含与改造前逐项对照）；图片判定归一到 `hasPictureExt()`（`check:media` 16 条断言） |
| **L11** | **契约写的形状 ≠ handler 实际返回的形状**：`api-contract.ts` 里 `config.get` 写成 `Promise<any>`、`config.set` 写成 `Promise<boolean>`，但两个 handler 都走 `ipcHandle`，返回的其实是 `{ok,data}` 信封 | 收口异步样板时逐个核对 handler 返回形状 | ✅ 改为 `IpcResult<any>` / `IpcResult<void>`。<br>**这个错是「沉默」的**：目前没人写 `if (!await api.config.set(...))`，但一旦有人按类型那样写，`{ok:false,error}` 也是真值 → 保存失败被当成成功 |
| **L12** | **文件选择框不能套统一异步提示**：`dialog:openFile/openDirectory/saveFile` 在用户点「取消」时回 `{ok:false,data:null}` | 转换 GeneralPanel 时试出来的 | ✅ 16 个调用点保持手写 `if (r?.ok && r.data)`，并在 `use-async-action.ts` 顶部写明「取消 ≠ 失败」；`check:asyncstyle` 自动拦这一类误用 |
| **L13** | **扁平信封老通道**：`r18:lookup` 回的是 `{ok, result, error}` 而不是 `{ok, data}`，`runAction` 会把 `result` 整个丢掉 | 同上 | ✅ 该调用点不套 `runAction`，原地注明原因；契约里也是照扁平形状声明的，两边一致，不做改动 |
| **L15** | **番号比对只有「精确」一种口径**：`lookupLibraryByVids` 直接拿 `UPPER(v.VID)` 与站上番号比。同一个番号站上写 `ABC-123`、库里可能存 `ABC123`（或反过来），于是「库里明明有」被判成「本地未收录」 | 用远程详情逐个核对本地库时发现 | ✅ 抽到 `services/discovery-library.ts`，用「精确键 + 宽松键（大写去 `-_空格`）」两级唯一定位，供榜单 / 详情 / 意向收藏共用 |
| **L16** | **发现页详情的图没有任何预加载**：十几张远程预览图全靠 `<img loading="lazy">`，滚到哪才开始下载，每次白块两秒；大图更是每张都要重新等一次 | 用的时候才发现的体验问题（不是报错） | ✅ 新增 `src/utils/image-preload.ts`（并发队列 + 会话级去重 + 超时 + 与模板一致的 `no-referrer`）：详情到手先单发封面，再 4 并发铺预览图，标题行显示 `预加载 x/y`；大图只预热「当前 ±1」 |
| **L17** | **发现栏目看完即忘**：远程影片没有本地落脚点，与本地库的「清单 / 收藏」是两套互不相通的世界 | 榜单 → 详情的使用路径 | ✅ 新增意向收藏（`services/discovery-wishlist.ts` + `WishlistPanel.vue`）。落 `<userData>/discovery-wishlist.json`（**跨影片库**，不能进某一份 datas 库，否则切库就丢）；存快照保证离线可看；入库状态每次现算，标出「已入库」并给跳转。`check:wishlist` 断言钉住去重键（番号 / videoId 双键）、字段清洗、原子写与重开后仍在 |
| **L18** | **同一个词两种语义**：详情页右上角是「加入**意向收藏**」（wishlist），演员项却把「本地演员库里有这个人」也写成「**已收藏**」。两者数据毫不相干，用户会以为自己收藏过这位演员 | 逐字核对详情页文案时发现 | ✅ 演员侧改称「已收录 / 有头像 / 未收录」三态；演员作品面板头部的同一个词也一并改为「已收录」（此前只有 `inLibrary` 真时才显示，假时什么都不显示，等于把「未收录」和「加载中」混为一谈） |
| **L19** | **演员名只做精确比对**：`resolveLocalActorAvatar` 按 `ActorName=? COLLATE NOCASE` 查，站上的「三上 悠亚」和库里的「三上悠亜」（或一个全角空格之差）就判成「本地没有这个人」—— 既不显示标记也不给跳转 | 同上 | ✅ 抽到 `discovery-library.ts` 的 `lookupActorByName`：先精确、再宽松（去空白含全角 + 全角转半角 + 大小写归一），命中后回填 `localAlias` 让 UI 能解释「本地记为 XXX」。`actorNameKey` / `findLibraryHit` 已进 `check:wishlist` 的断言 |
| **L20** | **大图浏览的布局被图片比例牵着走**：`.lb-img` 只有 `max-width/max-height`，竖屏图固有高度很大 → 撑起 flex 容器的 hypothetical size → 反挤下方胶片条 → 胶片条被压矮、溢出 → 冒出竖向滚动条；横屏切竖屏时舞台高度变化，主图和胶片条一起抖 | 实际翻预览图 | ✅ 主图改为「固定框（`flex:1 1 0`）+ 图片 `absolute inset:0` + `object-fit:contain`」：图片比例怎么变都不影响外框；胶片条 `flex:0 0 auto` 且显式 `overflow-y:hidden`（只写 `overflow-x:auto` 时另一轴会算成 auto） |
| **L21** | **C# 参考仓库是 `check:all` 的硬依赖**：`check-media` 直接 `readFileSync('D:/JveEle/Jvedio-master/…/ScanTask.cs')`。本机没有这份源码时（仓库没拉 / 换盘 / CI），脚本抛 ENOENT，`check:all` 从这一步起**整条断掉**，后面 6 个脚本一个不跑 | 换环境下跑全量检查时炸出来 | ✅ 改为候选项探测 + 缺失即跳过（跳过的条数在结果行标出），并对 10 条 C# 比对断言做 MISS 计数；同时修掉「`m2` 为 null 时 `m2[1]` 直接崩」的旧隐患 |
| **L22** | **`actor_info` 的列清单有 4 份手写版本**：`actor.repo` 的 24 列 FIELDS、`stats.ipc` 的 19 列 ACTOR_COLS、`discovery-library` 与 `image-path-service` 各自的按需拼串。差别没有一处是故意的，纯粹是「谁用到谁拼」 | 扫列清单重复时 | ✅ 新增 `electron/db/actor-columns.ts`：按**用途**分四组（FULL / LIST / AVATAR / MIN）+ `actorSelect(cols, alias)` 生成器；七个查询点全部改取这一份真源。`check:actorcolumns`（30 条）钉住：列名不重复、都在 `schema.ts` 的建表语句里、各组 ⊆ FULL、`actorSelect` 的别名行为、以及「不再出现手写多列 SELECT」（迁移脚本读的是老 schema，单独豁免） |
| **L23** | **同一套样式被 6 个文件各抄一遍，且已有共享外壳却没人用**：视图根容器十件套（`.db-root`/`.details-root`/`.edit-root`/`.settings-view`/`.rank-panel`/`.best-panel`）、封面图四件套（5 处）、设置页面板头（5 处）——其中 `settings.css` 里早就写好 `.set-head` 共享外壳，那 5 份只是删漏了 | 全量比对业务 CSS | ✅ 根容器 → `.ds-view-root`（`MainView.main-view` 是同一套声明的第 7 份，一并迁走）、封面图 → `.ds-img-cover`、5 个遗留面板头 → `.set-head`/`.set-head-t`/`.set-head-d`；顺带删掉两个零引用的共享类（`.ds-container-inline` 匿名容器与项目「具名容器」惯例冲突、`.set-card-ops`）。`check:cssdup`（10 条）钉住：已下沉的整段声明不许在任何 `.vue` 原样重现、旧类名不许复活、共享类必须有人用 |
| **L24** | **组件的 props/emits 是无人看守的契约**：`VideoGrid` 声明了 `edit-action` 却从没投过（MainView 上挂在它身上的监听永远收不到东西）；`VideoContextMenu` 的 `extCompress` 连菜单项都没有，而 `VideoCard` 还给它留了和 `ctxFfCompress` 完全重复的转发函数 | 扫组件契约时 | ✅ 两条死链整段删掉（`VideoGrid` 的 emit + MainView 的监听；菜单的 emit + VideoCard 的绑定与函数）。新增 `check:vuecontract`（走 TS AST 而非正则，因为有 `update:modelValue` 这种带冒号的事件名和 `[a: number]` 这种元组值类型，正则版一次报了 60 条全是假警报）：声明了但从不 emit / emit 了但没声明 / 收了却不用 的 prop，全部锁住 |
| **L25** | **`ffmpeg-service.ts` 1129 行里一半不是服务**：预设表、`buildCompressArgs`、`buildTrimArgs`、进度解析这些「纯静态知识」和进程/缓存搅在一起 —— 想单独验证一条参数构造，得先 `getInstance()` 出一个服务 | 拆 >1000 行主进程文件时 | ✅ 一分为三：`services/ffmpeg-service.ts` 1129 → **589**（只留「可执行文件怎么选 → 任务怎么跑」）；`services/ffmpeg/ffmpeg-presets.ts` **463**（预设表 / 参数构造 / 进度解析）；`services/ffmpeg/ffmpeg-hw-detect.ts` **137**（硬件编码探测）。三个探测函数改为**显式收 `ffmpegPath`**、缓存留在类里 —— 原先它们顺手就能碰 `this.hwCache`，「缓存」和「探测」搅在一起，导致探测逻辑无法单独验证。验证方式：同一份探针脚本分别跑改前/改后（`node_modules/.cache/jv-ffmpeg/`，不落仓库），13 个行为节（预设表、`getCompressPreset` 含查不到的兜底、648 条 `buildCompressArgs`、384 条 `buildTrimArgs`、`codecFamily`、跨 chunk 的进度解析、配置路径优先级）**逐项相同** |
| **L26** | **`subtitle-engine.ts` 1072 行 / `subtitle-service.ts` 1046 行** 与 ffmpeg（L25）同类「大文件」问题：前者内嵌 ~470 行 Python 翻译脚本（两段）与引擎查找 / GPU 探测 / zip / 离线翻译编排搅在一起；后者把「流水线编排」与「格式 / 翻译 / 配置」静态知识混在一处 | 拆 >1000 行主进程文件时 | ✅ `subtitle-engine` 1072 → 7 模块（`services/subtitle/` 下 catalog 37 / locate 116 / gpu 139 / zip 135 / translate-scripts 356 / translate 241 / diagnostics 122）；模块级状态改为显式访问器（`lastInstalledEngineDir()` / `lastTranslateSetup()`）；两段 Python 脚本正文逐字节保留（TRANSLATE 8123 / NLLB 2908 字符）。`subtitle-service` 1046 → 494 + format 235 / translate 312 / config 51。验证：esbuild 打包 + 真 sqlite，目录计算 / 查找 / 模型清单 / 脚本正文逐项相同；双端 tsc + `check:all` 15 项全绿 |

---

## P2-3 · `createWindow()` 拆分的手动回归清单

`electron/main.ts` 的 `createWindow()`（340–1067 行）不是「一个大函数」这么简单，它同时扮演
**窗口构造器 + IPC 注册中心 + 三个窗口的生命周期宿主**。拆之前必须能证明「拆完行为不变」，
而本项目打包一次很贵、`*.test.ts` = 0，所以先把这份清单备下来。

### 它现在承担的六件事（拆分的目标切法）

| # | 职责 | 行区间（约） | 建议去向 |
|---|---|---|---|
| 1 | 主窗口构造 + `wireRendererDiagnostics` 诊断桥 | 340–416 | 留在 `main.ts`（或 `windows/main-window.ts`） |
| 2 | 通用窗口控制 IPC：`window:minimize` / `toggleMaximize` / `isMaximized` / `close` / `toggleFullScreen` / `isFullScreen` / `dragBy` / `startDrag` / `resizeStartUp` / `resizeMain` / `setTitleBarOverlay` | 417–876 | `ipc/window.ipc.ts`（注意 `windowForSender`：overlay 的窗口操作要落到 `playerWin`） |
| 3 | 播放器相关：`window:openPlayer`、`windowForSender` 的 overlay 分支、全屏保存/还原 | 313–866 | `windows/player-window.ts`（与已有的 `createPlayerOverlay` 放一起） |
| 4 | 详情窗口：`window:openDetails` / `window:setDetailScope` / `detail:showActor` / `detail:filter` | 214–920 | `windows/detail-window.ts` |
| 5 | 应用级 IPC：`app:version` / `checkUpdate` / `downloadUpdate` / `installUpdate` / `clearTemp` / `openLogDir` / `openExternal`、`drive:*` | 432–610 | `ipc/app.ipc.ts`（部分可能已有 handler，**拆之前先 grep**） |
| 6 | 生命周期事件：`maximize/unmaximize/enter-full-screen/leave-full-screen` → `window:stateChange`、`close`（托盘 / `isQuiting`）、`closed`（`javDbViewService.destroy()`） | 1070–1120 | 跟随对应窗口模块 |

### 拆之前先看清单外的一句话：**这些地方是历史上真出过事的**

- `window:resizeMain` 与主窗口初始 size **必须同改**（1280×760 / min 800×500），拆完别只改一处
- `app.on('activate')`（1079 行）依赖 `win` 的重建逻辑 —— 谁持有 `win` 谁就要能被无参重建
- `javDbViewService.destroy()` 挂在 `win.on('closed')` 上 —— WebContentsView 不会随 DOM 一起回收
- 详情窗口是**独立渲染进程**，只能 `preload → ipcMain → mainWindow.webContents.send('nav:*')`

### 回归清单（逐条走，任一不过就不算拆完）

| # | 场景 | 期望结果 |
|---|---|---|
| 1 | 冷启动 | 主窗口出现且尺寸 1280×760；标题栏 overlay 暗色，右上角三钮可见可用 |
| 2 | 最小化 / 最大化 / 还原 / 关闭 | 三钮各自生效；最大化后 `window:stateChange` 让渲染层按钮图标切换；关闭按 `isQuiting` 决定退到托盘还是退出 |
| 3 | 拖拽标题栏移动窗口 | 能拖；Mac `hiddenInset` 下拖动区偏移正常 |
| 4 | 启动页 → 主界面 (`window:resizeStartUp` → `resizeMain`) | 尺寸切换无闪跳、无二次 resize 死循环 |
| 5 | 主题切换 | `window:setTitleBarOverlay` 让原生标题栏底色/符号色跟随明暗 |
| 6 | 打开详情窗口 | 1120×760；最小化/最大化/拖拽**只作用于详情窗口自己**，不影响主窗口 |
| 7 | 详情页「上一部 / 下一部」 | 跟随主界面当前排序与筛选（依赖 `window:setDetailScope`） |
| 8 | 详情页点演员 / 点标签 | 跳回主窗口并落到对应筛选（`detail:showActor` / `detail:filter`） |
| 9 | 打开播放器 | mpv 画面出现；overlay UI 浮在上层可拖动 |
| 10 | 播放器 overlay 上的最小化 / 最大化 / 关闭 / 拖拽 | **全部落到 playerWin 本体**（`windowForSender` 的 overlay 分支），不是那个透明子窗口 |
| 11 | 播放器全屏进出 | `playerFsSaved` 正确保存/还原窗口矩形 |
| 12 | 发现 → JavDB 标签页 | 内嵌网页正常显示、bounds 跟手；关闭主窗口时 `javDbViewService.destroy()` 被调用、无残留句柄 |
| 13 | 外接磁盘拔插 | `drive:status` / `drive:refresh` / `drive:setAutoHide`（自动隐藏开关）即时生效 |
| 14 | 检查更新 → 下载 → 安装 | `app:checkUpdate` / `downloadUpdate` / `installUpdate` 三步链路正常，顺序不能错位注册 |
| 15 | `app:clearTemp` / `app:openLogDir` / `app:openExternal` | 临时目录清空 / 打开日志目录 / 用浏览器打开链接 |
| 16 | 重复触发 `activate`（反复 dock 点击） | 不会创建第二个主窗口 |
| 17 | 关闭后从托盘再打开 | 窗口重建而非白屏（IPC 是否重复注册 → 会不会 `Attempted to register a second handler`） |

> 最后一条是拆分最容易踩的坑：**IPC 注册从「每次建窗都跑一遍」变成「模块加载时注册一次」**，
> 语义变了。所以第 17 条过了才算真完成；建议顺手在 `check:channels` 里加一条「通道不得重复注册」的静态断言。


### 仍然**没有**覆盖的扫描方向（下一步若要继续深化）

| 方向 | 为什么值得扫 | 现状 |
|---|---|---|
| 重复 SQL（其余部分） | 同上 | ✅ 作用域（早先）+ **列清单**（本轮）都已归一到 `db/actor-columns.ts`；其余表的列清单若再出现同类重复，同样收进 `db/*-columns.ts` |
| CSS 重复 | 同上 | ✅ 已全量比对并下沉三处（见 L23），并有 `check:cssdup` 常驻 |
| 组件 props/emits 契约 | 大组件（1881 行的 `DetailsView.vue`）内部子组件边界是否清晰 | ✅ 33 个带 emits 的组件全扫过并清零两条真实死链（见 L24） |
| 主进程 >1000 行文件 | 见 L25 / L26 | ✅ `ffmpeg-service` 1129 → 589（姐妹模块 463 + 137）；✅ `subtitle-engine` 1072 → 7 模块（见 L26）；✅ `subtitle-service` 1046 → 494 + 3 模块（见 L26）；**仅剩 `main.ts` 1107（= P2-3）** |
| `createWindow()` 627 行 | 见 P2-3，动窗口生命周期 | 🟡 **手动回归清单已写进上文**（17 条，含「重复 activate 会不会注册两次 handler」这种拆分专属坑） |
| 端到端行为回归 | 除了 15 个 check 脚本，**没有任何**东西能验证「点了按钮之后行为对不对」 | `*.test.ts` = 0；CDP 页面探针因 `window.api` 桩缺 `db`/`config` 命名空间暂不可用 |
