/**
 * check:wishlist —— 发现栏目「意向收藏」存储的常驻行为断言
 *
 * 背景：这份清单是一块**全新的持久化数据**（<userData>/discovery-wishlist.json），
 * 三类问题都不是编译期能发现的：
 *   ① 去重键写窄了 → 站上 ABC-123、本地 ABC123，同一部片子被收藏两份；
 *   ② 字段没清洗 → 渲染层传来的 undefined / NaN 落进 JSON，下次读出来 UI 就炸；
 *   ③ 写盘不一致 → 收藏了重开 App 还在（或者反过来，add 成功却没落盘）。
 * 这里用 esbuild + electron 存根在 Node 里直跑真实服务，逐个钉住。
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

const userData = fs.mkdtempSync(path.join(root, 'node_modules', '.cache', 'jv-wish-'))
process.env.JV_USERDATA = userData

async function bundle(tag, entry = 'discovery-wishlist') {
  const out = path.join(root, 'node_modules', '.cache', `jv-wish-${tag}.bundle.cjs`)
  await esbuild.build({
    entryPoints: [path.join(root, `electron/services/${entry}.ts`)],
    bundle: true, platform: 'node', format: 'cjs',
    outfile: out, absWorkingDir: root, logLevel: 'error',
    // ⚠ electron 存根必须是「普通对象」：Proxy 没有 ownKeys，esbuild 的 __toESM
    // 会拷出一个空对象，app.getPath 直接变 undefined
    alias: { electron: path.join(root, 'scripts/stubs/electron-sandbox.cjs').replace(/\\/g, '/') },
    external: ['better-sqlite3'],
  })
  return out
}

const FILE = () => path.join(userData, 'discovery-wishlist.json')
const VID = (it) => it.vid
const KEY = (it) => it.vid.toUpperCase().replace(/[\s\-_]/g, '')

// 沙箱里没有 datas 库，「本地命中查询」必然失败 —— 那是预期分支，
// 但它的告警会把断言输出淹没，这里只放行这条特定的噪声。
const realWarn = console.warn
console.warn = (...args) => {
  const s = String(args?.[0] ?? '')
  if (s.includes('本地命中查询失败')) return
  realWarn(...args)
}

;(async () => {
  const outfile = await bundle('a')
  const store = require(outfile).discoveryWishlist

  console.log('— 基础读写 —')
  ok(store.list().length === 0, '初始清单为空')
  ok(store.has({ vid: 'ABC-123' }).has === false, 'has()：还没收藏 → false')

  const first = store.add({
    videoId: 'javliabcd', vid: ' ABC-123 ', title: '测试影片',
    coverUrl: 'https://x/p.jpg', genres: ['剧情', '剧情', ''], cast: ['甲', '乙'],
    duration: Number('abc'), rating: 8.5, note: ' 想找高清版本 ',
  })
  ok(first.added === true, 'add()：首次加入 → added=true')
  ok(first.item.vid === 'ABC-123', 'add()：番号两端空格被清掉', first.item.vid)
  ok(first.item.duration === 0, 'add()：NaN 时长清洗为 0', first.item.duration)
  ok(first.item.note === '想找高清版本', 'add()：备注两端空格被清掉', first.item.note)
  ok(JSON.stringify(first.item.genres) === '["剧情"]', 'add()：类别去重且丢空串', first.item.genres)
  ok(typeof first.item.addedAt === 'number' && first.item.addedAt > 0, 'add()：写入收藏时间')
  ok(store.has({ vid: 'ABC-123' }).has === true, 'has()：已收藏 → true')

  console.log('— 去重：番号写法不同也认同一部片子 —')
  const dup1 = store.add({ vid: 'ABC123', videoId: 'javliabcd', title: '测试影片（新标题）' })
  ok(dup1.added === false, 'add()：宽松键命中 → added=false', dup1.added)
  ok(store.list().length === 1, 'add()：清单里仍只有 1 条', store.list().length)
  ok(store.list()[0].title === '测试影片（新标题）', 'add()：重复加入会刷新标题快照')
  ok(store.list()[0].addedAt === first.item.addedAt, 'add()：重复加入保留首次收藏时间')
  ok(store.list()[0].coverUrl === 'https://x/p.jpg', 'add()：本次没带的封面不覆盖旧值')

  const dup2 = store.add({ vid: 'abc-123' })
  ok(dup2.added === false && store.list().length === 1, 'add()：大小写不同也算同一条')

  ok(store.has({ vid: 'ABC 123' }).has === true, 'has()：去连字符/空格后仍能命中')
  ok(store.has({ videoId: 'javliabcd' }).has === true, 'has()：只给 videoId 也能命中')
  ok(store.has({ videoId: 'nope' }).has === false, 'has()：无关 videoId 不误命中')

  // 批量查询：榜单 / 作品页要给几十张卡片各标一次「已收藏」，
  // 逐条 has() 会把同一个 JSON 读几十遍，所以有了 hasMany()。
  // 这里不新增条目（后面还有按条数断言的用例），只用现有的那一条做「命中 / 不命中」。
  console.log('— hasMany()：一次读盘问完整批 —')
  const batch = [
    { vid: 'ABC-123', videoId: 'javliabcd' },   // 命中
    { vid: 'ABC123' },                          // 宽松键命中
    { vid: 'ZZZ-999' },                         // 没收过
    {},                                         // 两个键都没有：不能抛，按 false
  ]
  const gotMany = store.hasMany(batch)
  ok(Array.isArray(gotMany) && gotMany.length === batch.length, 'hasMany()：返回与入参等长', gotMany)
  ok(JSON.stringify(gotMany) === JSON.stringify([true, true, false, false]),
    'hasMany()：逐条结果与 has() 一致', JSON.stringify(gotMany))
  ok(JSON.stringify(gotMany) === JSON.stringify(batch.map(b => store.has(b).has)),
    'hasMany()：与逐条 has() 完全同口径')
  ok(store.hasMany([]).length === 0, 'hasMany()：空入参 → 空数组')

  console.log('— 无番号时的去重键 —')
  store.add({ videoId: 'onlyid1', title: '只有站点 ID' })
  ok(store.list().length === 2, 'add()：无番号条目落到 videoId 键', store.list().length)
  let threw = ''
  try { store.add({}) } catch (e) { threw = e.message }
  ok(!!threw, 'add()：番号与 videoId 都没有 → 明确报错而非静默丢弃', threw)

  console.log('— 备注与移除 —')
  ok(store.setNote({ vid: 'ABC-123' }, '已找到 4K 资源') === true, 'setNote()：命中 → true')
  ok(store.list().find(x => KEY(x) === 'ABC123').note === '已找到 4K 资源', 'setNote()：写入生效')
  ok(store.setNote({ vid: 'NOPE-1' }, 'x') === false, 'setNote()：没收藏 → false')

  ok(store.remove({ vid: 'ABC123' }) === true, 'remove()：宽松键命中也能删')
  ok(store.list().length === 1, 'remove()：删后只剩 1 条', store.list().map(VID))
  ok(store.remove({ vid: 'ABC123' }) === false, 'remove()：再删一次 → false（幂等）')

  console.log('— 落盘与重开（这才是真的「收藏上了」）—')
  ok(fs.existsSync(FILE()), '写盘：文件已生成')
  ok(!fs.existsSync(FILE() + '.tmp'), '写盘：原子写的临时文件已清掉')
  const rest = require(outfile).discoveryWishlist   // 同一个 app.getPath → 同一份数据
  let fresh // 独立的模块实例，模拟「重开 App 再读」
  for (const k of Object.keys(require.cache)) if (k === outfile) delete require.cache[k]
  fresh = require(outfile).discoveryWishlist
  const reopened = fresh.list()
  ok(reopened.length === 1, '重开：条目数量不变', reopened.length)
  // 剩下的这条是「只有 videoId」的（番号那条第 4 节已被移除）→ 核对 videoId
  ok(reopened[0].videoId === 'onlyid1', '重开：条目内容不变', reopened[0])
  ok(reopened[0].inLibrary === false, '重开：无本地库时入库状态为 false')

  console.log('— 损坏文件的容错 —')
  fs.writeFileSync(FILE(), '{ 这不是合法 JSON')
  const broken = fresh.list()
  ok(Array.isArray(broken) && broken.length === 0, '文件损坏 → 按空清单处理而不是抛异常')

  console.log('— 宽松匹配键（番号 / 演员名）—')
  const lib = require(await bundle('lib', 'discovery-library'))
  ok(lib.vidLooseKey('ABC-123') === 'ABC123', 'vidLooseKey：去连字符', lib.vidLooseKey('ABC-123'))
  ok(lib.vidLooseKey('abc 123') === 'ABC123', 'vidLooseKey：空格 + 大小写归一')
  // 演员名比番号更脏：全角/全角空格/半角混写都会出现
  ok(lib.actorNameKey('三上 悠亚') === '三上悠亚', 'actorNameKey：去普通空格', lib.actorNameKey('三上 悠亚'))
  ok(lib.actorNameKey('三上\u3000悠亜') === '三上悠亜', 'actorNameKey：去全角空格')
  ok(lib.actorNameKey('ＡＢＣ') === 'ABC', 'actorNameKey：全角字母转半角', lib.actorNameKey('ＡＢＣ'))
  ok(lib.actorNameKey(' ') === '', 'actorNameKey：纯空白 → 空串')
  // findLibraryHit：两级键都要能取到
  const hitMap = new Map([
    ['ABC-123', { dataId: 7, localCoverPath: '' }],
    ['#ABC123', { dataId: 7, localCoverPath: '' }],
  ])
  ok(lib.findLibraryHit(hitMap, 'abc-123')?.dataId === 7, 'findLibraryHit：精确键命中')
  ok(lib.findLibraryHit(hitMap, 'ABC123')?.dataId === 7, 'findLibraryHit：精确落空时走宽松键')
  ok(lib.findLibraryHit(hitMap, 'NOPE-9') === null, 'findLibraryHit：都没命中 → null')
  // 沙箱里没有 datas 库：命中不到人不算错，但绝不能抛（抛会把整个详情页请求打挂）
  let actorThrew = ''
  try { ok(lib.lookupActorByName('三上悠亚') === null, 'lookupActorByName：无本地库 → null 而非抛异常') }
  catch (e) { actorThrew = e.message }
  ok(!actorThrew, 'lookupActorByName：异常被吞掉', actorThrew)
  ok(lib.lookupActorByName('') === null, 'lookupActorByName：空名字 → null')

  console.log('— 清空 —')
  fs.writeFileSync(FILE(), JSON.stringify({ version: 1, items: [{ vid: 'A-1', title: 'a', addedAt: 1 }, { vid: 'B-2', title: 'b', addedAt: 2 }] }))
  ok(fresh.count() === 2, 'count()：读出 2 条', fresh.count())
  ok(fresh.clear() === 2, 'clear()：返回清掉的条数', )
  ok(fresh.list().length === 0, 'clear()：清单已空')

  try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* ignore */ }
  try { fs.rmSync(outfile, { force: true }) } catch { /* ignore */ }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
