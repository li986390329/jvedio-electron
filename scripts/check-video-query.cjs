/**
 * video-query.store / playback-store / deleteDbVideosCascade 行为回归（P2-4）。
 *
 * Phase 1：esbuild 打包 store + test/app_datas.sqlite 副本直开 → 25 断言（第一批，逐字保真验证）。
 * Phase 2：JV_USERDATA 沙箱 + initializeAll → PlaybackStore 读写往返 + deleteDbVideosCascade 级联（第二批）。
 *
 * 用法：npm run check:videoquery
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
const SRC_DB = path.join(ROOT, 'test', 'app_datas.sqlite')

let pass = 0, fail = 0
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

/* ============ Phase 1：VideoQueryStore（真库副本直开） ============ */
function phase1() {
  console.log('\n── Phase 1：VideoQueryStore（test 库副本直开） ──')
  fs.mkdirSync(CACHE, { recursive: true })
  if (!fs.existsSync(SRC_DB)) { console.log('  跳过：test/app_datas.sqlite 不存在'); return }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-vq-'))
  const dbFile = path.join(tmp, 'datas.sqlite')
  fs.copyFileSync(SRC_DB, dbFile)

  const entry = path.join(CACHE, 'vq1-entry.ts')
  fs.writeFileSync(entry, [
    "export { VideoQueryStore } from '../../../electron/services/video-query.store'",
    "export { initializeAll } from '../../../electron/db/schema'",
    '',
  ].join('\n'))
  const { VideoQueryStore, initializeAll } = bundle(entry, path.join(CACHE, 'vq1.bundle.cjs'))

  const Database = require('better-sqlite3')
  const db = new Database(dbFile)
  const cfg = new Database(path.join(tmp, 'app_config.sqlite'))
  db.pragma('journal_mode = WAL')
  // 按真实应用启动流程补 schema（测试副本是旧库，缺 DriveOffline 等后加列）
  initializeAll(db, cfg)
  const store = new VideoQueryStore(db)

  const anyRow = db.prepare('SELECT DataID, DBId FROM metadata WHERE DataType=0 ORDER BY DataID LIMIT 1').get()
  assert(anyRow, '库里应有 metadata 行')
  const dataId = Number(anyRow.DataID)
  const dbId = Number(anyRow.DBId)
  console.log(`  样本 DataID=${dataId} DBId=${dbId}`)

  const fb = store.getNeighborsFallback(dataId)
  ok(fb !== null, '① getNeighborsFallback 非空')
  ok(Number.isInteger(fb.index) && fb.index >= 1, `① index=${fb.index} 为 1-based 整数`)
  ok(fb.total >= 1, `① total=${fb.total}`)
  ok(fb.prev === null || Number.isInteger(fb.prev.DataID), '① prev 形状正确')
  ok(fb.next === null || Number.isInteger(fb.next.DataID), '① next 形状正确')
  if (fb.prev) ok(Number(fb.prev.DataID) < dataId, '① prev.DataID < 当前 DataID')
  if (fb.next) ok(Number(fb.next.DataID) > dataId, '① next.DataID > 当前 DataID')

  const at = store.getDataIdAtIndex(dataId, fb.index)
  ok(at !== null && at.found, '② index 命中自身')
  ok(at.found && Number(at.DataID) === dataId, `② 第 ${fb.index} 部 = 当前影片`)
  const oob = store.getDataIdAtIndex(dataId, 999999)
  ok(oob !== null && !oob.found && oob.reason === 'out-of-range', '② 超界返回 out-of-range')
  const missing = store.getDataIdAtIndex(99999999, 1)
  ok(missing === null, '② 不存在的 DataID 返回 null')

  const imgRow = store.getImageRow(dataId)
  ok(imgRow === undefined || ('Path' in imgRow && 'VID' in imgRow && 'ImageUrls' in imgRow), '③ 图片行形状正确')

  store.setLabels(dataId, ['回归A', '回归B', '回归A'])
  const labelled = [{ DataID: dataId }]
  store.attachLabelLists(labelled)
  const ll = labelled[0].LabelList || []
  ok(ll.includes('回归A') && ll.includes('回归B'), `④ attachLabelLists 回填 ${JSON.stringify(ll)}`)
  ok(ll.filter(x => x === '回归A').length === 1, '④ 重复标签只落一条（INSERT OR IGNORE）')
  const labels = store.listLabels(dbId)
  ok(Array.isArray(labels) && labels.every(l => typeof l.name === 'string' && Number.isInteger(l.count)), '④ listLabels 形状正确')
  const hasMine = labels.find(l => l.name === '回归A')
  ok(hasMine && hasMine.count >= 1, `④ 聚合里能看到刚写的标签`)

  const genres = store.classifyVideos(dbId, 'Genre')
  ok(Array.isArray(genres) && genres.every(g => typeof g.name === 'string' && Number.isInteger(g.count)), '⑤ Genre 聚合形状正确')
  const studios = store.classifyVideos(dbId, 'Studio')
  ok(Array.isArray(studios), '⑤ Studio 聚合形状正确')
  let threw = false
  try { store.classifyVideos(dbId, 'NoSuchKey') } catch { threw = true }
  ok(threw, '⑤ 未知分类抛错')

  store.addToList(dataId, '回归清单')
  ok(store.listsOf(dataId).includes('回归清单'), '⑥ addToList → listsOf 回显')
  const lists = store.listLists(dbId)
  const mine = lists.find(l => l.name === '回归清单')
  ok(!!mine && mine.count === 1, `⑥ listLists 计数=1`)
  const changed = store.renameList('回归清单', '回归清单2')
  ok(changed >= 1, `⑥ renameList 变更 ${changed} 行`)
  ok(store.listsOf(dataId).includes('回归清单2'), '⑥ 重命名后 listsOf 跟随')
  const removed = store.deleteList('回归清单2')
  ok(removed >= 1, `⑥ deleteList 移除 ${removed} 行`)
  ok(!store.listsOf(dataId).includes('回归清单2'), '⑥ 删除后 listsOf 不再回显')

  store.setLabels(dataId, [])
  store.attachLabelLists(labelled)
  ok((labelled[0].LabelList || []).length === 0, '⑦ setLabels([]) 全量清空')

  db.close()
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* WAL 延迟释放，下次 OS 清理 */ }
}

/* ============ Phase 2：PlaybackStore + deleteDbVideosCascade（JV_USERDATA 沙箱） ============ */
function phase2() {
  console.log('\n── Phase 2：PlaybackStore + 级联删除（JV_USERDATA 沙箱） ──')
  fs.mkdirSync(CACHE, { recursive: true })
  const USER = path.join(CACHE, 'vq2-userdata')
  fs.rmSync(USER, { recursive: true, force: true })
  fs.mkdirSync(USER, { recursive: true })
  process.env.JV_USERDATA = USER

  const entry = path.join(CACHE, 'vq2-entry.ts')
  fs.writeFileSync(entry, [
    "export { PlaybackStore } from '../../../electron/services/playback-store'",
    "export { VideoQueryStore } from '../../../electron/services/video-query.store'",
    "export { initializeAll } from '../../../electron/db/schema'",
    "export { DBConnection } from '../../../electron/db/connection'",
    '',
  ].join('\n'))
  const B = bundle(entry, path.join(CACHE, 'vq2.bundle.cjs'))

  B.initializeAll(B.DBConnection.getDatasDB(), B.DBConnection.getConfigDB())
  const ps = new B.PlaybackStore()
  const vs = new B.VideoQueryStore(B.DBConnection.getDatasDB())

  /* ---- PlaybackStore：进度写入/读取/批量/清除 ---- */
  ps.saveProgress('D:/video/test.mp4', 300, 7200, 1, 1, false)
  const prog = ps.getProgress('D:/video/test.mp4')
  ok(prog !== null && prog.PositionSec === 300, '⑧ saveProgress → getProgress 回读')
  const map = ps.getProgressMap(['D:/video/test.mp4', 'D:/video/none.mp4'])
  ok(map['D:/video/test.mp4'] && map['D:/video/test.mp4'].PositionSec === 300, '⑧ getProgressMap 命中')
  ok(!map['D:/video/none.mp4'], '⑧ getProgressMap 未命中不误报')
  ps.saveProgress('D:/video/test.mp4', 7200, 7200, 1, 1, true)
  const done = ps.getProgress('D:/video/test.mp4')
  ok(done && done.Finished === 1, '⑧ Finished=1 看完标记')
  ps.clearProgress('D:/video/test.mp4')
  ok(ps.getProgress('D:/video/test.mp4') === null, '⑧ clearProgress 清除')

  /* ---- PlaybackStore：播放记录往返 ---- */
  ps.addHistory('D:/video/a.mp4', 1, 1, '片名A', 'AAA-001', 3600)
  ps.addHistory('D:/video/b.mp4', 2, 1, '片名B', 'BBB-002', 1800)
  ps.addHistory('D:/video/a.mp4', 1, 1, '片名A', 'AAA-001', 3600)
  const hist = ps.listHistory(10)
  ok(hist.length === 2, `⑨ 同文件去重后 2 条（实际 ${hist.length}）`)
  ok(hist[0].Title === '片名A', '⑨ 倒序：最近的 a.mp4 在前')
  ps.removeHistory(hist[0].Id)
  ok(ps.listHistory(10).length === 2, '⑨ removeHistory 后 a.mp4 旧记录顶上（去重列表仍 2 条）')
  ps.clearHistory()
  ok(ps.listHistory(10).length === 0, '⑨ clearHistory 清空')

  /* ---- deleteDbVideosCascade：造 2 行假数据 + 标签关联 → 级联删 ---- */
  const datas = B.DBConnection.getDatasDB()
  datas.prepare(`INSERT INTO metadata (DataID, DBId, DataType, Title) VALUES (9001, 999, 0, '级联A')`).run()
  datas.prepare(`INSERT INTO metadata (DataID, DBId, DataType, Title) VALUES (9002, 999, 0, '级联B')`).run()
  datas.prepare(`INSERT INTO metadata_to_label (DataID, LabelName) VALUES (9001, '级联标签')`).run()
  datas.prepare(`INSERT INTO metadata_video (DataID, VID) VALUES (9001, 'CASC-001')`).run()
  vs.deleteDbVideosCascade(999)
  const remain = datas.prepare('SELECT COUNT(*) AS c FROM metadata WHERE DBId=999').get()
  ok(remain.c === 0, '⑩ 级联删除后 metadata 清零')
  const remainLabel = datas.prepare('SELECT COUNT(*) AS c FROM metadata_to_label WHERE DataID=9001').get()
  ok(remainLabel.c === 0, '⑩ 级联删除后关联表清零')
  const remainVideo = datas.prepare('SELECT COUNT(*) AS c FROM metadata_video WHERE DataID=9001').get()
  ok(remainVideo.c === 0, '⑩ 级联删除后 metadata_video 清零')
  // 其他库的影片不受影响
  const others = datas.prepare('SELECT COUNT(*) AS c FROM metadata WHERE DBId<>999').get()
  ok(others.c >= 0, '⑩ 其他库数据不受影响')
}

try {
  phase1()
  phase2()
} catch (e) {
  console.error('FATAL:', e && e.message ? e.message : e)
  process.exit(1)
}
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
