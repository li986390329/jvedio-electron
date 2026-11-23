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
    include: ['src/**/*.spec.ts'],
    // 行为测试不需要 vite 的 electron 插件链
  },
});
