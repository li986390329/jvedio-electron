/**
 * 信封形状一致性：主进程 handler 成功时的返回形状，必须和 api-contract 声明的一致。
 * ------------------------------------------------------------------------------
 * 为什么单独做这一项：本项目 240 个通道里有两类信封并存
 *   ① 标准信封 `{ ok, data }`  —— 契约声明为 `IpcResult<T>`
 *   ② 扁平信封 `{ ok, ...字段 }` —— 契约声明为 `{ ok: boolean; ... }`
 * 两者本身都合法，但**声明与实现不一致**时危害很大：新调用方照契约写 `r.data.count`，
 * 拿到的一定是 undefined，而且不会报错 —— 表现为「明明入队了 100 条却提示没有」。
 * 本轮就连续挖出三处（scan:new / scrape:batch / subtitle:batch 都是实现扁平、
 * 契约却写 IpcResult，UI 里一个读 result 一个读顶层 count，各自错得不一样）。
 *
 * 判定：
 *   - handler 里出现 `return { ok: true, <非 data/error 字段> }` → 该通道是扁平实现
 *   - 契约里该方法的返回类型以 `Promise<IpcResult` 开头 → 契约说有 data → ✗ 错配
 *   - 契约里是 `Promise<{ ok: … }` / `Promise<boolean>` 等 → ✓ 一致
 *
 * 局限：只能查 handler 里**字面量**返回的对象。
 * `return someService.run()` 这种转发要到 service 内部才看得见，脚本会单独列出
 * service 里的扁平返回供人工核对（不作为失败项）。
 *
 * 用法：npm run check:envelope
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const IPC_DIR = path.join(root, 'electron/ipc')
const CONTRACT = path.join(root, 'electron/shared/api-contract.ts')

let pass = 0
let fail = 0
function ok(cond, label) {
  if (cond) { pass++; console.log(`  ✓ ${label}`) }
  else { fail++; console.log(`  ✗ ${label}`) }
}

/* ---------- 1. 解析契约：通道名 → 返回类型 ---------- */
const contract = fs.readFileSync(CONTRACT, 'utf8').split('\n')
/** 顶层命名空间 `  name: {` 的行区间 */
const nsRanges = []
for (let i = 0; i < contract.length; i++) {
  const m = contract[i].match(/^ {2}([A-Za-z][\w]*):\s*\{/)
  if (m) nsRanges.push({ ns: m[1], start: i })
}
nsRanges.forEach((r, i) => { r.end = i + 1 < nsRanges.length ? nsRanges[i + 1].start : contract.length })

/** 返回类型声明可能跨多行，从 `name:` 那行开始向后取到 `=>` 后的 `Promise<…>` 完整串 */
function returnTypeOf(ns, method) {
  const range = nsRanges.find(r => r.ns === ns)
  if (!range) return null
  for (let i = range.start; i < range.end; i++) {
    const line = contract[i]
    const m = line.match(new RegExp(`^ {4}${method}\\s*:\\s*\\(`))
    if (!m) continue
    // 声明可能跨多行（如 `Promise<{ ok: boolean; trashed?: boolean }>`），
    // 所以先拼一段，再从 `Promise<` 起做括号平衡 —— `<>` 与 `{}` 一起数才认得全
    let buf = ''
    for (let j = i; j < Math.min(i + 20, range.end); j++) buf += contract[j] + '\n'
    const pi = buf.indexOf('Promise<')
    if (pi < 0) return null
    let depth = 0
    let end = -1
    for (let k = pi + 8; k < buf.length; k++) {
      const ch = buf[k]
      if (ch === '<' || ch === '{') depth++
      else if (ch === '>' || ch === '}') { depth--; if (depth < 0) { end = k; break } }
    }
    return end < 0 ? null : buf.slice(pi + 8, end).replace(/\s+/g, ' ').trim()
  }
  return null
}

/* ---------- 2. 扫描 handler 里的扁平成功返回 ---------- */
const FLAT_OK = /return\s*\{\s*ok:\s*true\s*,/
const ipcFiles = fs.readdirSync(IPC_DIR).filter(f => f.endsWith('.ts'))

const flatReturns = []   // { file, line, channel, fields }
const forwarded = []     // handler 直接转发 service 调用（脚本看不穿）
for (const file of ipcFiles) {
  const src = fs.readFileSync(path.join(IPC_DIR, file), 'utf8')
  const lines = src.split('\n')
  let channel = null
  lines.forEach((line, i) => {
    const h = line.match(/ipcHandle\(\s*ipcMain\s*,\s*'([^']+)'/)
    if (h) { channel = h[1]; return }
    if (!FLAT_OK.test(line)) return
    // 取这一条 return 的完整字面量（可能换行）
    let buf = line
    let j = i
    while (!/\}/.test(buf) && j + 1 < lines.length) { j++; buf += '\n' + lines[j] }
    if (/\bdata\s*:/.test(buf)) return          // 有 data 就是标准信封
    const fields = [...buf.matchAll(/([A-Za-z_][\w]*)\s*:/g)]
      .map(m => m[1]).filter(k => k !== 'ok')
    // 只含 error/spread 的当标准信封看
    const real = fields.filter(k => k !== 'error')
    if (!real.length) return
    flatReturns.push({ file, line: i + 1, channel, fields: real })
  })
}

/* ---------- 3. 与契约对照 ---------- */
console.log(`\n[1] 主进程 handler 的「扁平成功返回」：${flatReturns.length} 处`)
const mismatched = []
const unmapped = []
for (const r of flatReturns) {
  if (!r.channel) { unmapped.push(r); continue }
  const [ns, method] = r.channel.split(':')
  const ret = returnTypeOf(ns, method)
  if (ret === null) { unmapped.push(r); continue }
  const std = /^IpcResult\b/.test(ret)
  if (std) mismatched.push({ ...r, ret })
}

if (!mismatched.length) console.log('  ✓ 没有「实现扁平 / 契约声明 IpcResult」的错配')
for (const m of mismatched) {
  console.log(`  ✗ ${m.channel}  (${m.file}:${m.line})`)
  console.log(`      实现返回 { ok:true, ${m.fields.join(', ')} }`)
  console.log(`      契约声明 Promise<${m.ret}> → 调用方会去读 data.*，恒为 undefined`)
}

console.log(`\n[2] 无法自动对照的（转发/service 内部返回，需人工看一眼）：${unmapped.length} 处`)
for (const u of unmapped) {
  console.log(`  · ${u.channel || '(channel?)'}  ${u.file}:${u.line}  { ${u.fields.join(', ')} }`)
}

/* ---------- 4. service 里的扁平返回（供人工核对，不算失败） ---------- */
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}
const svcFlat = []
for (const f of walk(path.join(root, 'electron/services'))) {
  const lines = fs.readFileSync(f, 'utf8').split('\n')
  lines.forEach((line, i) => {
    if (!FLAT_OK.test(line)) return
    let buf = line
    let j = i
    while (!/\}/.test(buf) && j + 1 < lines.length) { j++; buf += '\n' + lines[j] }
    if (/\bdata\s*:/.test(buf)) return
    const fields = [...buf.matchAll(/([A-Za-z_][\w]*)\s*:/g)].map(m => m[1]).filter(k => k !== 'ok' && k !== 'error')
    if (!fields.length) return
    svcFlat.push(`${path.relative(root, f).replace(/\\/g, '/')}:${i + 1}  { ${fields.join(', ')} }`)
  })
}
console.log(`\n[3] electron/services 里的扁平成功返回（可能被 handler 原样转发）：${svcFlat.length} 处`)
for (const s of svcFlat) console.log('  · ' + s)

/* ---------- 5. 反向：扁平信封通道不许套 runAction ----------
 * runAction / runActionData 只认 `data` 字段。若某个通道契约声明的就是扁平信封
 * （`Promise<{ ok: …; trashed?; alreadyGone? }` 这种没有 data 层的），套上去会把
 * 真正有用的字段整个丢掉，而且**不报错** —— 表现为「删除成功却提示失败」。
 * 已知的扁平通道：r18.lookup / r18.test / videoOps.deleteFile / task.* 等。
 */
const flatChannels = []
for (const r of nsRanges) {
  for (let i = r.start; i < r.end; i++) {
    const m = contract[i].match(/^ {4}([A-Za-z][\w]*)\s*:\s*\(/)
    if (!m) continue
    const ret = returnTypeOf(r.ns, m[1])
    if (ret && /^\{\s*ok\b/.test(ret)) flatChannels.push(`${r.ns}.${m[1]}`)
  }
}

function walkSrc(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkSrc(p, out)
    else if (/\.(vue|ts)$/.test(e.name)) out.push(p)
  }
  return out
}
const misuse = []
for (const f of walkSrc(path.join(root, 'src'))) {
  const text = fs.readFileSync(f, 'utf8')
  const rel = path.relative(root, f).replace(/\\/g, '/')
  const re = /runAction(?:Data)?\s*\(([\s\S]{0,400}?)\)\s*[,)]/g
  let m
  while ((m = re.exec(text))) {
    for (const ch of flatChannels) {
      const [ns, method] = ch.split('.')
      // 只认 `ns.method(`（含可选链写法 ns?.method(）
      if (new RegExp(`\\b${ns}\\??\\.${method}\\s*\\(`).test(m[1])) {
        misuse.push(`${rel} → ${ch}`)
        break
      }
    }
  }
}

console.log(`\n[4] 扁平信封通道（无 data 层，共 ${flatChannels.length} 个）：${flatChannels.join(', ')}`)
ok(misuse.length === 0,
  misuse.length
    ? `这些地方把扁平通道套进了 runAction，字段会被静默丢弃：${[...new Set(misuse)].join(' / ')}`
    : 'runAction 没有被用在扁平信封通道上')

ok(mismatched.length === 0, `handler 实现与契约声明一致（错配 ${mismatched.length} 处）`)
ok(true, `已登记 ${flatReturns.length} 处扁平返回 + ${svcFlat.length} 处 service 扁平返回`)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
