/**
 * check:rawsql —— 裸 SQL「棘轮」（ratchet）：ipc / services / main 三层里
 * 直接 `db.prepare(...)` 的数量只许降不许升。
 * ----------------------------------------------------------------------------
 * 为什么做这个：db 层（db/repositories、*-store、video-scope）是 SQL 的唯一合法住所。
 * 此前的架构评审（docs/architecture-review.md P1-3 / L9）已确认两类历史债：
 *   ① ipc 层 70 处 .prepare() 绕过 service/repository 直连 db（video.ipc 最多，27 处）；
 *   ② services 层 19 个文件自带 SQL（netflav-browse / player-service / scrape-task …）。
 * 一次性全迁风险大，但不设上限则每加一个 handler 就多一处裸 SQL，永远收不了口。
 * 所以把**当前数量**钉死：新增会直接失败，迁一处就把基线调一格。
 *
 * 两个指标分开钉的原因：
 *   · ipcPrepare —— 终态是 0：ipc 层只编排，SQL 必须下沉；
 *   · totalPrepare（ipc + services + main）—— 防止「从 ipc 挪到 services」这种
 *     换汤不换药的重构骗过第一个指标。把 ipc 的 SQL 迁进 *-store 时总量不变，
 *     属于合法中间态；只有在 store 里写**新的**业务 SQL 才会让总量上涨被抓。
 *
 * 计数口径：`.prepare(` 出现次数（含注释里的字样，宁严勿漏 —— 棘轮只关心不涨）。
 * 不计 electron/db/**（那是 SQL 的合法住所）与 electron/crawlers/**（插件自带读写，
 * 由 crawlers/contract.ts 约束）。
 *
 * 用法：npm run check:rawsql
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

/** 当前基线：往下调 = 又收口了一处；往上走 = 检查失败
 *  2026-11-22 首钉（架构评审 P1-4）：ipc 71 / 总量 170；同日 main.ts 两处裸 SQL
 *  下沉 repo（clearTemp → AppDatabasesRepo.list、detail:showActor → ActorRepo.getByName）→ 总量 168。 */
const BASELINE = {
  ipcPrepare: 33,    // electron/ipc/** 的 .prepare( 总数（终态 0）
  totalPrepare: 164, // ipc + services + main.ts 的总数（防「层间搬家」绕过；2026-11-30 VID 回填 SQL 下沉 repo 后 -1）
}

const TARGETS = [
  path.join(ROOT, 'electron', 'ipc'),
  path.join(ROOT, 'electron', 'services'),
  path.join(ROOT, 'electron', 'main.ts'),
]

let pass = 0
let fail = 0
function ok(cond, label) {
  if (cond) { pass++; console.log(`  ✓ ${label}`) }
  else { fail++; console.log(`  ✗ ${label}`) }
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.ts$/.test(e.name)) out.push(p)
  }
  return out
}

const files = TARGETS.flatMap((t) => (fs.statSync(t).isDirectory() ? walk(t) : [t]))

const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/')
const perFile = new Map()
let ipcCount = 0
let totalCount = 0

for (const f of files) {
  const text = fs.readFileSync(f, 'utf8')
  const n = (text.match(/\.prepare\(/g) || []).length
  if (!n) continue
  const r = rel(f)
  perFile.set(r, n)
  totalCount += n
  if (r.startsWith('electron/ipc/')) ipcCount += n
}

console.log(`\n[1] ipc 层裸 SQL：${ipcCount} 处（基线 ${BASELINE.ipcPrepare}，终态 0）`)
ok(ipcCount <= BASELINE.ipcPrepare,
  ipcCount < BASELINE.ipcPrepare
    ? `低于基线 ${BASELINE.ipcPrepare - ipcCount} 处 —— 记得把基线调下来`
    : '不超过基线')

console.log(`\n[2] 全局总量（ipc + services + main）：${totalCount} 处（基线 ${BASELINE.totalPrepare}）`)
ok(totalCount <= BASELINE.totalPrepare,
  totalCount < BASELINE.totalPrepare
    ? `低于基线 ${BASELINE.totalPrepare - totalCount} 处 —— 记得把基线调下来`
    : '不超过基线')

console.log('\n[3] 剩余最多的文件（下一批从这里下手）')
;[...perFile.entries()]
  .sort((x, y) => y[1] - x[1])
  .slice(0, 10)
  .forEach(([f, n]) => console.log(`   ${String(n).padStart(3)}  ${f}`))

console.log('\n[4] 迁移去向约定（新增/迁移时遵守，本脚本不检查）')
console.log('   · 业务查询 → db/repositories/*（有 repo 的表优先）')
console.log('   · 专属领域的成组 SQL → services/*-store.ts（参照 scan-folder-store / scan-duplicate-store）')
console.log('   · SQL 作用域/列清单 → db/video-scope.ts、db/actor-columns.ts（单一真源）')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
