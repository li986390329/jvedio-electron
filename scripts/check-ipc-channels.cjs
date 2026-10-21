/* 通道一致性：preload 发出的每个 IPC 通道，主进程都必须有人接 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const pre = fs.readFileSync(path.join(root, 'electron/preload.ts'), 'utf8')

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}
const mainFiles = walk(path.join(root, 'electron')).filter(f => !f.endsWith('preload.ts'))
const mainSrc = mainFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n')

// 两类通道要分开看：invoke 需要主进程有 handler；on 是订阅推送事件，需要有人在推
const invoked = new Set()
for (const re of [/invokeSafe\(\s*'([^']+)'/g, /ipcRenderer\.invoke\(\s*'([^']+)'/g]) {
  let m
  while ((m = re.exec(pre))) invoked.add(m[1])
}
const subscribed = new Set()
for (const re of [/ipcRenderer\.on\(\s*'([^']+)'/g, /ipcRenderer\.once\(\s*'([^']+)'/g]) {
  let m
  while ((m = re.exec(pre))) subscribed.add(m[1])
}
const used = new Set([...invoked, ...subscribed])

const registered = new Set()
for (const re of [/ipcHandle\(\s*ipcMain\s*,\s*'([^']+)'/g, /ipcMain\.on\(\s*'([^']+)'/g, /ipcMain\.handle\(\s*'([^']+)'/g]) {
  let m
  while ((m = re.exec(mainSrc))) registered.add(m[1])
}

// 主进程推送给渲染层的事件。
// 项目里有 emit()/push() 这类包装函数（内部才调 webContents.send），按「字符串字面量出现过」
// 判定比匹配 .send( 更准 —— 宁可放宽，也不能把「主进程确实在推」误报成漏
const pushed = new Set()
for (const re of [/['"]([a-zA-Z][\w]*:[\w]+)['"]/g]) {
  let m
  while ((m = re.exec(mainSrc))) pushed.add(m[1])
}

const orphanInvoke = [...invoked].filter(c => !registered.has(c))
const orphanSub = [...subscribed].filter(c => !pushed.has(c))
const deadEvents = [...pushed].filter(c => !used.has(c))

console.log(`preload 使用的通道: ${used.size}`)
console.log(`主进程注册的通道: ${registered.size}`)
console.log(`主进程推送的事件: ${pushed.size}`)
console.log()
console.log('=== preload invoke 了但主进程没 handler（运行时 No handler registered）===')
if (!orphanInvoke.length) console.log('  （无）')
for (const c of orphanInvoke) console.log('  ✗ ' + c)
console.log()
console.log('=== preload 订阅了但没人推（可能主进程忘了 emit）===')
if (!orphanSub.length) console.log('  （无）')
for (const c of orphanSub) console.log('  ? ' + c)
console.log()
console.log('=== 主进程推了但 preload 没订阅（可能是漏实现的功能）===')
if (!deadEvents.length) console.log('  （无）')
for (const c of deadEvents.slice(0, 40)) console.log('  · ' + c)
