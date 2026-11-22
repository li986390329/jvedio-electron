// 真网对比 /2024 vs /2025 年度页的片单区块：验证「片单不变化」是站点全局片单还是解析错位
// 运行：./node_modules/.bin/electron scripts/year-playlist-compare-probe.cjs
const { app, net } = require('electron');

function netGet(url, timeoutMs = 25000) {
  return new Promise((resolve) => {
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
      res.on('end', () => { clearTimeout(timer); done({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }); });
      res.on('error', (e) => { clearTimeout(timer); done({ ok: false, err: 'resp:' + e.message }); });
    });
    req.on('error', (e) => { clearTimeout(timer); done({ ok: false, err: (e.message || String(e)).slice(0, 80) }); });
    req.end();
  });
}

// 与 parseNetflavYearPage 同口径：block_container 标题含「片單」的区块内的 /share?c= 链接
// coversPerCode：每个片单码 → 该锚点内的 img src/data-src 列表（对比年度间封面是否不同）
function extractPlaylists(html) {
  const sections = html.match(/<div[^>]*class="[^"]*block_container[^"]*"[^>]*>[\s\S]*?(?=<div[^>]*class="[^"]*block_container|$)/g) || [];
  for (const sec of sections) {
    if (/片[單单]/.test(sec.slice(0, 3000)) && sec.includes('/share?c=')) {
      const codes = [...sec.matchAll(/href="\/share\?c=([^"&]+)/g)].map(m => m[1]);
      const title = (sec.match(/container_header_title_large[\s\S]{0,200}?>([^<]{2,40})</) || [])[1] || '';
      // 按锚点切块，逐锚点提取图片 URL（src 与 data-src 都要，SSR 懒加载图常在 data-src）
      const coversPerCode = {};
      const anchors = sec.split(/(?=<a\s)/).filter(a => a.includes('/share?c='));
      for (const a of anchors) {
        const code = a.match(/\/share\?c=([^"&]+)/)?.[1];
        if (!code) continue;
        const imgs = [...a.matchAll(/(?:data-src|src)="([^"]+\.(?:jpe?g|png|webp|gif)[^"]*)"/gi)].map(m => m[1])
          .filter(u => /^https?:\/\//i.test(u));
        coversPerCode[code] = imgs;
      }
      return { sectionTitle: title.trim(), codes, coversPerCode };
    }
  }
  return { sectionTitle: '(未找到片单区块)', codes: [], coversPerCode: {} };
}

app.whenReady().then(async () => {
  const out = {};
  for (const y of ['2024', '2025']) {
    // cache-bust：避免 Chromium HTTP 磁盘缓存返回假成功（应用可能刚抓过同 URL）
    let r = null;
    for (let i = 0; i < 3 && !(r && r.ok); i++) {
      if (i) await new Promise(z => setTimeout(z, 1500));
      r = await netGet(`https://netflav5.com/${y}?_cb=${Date.now()}_${i}`);
    }
    out[y] = r.ok
      ? { status: r.status, len: r.body.length, ...extractPlaylists(r.body) }
      : { err: r.err || ('HTTP ' + (r && r.status)) };
    console.log(y + ' → ' + JSON.stringify({ status: out[y].status, len: out[y].len, sectionTitle: out[y].sectionTitle, codeCount: (out[y].codes || []).length }));
    console.log(y + ' codes: ' + JSON.stringify((out[y].codes || []).slice(0, 15)));
  }
  if (out['2024'] && out['2025'] && out['2024'].codes && out['2025'].codes) {
    const same = JSON.stringify(out['2024'].codes) === JSON.stringify(out['2025'].codes);
    console.log('两年度片单序列一致: ' + same);
    // 同码片单逐槽位对比封面 URL：找出「码同图不同」的片单
    const c24 = out['2024'].coversPerCode || {};
    const c25 = out['2025'].coversPerCode || {};
    let diffCount = 0;
    for (const code of out['2024'].codes) {
      if (!c25[code]) continue;
      const sameCovers = JSON.stringify(c24[code]) === JSON.stringify(c25[code]);
      if (!sameCovers) {
        diffCount++;
        console.log(`[${code}] 封面不同: 24=${(c24[code] || []).length}张 25=${(c25[code] || []).length}张`);
        console.log('  24首图: ' + (c24[code] || [])[0]);
        console.log('  25首图: ' + (c25[code] || [])[0]);
      }
    }
    console.log(`封面不同的同码片单: ${diffCount}/${out['2024'].codes.length}`);
  }
  app.exit(0);
}).catch((e) => { console.error('fatal: ' + e.message); app.exit(1); });
