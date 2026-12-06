// 探针：地址配置页跟随站点加速最快地址（server-address-sync.service.ts）
// 用 esbuild + electron 存根在 Node 里直跑真实 config + 同步服务，全程只写 node_modules/.cache。
const fs = require('fs')
const path = require('path')
const esbuild = require('esbuild')

const root = path.resolve(__dirname, '..')
const ud = path.join(root, 'node_modules/.cache/jv-server-sync-probe')
fs.mkdirSync(path.join(ud, 'data'), { recursive: true })
process.env.JV_USERDATA = ud

let pass = 0, fail = 0
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ok  ' + msg) }
  else { fail++; console.log('FAIL  ' + msg + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')) }
}

;(async () => {
  const out = path.join(root, 'node_modules/.cache/jv-server-sync.bundle.cjs')
  await esbuild.build({
    stdin: {
      contents: `
        export { DBConnection } from '${path.join(root, 'electron/db/connection.ts').replace(/\\/g, '/')}'
        export { initializeAll } from '${path.join(root, 'electron/db/schema.ts').replace(/\\/g, '/')}'
        export { configService } from '${path.join(root, 'electron/services/config-service.ts').replace(/\\/g, '/')}'
        export { syncPreferredServerBases, syncPreferredActorBase, setActorSourcesReloader, peekPreferredBases } from '${path.join(root, 'electron/services/server-address-sync.service.ts').replace(/\\/g, '/')}'
      `,
      resolveDir: root, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', outfile: out,
    absWorkingDir: root, logLevel: 'error',
    alias: { electron: path.join(root, 'scripts/stubs/electron-sandbox.cjs').replace(/\\/g, '/') },
    external: ['better-sqlite3'],
  })
  const {
    DBConnection, initializeAll, configService,
    syncPreferredServerBases, syncPreferredActorBase, setActorSourcesReloader, peekPreferredBases,
  } = require(out)
  initializeAll(DBConnection.getDatasDB(), DBConnection.getConfigDB())

  const makeRow = (pluginID, url, extra = {}) => ({
    pluginID, url, cookies: '', enabled: true, headers: {}, available: 1,
    isDefault: false, lastRefreshDate: '2026-01-01 00:00:00', ...extra,
  })

  console.log('— A 基本同步与保留字段 —')
  configService.set('Servers', [
    makeRow('bus', 'https://www.busdmm.casa/', { cookies: 'dv=1', isDefault: true }),
    makeRow('db', 'https://javdb580.com', { cookies: 'remember_me=abc' }),
    makeRow('library', 'https://www.c99i.com', { isDefault: true }),
    makeRow('fc2', 'https://adult.contents.fc2.com'),
  ])
  const bases = {
    bus: { base: 'https://www.buscdn.casa/', ready: true },
    db: { base: 'https://javdb581.com', ready: true },
    library: { base: 'https://www.h103n.com', ready: true },
  }
  let r = syncPreferredServerBases(bases)
  ok(r.updated.length === 3, '三族均被同步', r.updated)
  let list = configService.read('Servers')
  const bus = list.find(s => s.pluginID === 'bus')
  const db = list.find(s => s.pluginID === 'db')
  const lib = list.find(s => s.pluginID === 'library')
  ok(bus.url === 'https://www.buscdn.casa', 'bus url 更新为最快地址', bus.url)
  ok(bus.cookies === 'dv=1' && bus.isDefault === true, 'bus Cookie / 默认标记保留')
  ok(db.url === 'https://javdb581.com' && db.cookies === 'remember_me=abc', 'db url 更新且 Cookie 保留')
  ok(lib.url === 'https://www.h103n.com' && lib.isDefault === true, 'library url 更新且默认标记保留')
  ok(list.find(s => s.pluginID === 'fc2').url === 'https://adult.contents.fc2.com', '非加速站点不受影响')
  ok(bus.available === 0 && bus.lastRefreshDate === '', '换域名后连通性标记重置')
  ok(bus.baseSource === 'accel' && !!bus.autoSyncedAt, '标记来源为 accel 并记录同步时间')

  console.log('— B 重复同步不写库 —')
  configService.set('Servers', list)
  r = syncPreferredServerBases(bases)
  ok(r.updated.length === 0, '地址相同时无变更', r.updated)

  console.log('— C 手动锁定与未就绪保护 —')
  configService.set('Servers', [
    makeRow('bus', 'https://www.busdmm.casa/', { baseSource: 'manual' }),
    makeRow('db', 'https://javdb580.com'),
    makeRow('library', 'https://www.c99i.com'),
  ])
  r = syncPreferredServerBases({
    bus: { base: 'https://www.buscdn.casa', ready: true },
    db: { base: 'https://javdb999.com', ready: false },
    library: { base: 'https://www.h103n.com', ready: true },
  })
  list = configService.read('Servers')
  ok(list.find(s => s.pluginID === 'bus').url === 'https://www.busdmm.casa/', 'manual 行不被覆盖')
  ok(list.find(s => s.pluginID === 'db').url === 'https://javdb580.com', '未就绪族不写 fallback')
  ok(list.find(s => s.pluginID === 'library').url === 'https://www.h103n.com', '就绪族正常同步')
  ok(r.updated.length === 1, '仅一条变更', r.updated)

  console.log('— D 只读推荐值 —')
  const peek = peekPreferredBases({
    bus: { base: 'https://www.buscdn.casa/', ready: true },
    library: { base: 'https://www.h103n.com', ready: false },
  })
  ok(peek.bus === 'https://www.buscdn.casa' && peek.library === 'https://www.h103n.com', '推荐值去尾斜杠')
  ok(peek.db === '', '未提供族返回空串')

  console.log('— E 空配置与非法地址 —')
  configService.set('Servers', [])
  r = syncPreferredServerBases(bases)
  ok(r.updated.length === 0, '空 Servers 不报错')
  configService.set('Servers', [makeRow('db', 'https://javdb580.com')])
  r = syncPreferredServerBases({ db: { base: 'not-a-url', ready: true } })
  ok(r.updated.length === 0, '非法最快地址被拒绝', r.updated)

  console.log('— F 演员数据源 javdb 跟随 —')
  let reloads = 0
  setActorSourcesReloader(() => { reloads++ })
  const actorRow = (name, baseUrl, extra = {}) => ({
    name, baseUrl, enabled: true, capabilities: ['profile'], available: 1, ...extra,
  })
  configService.set('ActorSources', [
    actorRow('minnano', 'https://www.minnano-av.com'),
    actorRow('javdb', 'https://javdb580.com', { note: '保留备注' }),
  ])
  let ar = syncPreferredActorBase({ db: { base: 'https://javdb581.com/', ready: true } })
  ok(ar.updated.length === 1 && ar.updated[0].name === 'javdb', 'javdb 行被同步', ar.updated)
  let actorList = configService.read('ActorSources')
  let javdb = actorList.find(s => s.name === 'javdb')
  ok(javdb.baseUrl === 'https://javdb581.com' && javdb.baseSource === 'accel'
    && !!javdb.autoSyncedAt && javdb.available === 0, 'javdb 地址/来源/时间/连通性正确', javdb)
  ok(javdb.note === '保留备注', '演员源其它字段保留')
  ok(actorList.find(s => s.name === 'minnano').baseUrl === 'https://www.minnano-av.com', '其它演员源不受影响')
  ok(reloads === 1, '写库后通知内存 store 重载', reloads)
  ar = syncPreferredActorBase({ db: { base: 'https://javdb581.com', ready: true } })
  ok(ar.updated.length === 0 && reloads === 1, '重复同步不写库不重载')

  configService.set('ActorSources', [actorRow('javdb', 'https://javdb580.com', { baseSource: 'manual' })])
  ar = syncPreferredActorBase({ db: { base: 'https://javdb582.com', ready: true } })
  ok(ar.updated.length === 0 && configService.read('ActorSources')[0].baseUrl === 'https://javdb580.com',
    '手动锁定的 javdb 行不被覆盖')
  configService.set('ActorSources', [actorRow('javdb', 'https://javdb580.com')])
  ar = syncPreferredActorBase({ db: { base: 'https://javdb999.com', ready: false } })
  ok(ar.updated.length === 0 && configService.read('ActorSources')[0].baseUrl === 'https://javdb580.com',
    '未预热就绪时不写 fallback')
  configService.set('ActorSources', [actorRow('minnano', 'https://www.minnano-av.com')])
  ar = syncPreferredActorBase({ db: { base: 'https://javdb581.com', ready: true } })
  ok(ar.updated.length === 0 && configService.read('ActorSources').length === 1,
    '配置里没有 javdb 行时不凭空创建')
  setActorSourcesReloader(() => { /* 复位，避免影响后续探针 */ })

  console.log('— G JavBus 默认 Cookie dv=1（刮削/演员同步共用） —')
  const busOut = path.join(root, 'node_modules', '.cache', 'jv-javbus-header.bundle.cjs')
  await esbuild.build({
    entryPoints: [path.join(root, 'electron/crawlers/bus.plugin.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: busOut,
    absWorkingDir: root, logLevel: 'error',
    alias: { electron: path.join(root, 'scripts/stubs/electron-sandbox.cjs').replace(/\\/g, '/') },
    external: ['better-sqlite3'],
  })
  const { javbusHeaders } = require(busOut)
  ok(javbusHeaders({}).Cookie === 'dv=1; over18=18', '未配置 Cookie 时自动补 dv=1', javbusHeaders({}))
  const userCookie = javbusHeaders({ cookies: 'remember_me=abc; dv=0' }).Cookie
  ok(userCookie.includes('remember_me=abc') && /(^|; )dv=1/.test(userCookie) && !/dv=0/.test(userCookie),
    '用户 Cookie 保留且 dv=0 被纠正为 dv=1', userCookie)
  const fromHeader = javbusHeaders({ headers: { Cookie: 'dv=1', 'X-Test': '1' } })
  ok(fromHeader.Cookie === 'dv=1; over18=18' && fromHeader['X-Test'] === '1',
    '已有 Cookie 头不重复补 dv，其它请求头保留', fromHeader)
  ok(!('cookie' in javbusHeaders({ headers: { cookie: 'dv=1' } })), '小写 cookie 头被归一化')
  const serversPanel = fs.readFileSync(path.join(root, 'src/components/settings/ServersPanel.vue'), 'utf8')
  ok(serversPanel.includes("JAVBUS_DEFAULT_COOKIE = 'dv=1; over18=18'"), '地址配置页新增 bus 行默认带 dv=1')

  console.log(`\n结果 ${pass}/${pass + fail}`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
