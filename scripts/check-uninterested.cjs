/**
 * check:uninterested —— 发现栏在线影片「不感兴趣」标记的常驻行为断言
 *
 * 这份数据独立落 <userData>/discovery-uninterested.json，键口径必须和
 * discovery-wishlist 一致（番号宽松 + 站点 videoId），否则详情面板标过、
 * 列表卡片却认不出来。这里用 esbuild + electron 存根在 Node 直跑真实服务。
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

const userData = fs.mkdtempSync(path.join(root, 'node_modules', '.cache', 'jv-uninterested-'))
process.env.JV_USERDATA = userData

;(async () => {
  const out = path.join(root, 'node_modules', '.cache', 'jv-uninterested.bundle.cjs')
  await esbuild.build({
    entryPoints: [path.join(root, 'electron/services/discovery-uninterested.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: out,
    absWorkingDir: root, logLevel: 'error',
    alias: { electron: path.join(root, 'scripts/stubs/electron-sandbox.cjs').replace(/\\/g, '/') },
    external: ['better-sqlite3'],
  })
  const store = require(out).discoveryUninterested
  const FILE = path.join(userData, 'discovery-uninterested.json')

  console.log('— 标记 / 撤销 / 幂等 —')
  ok(store.list().length === 0, '初始清单为空')
  ok(store.has({ vid: 'ABC-123' }).has === false, 'has()：未标记 → false')
  const first = store.set({ videoId: 'javdb01', vid: ' ABC-123 ', title: ' 测试影片 ' }, true)
  ok(first.has === true && first.changed === true, 'set(true)：首次标记生效', first)
  ok(store.has({ vid: 'ABC123' }).has === true, 'has()：番号宽松键命中')
  ok(store.has({ videoId: 'javdb01' }).has === true, 'has()：只给站点 ID 也命中')
  ok(store.has({ videoId: 'other' }).has === false, 'has()：无关 ID 不误命中')
  ok(fs.existsSync(FILE), '标记已落盘到独立 JSON')
  const rec = JSON.parse(fs.readFileSync(FILE, 'utf-8')).items[0]
  ok(rec.vid === 'ABC-123' && rec.title === '测试影片', '写入前清洗空格')

  const again = store.set({ vid: 'abc-123' }, true)
  ok(again.has === true && again.changed === false && store.list().length === 1,
    'set(true)：重复标记幂等，不新增记录', again)
  const undo = store.set({ videoId: 'JAVDB01' }, false)
  ok(undo.has === false && undo.changed === true && store.list().length === 0,
    'set(false)：按站点 ID 大写也能撤销', undo)
  ok(store.set({ vid: 'ABC-123' }, false).changed === false, 'set(false)：重复撤销幂等')

  console.log('— 批量查询（榜单一次问完整批） —')
  store.set({ videoId: 'id1', vid: 'ABC-123' }, true)
  store.set({ videoId: 'id2', vid: 'ZZZ-999' }, true)
  const batch = [
    { videoId: 'id1' }, { vid: 'abc123' }, { videoId: 'id2' },
    { vid: 'NOPE-1' }, {},
  ]
  const got = store.hasMany(batch)
  ok(JSON.stringify(got) === JSON.stringify([true, true, true, false, false]),
    'hasMany()：宽松键 / 站点 ID / 空入参口径一致', got)
  ok(store.hasMany([]).length === 0, 'hasMany()：空数组返回空数组')

  console.log('— 清空 —')
  ok(store.clear() === 2 && store.list().length === 0, 'clear()：清掉全部标记')

  console.log(`\n结果 ${pass}/${pass + fail}`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
