// 沙箱用的 electron / electron-log 存根（仅供 scripts/check-*.cjs 在 Node 里直跑主进程代码）。
// 只提供被依赖链真正读到的成员；userData 走环境变量 JV_USERDATA，便于每次跑用独立目录。
const fs = require('fs')
const path = require('path')

const app = {
  getName: () => 'jvedio-electron-probe',
  isPackaged: false,
  getPath: (name) => {
    const base = process.env.JV_USERDATA
    if (!base) throw new Error('JV_USERDATA 未设置')
    return name === 'userData' ? base : path.join(base, name)
  },
  getAppPath: () => process.env.JV_USERDATA,
  getVersion: () => '0.0.0-probe',
  on: () => {},
  once: () => {},
  whenReady: async () => {},
  quit: () => {},
}

const log = {
  info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, verbose: () => {}, silly: () => {},
  // electron-log v5 的 LogService 会写这几个 transport 配置；补上空对象让探针不再刷初始化失败栈
  transports: {
    file: { level: 'info', maxSize: 0, resolvePathFn: () => '' },
    console: { level: 'info', eol: '\n', format: '' },
  },
}

const stub = {
  __esModule: true,
  app,
  log,
  BrowserWindow: function () {},
  ipcMain: { on: () => {}, handle: () => {}, removeHandler: () => {} },
  ipcRenderer: { on: () => {}, send: () => {}, invoke: async () => ({ ok: true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true }), showMessageBox: async () => ({ response: 0 }) },
  shell: { openPath: async () => '', openExternal: async () => {} },
  nativeImage: { createFromPath: () => ({}) },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1280, height: 760 } }) },
}

// electron-log 只取 default
stub.default = log

// 资源路径配置固定指向沙箱 data 目录，避免读到用户真实库
if (process.env.JV_USERDATA) {
  fs.mkdirSync(process.env.JV_USERDATA, { recursive: true })
  fs.writeFileSync(
    path.join(process.env.JV_USERDATA, 'resource-paths.json'),
    JSON.stringify({ DataDir: path.join(process.env.JV_USERDATA, 'data') }),
  )
}

module.exports = stub
