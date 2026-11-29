/**
 * probe:disk-analyze —— 磁盘分析端到端探针（临时库 + 临时文件，绝不碰用户数据）
 *
 * 验证四件事：
 *   ① 实时 stat 汇总（含分段合并、缺失文件）
 *   ② 评分口径（Rating 0~10 折半 vs Grade 0~5）
 *   ③ 批量删除只删源文件：文件消失，metadata 行与刮削字段保留，仅 Path/PathExist 清空
 *   ④ 分段影片失败/成功的整体语义（本探针覆盖全成功路径）
 */
const esbuild = require('esbuild')
const path = require('path')
const fs = require('fs')

const root = path.resolve(__dirname, '..')
const cache = path.join(root, 'node_modules', '.cache')
fs.mkdirSync(cache, { recursive: true })
const userData = fs.mkdtempSync(path.join(cache, 'jv-disk-'))
process.env.JV_USERDATA = userData

let pass = 0, fail = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ok   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')) }
}

async function bundle() {
  const out = path.join(cache, 'jv-disk-analyze.bundle.cjs')
  const stub = path.join(root, 'scripts', 'stubs', 'electron-sandbox.cjs').replace(/\\/g, '/')
  await esbuild.build({
    stdin: {
      contents: `
        export { DBConnection } from '${path.join(root, 'electron/db/connection.ts').replace(/\\/g, '/')}'
        export { initializeAll } from '${path.join(root, 'electron/db/schema.ts').replace(/\\/g, '/')}'
        export { DiskAnalyzeService } from '${path.join(root, 'electron/services/disk-analyze-service.ts').replace(/\\/g, '/')}'
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs',
    outfile: out, absWorkingDir: root, logLevel: 'error',
    alias: { electron: stub, 'electron-log': stub },
    external: ['better-sqlite3'],
  })
  return out
}

;(async () => {
  const out = await bundle()
  const { DBConnection, initializeAll, DiskAnalyzeService } = require(out)
  const datas = DBConnection.getDatasDB()
  const configs = DBConnection.getConfigDB()
  initializeAll(datas, configs)

  const media = path.join(userData, 'media')
  fs.mkdirSync(media, { recursive: true })
  const p = (name) => path.join(media, name)
  const MB = 1024 * 1024
  fs.writeFileSync(p('a.mp4'), Buffer.alloc(3 * MB))
  fs.writeFileSync(p('b.mp4'), Buffer.alloc(8 * MB))
  fs.writeFileSync(p('cd1.mp4'), Buffer.alloc(4 * MB))
  fs.writeFileSync(p('cd2.mp4'), Buffer.alloc(5 * MB))

  const insert = datas.prepare(`
    INSERT INTO metadata(DataID,DBId,Title,Size,Path,DataType,Grade,Rating,FavoriteCount,ReleaseDate,PathExist,DriveOffline)
    VALUES(@id,1,@title,@size,@path,0,@grade,@rating,0,'2026-11-20',1,0)
  `)
  const insertVideo = datas.prepare(`INSERT INTO metadata_video(DataID,VID,SubSection,ImageUrls,Duration) VALUES(@id,@vid,@sub,@img,@dur)`)
  const rows = [
    { id: 1, title: '低分大片', size: 3 * MB, path: p('a.mp4'), grade: 1, rating: 0, vid: 'LOW-001', sub: '', img: '{"smallimage_local":"cover.jpg"}', dur: 100 },
    { id: 2, title: '高分影片', size: 8 * MB, path: p('b.mp4'), grade: 0, rating: 9, vid: 'HIGH-002', sub: '', img: '', dur: 120 },
    { id: 3, title: '分段低分', size: 9 * MB, path: p('cd1.mp4'), grade: 2, rating: 0, vid: 'SUB-003', sub: `${p('cd1.mp4')}|${p('cd2.mp4')}`, img: '', dur: 180 },
    { id: 4, title: '文件已丢', size: 6 * MB, path: p('missing.mp4'), grade: 0, rating: 0, vid: 'GONE-004', sub: '', img: '', dur: 90 },
  ]
  for (const r of rows) { insert.run(r); insertVideo.run(r) }
  datas.prepare('INSERT INTO app_databases(DBId,Name,Count,DataType,ImagePath,ViewCount,Hide,ScanPath,CreateDate,UpdateDate) VALUES(1,?,0,0,?,0,0,?,?,?)')
    .run('测试库', '', '', '2026-11-25 00:00:00', '2026-11-25 00:00:00')

  const service = new DiskAnalyzeService(datas)
  console.log('— 实时统计 —')
  const snap = await service.analyze(1, 'probe-1')
  ok(snap.summary.movieCount === 4, '四部影片纳入统计', snap.summary.movieCount)
  ok(snap.summary.totalBytes === 20 * MB, '实时占用 = 3+8+9 MB（缺失文件计 0）', snap.summary.totalBytes)
  ok(snap.summary.missingCount === 1 && snap.summary.missingBytes === 6 * MB, '缺失文件按快照大小提示', snap.summary)
  ok(snap.summary.lowRatedCount === 3 && snap.summary.lowRatedBytes === 12 * MB, '低分/未评分统计含缺失项（缺失文件不计占用）', { count: snap.summary.lowRatedCount, bytes: snap.summary.lowRatedBytes })
  const byId = new Map(snap.items.map(i => [i.dataId, i]))
  ok(byId.get(2).rating === 4.5 && byId.get(2).ratingSource === 'rating', 'Rating 9 折半为 4.5 星', byId.get(2))
  ok(byId.get(1).rating === 1 && byId.get(1).ratingSource === 'grade', '无 Rating 时回退 Grade', byId.get(1))
  ok(byId.get(3).size === 9 * MB && byId.get(3).paths.length === 2, '分段影片两段合并统计', byId.get(3))
  ok(byId.get(3).wasteScore === 9 * MB * 0.6, '可释放分 = 体积 ×（1−评分/5）', byId.get(3).wasteScore)
  ok(byId.get(4).missing === true && byId.get(4).size === 0, '缺失影片标记 missing 且不计占用', byId.get(4))

  console.log('— 批量删除：只删文件，保留刮削 —')
  const res = await service.deleteMovies(1, [1, 3])
  ok(res.deleted === 2 && res.failed === 0, '两部全部删除成功', res)
  ok(res.freedBytes === 12 * MB, '释放字节 = 3+4+5 MB', res.freedBytes)
  ok(!fs.existsSync(p('a.mp4')) && !fs.existsSync(p('cd1.mp4')) && !fs.existsSync(p('cd2.mp4')), '源文件与两个分段都已删除')
  ok(fs.existsSync(p('b.mp4')), '未选中的影片文件保留')

  const deletedRows = datas.prepare('SELECT DataID,Title,Path,PathExist,Grade,Rating,Hash FROM metadata WHERE DataID IN (1,3) ORDER BY DataID').all()
  ok(deletedRows.length === 2, '库内记录仍存在（没有调用 deleteInfo）', deletedRows)
  ok(deletedRows.every(r => r.Path === '' && r.PathExist === 0), 'Path/PathExist 已清空，默认列表自动排除')
  ok(deletedRows[0].Title === '低分大片' && deletedRows[0].Grade === 1, '刮削/评分字段保留（第一条）', deletedRows[0])
  ok(deletedRows[1].Title === '分段低分' && deletedRows[1].Grade === 2, '刮削/评分字段保留（分段条）', deletedRows[1])

  const after = datas.prepare('SELECT COUNT(*) AS c FROM metadata WHERE DBId=1 AND DataType=0 AND Path IS NOT NULL AND Path <> \'\'').get().c
  ok(after === 2, '库计数按有路径影片更新为 2', after)

  console.log('— 再次分析：删除项不再出现 —')
  const snap2 = await service.analyze(1, 'probe-2')
  ok(snap2.summary.movieCount === 2, '删除后仅剩两部有路径影片', snap2.summary.movieCount)
  ok(snap2.summary.totalBytes === 8 * MB, '占用只剩未删除的高分影片', snap2.summary.totalBytes)

  DBConnection.closeAll()
  try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响断言 */ }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
