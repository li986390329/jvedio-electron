/**
 * probe:site-accel —— 站点加速优化回归探针（2026-11-29，临时目录，绝不碰用户数据）
 *
 * 用 esbuild + electron 存根在 Node 里直跑真实 config/gateway/fetch-core：
 *   A 配置层：IP 映射 dead 失效自愈（标记→规则跳过→重填复活→TTL 过期）、
 *            legacy 格式 enabled 修复、自动池防抖 flush 与裁剪
 *   B 网关层：headersTimeout 三态决策、EWMA 数值、请求内 failover、IP 自愈端到端、
 *            健康持久化落盘
 *   C 图片池：withImageSlot 并发峰值 ≤ 6
 *   D 镜像核心：javbusMirrorImageUrl 换域/外域拒绝
 *   E 源码断言：各接入点就位（probe-detail-images 风格）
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
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const userData = fs.mkdtempSync(path.join(root, 'node_modules', '.cache', 'jv-siteaccel-'))
process.env.JV_USERDATA = userData

const ipMapFile = () => path.join(userData, 'site-ip-map.json')
function writeIpMapJson(obj) { fs.writeFileSync(ipMapFile(), JSON.stringify(obj, null, 2), 'utf-8') }
function readIpMapJson() { try { return JSON.parse(fs.readFileSync(ipMapFile(), 'utf-8')) } catch { return {} } }

async function bundle() {
  const out = path.join(root, 'node_modules', '.cache', 'jv-siteaccel.bundle.cjs')
  await esbuild.build({
    stdin: {
      contents: `
        export { DBConnection } from '${path.join(root, 'electron/db/connection.ts').replace(/\\/g, '/')}'
        export { initializeAll } from '${path.join(root, 'electron/db/schema.ts').replace(/\\/g, '/')}'
        export { siteAccelConfig } from '${path.join(root, 'electron/services/site-accel-config.service.ts').replace(/\\/g, '/')}'
        export { siteGateway, numberedMirrorCandidates, javdbMirrorPageValid } from '${path.join(root, 'electron/services/site-gateway.service.ts').replace(/\\/g, '/')}'
        export { withImageSlot, javbusMirrorImageUrl, IMAGE_NET_CONCURRENCY } from '${path.join(root, 'electron/services/image-fetch-core.ts').replace(/\\/g, '/')}'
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
  const { DBConnection, initializeAll, siteAccelConfig, siteGateway, withImageSlot, javbusMirrorImageUrl, IMAGE_NET_CONCURRENCY, numberedMirrorCandidates, javdbMirrorPageValid } = require(out)

  // DB 初始化（configService.set 走 SQLite，site-gateway 健康持久化走 userData JSON）
  initializeAll(DBConnection.getDatasDB(), DBConnection.getConfigDB())

  console.log('— A 配置层：IP 映射与失效自愈 —')
  // A1 legacy 纯 {host:ip} 格式：enabled 必须为 false（2026-11-29 修复，与注释语义一致）
  writeIpMapJson({ 'b.com': '5.6.7.8' })
  ok(siteAccelConfig.isIpMapEnabled() === false, 'legacy 格式不再被误判为启用（enabled bug 修复）')
  ok(siteAccelConfig.readIpMap()['b.com'] === '5.6.7.8', 'legacy hosts 仍解析出来供 UI 展示')
  ok(siteAccelConfig.buildResolverRules() === '', 'legacy 格式不生成 resolver 规则')

  // A2 新格式 + 规则生成
  writeIpMapJson({ enabled: true, hosts: { 'a.com': '1.2.3.4' }, dead: {} })
  ok(siteAccelConfig.buildResolverRules() === 'MAP a.com 1.2.3.4', '新格式生成 MAP 规则', siteAccelConfig.buildResolverRules())

  // A3 markDeadIp 只对真实在映射内的 host 生效
  ok(siteAccelConfig.markDeadIp('unknown.example') === false, '未映射 host 不标记失效')
  ok(siteAccelConfig.buildResolverRules() === 'MAP a.com 1.2.3.4', '未映射标记不影响规则')

  // A4 标记失效 → 规则跳过（下次启动生效）
  ok(siteAccelConfig.markDeadIp('a.com', new Error('net 超时 15000ms')) === true, '映射内 host 标记失效成功')
  ok(siteAccelConfig.isDeadIp('a.com') === true, 'isDeadIp 查询失效标记')
  ok(siteAccelConfig.buildResolverRules() === '', '失效 IP 跳过规则生成（自愈回路）')
  ok(readIpMapJson().dead['a.com']?.ip === '1.2.3.4', 'dead 记录含失效 IP')

  // A5 用户重填 → dead 清除复活
  siteAccelConfig.writeIpMap({ 'a.com': '1.2.3.4' }, true)
  ok(siteAccelConfig.buildResolverRules() === 'MAP a.com 1.2.3.4', '用户重写映射后失效标记清除')

  // A6 dead TTL 过期自动复活
  writeIpMapJson({ enabled: true, hosts: { 'a.com': '1.2.3.4' }, dead: { 'a.com': { at: Date.now() - 4 * 24 * 60 * 60 * 1000, ip: '1.2.3.4' } } })
  ok(siteAccelConfig.buildResolverRules() === 'MAP a.com 1.2.3.4', 'dead 超 3 天 TTL 自动复活')

  // A7 自动池：防抖 flush + 达阈值进入规则
  siteAccelConfig.recordAutoIp('c.com', '9.9.9.9')
  siteAccelConfig.recordAutoIp('c.com', '9.9.9.9')
  for (let i = 1; i <= 10; i++) siteAccelConfig.recordAutoIp('d.com', `10.0.0.${i}`)
  console.log('  … 等待 3.2s 防抖 flush')
  await sleep(3200)
  const pool = siteAccelConfig.readAutoIp()
  ok(pool['c.com']?.['9.9.9.9']?.hits === 2, '防抖合并后 hits 正确', pool['c.com'])
  ok(Object.keys(pool['d.com'] || {}).length <= 8, '单域名自动池裁剪到 ≤8', Object.keys(pool['d.com'] || {}).length)
  siteAccelConfig.writeIpMap({ 'a.com': '1.2.3.4' }, true)
  const rulesAuto = siteAccelConfig.buildResolverRules()
  ok(rulesAuto.includes('MAP c.com 9.9.9.9'), '达 2 次命中的自动 IP 进入规则', rulesAuto)
  ok(rulesAuto.includes('MAP a.com 1.2.3.4'), '手动映射保持', rulesAuto)
  ok(!rulesAuto.includes('10.0.0.9'), '未达阈值的自动 IP 不进规则', rulesAuto)

  console.log('— B 网关层：分段超时 / EWMA / failover / 自愈 / 持久化 —')
  // javbus 内置仅 1 个镜像，补用户镜像使族内 ≥2
  siteAccelConfig.write({ mirrors: { javbus: ['https://www.javsee.bond', 'https://buscdn.casa'] } })

  ok(siteGateway.headersTimeoutMsFor('https://www.c99i.com/cn/') === 4000, 'javlib 双镜像族启用头阶段超时')
  ok(siteGateway.headersTimeoutMsFor('https://www.javsee.bond/') === 4000, 'javbus 补镜像后启用头阶段超时')
  ok(siteGateway.headersTimeoutMsFor('https://javdb580.com/') === 0, 'javdb 单域名族不启用（慢站不误杀）')
  ok(siteGateway.headersTimeoutMsFor('https://netflav5.com/') === 0, 'netflav 单域名族不启用')
  ok(siteGateway.headersTimeoutMsFor('https://www.javsee.bond/pics/thumb/x.jpg') === 0, '静态资源路径不启用')
  ok(siteGateway.headersTimeoutMsFor('https://pics.dmm.co.jp/x.jpg') === 0, '外部图床不启用')

  // EWMA：100 → 200 滚动平均 = 130
  siteGateway.reportSuccess('javlib', 'https://www.c99i.com', 100)
  siteGateway.reportSuccess('javlib', 'https://www.c99i.com', 200)
  const snap = siteGateway.snapshot().find(h => String(h.host).includes('www.c99i.com'))   // snapshot.host 是完整 origin
  ok(snap?.ewmaMs === 130, 'EWMA α=0.3 数值正确（100,200 → 130）', snap)

  // 请求内 failover：连续失败冷却后切换镜像
  siteGateway.reportFailure('javbus', 'https://www.javsee.bond', new Error('net 超时 15000ms'))
  siteGateway.reportFailure('javbus', 'https://www.javsee.bond', new Error('net 超时 15000ms'))
  ok(siteGateway.failoverUrl('https://www.javsee.bond/cn/abc.html') === 'https://buscdn.casa/cn/abc.html', '连续失败后 failover 切到健康镜像')
  ok(readIpMapJson().dead['www.javsee.bond'] === undefined, '未映射的失败 host 不写 dead（不误伤）')
  ok(siteGateway.headersTimeoutMsFor('https://www.javsee.bond/') === 0, '冷却后可用镜像 <2，头阶段超时自动关闭')

  // IP 自愈端到端：映射 javsee → 连续失败 → dead → 规则跳过
  siteAccelConfig.writeIpMap({ 'a.com': '1.2.3.4', 'www.javsee.bond': '1.1.1.1' }, true)
  siteGateway.reportSuccess('javbus', 'https://www.javsee.bond')   // 清连续计数
  siteGateway.reportFailure('javbus', 'https://www.javsee.bond', new Error('ERR_CONNECTION_RESET'))
  siteGateway.reportFailure('javbus', 'https://www.javsee.bond', new Error('ERR_CONNECTION_RESET'))
  ok(siteAccelConfig.isDeadIp('www.javsee.bond') === true, '连续失败 ≥2 自动标记映射内 IP 失效')
  const rulesHeal = siteAccelConfig.buildResolverRules()
  ok(!rulesHeal.includes('www.javsee.bond'), '失效 IP 不再生成 MAP 规则', rulesHeal)
  ok(rulesHeal.includes('MAP a.com 1.2.3.4'), '未失效的手动映射保留', rulesHeal)

  // 健康持久化：2s 防抖落盘
  console.log('  … 等待 2.2s 健康防抖落盘')
  await sleep(2200)
  const healthFile = path.join(userData, 'site-health.json')
  ok(fs.existsSync(healthFile), '健康持久化文件落盘')
  const health = fs.existsSync(healthFile) ? JSON.parse(fs.readFileSync(healthFile, 'utf-8')) : { hosts: {} }
  ok((health.hosts?.['www.javsee.bond']?.failures || 0) >= 4, '失败计数持久化（跨轮累计）', health.hosts?.['www.javsee.bond'])
  ok(health.hosts?.['www.c99i.com']?.ewmaMs === 130, 'EWMA 持久化（冷启动排序可用）', health.hosts?.['www.c99i.com'])

  console.log('— C 图片并发池 —')
  ok(IMAGE_NET_CONCURRENCY === 6, '并发池上限 6')
  let concurrent = 0, peak = 0
  await Promise.all(Array.from({ length: 12 }, () => withImageSlot(async () => {
    concurrent++
    peak = Math.max(peak, concurrent)
    await sleep(20)
    concurrent--
  })))
  ok(peak <= 6, `12 个任务并发峰值 ≤ 6（实测 ${peak}）`, peak)

  console.log('— D 镜像重试核心 —')
  ok(javbusMirrorImageUrl('https://pics.dmm.co.jp/x.jpg', new Error('net 超时')) === null, '外部图床绝不改写')
  const mirrored = javbusMirrorImageUrl('https://www.javsee.bond/pics/thumb/x.jpg', new Error('net 超时 5000ms'))
  ok(mirrored === 'https://buscdn.casa/pics/thumb/x.jpg', 'JavBus 失败换健康镜像（path 原样）', mirrored)
  ok(javbusMirrorImageUrl('https://www.javsee.bond/pics/x.jpg', new Error('HTTP 404')) === null, 'HTTP 4xx 不换镜像不连累域名')

  console.log('— F 第二轮：noMirror / 流式 / 预算 —')
  // ⑩ noMirror：族内全部冷却 → 每行 noMirror=true；复活任一镜像 → false
  siteGateway.reportFailure('javbus', 'https://buscdn.casa', new Error('net 超时 15000ms'))
  siteGateway.reportFailure('javbus', 'https://buscdn.casa', new Error('net 超时 15000ms'))
  const busRows = siteGateway.snapshot().filter(h => h.family === 'javbus')
  ok(busRows.length >= 2 && busRows.every(r => r.noMirror === true), '族内全部镜像冷却 → noMirror=true', busRows.map(r => `${r.host}:${r.noMirror}`))
  siteGateway.reportSuccess('javbus', 'https://buscdn.casa')
  const afterRevive = siteGateway.snapshot().filter(h => h.family === 'javbus')
  ok(afterRevive.every(r => !r.noMirror), '任一镜像复活 → noMirror=false', afterRevive.map(r => `${r.host}:${r.noMirror}`))

  console.log('— G 第三轮：递增号候选 / 页面校验 / stall / 进度推送 —')
  const cands = numberedMirrorCandidates('https://javdb580.com')
  ok(JSON.stringify(cands) === JSON.stringify(['https://javdb581.com/', 'https://javdb582.com/', 'https://javdb583.com/']),
    'javdb580 → 581/582/583 候选生成', cands)
  ok(numberedMirrorCandidates('https://www.c99i.com').length === 0, '无数字后缀域名返回空（不误判）')
  ok(javdbMirrorPageValid('<html><head><title>JavDB</title></head><body><a href="/v/abc123">x</a></body></html>') === true,
    'javdb 镜像页校验：/v/ 链接 + 标题 → true')
  ok(javdbMirrorPageValid('<html><head><title>Just a moment...</title></head><body>Enable JavaScript</body></html>') === false,
    '验证页/抢注页 → false')
  ok(javdbMirrorPageValid('<html><head><title>Site</title></head><body><a href="/v/abc">x</a></body></html>') === false,
    '仅 /v/ 链接无 JavDB 标题 → false（防撞域）')

  console.log('— E 源码断言：接入点就位 —')

  console.log('— E 源码断言：接入点就位 —')
  const src = (p) => fs.readFileSync(path.join(root, p), 'utf8')
  const hc = src('electron/utils/http-client.ts')
  ok(/headersTimeoutMs = 0/.test(hc), 'oneNetRequest 支持响应头阶段超时参数')
  ok(/net 响应头超时/.test(hc), '头阶段超时打断与可诊断日志')
  ok(/gwHeadersTimeout\(picked\)/.test(hc), 'netFetch 按选路后 URL 计算分段超时')
  const gw = src('electron/services/site-gateway.service.ts')
  ok(/headersTimeoutMsFor/.test(gw) && /HEADERS_TIMEOUT_MS = 4000/.test(gw), '网关分段超时决策就位')
  ok(/loadPersistedHealth/.test(gw) && /site-health\.json/.test(gw), '健康持久化就位')
  ok(/scheduleReprobe/.test(gw) && /REPROBE_INTERVAL_MS/.test(gw), '周期重探（含冷却半开）就位')
  const svc = src('electron/services/discovery-service.ts')
  ok(/withImageSlot\(\(\) => HttpClient\.download/.test(svc), '详情图下载进全局并发池')
  ok(/import \{[^}]*withImageSlot[^}]*\} from '\.\/image-fetch-core'/.test(src('electron/services/image-proxy-service.ts')), '单张代理接入并发池与镜像取源')
  ok(/fetchImageBuffer\(url, \{ Accept/.test(src('electron/services/image-proxy-service.ts')), 'JavBus/JavDB 封面走 fetchImageBuffer（列表封面获得镜像重试）')
  // ⑬⑭ 第二轮接入点
  const nl = src('electron/services/netflav-browse.service.ts')
  const jb = src('electron/services/javbus-browse.service.ts')
  ok(/budgetMs: 30_000/.test(jb), 'javbus fetchPage 预算收口 30s')
  ok(/budgetMs: 30_000/.test(nl), 'netflav fetchPage 预算收口 30s')
  ok(/createWriteStream\(savePath\)/.test(hc), 'download 流式写盘（大文件不再全量缓冲）')
  ok(/unlinkSync\(savePath\)/.test(hc), '失败/中断清理半截文件')
  ok(/opts\.onProgress\?\.\(loaded, total\)/.test(hc), 'onProgress 接线（net 路径）')
  ok(/onHeaders\?:/.test(hc) && /onData\?:/.test(hc), 'net 流式回调（onHeaders/onData）就位')
  ok(/budgetMs\?: number/.test(hc) && /budgetExceeded/.test(hc), 'budgetMs 选项 + 耗尽不重试标记就位')
  // ⑰⑪⑯ 第三轮接入点
  ok(/stallTimeout\?:/.test(hc) && /STALL_TOTAL_CAP_MS/.test(hc), '⑰ 停滞超时 + 30min 绝对上限就位')
  ok(/stallTimeout: true/.test(hc) && /停滞超时/.test(hc), '⑰ download 路径启用停滞语义')
  ok(/numberedMirrorCandidates/.test(gw) && /maybeDiscoverNumberedMirrors/.test(gw), '⑪ 递增号镜像发现就位（仅 javdb 配置 numberedMirror）')
  ok(/javdbMirrorPageValid/.test(gw), '⑪ javdb 页面校验锚点（/v/ 链接 + JavDB 标题）')
  ok(/download:fileProgress/.test(src('electron/ipc/download.ipc.ts')), '⑯ 主进程进度推送（300ms 节流）')
  ok(/onFileProgress/.test(src('electron/preload.ts')), '⑯ preload 暴露 onFileProgress')
  ok(/dlButtonText/.test(src('src/components/discover/VideoDetailPanel.vue')), '⑯ 下载按钮百分比/MB 文案')

  console.log(`\n结果 ${pass}/${pass + fail}`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
