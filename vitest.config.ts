import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // node 环境跑行为测试：element-plus 以 stub 顶替（与 check:composables 同一策略）
      'element-plus': path.resolve(__dirname, 'tests/stubs/element-plus.ts'),
    },
  },
  test: {
    environment: 'node',
    // 猜你喜欢的核心公式是纯函数，放在主进程侧但用同一套 node 环境单测
    include: [
      'src/**/*.spec.ts',
      'electron/services/recommend/**/*.spec.ts',
      'electron/services/disk-archive/**/*.spec.ts',
      // 托盘文案/状态机纯函数（tray-state.ts 零 electron 依赖，node 环境可直接测）
      'electron/windows/**/*.spec.ts',
    ],
    // 行为测试不需要 vite 的 electron 插件链
  },
});
