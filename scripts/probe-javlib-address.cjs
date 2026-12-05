/**
 * probe:javlib-address —— JavLibrary 独立地址发现回归探针
 *
 * 用 esbuild + electron 存根在 Node 里直跑真实模块（不访问网络、不碰用户数据）：
 *   A 主题页解析：隐藏 textarea.bbtext、BBCode、裸域名、尾标点
 *   B 图片 OCR：GIF 解码 → Otsu → 投影分割 → 模板匹配（fixture 实测 f101w）
 *   C 缓存/降级：空结果不写缓存、命中缓存不重复抓、镜像池/首选域名接口
 *   D 页面校验：真 JavLibrary 页面 / 抢注页 / 验证页
 *   E 源码断言：网关预热接入 + 业务取根地址接入 + 既有四族逻辑未被改写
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

const userData = fs.mkdtempSync(path.join(root, 'node_modules', '.cache', 'jv-javlib-'))
process.env.JV_USERDATA = userData

async function bundle() {
  const out = path.join(root, 'node_modules', '.cache', 'jv-javlib.bundle.cjs')
  await esbuild.build({
    stdin: {
      contents: `
        export * from '${path.join(root, 'electron/services/javlib-address.service.ts').replace(/\\/g, '/')}'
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
    normalizeJavlibAddress, parseJavlibTopicAddresses, isJavlibPage,
    decodeGifGray, decodeAddressImage, recognizeAddressText, parseJavlibImageAddress,
    javlibPreferredBase, setJavlibFastOrder, discoverJavlibAddresses,
    JAVLIB_FALLBACK_BASE,
  } = m

  console.log('— A 主题页解析 —')
  const realHtml = fs.readFileSync(path.join(root, 'scripts/fixtures/javlib-topic.html'), 'utf8')
  const realUrls = parseJavlibTopicAddresses(realHtml)
  ok(realUrls.includes('https://www.h103n.com'), '真实置顶帖解析出「目前可以使用」后的 h103n', realUrls)
  ok(!realUrls.some(u => /link1\.gif|user\.php|publictopic/.test(u)), '不误抓图片/用户/主题链接', realUrls)

  const synthetic = `
    <div class="posttext">请记得使用 https 不然永远无法正常浏览。</div>
    <textarea class="bbtext" style="display:none">目前可以使用：https://www.f101w.com/?utm=a 。
    目前可以使用 [url=https://www.abc123.com]新入口[/url]
    目前可以使用 www.xyz9.net，
    </textarea>`
  const syn = parseJavlibTopicAddresses(synthetic)
  ok(syn.includes('https://www.f101w.com'), '带冒号 + 尾句号的 URL 解析', syn)
  ok(syn.includes('https://www.abc123.com'), 'BBCode [url=...] 包裹的 URL 解析', syn)
  ok(syn.includes('https://www.xyz9.net'), 'www. 裸域名 + 中文逗号剥离', syn)

  ok(normalizeJavlibAddress('https://www.c99i.com/cn/?a=1#x') === 'https://www.c99i.com', '归一化剥路径/参数/hash')
  ok(normalizeJavlibAddress('www.h103n.com。') === 'https://www.h103n.com', '裸域名 + 中文句号')
  ok(normalizeJavlibAddress('http://127.0.0.1:8080/x') === null, 'IP/内网地址拒绝')
  ok(normalizeJavlibAddress('目前可以使用') === null, '中文句子不会被当成域名')
  ok(normalizeJavlibAddress('javascript:alert(1)') === null, '非 http(s) 协议拒绝')

  console.log('— B 图片 OCR（真实样本）—')
  const gifB64 = fs.readFileSync(path.join(root, 'scripts/fixtures/javlib-text.gif.base64'), 'utf8').trim()
  const gif = Buffer.from(gifB64, 'base64')
  const gray = decodeGifGray(gif)
  ok(!!gray && gray.width === 320 && gray.height === 60, 'GIF 解码得到 320x60 灰度图', gray && [gray.width, gray.height])
  const ocr = recognizeAddressText(gray)
  ok(ocr && ocr.text === 'f101w', 'OCR 识别出 f101w（0 与 o 靠高度区分）', ocr)
  const parsed = parseJavlibImageAddress(gif)
  ok(parsed.text === 'f101w' && parsed.address === 'https://www.f101w.com', '图片地址还原为 www.f101w.com', parsed)
  ok(decodeAddressImage(Buffer.from('not an image')) === null, '非图片数据安全返回 null')
  ok(recognizeAddressText({ width: 1, height: 1, gray: new Uint8Array(1) }) === null, '过小图片安全返回 null')

  // 另有 5 张「同字体、不同文字」的灰度样本（gzip 压缩，约 2KB/张）：
  // 防止 OCR 只对 f101w 过拟合，也锁住「同字符多字体模板需按字符聚合」的修复。
  const samples = JSON.parse(fs.readFileSync(path.join(root, 'scripts/fixtures/javlib-ocr-samples.json'), 'utf8'))
  for (const [word, b64] of Object.entries(samples)) {
    const raw = require('zlib').gunzipSync(Buffer.from(b64, 'base64'))
    const r = recognizeAddressText({ width: 320, height: 60, gray: new Uint8Array(raw) })
    ok(r && r.text === word, `合成样本 OCR 识别 ${word}`, r)
  }
  const tplSrc = fs.readFileSync(path.join(root, 'electron/services/javlib-glyph-templates.ts'), 'utf8')
  ok(['f', '1', '0', 'w'].every(ch => tplSrc.includes(`ch: '${ch}'`)), '模板覆盖 f/1/0/w 等字符')

  console.log('— C 缓存、首选域名与降级 —')
  const cacheFile = path.join(userData, 'javlib-addresses.json')
  fs.writeFileSync(cacheFile, JSON.stringify({ addresses: ['https://www.f101w.com'], at: Date.now() }), 'utf-8')
  const cached = await discoverJavlibAddresses()
  ok(cached.fromCache === true && cached.addresses[0] === 'https://www.f101w.com', '6h 内命中本地缓存，不重复抓境外站', cached)

  setJavlibFastOrder(['https://www.f101w.com/', 'https://www.h103n.com'])
  ok(javlibPreferredBase() === 'https://www.f101w.com', '预热结果写入后业务取到最快域名', javlibPreferredBase())
  setJavlibFastOrder(['https://127.0.0.1', 'not a url'])
  ok(javlibPreferredBase() === JAVLIB_FALLBACK_BASE, '无效预热结果被过滤，回退永久域名', javlibPreferredBase())

  // 断网模拟：两路来源都失败时，空缓存不写盘、有旧缓存则降级旧缓存
  const origGet = m.HttpClient.get
  const origGetBuffer = m.HttpClient.getBuffer
  m.HttpClient.get = async () => { throw new Error('probe offline') }
  m.HttpClient.getBuffer = async () => { throw new Error('probe offline') }
  fs.writeFileSync(cacheFile, JSON.stringify({ addresses: [], at: Date.now() }), 'utf-8')
  const empty = await discoverJavlibAddresses({ force: true })
  ok(empty.fromCache === false && empty.addresses.length === 0 && empty.errors.length === 2,
    '两路失败 + 空缓存：返回空结果并记录两路错误，不误判为缓存命中', empty)
  ok(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).addresses.length === 0, '空结果没有覆盖缓存文件')

  fs.writeFileSync(cacheFile, JSON.stringify({ addresses: ['https://www.h103n.com'], at: Date.now() - 7 * 24 * 3600 * 1000 }), 'utf-8')
  const stale = await discoverJavlibAddresses({ force: true })
  ok(stale.fromCache === true && stale.addresses[0] === 'https://www.h103n.com', '断网降级旧缓存（过期缓存仍可用）', stale)
  m.HttpClient.get = origGet
  m.HttpClient.getBuffer = origGetBuffer

  console.log('— D 页面校验 —')
  ok(isJavlibPage('<html><title>JAVLibrary</title><a href="vl_newrelease.php">新发行</a></html>') === true, '真页面：导航锚点 + 品牌')
  ok(isJavlibPage('<html><title>Just a moment...</title><a href="/v/abc">x</a></html>') === false, 'Cloudflare 验证页拒绝')
  ok(isJavlibPage('<html><title>抢注域名</title><a href="vl_newrelease.php">x</a></html>') === false, '只有锚点无品牌拒绝')

  console.log('— E 源码断言：接入点就位、既有逻辑未改 —')
  const src = p => fs.readFileSync(path.join(root, p), 'utf8')
  const gw = src('electron/services/site-gateway.service.ts')
  ok(/from '\.\/javlib-address\.service'/.test(gw), '网关 import 独立发现模块')
  ok(/this\.runJavlibWarmup\(false\)/.test(gw), '启动预热中 fire-and-forget 调用 Javlib 发现')
  ok(/discoverJavlibAddresses\(\{ force \}\)/.test(gw) && /probeJavlibCandidate/.test(gw), '发现结果进入独立预探测流程')
  ok(/JAVLIB_REFRESH_MS = 6 \* 60 \* 60 \* 1000/.test(gw) && /runJavlibWarmup\(true\)/.test(gw), '长驻应用 6h 强制刷新地址')
  ok(/setJavlibFastOrder\(/.test(gw) && /siteAccelConfig\.write\(\{ mirrors: \{ \.\.\.\(cfg\.mirrors \|\| \{\}\), javlib/.test(gw), '有效新域名写入 javlib 镜像池')
  ok(/const JAVBUS_FALLBACK_BASE = 'https:\/\/www\.javsee\.bond'/.test(gw), 'JavBus 永久域名未改')
  ok(/const FAMILIES: FamilyDef\[\] = \[[\s\S]*id: 'javlib',[\s\S]*id: 'javdb',[\s\S]*id: 'netflav',[\s\S]*id: 'javbus'/.test(gw), '四族定义与顺序未改')

  const svc = src('electron/services/discovery-service.ts')
  ok(/import \{ javlibPreferredBase \}/.test(svc) && /siteGateway\.pick\('javlib', fallback\)/.test(svc), '发现页榜单/详情取根地址接入新首选')
  const plugin = src('electron/crawlers/library.plugin.ts')
  ok(/import \{ javlibPreferredBase \}/.test(plugin) && /this\.explicitBase \|\| javlibPreferredBase\(\)/.test(plugin), '刮削插件跟随最新地址，用户显式配置仍优先')
  const mod = src('electron/services/javlib-address.service.ts')
  ok(/skipGateway: true/.test(mod) && /quiet: true/.test(mod), '发现请求 skipGateway + quiet：不污染既有健康状态')
  ok(/if \(!addresses\.length\)/.test(mod) && /if \(cached\)/.test(mod), '空结果降级旧缓存且不写盘')

  console.log(`\n结果 ${pass}/${pass + fail}`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
