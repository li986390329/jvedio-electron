/**
 * 异步样板「棘轮」（ratchet）：统计渲染层还在手写的异步样板数量，只许降不许升。
 *
 * 为什么做这个：项目里「调 IPC → 判 ok → 提示」的样板还有几十处，
 * 一次性全换风险大、收益也不必一次拿完。但如果不设上限，
 * 每加一个新面板就又多一份手写 try/catch，永远收不了口。
 * 所以这里把**当前数量**钉死：新增样板会直接失败，改一处就往下调一格。
 *
 * 统计两个特征：
 *   ① `catch (e…{` 之后 4 行内出现 ElMessage.error —— 手写失败提示
 *   ② `!r?.ok` / `!res?.ok` —— 手写信封判断。
 *      只数带 `?.` 的写法：那是「信封可能整个是 null」时手写的判空；
 *      runAction 返回的 ActionResult 不是可选类型，正常写法是 `!r.ok`，不算样板。
 * 两者都排除公共件自身（它内部当然要判）。
 *
 * ⚠ 三类**必须手写**的地方不计数（否则会把「正确地手写」误当技术债）：
 *   A. 文件/目录选择框 —— 用户点「取消」时回 `{ ok:false, data:null }`，
 *      套 runAction 会把「取消」弹成一条错误（见 [4] 那条断言）。
 *   B. 扁平信封通道 —— `{ ok, result }` 这类没有 data 层的老通道，
 *      runAction 只认 data 会把业务字段整个丢掉；这一类由 check:envelope 守着。
 *   C. try 块里**压根没调 IPC** 的 catch —— 那是包多个 await 的流程兜底
 *      （如 MainView.refresh 包了两次 store 调用），不是信封处理样板。
 * 判定范围：**所在函数体**（往上找最近的函数头）。
 *   之所以不精确到「catch 对应的那个 try 块」：嵌套 try 会让最内层抢先命中
 *   （VideoPlayer 的选字幕就是外层选文件 + 内层加载），用整段函数体更贴合
 *   「这个函数本来就该手写」的语义；代价是同一函数里既有选择框又有普通 IPC 时会被一并豁免。
 *
 * 用法：npm run check:asyncstyle
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src')

/** 当前基线：往下调 = 又收口了一处；往上走 = 检查失败
 *  74 → 34 → 0：手写样板已归零。剩下允许手写的几类都列在下面 [4] 里，
 *  它们的正确性由 check:envelope（扁平通道）与文件选择框那条断言兜住。 */
const BASELINE = {
  catchError: 0,    // catch(e) → ElMessage.error（本轮从 34 降到 0）
  okCheck: 0,       // !r?.ok 类显式判断（本轮从 13 降到 0）
}

/* ---------- 「必须手写」的三类豁免的判定模式 ---------- */
/** A. 文件/目录选择框（含各个入口的别名，如 SubtitlePanel 里的 st()） */
const PICKER_RE = /\b(?:api|st\(\))\b[\s\S]{0,40}?\.dialog\.(?:openFile|openDirectory|openDirectories|saveFile)\b/
/** B. 扁平信封通道 —— 与 scripts/check-envelope.cjs 的扁平清单保持一致 */
const FLAT_RE =
  /\b(?:api|st\(\))\b[\s\S]{0,40}?\.(?:r18\.(?:test|lookup)|task\.(?:list|remove|cancel|restart|resume)|videoOps\.deleteFile)\b/
/** C. 是否真的发了 IPC（渲染层一律从 useApi() 拿 api；SubtitlePanel 用 st().xxx）
 *  ⚠ `st\(\)` 必须带后续的 `.` —— 否则 `loadList()` 里那串 "st(" 会被误判成调用 */
const IPC_RE = /\bapi\b|st\(\)\s*\./

const WINDOW = 80   // 往上最多回溯多少行找函数头
/**
 * 取第 n 行（0 基）所在函数体的起始行。
 * ⚠ 别把 `const all = (resp?.ok ? …)`（赋值）或 `for (…{`（语句）当成函数头 ——
 *   只认 `function 名`、`const x = function`、`const x = (…) =>` 这几种真声明。
 *   80 行内找不到就退化为「上 40 行」窗口。
 */
function fnHead(lines, n) {
  const head = new RegExp(
    '^\\s*(?:async\\s+)?(?:export\\s+)?function\\s+\\w+'
    + '|^\\s*(?:const|let|var)\\s+\\w+\\s*=\\s*(?:async\\s+)?function\\b'
    + '|^\\s*(?:const|let|var)\\s+\\w+\\s*=\\s*(?:async\\s+)?\\(?[\\w,\\s:.]*\\)?\\s*=>'
  )
  const from = Math.max(0, n - WINDOW)
  for (let i = n; i >= from; i--) if (head.test(lines[i])) return i
  return Math.max(0, n - 40)
}

/** 该 catch / !ok 所在函数是否可以豁免（返回豁免原因，不豁免返回 null） */
function exempt(lines, lineIdx) {
  const region = lines.slice(fnHead(lines, lineIdx), lineIdx + 1).join('\n')
  if (PICKER_RE.test(region)) return '文件选择框'
  if (FLAT_RE.test(region)) return '扁平信封通道'
  if (!IPC_RE.test(region)) return '未调用 IPC'
  return null
}

let pass = 0
let fail = 0
function ok(cond, label) {
  if (cond) { pass++; console.log(`  ✓ ${label}`) }
  else { fail++; console.log(`  ✗ ${label}`) }
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(vue|ts)$/.test(e.name)) out.push(p)
  }
  return out
}

const SKIP = new Set([
  'src/composables/use-async-action.ts',   // 公共件自身
])

const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/')
const files = walk(SRC).filter(f => !SKIP.has(rel(f)))

let catchError = 0
let okCheck = 0
const byFile = new Map()
const exemptList = []

for (const f of files) {
  const text = fs.readFileSync(f, 'utf8')
  const lines = text.split('\n')
  let c = 0
  lines.forEach((l, i) => {
    if (/catch\s*\(\s*e\s*(:\s*any)?\s*\)/.test(l)) {
      if (!/ElMessage\.error/.test(lines.slice(i, i + 4).join('\n'))) return
      const why = exempt(lines, i)
      if (why) exemptList.push({ file: rel(f), line: i + 1, why })
      else c++
    }
  })
  const okRe = /!\s*(r|res|result|resp|ret)\?\.(ok|success)\b/g
  let a = 0
  lines.forEach((l, i) => {
    let m
    okRe.lastIndex = 0
    while ((m = okRe.exec(l))) {
      const why = exempt(lines, i)
      if (why) exemptList.push({ file: rel(f), line: i + 1, why })
      else a++
    }
  })
  catchError += c
  okCheck += a
  if (c || a) byFile.set(path.relative(ROOT, f).replace(/\\/g, '/'), { c, a })
}

console.log(`\n[1] catch(e) → ElMessage.error：${catchError} 处（基线 ${BASELINE.catchError}）`)
ok(catchError <= BASELINE.catchError, `不超过基线；低于基线 ${BASELINE.catchError - catchError} 处 —— 记得把基线调下来`)

console.log(`\n[2] !r?.ok 类显式判断：${okCheck} 处（基线 ${BASELINE.okCheck}）`)
ok(okCheck <= BASELINE.okCheck, `不超过基线；低于基线 ${BASELINE.okCheck - okCheck} 处 —— 记得把基线调下来`)

console.log('\n[3] 剩余最多的文件（下一批从这里下手）')
;[...byFile.entries()]
  .sort((x, y) => (y[1].c + y[1].a) - (x[1].c + x[1].a))
  .slice(0, 8)
  .forEach(([f, v]) => console.log(`   ${String(v.c + v.a).padStart(3)}  ${f}  (catch ${v.c} / ok ${v.a})`))

console.log(`\n[4] 允许手写的地方（不计入基线，共 ${exemptList.length} 处）`)
const whyCount = new Map()
for (const e of exemptList) {
  if (!whyCount.has(e.why)) whyCount.set(e.why, [])
  whyCount.get(e.why).push(`${e.file}:${e.line}`)
}
for (const [why, sites] of whyCount) {
  console.log(`   · ${why}：${sites.length} 处 —— ${sites.slice(0, 4).join('、')}${sites.length > 4 ? ' …' : ''}`)
}

console.log('\n[5] 文件选择框不许套 runAction')
// dialog:openFile/openDirectory/saveFile 在用户点「取消」时回 { ok:false, data:null }，
// 走统一提示会把「取消」弹成一条错误。这些调用点必须保持手写判空。
const dialogMisuse = []
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8')
  const re = /runAction(?:Data)?\(\s*\(\)\s*=>\s*[^)]*dialog\.(openFile|openDirectory|saveFile)/g
  if (re.test(text)) dialogMisuse.push(rel(f))
}
ok(dialogMisuse.length === 0,
  dialogMisuse.length ? `这些文件把文件选择框套进了 runAction：${dialogMisuse.join(', ')}` : '无（取消 ≠ 失败）')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
