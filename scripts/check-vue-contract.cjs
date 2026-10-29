/**
 * check:vuecontract —— 组件 props / emits 契约一致性
 *
 * 为什么查这个：前端层的契约错误全部是**静默**的 —— 不像后端少了字段会报错，
 *   · 多声明一个 emit，永远不会被发现（组件 API 在骗人：调用方 `@xxx` 不生效）；
 *   · emit 一个没声明的事件，Vue 不报错，父组件的监听永远收不到；
 *   · 收了一个 prop 却没人用，调用方以为传了能干活。
 *   DetailsView.vue 1881 行、VideoDetailPanel.vue 1500+ 行这种规模，
 *   靠 review 已经看不出「声明了但没人 emit」这类事。
 *
 * 查三件事：
 *   ① 声明了但从未 emit 的事件（死 API）；
 *   ② emit 了但没声明的事件（父组件永远收不到）；
 *   ③ 声明了但组件内完全没用到的 prop（无效入参）。
 *
 * 解析走 TypeScript 的 AST，不靠正则：因为这批名字里有 `update:modelValue`
 * 这种带冒号的事件名、也有 `[id: number, name: string]` 这种元组值类型，
 * 正则要么把名字拆成两段，要么把整个 payload 当成字段名 —— 初版用正则实现时
 * 一次报了 60 条全是假警报，反倒把真问题淹了。
 */
const fs = require('fs')
const path = require('path')
const ts = require('typescript')

const ROOT = path.join(__dirname, '..')
let pass = 0, fail = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ok   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '\n       ' + extra : '')) }
}
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.vue')) out.push(p)
  }
  return out
}

/** 取 <script setup> 的正文，并按其在整个文件中的偏移对齐（后续 Work safe） */
function extractScript(src) {
  const m = /<script([^>]*)>([\s\S]*?)<\/script>/.exec(src)
  if (!m) return null
  return { attrs: m[1], code: m[2] }
}

function findCalls(sf, targetNames) {
  const found = []
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const expr = node.expression
      const name = ts.isIdentifier(expr) ? expr.text
        : ts.isPropertyAccessExpression(expr) ? expr.name.text
          : null
      if (name && targetNames.includes(name)) found.push(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

/** 从 `defineX<{...}>()` 的类型字面量，或 `defineX({...}) / defineX([...])` 里取成员名 */
function declaredNames(call) {
  const out = []
  const arg0 = call.typeArguments?.[0] || call.arguments?.[0]
  if (!arg0) return out
  if (ts.isTypeLiteralNode(arg0) || ts.isObjectLiteralExpression(arg0)) {
    for (const m of arg0.members) {
      if (m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) out.push(m.name.text)
    }
  } else if (ts.isArrayLiteralExpression(arg0) || ts.isTupleTypeNode(arg0)) {
    for (const el of arg0.elements) {
      if (ts.isStringLiteral(el) || (ts.isLiteralTypeNode(el) && ts.isStringLiteral(el.literal))) {
        out.push(el.text || el.literal.text)
      }
    }
  }
  return [...new Set(out)]
}

function usedEmitNames(sf) {
  const names = new Set()
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const expr = node.expression
      const text = expr.getText(sf)
      // emit('x') / emit?.('x') / this.$emit('x') —— 只认第一个参数是字符串字面量的
      if (/(?:^|\.)(?:emit|\$emit)$/.test(text.replace(/[?]/g, '?')) || /\$emit$/.test(text)) {
        const a0 = node.arguments[0]
        if (a0 && ts.isStringLiteral(a0)) names.add(a0.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return names
}

/* ---------- 白名单：AST 覆盖不到的历史写法，每行必须写明原因 ---------- */
const DEAD_EMIT_ALLOW = new Set([
  'src/components/player/VideoPlayer.vue:requestExternal', // 由父组件通过 v-on="$attrs" 透传
])
const DEAD_PROP_ALLOW = new Set([
  // props 整体下传给纯函数（resolveViewState(props) / showStateNote(props)），
  // 组件里自然搜不到单独的 `hasData` 标识符 —— 这是用法问题，不是死参数。
  'src/components/common/StateBlock.vue:hasData',
])

const files = walk(path.join(ROOT, 'src'))
const deadEmits = []
const undeclared = []
const deadProps = []
let diagnosed = 0

for (const f of files) {
  const src = fs.readFileSync(f, 'utf8')
  const rel = path.relative(ROOT, f).replace(/\\/g, '/')
  const script = extractScript(src)
  if (!script || !/setup/.test(script.attrs)) continue
  const sf = ts.createSourceFile(rel, script.code, ts.ScriptTarget.Latest, true)

  const emitCalls = findCalls(sf, ['defineEmits'])
  const propCalls = findCalls(sf, ['defineProps', 'withDefaults'])
  const declared = emitCalls.flatMap(c => declaredNames(c))
  if (!declared.length && !propCalls.length && !emitCalls.length) continue
  if (declared.length) diagnosed++

  const used = new Set(usedEmitNames(sf))
  // 模板侧的 `$emit('x')` 不在 <script> 里 —— AST 看不见，单独补一把。
  // （VideoGrid / EmptyState / VideoContextMenu 这些容器组件，一大半事件就是在模板里
  //   直接转发子组件事件的，只看 script 会全报成假警报。）
  const outside = src.split(script.code).join('\n')
  for (const m of outside.matchAll(/\$?emit\s*\(\s*['"]([\w:-]+)['"]/g)) used.add(m[1])
  // 动态派发的写法：`function act(name){ emit(name as any) }` + 模板里 `act('playExternal')`。
  // 这类组件每个动作名都是「传给派发函数的字符串」，AST 里只看到一个变量，
  // 于是退一步：名字只要在文件里以字符串字面量出现过，就算投过。
  // 这份只用于「判死事件」，不能用于「判未声明」—— 否则任何字符串都会变成疑似事件名。
  const literalish = new Set()
  for (const m of src.matchAll(/['"]([a-z][\w]*(?::[\w]+)?)['"]/g)) literalish.add(m[1])
  for (const name of declared) {
    if (used.has(name) || literalish.has(name) || DEAD_EMIT_ALLOW.has(`${rel}:${name}`)) continue
    deadEmits.push(`${rel} → ${name}`)
  }
  for (const name of used) {
    if (declared.includes(name)) continue
    // 只在「这个组件确实声明了 emits」时报错，没声明 emits 的组件里的 $emit 是继承用法
    if (declared.length) undeclared.push(`${rel} → ${name}`)
  }

  const props = propCalls.flatMap(c => declaredNames(c))
  for (const name of props) {
    if (DEAD_PROP_ALLOW.has(`${rel}:${name}`)) continue
    const body = src.replace(/\b(?:defineProps|withDefaults)\s*<[\s\S]*?>\s*\([\s\S]*?\)/g, '')
    .replace(/\bdefineProps\(\s*\{[\s\S]*?\}\s*\)/g, '')
    const hits = (body.match(new RegExp(`\\b${name}\\b`, 'g')) || []).length
    if (hits === 0) deadProps.push(`${rel} → ${name}`)
  }
}

console.log(`\n=== A. 声明了但从未 emit 的事件（扫到 ${diagnosed} 个带 emits 的组件）===`)
ok(deadEmits.length === 0, '无死事件', deadEmits.join('\n       '))

console.log('\n=== B. emit 了但没声明的事件 ===')
ok(undeclared.length === 0, '所有 emit 都有对应声明', undeclared.join('\n       '))

console.log('\n=== C. 声明了但组件内未使用的 prop ===')
ok(deadProps.length === 0, '无收了不用的入参', deadProps.join('\n       '))

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
