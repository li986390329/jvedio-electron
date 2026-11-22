// 复现应用完整启动流程：configureHostResolver → configureNetProxy(setProxy) → 请求
// PROXY_MODE=none|system|direct  → netlog 验证 ECH/QUIC 是否参与
const { app, net, session } = require('electron');
const MODE = process.env.PROXY_MODE || 'none';

if (MODE === 'forceq') {
  app.commandLine.appendSwitch('origin-to-force-quic-on', 'netflav5.com:443');
}

function netGet(url, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    const timer = setTimeout(() => { try { req.abort(); } catch {} done({ ok: false, err: 'timeout' }); }, timeoutMs);
    let req;
    try { req = net.request({ url, method: 'GET' }); } catch (e) { clearTimeout(timer); return done({ ok: false, err: 'req:' + e.message }); }
    req.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36');
    req.setHeader('Accept', 'text/html,application/xhtml+xml');
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { clearTimeout(timer); done({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, ms: Date.now() - t0 }); });
      res.on('error', (e) => { clearTimeout(timer); done({ ok: false, err: 'resp:' + e.message }); });
    });
    req.on('error', (e) => { clearTimeout(timer); done({ ok: false, err: (e.message || String(e)).slice(0, 80) }); });
    req.end();
  });
}

app.whenReady().then(async () => {
  const out = { mode: MODE };
  try {
    app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: 'secure', secureDnsServers: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'] });
    out.doh = 'ok';
  } catch (e) { out.doh = 'FAIL:' + e.message; }
  if (MODE === 'system') await session.defaultSession.setProxy({ mode: 'system' });
  if (MODE === 'direct') await session.defaultSession.setProxy({ mode: 'direct' });
  out.req = await netGet(process.env.PROBE_URL || 'https://netflav5.com/video?id=7mEjhX5GK4');
  console.log('RESULT ' + JSON.stringify(out));
  app.exit(0);
}).catch((e) => { console.log('RESULT ' + JSON.stringify({ mode: MODE, fatal: e.message })); app.exit(0); });
