// SecureDNS 端到端探针：在真实 Electron 主进程里对 netflav5.com 发起 net 请求
// A) 默认配置（automatic/路由器DNS）→ 预期 TCP SNI 被重置 → 失败
// B) configureHostResolver(secure + alidns/doh.pub) → 预期 ECH/h3 生效 → HTTP 200
// 前后对照 = main.ts 修复的直证。运行：node_modules/.bin/electron scripts/secure-dns-net-probe.cjs
const { app, net } = require('electron');

const URL = process.env.PROBE_URL || 'https://netflav5.com/video?id=7mEjhX5GK4';

function netGet(url, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    const timer = setTimeout(() => { try { req.abort(); } catch {} done({ ok: false, err: 'timeout ' + timeoutMs + 'ms', ms: Date.now() - t0 }); }, timeoutMs);
    let req;
    try { req = net.request({ url, method: 'GET' }); } catch (e) { clearTimeout(timer); return done({ ok: false, err: 'request 创建失败: ' + e.message }); }
    req.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36');
    req.setHeader('Accept', 'text/html,application/xhtml+xml');
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { clearTimeout(timer); done({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, len: Buffer.concat(chunks).length, ms: Date.now() - t0 }); });
      res.on('error', (e) => { clearTimeout(timer); done({ ok: false, err: 'response error: ' + e.message, ms: Date.now() - t0 }); });
    });
    req.on('error', (e) => { clearTimeout(timer); done({ ok: false, err: e.message || String(e), ms: Date.now() - t0 }); });
    req.end();
  });
}

app.whenReady().then(async () => {
  const results = {};
  // A) 默认配置基线
  results.before = await netGet(URL);
  console.log('[A 默认配置] ' + JSON.stringify(results.before));

  // B) 开启 SecureDNS（与 main.ts 修复一致）
  try {
    app.configureHostResolver({
      enableBuiltInResolver: true,
      secureDnsMode: 'secure',
      secureDnsServers: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
    });
    results.configured = true;
  } catch (e) {
    results.configured = false;
    results.configErr = e.message;
  }
  console.log('[B 配置 SecureDNS] ' + JSON.stringify({ configured: results.configured, configErr: results.configErr }));

  results.after = await netGet(URL);
  console.log('[B secure 后] ' + JSON.stringify(results.after));

  // DNS 换个全新域再验一次（排除会话缓存巧合）：豆瓣，无 ECH 需求，应正常
  results.sanity = await netGet('https://www.douban.com/', 15000);
  console.log('[C 对照域 douban] ' + JSON.stringify(results.sanity));

  const pass = results.after.ok && results.after.status === 200 && results.sanity.ok;
  console.log(pass ? 'PROBE_PASS' : 'PROBE_FAIL');
  app.exit(pass ? 0 : 1);
}).catch((e) => { console.error('ready 失败: ' + e.message); console.log('PROBE_FAIL'); app.exit(1); });
