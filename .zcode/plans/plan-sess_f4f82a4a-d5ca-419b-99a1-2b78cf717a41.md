# 第三轮优化实施计划（⑰ stall 超时 + ⑪ javdb 镜像自救 + ⑯ 下载进度闭环）

## Context

第一、二轮已落地并验证（探针 56 项）。本轮处理剩余项中证据充分、收益明确的三项：
- **⑰ 大文件超时语义**：net 超时是"总时长"且 onData 不重置计时——60s 的预告片/网页另存在慢连接下必然失败，且 `download:file` 默认 retries=2（失败后从零重下 3 遍）。改为**停滞超时**（收到数据即续期）是流式下载的正确语义。
- **⑪ 单域名族镜像自救（仅 javdb）**：javdb580 单域名无镜像可切是最后一个可靠性缺口。取证支持：用户 Tampermonkey 脚本以 `javdb\d*\.com` 通配（数字族实证）；页面校验标记充分（列表 `a[href^="/v/"]`、标题含 JavDB）。**netflav 明确不做**——全仓无 netflav 编号规律证据（脚本固定 netflav5.com），盲探 netflav6 有撞到抢注域名的风险。**仅失败触发**：站点已不可达时才探测 +1..+3，每次冷却周期最多一轮，最大 3 个请求，侵入性最小化。
- **⑯ 下载进度闭环**：第二轮 onProgress 链路已建但无调用方接线；`download:file`（网页另存）当前只有布尔转圈。最小闭环 = 主进程推送 + preload API + VideoDetailPanel 按钮百分比。

⑫（hedged 竞赛）、⑮（头超时自适应，等真实使用信号）继续挂起。

## 改动清单

### 1. ⑰ stall 停滞超时（`electron/utils/http-client.ts`）

- `NetRequestOptions` 增加 `stallTimeout?: boolean`：oneNetRequest 主计时器变为**无进展计时器**——`response.on('data')` 每收到一块就重置计时；另设绝对上限 `STALL_TOTAL_CAP_MS = 30min`（防无限流），该上限仅 stall 模式存在。
- `download()` net 路径启用 `stallTimeout: true`：调用方 timeout 语义变为"N 秒无任何字节即失败"（预告片 60s/网页另存 60-120s/图片 5-8s 全部自然适配）；get/getBuffer/post/postJson 保持总时长语义不变。
- 日志标注 `传输=net(流式+停滞超时)`；重定向/stall 标志经 netOpts 透传。

### 2. ⑪ javdb 递增号镜像发现（`electron/services/site-gateway.service.ts`）

- `FamilyDef` 增加可选 `numberedMirror?: { validate(html: string): boolean }`——**仅 javdb 配置**，validate 为网关内联正则（`/href="\/v\/[a-z0-9]+"/i` 列表锚点 + `/javdb/i` 标题，注释引用 javdb-browse.service.ts:165 解析锚点；不 import browse 服务，依赖方向不变）。
- 导出纯函数 `numberedMirrorCandidates(primary: string, count = 3): string[]`：取主域名末段数字（javdb580→580），生成 n+1..n+3 同后缀域名（供探针直测）。
- `reportFailure` 单域名族早退分支（L342-345）挂接：`consecutive >= FAIL_THRESHOLD` 且族无第二镜像 → `maybeDiscoverNumberedMirrors(family)`（fire-and-forget）。
- 防抖：`discoveryAttempted: Map<SiteFamily, number>`，每族 10min 一轮；候选探测用 `probe()` 的 javdb 同款身份（`persist:javdb` + DESKTOP_UA，L789-793 模式），6s 超时、`skipGateway: true`、失败只记 debug。
- 命中（status 2xx-3xx + validate 通过）→ 复用 warmupJavbus 写入流程（L755-772：`siteAccelConfig.write({mirrors})` → `familyIndex=null` → `mirrorsCache.delete`）+ `probeLatency.set` + `reportSuccess`；此后 pickUrl/failover/冷却逻辑自动接管新镜像。
- 日志：发现尝试/命中/全部失败各一行 info。

### 3. ⑯ 下载进度闭环（最小切片）

- **`electron/ipc/download.ipc.ts` `download:file`**：`HttpClient.download` 传入 `onProgress`，按 url 节流（≥300ms）推 `download:fileProgress` 事件 `{ url, name, loaded, total }`。
- **`electron/preload.ts`**：`api.download.onFileProgress`（仿 L633-637 `onProgress` 的 listen 包装）。
- **渲染层 `VideoDetailPanel.vue`**（资源下载按钮 L1191-1219）：`dlMap` 由 `Record<string, boolean>` 扩为 `{ done: boolean; percent?: number }`，按钮转圈态显示百分比（total=0 时显示已下载 MB 数）；完成态行为不变。
- 预告片另存入口本轮不接（toast 型 UI，价值低）；`scripts/check-ipc-channels.cjs` 校验新通道有发送方。

## 验证

1. `npm run typecheck:main` + `npx vue-tsc --noEmit` + `npm test`
2. **扩展 `scripts/probe-site-accel.cjs`**：
   - ⑪ 运行时断言（沙箱可测纯逻辑）：`numberedMirrorCandidates('https://javdb580.com')` → `['https://javdb581.com','https://javdb582.com','https://javdb583.com']`；javdb validate 正则对含 `/v/` 链接的样本 HTML 判 true、对验证页样本判 false
   - ⑰⑯ 源码断言：stall 重置逻辑/`STALL_TOTAL_CAP_MS`、`stallTimeout: true` 仅 download 路径；`download:fileProgress` 发送 + preload `onFileProgress`
3. `node scripts/probe-detail-images.cjs` 回归
4. 手动冒烟要点：javdb 失效时日志出现"递增号镜像发现"尝试；网页另存按钮出现百分比

## 明确不做

⑫ hedged 竞赛；⑮ 头超时自适应（继续等真实使用信号）；netflav 编号镜像（无证据，盲探有抢注域名风险）；预告片另存进度 UI；`download:file` 的 retries=2 收敛（stall 超时已消除其主要危害，改动留待观察）。