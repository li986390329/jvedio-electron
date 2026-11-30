# 托盘功能优化计划

## Context

当前托盘是最小实现（`electron/main.ts:190-224`）：右键菜单仅「显示 Jvedio / 退出」两项，左键恢复窗口，关闭按钮硬编码收起到托盘。而项目已有大量可被托盘暴露的能力：8 类任务系统（含 `task:stats` 聚合）、mpv 播放控制、drive-watcher 盘监视、autoUpdater。本次按用户确认的四组功能优化：**右键菜单扩展 + 退出保护 + 图标徽章/动态 tooltip + 托盘气泡通知**。

探索发现的三个现成缺口正好支撑这些功能：
- 任务状态无统一推送 → 在 `base-manager.notifyTaskChange` 处扩展多播钩子
- 「当前正在播放」无查询接口 → 导出 mpv-service 的 `currentCtx`
- `CloseToTaskBar` 配置键已定义（config-service.ts:176）但主进程从未引用 → 直接接上

## 架构：新建 `electron/windows/tray.ts` 托盘模块

把 createTray 从 main.ts 拆出（延续 2026-11 架构轮拆分方向），集中管理菜单/图标/tooltip/通知：

```ts
// electron/windows/tray.ts 导出
initTray()                  // 替代 main.ts 的 createTray()（main.ts:311 调用点改名）
notifyTasksChanged()        // 任务钩子回调：聚合状态 → 重建菜单+徽章+tooltip
notifyDriveChanged(e)       // 盘插拔通知入口
notifyPlaybackChanged()     // mpv 上下文变化回调
destroyTray()               // before-quit 用（保持 registry.getTray/setTray 不动）
```

### 菜单结构（每次状态变化 `setContextMenu(Menu.buildFromTemplate)` 重建）

1. 显示 Jvedio
2. 任务面板（运行中 N）— 推 `tray:action` 事件让渲染层 `appStore.addTab('GeoTask', ...)`（参考 StatusBar 现有路径 MainView.vue:858）
3. ─ 分隔 ─
4. 播放控制组（仅 `mpv.isRunning()` 时）：片名（disabled label）/ 暂停·继续（`togglePause()`）/ 停止（复用 `quitMpv`，player-window.ts:168 同款）
5. ─ 分隔 ─
6. 检查更新（`autoUpdater.checkForUpdates()`，main.ts:296 同款）
7. 关闭窗口时收起到托盘（checkbox，接已有 `CloseToTaskBar` 键 + `configService.save`）
8. ─ 分隔 ─
9. 退出（带保护）

### 状态聚合复用

把 `task.ipc.ts:59-87` 的聚合逻辑抽成 `collectTaskStats()`（放 electron/services/task/），IPC handler 与 tray 共用；tray 额外读各 manager `listSnapshots()` 取失败数。tooltip 文案：`Jvedio — N 个任务运行中` / `Jvedio — 正在播放：{片名}`（mpv 运行时优先）/ 默认 `Jvedio`。

## 具体改动

| 文件 | 改动 |
|---|---|
| `electron/windows/tray.ts`（新） | 上述模块全部逻辑 |
| `electron/main.ts` | createTray 函数移除改调 initTray；drive-watcher 回调（:279）与 `pushUpdate`（:138）处顺带调 tray 入口 |
| `electron/services/task/base-manager.ts:43-50` | `notifyTaskChange` 单槽 hook → 多播（保留 `setTaskChangeHook` 兼容 persistence，新增 `addTaskChangeListener`）；scan/archive 走的 `triggerTaskPersist` 同路径自动生效 |
| `electron/ipc/task.ipc.ts` | 聚合逻辑抽 `collectTaskStats()` 共享导出 |
| `electron/services/mpv-service.ts` | 导出 `currentContext()`（读 :64 `currentCtx`）；在加载文件/退出播放处 dispatch 一个 `onContextChange` 多播回调 |
| `electron/windows/main-window.ts:90-96` | close handler 读 `configService.read('WindowConfig.Settings').CloseToTaskBar`（缓存读，开销可忽略），false 时不拦截 |
| `electron/services/config-service.ts` | `WindowSettingsConfig` 加 `TrayNotifications?: boolean`（默认 true），气泡通知开关 |
| `electron/preload.ts` + `electron/shared/api-contract.ts` | `api.tray.onAction(cb)` 订阅 `tray:action`（纯推送，无需 ipcHandle；跑 `check:channels` 校验有人在推） |
| `src/views/MainView.vue` | 订阅 `api.tray.onAction` → `appStore.addTab('GeoTask', '任务面板', {})` |
| `public/tray-icon-busy.png`（新素材） | 实现时用 PowerShell System.Drawing 从 tray-icon.png 生成（右下角橙点），代码里 resolveAsset 取不到时自动降级为仅 tooltip 提示 |
| 新增 `app.setAppUserModelId` | main.ts whenReady 早期，值对齐 electron-builder.yml 的 appId（实现时确认） |

### 关键行为细节

- **退出保护**：托盘「退出」点击 → `collectTaskStats().running > 0` 时先 `dialog.showMessageBox(null, {buttons:['取消','退出']})` 确认，文案说明「进度已保存，下次启动自动续跑」（复用现有 `restoreTaskState()` 机制，无需额外处理）。Alt+F4 路径本就走关闭收起不受影响。
- **徽章**：`running > 0` → `tray.setImage(busy 图标)`，否则原图。任务钩子是事件驱动，零轮询。
- **通知**（需 `TrayNotifications` 开）：① 任务钩子里检测 running 从 >0 → 0 且有刚完成项 → Notification「任务已全部完成（成功 X / 失败 Y）」；② 盘插拔在 drive-watcher 回调处加，仅当主窗口隐藏时发（`!win.isVisible()`），可见时渲染层已有 ElMessage，避免双弹。

## 不做的事（防膨胀）

- 不加开机自启（用户功能清单未含）
- 更新事件不重推系统通知（autoUpdater 现有机制不变）

## 验证

1. `npm run check:channels`（新推送通道）+ `check:envelope` + `typecheck:main`
2. `npm test`
3. `npm run electron:dev` 手动验证：右键菜单各项目（含运行中计数随任务变化）、左键恢复、关闭收起/不收起切换、退出确认框、任务运行中徽章与 tooltip、播放 mpv 后暂停/继续/停止、隐藏窗口后拔插 U 盘看系统通知（5s 轮询内触发）
4. 托盘相关纯逻辑（聚合/文案/徽章状态机）抽纯函数加 vitest 用例，随 `npm test` 跑