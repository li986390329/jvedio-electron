// ECH/QUIC 配置矩阵探针：每种配置独立 electron 进程、单次请求（杜绝连接复用假象）
// 用法：PROBE_MODE=0..4 ./node_modules/.bin/electron scripts/ech-matrix-probe.cjs
//   0=基线(什么都不开)  1=secureDoH  2=+UseDnsHttpsSvcb  3=+ECH  4=强制QUIC
const { app, net, session } = require('electron');
const MODE = Number(process.env.PROBE_MODE || 0);
const URL_ = process.env.PROBE_URL || 'https://netflav5.com/video?id=7mEjhX5GK4';

// 特性开关必须在 ready 前追加
if (MODE === 2) app.commandLine.appendSwitch('enable-features', 'UseDnsHttpsSvcb');
if (MODE === 3) app.commandLine.appendSwitch('enable-features', 'UseDnsHttpsSvcb,EncryptedClientHello');
if (MODE === 4) {
  app.commandLine.appendSwitch('enable-features', 'UseDnsHttpsSvcb,EncryptedClientHello');
  app.commandLine.appendSwitch('origin-to-force-quic-on', 'netflav5.com:443');
}

function netGet(url, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    const timer = setTimeout(() => { try { req.abort(); } catch {} done({ ok: false, err: 'timeout' }); }, timeoutMs);
    let req;
    try { req = net.request({ url, method: 'GET' }); } catch (e) { clearTimeout(timer); return done({ ok: false, err: 'req创建失败:' + e.message }); }
    req.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36');
    req.setHeader('Accept', 'text/html,application/xhtml+xml');
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { clearTimeout(timer); done({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, len: Buffer.concat(chunks).length, ms: Date.now() - t0 }); });
      res.on('error', (e) => { clearTimeout(timer); done({ ok: false, err: 'resp:' + e.message }); });
    });
    req.on('error', (e) => { clearTimeout(timer); done({ ok: false, err: (e.message || String(e)).slice(0, 90) }); });
    req.end();
  });
}

app.whenReady().then(async () => {
  const out = { mode: MODE };
  if (MODE >= 1) {
    try {
      app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: 'secure', secureDnsServers: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'] });
      out.doh = 'configured';
    } catch (e) { out.doh = 'FAILED:' + e.message; }
  }
  // resolveHost 验证解析路径（secure 模式下 DoH 坏 → 这里直接失败）
  try {
    const rh = await session.defaultSession.resolveHost('netflav5.com');
    out.resolve = rh && rh.addresses ? rh.addresses.map(a => (a && a.address) || a).slice(0, 2) : rh;
  } catch (e) { out.resolve = 'FAILED:' + (e.message || e).slice(0, 60); }
  out.req = await netGet(URL_);
  console.log('RESULT ' + JSON.stringify(out));
  app.exit(0);
}).catch((e) => { console.log('RESULT ' + JSON.stringify({ mode: MODE, fatal: e.message })); app.exit(0); });
