/**
 * 扫描入库（ScanService.handleImport + ScanImportWriter 的去重规则）行为回归。
 *
 * 为什么单独给它一个脚本：这段是全应用最容易改坏的地方 ——「同番号多文件 / 移动文件 /
 * 重压制版 / 分段视频合并」四条规则互相咬合，写错不会报错，只会悄悄把用户的库搞乱
 * （多出重复条目、把仍有文件的记录路径抢走、CD2 覆盖 CD1）。类型检查完全拦不住。
 *
 * 做法：esbuild 把主进程代码打包成 CJS（electron 用存根、better-sqlite3 用真的），
 * 在临时目录里建一份真实 sqlite → 建表 → 造真实文件 → 逐条跑 19 个场景 → 断言结果。
 *
 * 【这些期望值是怎么来的】不是拍脑袋写的：先把改造前（git HEAD）的版本用同一份场景脚本
 * 跑一遍，再把拆出 ScanImportWriter 之后的版本跑一遍，两份输出逐字节一致（除路径前缀），
 * 才把结果固化成下面的期望。也就是说这里锁的是「重构前就有的行为」，不是新行为。
 *
 * 用法：npm run check:scanimport
 */
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const CACHE = path.join(ROOT, 'node_modules', '.cache', 'jv-probe')
const ESBUILD = path.join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild')
const STUB = path.join(__dirname, 'stubs', 'electron-sandbox.cjs').replace(/\\/g, '/')

let pass = 0
let fail = 0
function ok(cond, label) {
  if (cond) { pass++; console.log(`  ✓ ${label}`) }
  else { fail++; console.log(`  ✗ ${label}`) }
}

function bundle(entryTs, outCjs) {
  execFileSync(process.execPath, [
    ESBUILD, entryTs,
    '--bundle', '--platform=node', '--format=cjs',
    `--outfile=${outCjs}`,
    '--external:better-sqlite3', '--external:electron', '--external:electron-log',
    `--alias:electron=${STUB}`,
    `--alias:electron-log=${STUB}`,
    '--log-level=warning',
  ], { cwd: ROOT, stdio: 'pipe' })
  return require(outCjs)
}

async function main() {
  fs.mkdirSync(CACHE, { recursive: true })

  // ---- 打包：scan-service + 建表 ----
  const entry = path.join(CACHE, 'scan-import-entry.ts')
  fs.writeFileSync(entry, [
    "export { scanService } from '../../../electron/services/scan-service'",
    "export { initializeAll } from '../../../electron/db/schema'",
    "export { DBConnection } from '../../../electron/db/connection'",
    '',
  ].join('\n'))
  const bundleFile = path.join(CACHE, 'scan-import.bundle.cjs')

  // ---- 沙箱目录：必须在 JV_USERDATA 设置之后再 require ----
  const USER = path.join(CACHE, 'scan-import-userdata')
  fs.rmSync(USER, { recursive: true, force: true })
  fs.mkdirSync(USER, { recursive: true })
  process.env.JV_USERDATA = USER

  let B
  try {
    B = bundle(entry, bundleFile)
  } catch (e) {
    console.log('  ✗ 打包失败：' + (e.stderr ? e.stderr.toString().slice(0, 800) : e.message))
    process.exit(1)
  }

  const FILES = path.join(USER, 'files')
  fs.mkdirSync(FILES, { recursive: true })

  const mk = (rel, size) => {
    const p = path.join(FILES, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, Buffer.alloc(size))
    return p
  }
  const rm = (p) => { try { fs.unlinkSync(p) } catch { /* 已删 */ } }
  const rel = (p) => String(p).replace(/\\/g, '/').split(USER.replace(/\\/g, '/') + '/').join('')

  const item = (o) => {
    if (!o) return null
    return {
      filePath: o.filePath,
      fileName: path.basename(o.filePath),
      fileSize: o.size,
      hash: o.hash || '',
      vid: o.vid || '',
      videoType: 0,
      isCHS: false,
      isHDV: false,
      subSection: o.subSection || '',
      subSectionPaths: o.subSectionPaths,
      skip: o.skip,
      notImportReason: o.notImportReason,
    }
  }

  const db = B.DBConnection.getDatasDB()
  B.initializeAll(db, B.DBConnection.getConfigDB())

  const got = {}
  const step = async (name, items) => {
    const r = await B.scanService.handleImport(items.map(item), 1)
    got[name] = r
    return r
  }

  // ========== 有 VID ==========
  const f1 = mk('v/f1.mp4', 100)
  const f2 = mk('v/f2.mp4', 3000)
  await step('全新入库', [{ filePath: f1, size: 100, hash: 'h1', vid: 'ABP-001' }])
  await step('同path同size', [{ filePath: f1, size: 100, hash: 'h1', vid: 'ABP-001' }])
  await step('同size不同path且原文件在', [{ filePath: f2, size: 100, hash: 'h2', vid: 'ABP-001' }])
  await step('不同size同段位且原文件在', [{ filePath: f2, size: 3000, hash: 'h3', vid: 'ABP-001' }])
  rm(f1)
  await step('原文件已删→认领移动', [{ filePath: f2, size: 3000, hash: 'h3', vid: 'ABP-001' }])
  await step('同path同size带分段标记', [{ filePath: f2, size: 3000, hash: 'h3', vid: 'ABP-001', subSection: '-cd2' }])

  // ========== 分段合并 ==========
  const c1 = mk('multi/ABP-002-cd1.mp4', 500)
  const c2 = mk('multi/ABP-002-cd2.mp4', 700)
  const merged = { filePath: c1, size: 1200, hash: 'hm', vid: 'ABP-002', subSectionPaths: [c1, c2] }
  await step('分段合并入库', [merged])
  await step('分段合并再来一次', [{ ...merged }])

  // ========== 有 Hash 无 VID ==========
  const g1 = mk('h/g1.mp4', 50)
  const g2 = mk('h/g2.mp4', 50)
  await step('hash全新', [{ filePath: g1, size: 50, hash: 'HASH-1' }])
  await step('同hash同path', [{ filePath: g1, size: 50, hash: 'HASH-1' }])
  await step('同hash不同path且原件在', [{ filePath: g2, size: 50, hash: 'HASH-1' }])
  rm(g1)
  await step('hash原件已删→认领移动', [{ filePath: g2, size: 50, hash: 'HASH-1' }])

  // ========== 无 VID 无 Hash ==========
  const n1 = mk('a/same.mp4', 80)
  const n2 = mk('b/same.mp4', 80)
  await step('无vid无hash全新', [{ filePath: n1, size: 80 }])
  await step('无vid无hash同path', [{ filePath: n1, size: 80 }])
  rm(n1)
  await step('文件名+大小兜底认领移动', [{ filePath: n2, size: 80 }])

  // ========== 显式跳过 / 同批次重复 / 空输入 ==========
  await step('显式跳过', [{ filePath: mk('x/tiny.mp4', 1), size: 1, skip: true, notImportReason: 1 }])
  const dup = { filePath: mk('x/dup.mp4', 900), size: 900, hash: 'hd', vid: 'ABP-009' }
  await step('同批次内重复', [dup, { ...dup }])
  await step('空输入', [])
  await step('全null', [null, null])

  // ============================================================
  // 断言
  // ============================================================
  console.log('\n[1] 每条去重规则的判定（新/更/跳）')

  const expect = {
    '全新入库': [1, 0, 0],
    '同path同size': [0, 0, 1],
    '同size不同path且原文件在': [0, 0, 1],
    '不同size同段位且原文件在': [0, 0, 1],
    '原文件已删→认领移动': [0, 1, 0],
    '同path同size带分段标记': [0, 0, 1],
    '分段合并入库': [1, 0, 0],
    '分段合并再来一次': [0, 1, 0],
    'hash全新': [1, 0, 0],
    '同hash同path': [0, 0, 1],
    '同hash不同path且原件在': [0, 0, 1],
    'hash原件已删→认领移动': [0, 1, 0],
    '无vid无hash全新': [1, 0, 0],
    '无vid无hash同path': [0, 0, 1],
    '文件名+大小兜底认领移动': [0, 1, 0],
    '显式跳过': [0, 0, 1],
    '同批次内重复': [1, 0, 1],
    '空输入': [0, 0, 0],
    '全null': [0, 0, 0],
  }
  for (const [name, [a, u, s]] of Object.entries(expect)) {
    const r = got[name]
    ok(r && r.newAdded === a && r.updated === u && r.skipped === s,
      `${name} → 新${a} 更${u} 跳${s}（实际 新${r?.newAdded} 更${r?.updated} 跳${r?.skipped}）`)
  }

  console.log('\n[2] 落库结果')

  const rows = db.prepare('SELECT DataID, Path, Size, Hash FROM metadata ORDER BY DataID').all()
  ok(rows.length === 5, `库里 5 条记录（实际 ${rows.length}）`)

  const abp1 = rows.find(r => r.Hash === 'h3')
  ok(!!abp1 && rel(abp1.Path) === 'files/v/f2.mp4', '移动后 ABP-001 的路径跟到新位置（没丢记录、没多一条）')

  const vid = db.prepare('SELECT DataID, VID, SubSection FROM metadata_video ORDER BY DataID').all()
  const mergedRow = vid.find(r => r.VID === 'ABP-002')
  ok(!!mergedRow && String(mergedRow.SubSection).includes('|')
    && String(mergedRow.SubSection).includes('cd1') && String(mergedRow.SubSection).includes('cd2'),
    '分段合并：一条记录承载 cd1|cd2 两段（不是两条记录）')

  const vids = vid.map(r => r.VID).filter(Boolean).sort()
  ok(JSON.stringify(vids) === JSON.stringify(['ABP-001', 'ABP-002', 'ABP-009']),
    `VID 集合 = ${JSON.stringify(vids)}`)

  console.log('\n[3] 公共约定')
  const src = fs.readFileSync(path.join(ROOT, 'electron/services/scan-service.ts'), 'utf8')
  const writer = fs.readFileSync(path.join(ROOT, 'electron/services/scan-import-writer.ts'), 'utf8')
  ok(!/async run\(/.test(src), 'ScanService.run 已删（编排与 scan-manager 重复、且无调用方）')
  ok(!/detectSegmentedVideos|enumerateFilesUSN|validateScanConfig/.test(src),
    '三个零引用的方法已删（USN 空实现 / 分段识别 / 配置校验）')
  ok(/new ScanImportWriter/.test(src) && /ScanImportWriter/.test(writer),
    '去重规则住在 scan-import-writer.ts，ScanService 只做编排')
  ok(!/private insertOne|private postInsert/.test(src), 'insertOne / postInsert 已随去重规则搬走')

  // 清理（临时目录在缓存里，失败也留着方便排查，成功就删）
  try { fs.rmSync(path.join(CACHE, 'scan-import-userdata'), { recursive: true, force: true }) } catch { /* ignore */ }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  if (fail) process.exit(1)
}

main().catch(e => { console.error('脚本异常：', e); process.exit(1) })
