/**
 * check:dirwalk —— 目录递归遍历的常驻行为断言
 *
 * 背景：ScanService 里曾有两份「枚举目录下符合条件的媒体文件」实现（同步递归 +
 * 异步显式栈），业务规则逐行重复：同一份排除目录名单、同一个 realpath 软链去重、
 * 同一个扩展名过滤。差别只在同步/异步。
 * 这类重复不报错，只表现为：给排除名单加一项却只改了一处，于是「手动扫描」与
 * 「后台自动扫描」扫出不同的文件集合 —— 用户只会觉得「这次数量怎么不一样」。
 *
 * 现在两版都走 `electron/utils/dir-walk.ts`，这里锁住：
 *   ① 同步版与异步版**结果必须逐项一致**（这是抽取的唯一硬要求）；
 *   ② 排除目录 / 软链去重 / 扩展名过滤 / 取消（shouldStop）行为不变。
 */
const esbuild = require('esbuild')
const path = require('path')
const fs = require('fs')
const os = require('os')

const root = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ok   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')) }
}

/** 改造前 scan-service 里的同步递归（逐字搬来当参照实现） */
function refSync(roots, exts) {
  const results = []
  const seen = new Set()
  const excludeDirs = new Set(['$RECYCLE.BIN', 'System Volume Information', '@eadir', '.thumbnails', 'node_modules'])
  function walk(dir) {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (excludeDirs.has(e.name)) continue
        const real = (() => { try { return fs.realpathSync(full) } catch { return full } })()
        if (seen.has(real)) continue
        seen.add(real)
        walk(full)
      } else if (e.isFile()) {
        if (exts.has(path.extname(e.name).toLowerCase())) results.push(full)
      }
    }
  }
  for (const r of roots) { try { if (fs.statSync(r).isDirectory()) walk(r) } catch { /* skip */ } }
  return results
}

;(async () => {
  const out = path.join(__dirname, '_dirwalk.bundle.cjs')
  await esbuild.build({
    entryPoints: [path.join(root, 'electron/utils/dir-walk.ts')],
    bundle: true, platform: 'node', format: 'cjs',
    outfile: out, absWorkingDir: root, logLevel: 'error',
  })
  const W = require(out)

  console.log('— 同步 / 异步 / 参照实现三者一致 —')
  const exts = new Set(['.ts', '.json', '.md'])
  for (const target of ['electron/utils', 'src/composables', 'electron/db']) {
    const dir = path.join(root, target)
    if (!fs.existsSync(dir)) continue
    const a = W.walkFilesSync([dir], { exts }).sort()
    const b = refSync([dir], exts).sort()
    const c = (await W.walkFilesAsync([dir], { exts })).sort()
    ok(JSON.stringify(a) === JSON.stringify(b), `${target}：同步版与改造前逐项一致（${a.length} 项）`)
    ok(JSON.stringify(a) === JSON.stringify(c), `${target}：同步版与异步版逐项一致`)
  }

  console.log('— 规则行为 —')
  // 临时目录必须落在项目内（与 check-composables 同理）
  const tmp = fs.mkdtempSync(path.join(root, 'node_modules', '.cache', 'jv-dw-'))
  fs.mkdirSync(path.join(tmp, 'node_modules'), { recursive: true })
  fs.mkdirSync(path.join(tmp, '.thumbnails'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'ok'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'node_modules', 'a.ts'), '')
  fs.writeFileSync(path.join(tmp, '.thumbnails', 'b.ts'), '')
  fs.writeFileSync(path.join(tmp, 'ok', 'c.ts'), '')
  fs.writeFileSync(path.join(tmp, 'ok', 'd.txt'), '')

  const got = W.walkFilesSync([tmp], { exts: new Set(['.ts']) })
    .map(p => path.relative(tmp, p).replace(/\\/g, '/')).sort()
  ok(JSON.stringify(got) === JSON.stringify(['ok/c.ts']), '排除目录 + 扩展名过滤同时生效', got)

  ok(JSON.stringify(W.walkFilesSync(['no/such/dir'], { exts })) === '[]', '根目录不存在时返回空（不抛）')

  const stopped = await W.walkFilesAsync([path.join(root, 'electron')], { exts: new Set(['.ts']) }, () => true)
  ok(stopped.length === 0, 'shouldStop 立即返回 true 时不再继续遍历')

  const onFileSeen = []
  W.walkFilesSync([path.join(tmp, 'ok')], { exts: new Set(['.ts']), onFile: f => onFileSeen.push(f) })
  ok(onFileSeen.length === 1, 'onFile 回调被触发')

  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
  fs.rmSync(out, { force: true })

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
