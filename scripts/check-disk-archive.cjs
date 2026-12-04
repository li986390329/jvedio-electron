/**
 * 磁盘归档（planArchive → executeArchive）行为回归。
 *
 * 为什么单独给它一个脚本：归档是「真动用户文件」的功能 —— 分段只搬 CD1、字幕断链、
 * 进度丢失、路径没回写，任何一处出错都不会报错，只会悄悄把库和磁盘搞乱。
 * 类型检查完全拦不住，必须在真实 sqlite + 真实文件上跑通整条管线。
 *
 * 做法（与 check-scan-import.cjs 同一套沙箱）：esbuild 打包主进程代码
 * （electron/electron-log 用存根、better-sqlite3 用真的）→ 临时目录建真实 sqlite
 * → 造真实文件（单文件/分段/只读/字幕/nfo/图片目录）→ planArchive 断言计划
 * → executeArchive 断言移动结果 + DB 回写 + 播放进度迁移。
 *
 * 用法：npm run check:archive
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

  const entry = path.join(CACHE, 'disk-archive-entry.ts')
  fs.writeFileSync(entry, [
    "export { planArchive, executeArchive, peekPlan } from '../../../electron/services/disk-archive-service'",
    "export { initializeAll } from '../../../electron/db/schema'",
    "export { DBConnection } from '../../../electron/db/connection'",
    "export { ArchiveRepo } from '../../../electron/db/repositories/archive.repo'",
    '',
  ].join('\n'))

  // ---- 沙箱目录：必须在 JV_USERDATA 设置之后再 require ----
  const USER = path.join(CACHE, 'disk-archive-userdata')
  fs.rmSync(USER, { recursive: true, force: true })
  fs.mkdirSync(USER, { recursive: true })
  process.env.JV_USERDATA = USER

  let B
  try { B = bundle(entry, path.join(CACHE, 'disk-archive.bundle.cjs')) }
  catch (e) {
    console.log('  ✗ 打包失败：' + (e.stderr ? e.stderr.toString().slice(0, 800) : e.message))
    process.exit(1)
  }

  const FILES = path.join(USER, 'files')
  const mk = (rel, size, readonly) => {
    const p = path.join(FILES, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, Buffer.alloc(size))
    if (readonly) fs.chmodSync(p, 0o444)
    return p
  }

  // ---- 建库：metadata + metadata_video 最小结构（initializeAll 全量建表） ----
  const db = B.DBConnection.getDatasDB()
  const cfg = B.DBConnection.getConfigDB()
  B.initializeAll(db, cfg)

  const insertFilm = (dataId, title, p, subSection, imageUrls, genre) => {
    db.prepare(`INSERT INTO metadata (DataID, DBId, Title, Path, Size, DataType, PathExist, Genre)
      VALUES (?, 1, ?, ?, ?, 0, 1, ?)`).run(dataId, title, p, subSection ? 2 : 1, genre || '')
    db.prepare(`INSERT INTO metadata_video (DataID, VID, SubSection, ImageUrls)
      VALUES (?, ?, ?, ?)`).run(dataId, title, subSection || '', imageUrls || '')
  }

  // ---- 场景构造 ----
  const A1 = mk('srcA/ABC-123.mp4', 100)
  const A2 = mk('srcA/ABC-123.srt', 10)
  const A3 = mk('srcA/ABC-123.nfo', 5)
  mk('srcA/ABC-123.zh.srt', 8)
  fs.mkdirSync(path.join(FILES, 'srcA', 'fanart'), { recursive: true })
  const A4 = mk('srcA/fanart/cover.jpg', 20)
  const B1 = mk('srcB/DEF-456-cd1.mp4', 60)
  const B2 = mk('srcB/DEF-456-cd2.mp4', 70, true) // 只读分段
  const B3 = mk('srcB/DEF-456.zh.srt', 9)
  const DST = path.join(FILES, 'dst')
  fs.mkdirSync(DST, { recursive: true })

  insertFilm(1, 'ABC-123', A1, '', JSON.stringify({ bigimage_local: path.join(FILES, 'srcA', 'fanart', 'cover.jpg') }), '中文字幕,巨乳')
  insertFilm(2, 'DEF-456', B1, `${B1}|${B2}`, '')

  // 播放进度（旧行）：归档后应迁到新路径
  cfg.prepare(`INSERT INTO common_playback_progress (Path, DataID, DBId, PositionSec, DurationSec)
    VALUES (?, 2, 1, 100.5, 3600)`).run(B1)
  cfg.prepare(`INSERT INTO common_playback_history (Path, DataID, DBId, VID)
    VALUES (?, 2, 1, 'DEF456')`).run(B1)

  const opts = {
    targetDir: DST,
    nameTemplate: '{VID}',
    subFolderPerFilm: true,
    includeSubtitles: true, includeNfo: true, includeImageDirs: true,
    cleanEmptySourceDirs: true, migratePlayback: true,
  }

  // ==================== 计划 ====================
  console.log('— planArchive：命名/分段/关联文件/只读标记 —')
  const plan = await B.planArchive({ dbId: 1, dataIds: [1, 2], options: opts })
  ok(plan.summary.total === 2, `计划含 2 部影片（实际 ${plan.summary.total}）`)
  ok(plan.planId.startsWith('plan_'), '计划 ID 形如 plan_*')

  const p1 = plan.items.find(i => i.dataId === 1)
  const p2 = plan.items.find(i => i.dataId === 2)
  ok(p1 && p1.newBaseName === 'ABC-123', `单文件基名 = 番号（${p1 && p1.newBaseName}）`)
  const kinds1 = p1.files.map(f => f.kind).sort().join(',')
  ok(kinds1 === 'imagedir,nfo,subtitle,subtitle,video', `单文件随迁 .srt+.zh 字幕+nfo+图片目录（${kinds1}）`)
  ok(p1.files.some(f => f.kind === 'subtitle' && f.from.endsWith('ABC-123.zh.srt')), '.zh 字幕随迁')
  ok(p1.files.some(f => f.kind === 'imagedir' && f.to.endsWith('fanart')), 'fanart 图片目录随迁')
  ok(p1.files.filter(f => f.kind === 'video').length === 1, '单文件只有 1 个视频目标')

  ok(p2 && p2.newBaseName === 'DEF-456', `分段基名 = 番号（${p2 && p2.newBaseName}）`)
  const segs = p2.files.filter(f => f.kind === 'video').map(f => path.basename(f.to)).sort()
  ok(segs.join(',') === 'DEF-456-CD1.mp4,DEF-456-CD2.mp4', `分段保留 -CD{n} 规范命名（${segs.join(',')}）`)
  ok(p2.files.some(f => f.from.endsWith('DEF-456.zh.srt') && f.to.endsWith('DEF-456.zh.srt')), '分段片 .zh 字幕尾巴保留')
  ok(p2.readOnlyCount >= 1, `只读文件已标记（${p2 && p2.readOnlyCount}）`)
  ok(p2.files.every(f => !f.to.includes('undefined') && !f.to.includes('NaN')), '目标路径无 undefined/NaN')

  // ==================== 执行 ====================
  console.log('— executeArchive：移动 / 回写 / 进度迁移 —')
  const progressEvents = []
  const result = await B.executeArchive(plan.planId, {
    onProgress: p => progressEvents.push(p),
    isCanceled: () => false,
  })
  ok(result.moved === 2 && result.failed.length === 0, `2 部全部成功（moved=${result.moved} failed=${result.failed.length}）`)
  ok(result.fileCount === p1.files.length + p2.files.length, `移动文件数一致（${result.fileCount}）`)

  // 目标落位
  ok(fs.existsSync(path.join(DST, 'ABC-123', 'ABC-123.mp4')), '单文件落位 {target}/{番号}/{番号}.mp4')
  ok(fs.existsSync(path.join(DST, 'ABC-123', 'ABC-123.zh.srt')), '.zh 字幕落位')
  ok(fs.existsSync(path.join(DST, 'ABC-123', 'ABC-123.nfo')), 'nfo 落位')
  ok(fs.existsSync(path.join(DST, 'ABC-123', 'fanart', 'cover.jpg')), 'fanart 目录整迁')
  ok(fs.existsSync(path.join(DST, 'DEF-456', 'DEF-456-CD1.mp4')) && fs.existsSync(path.join(DST, 'DEF-456', 'DEF-456-CD2.mp4')), '分段双段落位')
  // 只读分段能被移动（执行前 chmod 放开）
  ok(!fs.existsSync(B2) && fs.existsSync(path.join(DST, 'DEF-456', 'DEF-456-CD2.mp4')), '只读源文件成功移动')
  // 源目录被清空删除（cleanEmptySourceDirs）
  ok(!fs.existsSync(path.join(FILES, 'srcA')), '空源目录 srcA 已清理')
  ok(!fs.existsSync(path.join(FILES, 'srcB')), '空源目录 srcB 已清理')

  // DB 回写
  const m1 = db.prepare('SELECT Path, PathExist FROM metadata WHERE DataID=1').get()
  ok(m1.Path === path.join(DST, 'ABC-123', 'ABC-123.mp4') && m1.PathExist === 1, `metadata.Path 回写（${m1.Path}）`)
  const m2 = db.prepare('SELECT Path FROM metadata WHERE DataID=2').get()
  ok(m2.Path === path.join(DST, 'DEF-456', 'DEF-456-CD1.mp4'), `分段片主路径回写到 CD1（${m2.Path}）`)
  const v2 = db.prepare('SELECT SubSection FROM metadata_video WHERE DataID=2').get()
  const subParts = String(v2.SubSection).split('|').map(s => path.basename(s)).sort().join(',')
  ok(subParts === 'DEF-456-CD1.mp4,DEF-456-CD2.mp4', `SubSection 全分段回写（${subParts}）`)
  const v1 = db.prepare('SELECT ImageUrls FROM metadata_video WHERE DataID=1').get()
  // ImageUrls 是 JSON 字符串，路径分隔符为转义双反斜杠 —— 断言用同形态
  ok(String(v1.ImageUrls).includes(path.join(DST, 'ABC-123', 'fanart').replace(/\\/g, '\\\\')), 'ImageUrls 本地路径前缀已重写到新目录') || console.log('    实际 ImageUrls =', v1.ImageUrls)
  // 归档标记：成功归档的两部写入 ArchiveDate（供列表显示「已归档」）
  const stamp = db.prepare('SELECT ArchiveDate FROM metadata WHERE DataID IN (1,2)').all()
  ok(stamp.length === 2 && stamp.every(r => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(r.ArchiveDate || ''))),
    `成功归档写入 ArchiveDate（${stamp.map(r => r.ArchiveDate).join(' / ')}）`)
  // 清单查询必须带出标记，否则渲染层拿不到「已归档」
  const listed = new B.ArchiveRepo(db).listForArchive(1, 100)
  ok(listed.length >= 2 && listed.filter(r => !!r.ArchiveDate).length >= 2,
    `listForArchive 带出 ArchiveDate（${listed.filter(r => !!r.ArchiveDate).length} 部已归档）`)

  // 播放进度迁移
  const prog = cfg.prepare('SELECT Path FROM common_playback_progress WHERE DataID=2').all()
  ok(prog.length === 1 && prog[0].Path === path.join(DST, 'DEF-456', 'DEF-456-CD1.mp4'), `播放进度迁移到新路径（${prog.length} 行）`)
  const hist = cfg.prepare('SELECT Path FROM common_playback_history WHERE DataID=2').all()
  ok(hist.length === 1 && hist[0].Path === path.join(DST, 'DEF-456', 'DEF-456-CD1.mp4'), `播放历史迁移到新路径（${hist.length} 行）`)

  // 进度推送
  ok(progressEvents.some(p => p.phase === 'done' && p.progress === 100), '进度推送覆盖到 done/100')
  ok(progressEvents.some(p => p.message.includes('DEF-456')), '进度消息带番号')

  // ==================== 冲突：目标重名 → _1 后缀 ====================
  console.log('— 冲突消解：目标重名加 _1 —')
  mk('srcC/ABC-123.mp4', 50)
  insertFilm(3, 'ABC-123', path.join(FILES, 'srcC', 'ABC-123.mp4'), '')
  const plan2 = await B.planArchive({ dbId: 1, dataIds: [3], options: { ...opts, cleanEmptySourceDirs: false } })
  const c1 = plan2.items[0]
  ok(c1.status === 'conflict' && c1.conflicts.length === 1, `重名目标标 conflict（${c1.status}）`)
  const r2 = await B.executeArchive(plan2.planId, { onProgress: () => {}, isCanceled: () => false })
  ok(r2.moved === 1, '冲突影片仍执行成功')
  ok(fs.existsSync(path.join(DST, 'ABC-123', 'ABC-123_1.mp4')), '重名目标自动加 _1 后缀落位')
  ok(fs.existsSync(path.join(DST, 'ABC-123', 'ABC-123.mp4')), '原同名目标未被覆盖')

  // ==================== 异常：源全缺失 → error ====================
  console.log('— 异常：源文件全缺失 —')
  db.prepare(`INSERT INTO metadata (DataID, DBId, Title, Path, Size, DataType, PathExist)
    VALUES (4, 1, 'ghost', 'X:/gone/GH-001.mp4', 1, 0, 1)`).run()
  db.prepare(`INSERT INTO metadata_video (DataID, VID, SubSection, ImageUrls) VALUES (4, 'GH001', '', '')`).run()
  const plan3 = await B.planArchive({ dbId: 1, dataIds: [4], options: opts })
  ok(plan3.items[0].status === 'error', '源缺失影片标记 error 不可归档')
  ok(plan3.summary.error === 1, '汇总 error 计数 = 1')

  // ==================== peekPlan / 计划消费 ====================
  const peek = B.peekPlan(plan2.planId)
  ok(peek === null, '执行后的计划已从缓存消费删除')

  // ==================== 同批同名番号：跨片 _1 消解 + 图片目录冲突跳过 ====================
  console.log('— 同批同名番号：第二部自动 _1，图片目录保留原位 —')
  const D1 = mk('srcD/DUP-001.mp4', 40)
  fs.mkdirSync(path.join(FILES, 'srcD', 'poster'), { recursive: true })
  mk('srcD/poster/p.jpg', 5)
  const E1 = mk('srcE/DUP-001.mp4', 45)
  fs.mkdirSync(path.join(FILES, 'srcE', 'poster'), { recursive: true })
  mk('srcE/poster/q.jpg', 6)
  insertFilm(5, 'DUP-001', D1, '', '')
  insertFilm(6, 'DUP-001', E1, '', JSON.stringify({ bigimage_local: path.join(FILES, 'srcE', 'poster', 'q.jpg') }))
  const plan4 = await B.planArchive({ dbId: 1, dataIds: [5, 6], options: opts })
  const dItem = plan4.items.find(i => i.dataId === 5)
  const eItem = plan4.items.find(i => i.dataId === 6)
  ok(dItem.files.every(f => !path.basename(f.to).includes('_1')), '第一部（计划顺序在前）目标无 _1')
  ok(eItem.files.filter(f => f.kind === 'video').some(f => path.basename(f.to) === 'DUP-001_1.mp4'),
    `第二部同名番号自动 _1（${eItem.files.filter(f => f.kind === 'video').map(f => path.basename(f.to)).join(',')}）`)
  ok(eItem.status === 'conflict' && eItem.conflicts.length >= 1, '第二部标 conflict')
  ok(eItem.files.filter(f => f.kind === 'imagedir').every(f => path.basename(f.to) === 'poster'),
    '第二部图片目录目标不变（执行时跳过语义）')
  const r4 = await B.executeArchive(plan4.planId, { onProgress: () => {}, isCanceled: () => false })
  ok(r4.moved === 2 && r4.failed.length === 0, `两部都执行成功（moved=${r4.moved} failed=${r4.failed.length}）`)
  ok(fs.existsSync(path.join(DST, 'DUP-001', 'DUP-001.mp4')), '第一部落位')
  ok(fs.existsSync(path.join(DST, 'DUP-001', 'DUP-001_1.mp4')), '第二部落位 _1')
  ok(fs.existsSync(path.join(DST, 'DUP-001', 'poster', 'p.jpg')), '第一部 poster 正常迁移')
  ok(fs.existsSync(path.join(FILES, 'srcE', 'poster', 'q.jpg')), '第二部 poster 保留原位（不覆盖第一部的）')
  ok(!fs.existsSync(E1) && fs.existsSync(D1) === false, '两部源视频均已移走')
  ok(!fs.existsSync(path.join(FILES, 'srcD')), '第一部空源目录已清理')
  ok(fs.existsSync(path.join(FILES, 'srcE')), '第二部源目录保留（poster 未迁走，非空）')
  const eUrls = db.prepare('SELECT ImageUrls FROM metadata_video WHERE DataID=6').get()
  ok(String(eUrls.ImageUrls).includes('srcE'), '第二部 ImageUrls 保持旧路径（图片目录未迁移时不得重写）')

  // ==================== 归档方案：按女优归类（{Actor}/{VID}）====================
  console.log('— 归档方案：按女优 / 未分类兜底 —')
  // 主女优 = metadata_to_actor 首条（入库序）；film1 有女优 + 类型，film2 无
  db.prepare('INSERT INTO actor_info (ActorID, ActorName) VALUES (9001, ?)').run('苍井空')
  db.prepare('INSERT INTO metadata_to_actor (ActorID, DataID) VALUES (9001, 1)').run()
  const plan5 = await B.planArchive({ dbId: 1, dataIds: [1], options: { ...opts, dirTemplate: '{Actor}/{VID}' } })
  const aItem = plan5.items[0]
  ok(aItem.targetFilmDir.includes('苍井空') && aItem.targetFilmDir.includes('ABC-123'),
    `按女优目标 = 女优/番号（${aItem.targetFilmDir}）`)
  ok(aItem.status === 'ok' || aItem.status === 'conflict' || aItem.status === 'warn', '再归档计划可执行')
  const plan6 = await B.planArchive({ dbId: 1, dataIds: [2], options: { ...opts, dirTemplate: '{Actor}/{VID}' } })
  ok(plan6.items[0].targetFilmDir.includes('未分类'), `无女优影片归入「未分类」（${plan6.items[0].targetFilmDir}）`)
  const r5 = await B.executeArchive(plan5.planId, { onProgress: () => {}, isCanceled: () => false })
  ok(r5.moved === 1 && fs.existsSync(path.join(DST, '苍井空', 'ABC-123', 'ABC-123.mp4')), '按女优方案执行落位')
  ok(fs.existsSync(path.join(DST, '苍井空', 'ABC-123', 'ABC-123.zh.srt')), '女优方案下字幕随迁到女优目录')

  // ==================== 归档方案：按系列归类（{Series}/{VID}）====================
  console.log('— 归档方案：按系列 —')
  db.prepare('UPDATE metadata_video SET Series = ? WHERE DataID = 2').run('DEF出品系列')
  const plan7 = await B.planArchive({ dbId: 1, dataIds: [2], options: { ...opts, dirTemplate: '{Series}/{VID}' } })
  ok(plan7.items[0].targetFilmDir.includes('DEF出品系列'),
    `按系列目标 = 系列/番号（${plan7.items[0].targetFilmDir}）`)
  const plan8 = await B.planArchive({ dbId: 1, dataIds: [4], options: { ...opts, dirTemplate: '{Series}/{VID}' } })
  ok(plan8.items[0].status === 'error', '无系列且源缺失的影片仍不可归档')
  // 从未成功归档的影片标记必须为空（列表据此区分「未归档」）
  const never = db.prepare("SELECT ArchiveDate FROM metadata WHERE DataID = 4").get()
  ok(!never?.ArchiveDate, '未归档影片 ArchiveDate 保持空')

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => {
  console.error('探针异常：', e)
  process.exit(1)
})
