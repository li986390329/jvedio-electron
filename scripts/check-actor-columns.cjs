/**
 * check:actorcolumns —— actor_info「列清单」单一真源的常驻回归锁
 *
 * 背景：同一张表此前有 4 份手写列清单（见 db/actor-columns.ts 头注释）：
 *   actor.repo FIELDS(24) / stats.ipc ACTOR_COLS(19, 别名 a) / discovery-library ×2 /
 *   image-path-service ×3。它们没有任何一处差别是「故意的」——都是按需拼出来的。
 *   后果：schema 加列只有被改到的那份跟上，其余悄悄少列；
 *         discovery-library 的精确/宽松两条 SQL 还会互相漂移。
 *
 * 锁五件事：
 *   ① 各组列名不重复、非空，且都真在 schema.ts 的 actor_info 建表语句里；
 *   ② 各组都是 ACTOR_FULL_COLUMNS 的子集（不许出现「凭空冒出来的列」）；
 *   ③ actorSelect() 生成的片段正确（含别名 / 不带别名）；
 *   ④ actor.repo 的 INSERT 列也全部来自同一份真源；
 *   ⑤ electron 下不再出现手写的多列 actor_info SELECT（迁移脚本读的是老 schema，豁免）。
 */
const esbuild = require('esbuild')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const CACHE = path.join(ROOT, 'node_modules', '.cache', 'jv-actorcols')

let pass = 0, fail = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ok   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '\n       ' + extra : '')) }
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === '_probe' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.ts$/.test(e.name)) out.push(p)
  }
  return out
}

const COLS_FILE = path.join(ROOT, 'electron/db/actor-columns.ts')
const files = walk(path.join(ROOT, 'electron'))

/* ---------- schema.ts 里 actor_info 的真实列（唯一权威） ---------- */
const schema = fs.readFileSync(path.join(ROOT, 'electron/db/schema.ts'), 'utf8')
const tableMatch = /CREATE TABLE IF NOT EXISTS actor_info \(([\s\S]*?)\n\s*\)/.exec(schema)
if (!tableMatch) { ok(false, '从 schema.ts 取到 actor_info 建表语句'); process.exit(1) }
// 一行常常写多个列（Country VARCHAR(500), Nation VARCHAR(500), …），所以是全文舀匹配，
// 不是逐行取第一个；只认「列名 + 类型」的模式，DEFAULT/PRIMARY KEY 之类不会误命中。
const flat = tableMatch[1].replace(/\s+/g, ' ')
const SCHEMA_COLS = new Set()
const TYPE_RE = /([A-Za-z_]\w*)\s+(VARCHAR|INT|INTEGER|TEXT|FLOAT|REAL|BOOLEAN|BLOB|NUMERIC)\s*(?:\([^)]*\))?/g
for (let mm = TYPE_RE.exec(flat); mm; mm = TYPE_RE.exec(flat)) SCHEMA_COLS.add(mm[1])
ok(SCHEMA_COLS.size >= 24, `从 schema.ts 解析出 actor_info 列（${SCHEMA_COLS.size} 个）`)

async function main() {
  fs.mkdirSync(CACHE, { recursive: true })
  const out = path.join(CACHE, 'bundle.cjs')
  await esbuild.build({
    entryPoints: [COLS_FILE], bundle: true, platform: 'node', format: 'cjs',
    outfile: out, absWorkingDir: ROOT, logLevel: 'error',
  })
  const m = require(out)

  const GROUPS = {
    ACTOR_FULL_COLUMNS: m.ACTOR_FULL_COLUMNS,
    ACTOR_LIST_COLUMNS: m.ACTOR_LIST_COLUMNS,
    ACTOR_AVATAR_COLUMNS: m.ACTOR_AVATAR_COLUMNS,
    ACTOR_MIN_COLUMNS: m.ACTOR_MIN_COLUMNS,
  }

  console.log('\n=== A. 各组自身的完整性 ===')
  const full = new Set(GROUPS.ACTOR_FULL_COLUMNS)
  for (const [name, cols] of Object.entries(GROUPS)) {
    const arr = Array.from(cols || [])
    ok(arr.length > 0, `${name} 非空`)
    ok(new Set(arr).size === arr.length, `${name} 内无重复列`, arr.join(','))
    const bad = arr.filter(c => !SCHEMA_COLS.has(c))
    ok(bad.length === 0, `${name} 的每一列都在 schema.ts 里`, bad.join(','))
    if (name !== 'ACTOR_FULL_COLUMNS') {
      const extra = arr.filter(c => !full.has(c))
      ok(extra.length === 0, `${name} ⊆ ACTOR_FULL_COLUMNS`, extra.join(','))
    }
  }
  const uncovered = [...SCHEMA_COLS].filter(c => !full.has(c))
  ok(uncovered.length === 0, 'ACTOR_FULL_COLUMNS 覆盖 schema 全部列', uncovered.join(','))

  console.log('\n=== B. actorSelect() 生成片段 ===')
  ok(m.actorSelect(['ActorID', 'ActorName']) === 'ActorID,ActorName', '无别名时不加前缀',
     m.actorSelect(['ActorID', 'ActorName']))
  ok(m.actorSelect(['ActorID', 'ActorName'], 'a') === 'a.ActorID,a.ActorName', '带别名时每列都加前缀',
     m.actorSelect(['ActorID', 'ActorName'], 'a'))
  ok(m.actorSelect(GROUPS.ACTOR_AVATAR_COLUMNS) === 'ActorID,ActorName,ImagePath,ImageUrl',
     'AVATAR 组 = 头像判定所需四列', m.actorSelect(GROUPS.ACTOR_AVATAR_COLUMNS))
  // 列表组刻意不带大字段：一次几百行时 ExtraInfo 之类的 TEXT 会被整段捞出来
  const bigFind = ['ExtraInfo', 'CreateDate', 'UpdateDate'].filter(c => GROUPS.ACTOR_LIST_COLUMNS.includes(c))
  ok(bigFind.length === 0, 'ACTOR_LIST_COLUMNS 不带 ExtraInfo/CreateDate/UpdateDate', bigFind.join(','))

  console.log('\n=== C. 调用方不再手写多列 SELECT ===')
  // 形如 `SELECT ActorID, ActorName, ... FROM actor_info`（≥2 列才算「列清单」；单列 DISTINCT 不拦）
  const INLINE = /SELECT\s+((?:[A-Za-z_]+\.)?ActorID\s*,|\s*(?:[A-Za-z_]+\.)?ActorName\s*,)[\s\S]{0,400}?FROM\s+actor_info\b/i
  const EXEMPT = new Set([
    'electron/db/migration/legacy-clean-migrator.ts', // 读的是老库 schema，列不一定存在
    'electron/db/actor-columns.ts',                   // 真源自己当然要写列名
  ])
  const offenders = []
  for (const f of files) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/')
    if (EXEMPT.has(rel)) continue
    const s = fs.readFileSync(f, 'utf8')
    const mm = INLINE.exec(s)
    if (mm) offenders.push(rel + ': ' + mm[0].replace(/\s+/g, ' ').slice(0, 90))
  }
  ok(offenders.length === 0, '多列 actor_info SELECT 全部走 actorSelect()', offenders.join('\n       '))

  console.log('\n=== D. 各组仍被使用（防止加了组没人用）===')
  const corpus = files.filter(f => path.resolve(f) !== path.resolve(COLS_FILE))
    .map(f => fs.readFileSync(f, 'utf8')).join('\n')
  for (const name of ['ACTOR_FULL_COLUMNS', 'ACTOR_LIST_COLUMNS', 'ACTOR_AVATAR_COLUMNS', 'ACTOR_MIN_COLUMNS', 'actorSelect']) {
    ok(new RegExp('\\b' + name + '\\b').test(corpus), `${name} 仍被使用`)
  }

  console.log('\n=== E. actor.repo 的 INSERT 列同源 ===')
  const repo = fs.readFileSync(path.join(ROOT, 'electron/db/repositories/actor.repo.ts'), 'utf8')
  const ins = /INSERT INTO actor_info \(([^)]+)\)/.exec(repo)
  ok(!!ins, '取到 actor.repo 的 INSERT 列清单')
  if (ins) {
    const cols = ins[1].split(',').map(s => s.trim())
    const bad = cols.filter(c => !full.has(c))
    ok(bad.length === 0, 'INSERT 的每一列都在 ACTOR_FULL_COLUMNS 里', bad.join(','))
    ok(!/ActorID,ActorName,Country/.test(repo), 'actor.repo 不再内联整串列字面量')
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}

main().catch(e => { console.error(e); process.exit(1) })
