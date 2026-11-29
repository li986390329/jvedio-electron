/**
 * check:cssdup —— 业务样式重复的下沉锁
 *
 * 为什么要它：CSS 是全项目唯一没有脚本兜底的重复源。此前为了「顺手」，
 *  同一个视图根容器的十件套被 6 个 .vue 各抄一遍、同一张封面图的四件套被
 *  5 个面板各抄一遍、设置页的面板头被 10 个面板各抄一遍 —— 其中 settings.css
 *  早就写好了 `.set-*` 共享外壳，那 10 份只是没人删的遗留。现在标题统一由
 *  SettingsView 的内容头渲染，面板自己的按钮统一走 `.set-ops`。
 *  这类重复的危险不在体积，而在「改一处改不到全部」：任何一次有意识的调整
 *  只能落到当时打开的那一份，同一个设置页里于是出现
 *  「这几个面板像同一个模板印的，那几个不像」的观感。
 *
 * 锁三件事：
 *   ① 已经下沉到 design-system.css / settings.css 的整段样式，不许在任何 .vue 里原样重现；
 *   ② 已迁移走的旧类名（`.panel-head`）不许再出现；
 *   ③ 这两个共享文件里定义的类必须有人用（防止加了新类却没人使，变成新的假真源）。
 */
const fs = require('fs')
const path = require('path')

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

const DS_FILE = path.join(ROOT, 'src/styles/design-system.css')
const SET_FILE = path.join(ROOT, 'src/styles/settings.css')

/** 取某个类选择器 `X { ... }` 的声明集合（去注释、去空白、按分号切） */
function bodyOf(css, sel) {
  const i = css.indexOf(sel)
  if (i < 0) return null
  const open = css.indexOf('{', i)
  const close = css.indexOf('}', open)
  if (open < 0 || close < 0) return null
  return norm(css.slice(open + 1, close))
}
function norm(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '')
    .split(';')
    .map(x => x.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .sort()
    .join(';')
}

const ds = fs.readFileSync(DS_FILE, 'utf8')
const set = fs.readFileSync(SET_FILE, 'utf8')
const vueFiles = walk(path.join(ROOT, 'src'))

/* ---------- ① 已下沉的整段样式不许原样重现 ---------- */
console.log('\n=== A. 已下沉到共享样式里的规则，.vue 里不许再抄一份 ===')
const SUNK = {
  '.ds-view-root': bodyOf(ds, '.ds-view-root {'),
  '.ds-img-cover': bodyOf(ds, '.ds-img-cover {'),
  '.set-ops': bodyOf(set, '.set-ops {'),
  '.set-alert': bodyOf(set, '.set-alert {'),
}
for (const [k, v] of Object.entries(SUNK)) ok(!!v, `取到共享样式 ${k} 的规则体`)

const offenders = []
for (const f of vueFiles) {
  const src = fs.readFileSync(f, 'utf8')
  const rel = path.relative(ROOT, f).replace(/\\/g, '/')
  for (const m of src.matchAll(/<style(?:[^>]*)>([\s\S]*?)<\/style>/g)) {
    for (const r of m[1].matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const body = norm(r[2])
      if (!body) continue
      for (const [k, v] of Object.entries(SUNK)) {
        if (!v) continue
        if (body === v) offenders.push(`${rel} 重复了 ${k} 的全部声明：${r[1].trim()}`)
      }
    }
  }
}
ok(offenders.length === 0, '没有 .vue 原样复制已下沉的规则', offenders.join('\n       '))

/* ---------- ② 已迁移走的旧类名不许复活 ---------- */
console.log('\n=== B. 已迁移走的旧类名 ===')
const revived = []
for (const f of vueFiles) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/')
  if (!rel.startsWith('src/components/settings/')) continue
  const src = fs.readFileSync(f, 'utf8')
  if (/\.panel-head|class="panel-head"/.test(src)) revived.push(rel)
}
ok(revived.length === 0, '设置面板不再自选 .panel-head（统一用 set-panel / set-ops）', revived.join('\n       '))

/* ---------- ③ 共享类必须有人用 ---------- */
console.log('\n=== C. 共享类仍被使用（防止变成新的假真源）===')
const allVue = vueFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n')
function defined(css) {
  return [...new Set([...css.matchAll(/^(\.[a-z][\w-]*)\s*[,{]/gm)].map(m => m[1]))]
}
for (const [file, css, label] of [[DS_FILE, ds, 'design-system.css'], [SET_FILE, set, 'settings.css']]) {
  const classes = defined(css).filter(c => !c.startsWith('.el-'))
  ok(classes.length > 0, `${label} 至少含一个类定义`)
  const unused = classes.filter(c => !allVue.includes(c.slice(1)))
  ok(unused.length === 0, `${label} 里定义的类都有人用`, unused.join(','))
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
