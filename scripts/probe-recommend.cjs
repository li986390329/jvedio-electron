/**
 * probe:recommend —— 猜你喜欢端到端行为探针（临时库，绝不碰用户数据）
 *
 * 用 esbuild + electron 存根在 Node 里直跑真实 schema / repo / service：
 * 迁移建表 → 推荐 → 显式偏好 → 不感兴趣/撤销 → 曝光幂等与冷却 → 画像 → 清除 → 删除清理。
 */
const esbuild = require('esbuild')
const path = require('path')
const fs = require('fs')

const root = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ok   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')) }
}

const userData = fs.mkdtempSync(path.join(root, 'node_modules', '.cache', 'jv-recommend-'))
process.env.JV_USERDATA = userData

async function bundle() {
  const out = path.join(root, 'node_modules', '.cache', 'jv-recommend.bundle.cjs')
  await esbuild.build({
    stdin: {
      contents: `
        export { DBConnection } from '${path.join(root, 'electron/db/connection.ts').replace(/\\/g, '/')}'
        export { initializeAll } from '${path.join(root, 'electron/db/schema.ts').replace(/\\/g, '/')}'
        export { RecommendService } from '${path.join(root, 'electron/services/recommend/recommend-service.ts').replace(/\\/g, '/')}'
        export { RecommendRepo } from '${path.join(root, 'electron/db/repositories/recommend.repo.ts').replace(/\\/g, '/')}'
        export { MetadataRepo } from '${path.join(root, 'electron/db/repositories/metadata.repo.ts').replace(/\\/g, '/')}'
        export { computeRecommendations, affinityEvidenceWeight, makeFeatureKey } from '${path.join(root, 'electron/services/recommend/recommend-core.ts').replace(/\\/g, '/')}'
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs',
    outfile: out, absWorkingDir: root, logLevel: 'error',
    alias: { electron: path.join(root, 'scripts/stubs/electron-sandbox.cjs').replace(/\\/g, '/') },
    external: ['better-sqlite3'],
  })
  return out
}

;(async () => {
  const out = await bundle()
  const { DBConnection, initializeAll, RecommendService, RecommendRepo, MetadataRepo,
    computeRecommendations, affinityEvidenceWeight, makeFeatureKey } = require(out)
  const datas = DBConnection.getDatasDB()
  const configs = DBConnection.getConfigDB()

  console.log('— 迁移与种子数据 —')
  initializeAll(datas, configs)
  initializeAll(datas, configs)   // 幂等重跑
  const tables = datas.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'recommend_%'").all().map(r => r.name).sort()
  ok(tables.join(',') === 'recommend_dislike,recommend_exposure,recommend_feature_pref,recommend_operation',
    '四张功能表幂等建成（含写操作幂等表）', tables)

  const insertMovie = datas.prepare(`
    INSERT INTO metadata(DataID,DBId,Title,Path,DataType,Genre,Grade,Rating,FavoriteCount,ReleaseDate,ReleaseYear,ViewCount,PathExist,DriveOffline,UpdateDate)
    VALUES(?,1,?,?,0,?,?,?,?,?,?,?,1,0,'2026-11-24 10:00:00')
  `)
  const insertVideo = datas.prepare(`
    INSERT INTO metadata_video(DataID,VID,Studio,Series,Director,ImageUrls,Duration) VALUES(?,?,?,'','','',?)
  `)
  datas.prepare('INSERT INTO metadata_to_tagstamp(DataID,TagID) VALUES(?,?)').run(2, 2) // TAG_ID_TRANSLATED = 2
  const insertActor = datas.prepare('INSERT INTO actor_info(ActorID,ActorName) VALUES(?,?)')
  const linkActor = datas.prepare('INSERT INTO metadata_to_actor(ActorID,DataID) VALUES(?,?)')
  insertActor.run(1, '演员甲')
  for (const [id, title, grade, fav, genre] of [
    [1, '偏好来源', 0, 1, '剧情'],
    [2, '推荐候选', 0, 0, '剧情'],
    [3, '不匹配', 0, 0, '喜剧'],
    [4, '另一候选', 0, 0, '剧情'],
  ]) {
    insertMovie.run(id, title, `D:/media/${id}.mp4`, genre, grade, 8, fav, '2026-11-20', 2026, 0)
    insertVideo.run(id, `VID-${id}`, id === 3 ? '片商B' : '片商A', 118)
    if (id <= 2) linkActor.run(1, id)
  }

  const service = new RecommendService()
  const dbId = 1

  console.log('— 首屏推荐 —')
  const first = await service.load({ dbId, page: 1 })
  ok(first.total === 2, '两条候选（收藏来源影片与不匹配影片被排除）', first.total)
  const ids = first.items.map(i => i.dataId).sort()
  ok(ids.join(',') === '2,4', '候选 ID 正确', ids)
  ok(first.items[0].reasons.some(r => r.type === 'positive' && r.text.includes('收藏')), '理由追溯到收藏来源', first.items[0].reasons)
  ok(typeof first.items[0].matchScore === 'number'
    && ['high', 'medium', 'low'].includes(first.items[0].confidence)
    && first.items[0].reasons.length > 0,
  '返回展示分、证据分档与理由（旧断言恒真已修正）', first.items[0])
  const card2 = first.items.find(i => i.dataId === 2).video
  ok(card2.ReleaseDate === '2026-11-20' && card2.Duration === 118 && card2.Rating === 8
    && card2.TagIDs === '2' && card2.ReleaseYear === 2026,
  '卡片返回日期/时长/评分/中字标签/年份（与全部视频同源）', card2)

  console.log('— 输入版本 / stale —')
  ok(first.stale === false, '新快照未标过期', first.stale)
  configs.prepare(`
    INSERT INTO common_playback_progress(Path,DataID,DBId,PositionSec,DurationSec,Finished,UpdateDate)
    VALUES('D:/probe-progress.mp4',1,1,10,100,0,'2026-11-24 10:00:00')
  `).run()
  const afterProgress = await service.load({ dbId, snapshotId: first.snapshotId })
  ok(afterProgress.stale === true, '观看进度外部变化后旧快照标 stale', afterProgress.stale)

  console.log('— 快照 / 翻页 / 偏好反馈 —')
  const samePage = await service.load({ dbId, page: 1, snapshotId: first.snapshotId })
  ok(samePage.snapshotId === first.snapshotId && samePage.revision === first.revision, '同快照翻页不变 ID/修订')
  const refreshed = await service.load({ dbId, refresh: true })
  ok(refreshed.snapshotId !== first.snapshotId, '刷新产生新 snapshotId')

  const key = first.items[0].reasons[0].key
  const positiveKeys = new Map(first.items.flatMap(i => i.reasons.filter(r => r.type === 'positive'))
    .map(r => [r.key, r]))
  let pref
  for (const r of positiveKeys.values()) {
    pref = service.setPref({ dbId, key: r.key, group: r.group, name: r.name, value: -1 })
  }
  const afterPref = await service.load({ dbId, snapshotId: refreshed.snapshotId })
  ok(pref.revision > refreshed.revision, '偏好反馈递增修订号')
  ok(afterPref.snapshotId === refreshed.snapshotId, '反馈沿用 snapshotId')
  ok(afterPref.total === 0, '全部正向特征设为减少后无候选', afterPref.total)
  for (const r of positiveKeys.values()) service.setPref({ dbId, key: r.key, group: r.group, name: r.name, value: 0 })
  ok((await service.load({ dbId, snapshotId: refreshed.snapshotId })).total === 2, '移除偏好后恢复自动画像')

  console.log('— 不感兴趣 / 撤销 —')
  service.setDislike({ dbId, dataId: 2, action: 'set' })
  const afterDislike = await service.load({ dbId, snapshotId: refreshed.snapshotId })
  ok(afterDislike.total === 1 && !afterDislike.items.some(i => i.dataId === 2), '不感兴趣立即从列表移除')
  service.setDislike({ dbId, dataId: 2, action: 'undo' })
  ok((await service.load({ dbId, snapshotId: refreshed.snapshotId })).total === 2, '撤销后恢复')

  console.log('— 曝光幂等 / 不硬排除 / 主动查看 —')
  const snapForExposure = await service.load({ dbId, refresh: true })
  ok(service.recordExposure({ snapshotId: snapForExposure.snapshotId, dataId: 2 }).recorded === true, '首次曝光写入')
  ok(service.recordExposure({ snapshotId: snapForExposure.snapshotId, dataId: 2 }).recorded === false, '同快照同影片曝光幂等')
  // 反复切 Tab：曝光过的影片仍必须在推荐里，匹配分不因「看过」而丢失
  let repeated = snapForExposure
  for (let i = 0; i < 4; i += 1) {
    repeated = await service.load({ dbId, refresh: true })
    ok(repeated.items.some(x => x.dataId === 2), `第 ${i + 1} 次重开仍保留高匹配影片`)
  }
  ok(repeated.total === snapForExposure.total, '反复重开候选总数不衰减')
  for (const it of repeated.items) {
    const before = snapForExposure.items.find(x => x.dataId === it.dataId)
    ok(before && it.matchScore === before.matchScore, `影片 ${it.dataId} 匹配分不随切换下降`)
  }
  const recent = await service.load({ dbId, showRecent: true, refresh: true })
  ok(recent.items.some(i => i.dataId === 2 && i.isRecent), '主动查看可显示近期推荐项并标记')
  const rec = recent.items.find(i => i.dataId === 2)
  const other = recent.items.find(i => i.dataId === 4)
  ok(rec.matchScore === other.matchScore && rec.dataId !== other.dataId, '曝光只影响排序分，不改 matchScore')

  console.log('— 画像可见性 —')
  const profile = service.profile(dbId)
  ok(profile.features.length > 0 && profile.features[0].label, '画像按影响排序并带组名')
  ok(profile.options.some(o => o.key === key), '可选特征来自影片库')
  ok(profile.sourceCounts.favorite === 1, '来源统计：1 部收藏')

  console.log('— 清除与删除清理 —')
  const cleared = service.clear()
  ok(cleared.prefs === 0 && cleared.exposures > 0, '清除只删本功能记录', cleared)

  console.log('— 只有负向画像 / 写操作幂等 —')
  // 用空库隔离：只留显式负向偏好，不混入其它库影片派生的正向画像
  service.setPref({ dbId: 999, key: 'genre:n:剧情', group: 'genre', name: '剧情', value: -1 })
  const negSnap = await service.load({ dbId: 999, refresh: true })
  ok(negSnap.status === 'only-negative', '只有负向偏好时状态为 only-negative（不是 cold-start）', negSnap.status)
  await service.load({ dbId, refresh: true })   // 先建立 dbId=1 的会话，才能观察修订号
  const opId = 'op-probe-repeat'
  const r1 = service.setPref({ dbId, key: 'genre:n:不存在', group: 'genre', name: '不存在', value: 1, opId })
  const r2 = service.setPref({ dbId, key: 'genre:n:不存在', group: 'genre', name: '不存在', value: 1, opId })
  ok(r1.revision === r2.revision && r1.revision > 0, '相同 opId 重放不产生新修订号', [r1.revision, r2.revision])
  let conflict = false
  try { service.setDislike({ dbId, dataId: 3, action: 'set', opId }) } catch { conflict = true }
  ok(conflict, '同一 opId 不能用于不同种类写操作')

  const repo = new RecommendRepo(datas, configs)
  repo.setDislike(2, Date.now())
  repo.recordExposure('rec-manual', 2, Date.now())
  new MetadataRepo(datas).deleteByIds([2])
  ok(!datas.prepare('SELECT 1 FROM recommend_dislike WHERE DataID=2').get(), '影片删除清理不感兴趣反馈')
  ok(!datas.prepare('SELECT 1 FROM recommend_exposure WHERE DataID=2').get(), '影片删除清理曝光记录')

  console.log('— 匹配分连续性（v1.5 断崖修复，纯公式端到端） —')
  const F = (group, name) => ({ group, key: makeFeatureKey(group, name), name })
  const g = n => F('genre', n), a = n => F('actor', n), st = n => F('studio', n)
  const mk = (id, feats) => ({ dataId: id, features: feats, available: true, watchState: 'unwatched', disliked: false })
  const SG = (id, grade) => ({ dataId: id, favorite: false, grade, progressSec: null, durationSec: null, lastWatchAtMs: null })
  const sources = [
    { feats: [g('剧情'), a('演员A'), st('片商X')], grade: 5 },
    { feats: [g('剧情'), a('演员B'), st('片商X')], grade: 5 },
    { feats: [g('爱情'), a('演员A')], grade: 4 },
    { feats: [g('悬疑'), st('片商Y')], grade: 4 },
  ]
  const movies = sources.map((s, i) => mk(1000 + i, s.feats))
  const signals = sources.map((s, i) => SG(1000 + i, s.grade))
  for (const f of [
    [g('剧情'), a('演员A'), st('片商X')], [g('剧情'), a('演员A')], [g('剧情')],
    [g('剧情'), g('爱情')], [a('演员A')], [g('爱情'), a('演员B')], [st('片商X')],
    [g('剧情'), g('未知')], [g('爱情')], [a('演员B'), st('片商X')], [g('悬疑'), st('片商Y')],
    [g('悬疑')], [st('片商Y')], [g('剧情'), g('爱情'), a('演员A')],
  ]) movies.push(mk(movies.length + 1, f))
  const dist = computeRecommendations({ movies, signals, explicitPreferences: [], includeWatched: false, showRecent: false, nowMs: Date.now() })
  const uniq = [...new Set(dist.candidates.map(c => c.matchScore))].sort((x, y) => y - x)
  const gap = Math.max(...uniq.slice(1).map((v, i) => uniq[i] - v))
  ok(uniq.length >= 6 && gap <= 6 && uniq[0] >= 90,
    '匹配分多档连续、最大断层≤6、高分端保留', { 档位数: uniq.length, 最大断层: gap, 最高分: uniq[0], 分数: uniq })
  ok(affinityEvidenceWeight(1) < 1 && affinityEvidenceWeight(2) > affinityEvidenceWeight(1),
    '单条满分证据不再硬顶到 1，多证据继续升分')

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
