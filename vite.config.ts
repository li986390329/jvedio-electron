import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import electron from 'vite-plugin-electron/simple'
import path from 'path'

export default defineConfig({
  plugins: [
    vue({
      template: {
        // 「发现 → JavDB」使用 Electron <webview> 标签内嵌外部站点，按原生自定义元素渲染
        compilerOptions: {
          isCustomElement: (tag) => tag === 'webview',
        },
      },
    }),
    electron({
      main: {
        entry: 'electron/main.ts',
        onstart(args) {
          const dbgPort = process.env.JVEDIO_DEBUG_PORT
          if (dbgPort) args.startup(['.', '--no-sandbox', `--remote-debugging-port=${dbgPort}`])
          else args.startup()
        },
        vite: {
          build: {
            outDir: 'dist-electron',
            rollupOptions: {
              external: ['better-sqlite3', 'knex', 'electron-store', 'electron-log', 'pg']
            }
          }
        }
      },
      preload: {
        input: path.join(__dirname, 'electron/preload.ts')
      },
      renderer: process.env.NODE_ENV === 'test'
        ? undefined
        : {}
    })
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src')
    }
  },
  server: {
    port: 5173
  }
})
