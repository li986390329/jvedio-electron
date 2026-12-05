/**
 * probe:javdb-address —— JavDB 最新域名发现回归探针
 *
 * 用 esbuild + electron 存根在 Node 里直跑真实模块（不访问网络、不碰用户数据）：
 *   A 公告栏解析：只取「最新域名:」段，排除 App/永久域名/弹窗按钮
 *   B 归一化与页面校验：javdbNNN.com、Java 协议、抢注/验证页
 *   C 缓存/降级：空结果不写盘、命中不重复抓、首选域名接口
 *   D 源码断言：网关预热接入 + 业务取址接入 + 既有递增号/四族逻辑未被改写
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

const userData = fs.mkdtempSync(path.join(root, 'node_modules', '.cache', 'jv-javdb-'))
process.env.JV_USERDATA = userData

async function bundle() {
  const out = path.join(root, 'node_modules', '.cache', 'jv-javdb.bundle.cjs')
  await esbuild.build({
    stdin: {
      contents: `
        export * from '${path.join(root, 'electron/services/javdb-address.service.ts').replace(/\\/g, '/')}'
        export { HttpClient } from '${path.join(root, 'electron/utils/http-client.ts').replace(/\\/g, '/')}'
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs',
    outfile: out, absWorkingDir: root, logLevel: 'error',
    alias: { electron: path.join(root, 'scripts/stubs/electron-sandbox.cjs').replace(/\\/g, '/') },
  })
  return out
}

;(async () => {
  const out = await bundle()
  const m = require(out)
  const {
    normalizeJavdbAddress, parseJavdbLatestAddresses, isJavdbPage,
    javdbPreferredBase, setJavdbFastOrder, discoverJavdbAddresses,
    JAVDB_FALLBACK_BASE,
  } = m

  console.log('— A 公告栏解析 —')
  const realHtml = fs.readFileSync(path.join(root, 'scripts/fixtures/javdb-latest.html'), 'utf8')
  const real = parseJavdbLatestAddresses(realHtml)
  ok(real.length === 2 && real[0] === 'https://javdb581.com' && real[1] === 'https://javdb582.com',
    '真实公告栏只解析出最新域名 javdb581/582', real)
  ok(!real.some(u => /app\.javdb|javdb\.com|jav\.app/.test(u)), 'App / 永久域名 / App永久域名全部排除', real)

  const synthetic = `
    <nav class="sub-header"><div class="content">
      最新域名: <a href='www.javdb583.com'>javdb583.com</a>，永久域名: <a href="https://javdb.com/">javdb.com</a>
    </div></nav>
    <div>最新域名: <a href="https://javdb999.com/">旧公告</a></div>`
  const syn = parseJavdbLatestAddresses(synthetic)
  ok(syn.length === 1 && syn[0] === 'https://www.javdb583.com', '只认 nav.sub-header .content，忽略正文旧公告', syn)

  ok(parseJavdbLatestAddresses('<nav class="sub-header"><div class="content">永久域名: <a href="https://javdb.com/">javdb.com</a></div></nav>').length === 0,
    '没有「最新域名:」段时返回空')
  ok(parseJavdbLatestAddresses('<div>最新域名: <a href="https://javdb584.com/">x</a></div>').length === 0,
    '没有 nav.sub-header 容器时不误抓')

  console.log('— B 归一化与页面校验 —')
  ok(normalizeJavdbAddress('https://javdb581.com/?locale=zh-CN#x') === 'https://javdb581.com', '归一化剥路径/参数/hash')
  ok(normalizeJavdbAddress('www.javdb582.com。') === 'https://www.javdb582.com', '裸域名 + 中文句号')
  ok(normalizeJavdbAddress('javascript:alert(1)') === null, '非 http(s) 协议拒绝')
  ok(normalizeJavdbAddress('http://127.0.0.1:8080/x') === null, 'IP/内网地址拒绝')
  ok(isJavdbPage('<html><title>JavDB</title><a href="/v/abc">x</a></html>') === true, '真页面：/v/ 入口 + 品牌')
  ok(isJavdbPage('<html><title>Just a moment...</title><a href="/v/abc">x</a></html>') === false, 'Cloudflare 验证页拒绝')
  ok(isJavdbPage('<html><title>抢注</title><a href="/v/abc">x</a></html>') === false, '只有入口无品牌拒绝')

  console.log('— C 缓存、首选域名与降级 —')
  const cacheFile = path.join(userData, 'javdb-addresses.json')
  fs.writeFileSync(cacheFile, JSON.stringify({ addresses: ['https://javdb581.com'], at: Date.now() }), 'utf-8')
  const cached = await discoverJavdbAddresses()
  ok(cached.fromCache === true && cached.addresses[0] === 'https://javdb581.com', '6h 内命中本地缓存，不重复抓境外站', cached)

  setJavdbFastOrder(['https://javdb582.com/', 'https://javdb581.com'])
  ok(javdbPreferredBase() === 'https://javdb582.com', '预热结果写入后业务取到最快域名', javdbPreferredBase())
  setJavdbFastOrder(['https://127.0.0.1', 'not a url'])
  ok(javdbPreferredBase() === JAVDB_FALLBACK_BASE, '无效预热结果被过滤，回退内置 primary', javdbPreferredBase())

  const origGet = m.HttpClient.get
  m.HttpClient.get = async () => { throw new Error('probe offline') }
  fs.writeFileSync(cacheFile, JSON.stringify({ addresses: [], at: Date.now() }), 'utf-8')
  const empty = await discoverJavdbAddresses({ force: true })
  ok(empty.fromCache === false && empty.addresses.length === 0 && empty.errors.length === 1,
    '两路失败 + 空缓存：返回空结果并记录错误，不误判为缓存命中', empty)
  ok(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).addresses.length === 0, '空结果没有覆盖缓存文件')

  fs.writeFileSync(cacheFile, JSON.stringify({ addresses: ['https://javdb581.com'], at: Date.now() - 7 * 24 * 3600 * 1000 }), 'utf-8')
  const stale = await discoverJavdbAddresses({ force: true })
  ok(stale.fromCache === true && stale.addresses[0] === 'https://javdb581.com', '断网降级旧缓存（过期缓存仍可用）', stale)
  m.HttpClient.get = origGet

  console.log('— D 源码断言：接入点就位、既有逻辑未改 —')
  const src = p => fs.readFileSync(path.join(root, p), 'utf8')
  const gw = src('electron/services/site-gateway.service.ts')
  ok(/from '\.\/javdb-address\.service'/.test(gw), '网关 import 独立发现模块')
  ok(/this\.runJavdbWarmup\(false\)/.test(gw), '启动预热中 fire-and-forget 调用 JavDB 发现')
  ok(/discoverJavdbAddresses\(\{ force \}\)/.test(gw) && /probeJavdbCandidate/.test(gw), '发现结果进入独立预探测流程')
  ok(/JAVDB_REFRESH_MS = 6 \* 60 \* 60 \* 1000/.test(gw) && /runJavdbWarmup\(true\)/.test(gw), '长驻应用 6h 强制刷新域名')
  ok(/setJavdbFastOrder\(/.test(gw) && /siteAccelConfig\.write\(\{ mirrors: \{ \.\.\.\(cfg\.mirrors \|\| \{\}\), javdb/.test(gw), '有效新域名写入 javdb 镜像池')
  ok(/maybeDiscoverNumberedMirrors/.test(gw) && /numberedMirrorCandidates/.test(gw), '既有递增号镜像自救未改')
  ok(/const FAMILIES: FamilyDef\[\] = \[[\s\S]*id: 'javlib',[\s\S]*id: 'javdb',[\s\S]*id: 'netflav',[\s\S]*id: 'javbus'/.test(gw), '四族定义与顺序未改')

  const browse = src('electron/services/javdb-browse.service.ts')
  ok(/import \{ javdbPreferredBase \}/.test(browse) && /\$\{javdbPreferredBase\(\)\}\$\{def\.path\}/.test(browse), 'DB tab 列表跟随最新域名')
  const plugin = src('electron/crawlers/db.plugin.ts')
  ok(/import \{ javdbPreferredBase \}/.test(plugin) && /this\.explicitBase \|\| javdbPreferredBase\(\)/.test(plugin), '刮削插件跟随最新域名，用户显式配置仍优先')
  const view = src('electron/services/javdb-view.service.ts')
  ok(/javdbPreferredBase\(\)/.test(view) && /DEFAULT_JAVDB_URL = 'https:\/\/javdb580\.com'/.test(view), '内嵌网页无用户配置时跟随最新域名')

  const mod = src('electron/services/javdb-address.service.ts')
  ok(/skipGateway: true/.test(mod) && /quiet: true/.test(mod), '发现请求 skipGateway + quiet：不污染既有健康状态')
  ok(/if \(!addresses\.length\)/.test(mod) && /if \(cached\)/.test(mod), '空结果降级旧缓存且不写盘')

  console.log(`\n结果 ${pass}/${pass + fail}`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
