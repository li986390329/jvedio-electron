// 假死复现驱动：启动探针实例（克隆数据 + CDP 9333），驱动「热门女优 → 作品」，
// 全程采样 ①渲染层 evaluate 往返延迟（>1s = 冻结）②longtask ③CPU profile 定位热点函数
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');

const CLONE = path.join(process.env.TEMP, 'jv-perf', 'jvedio-electron');
const PORT = 9333;
const APP_DIR = path.resolve(__dirname, '..');

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function httpJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function main() {
  // ---- 1. 启动探针实例 ----
  log('启动探针实例（clone + CDP ' + PORT + '）...');
  const proc = spawn(path.join(APP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe'),
    [APP_DIR, '--user-data-dir=' + CLONE, '--remote-debugging-port=' + PORT, '--inspect=9229'],
    { cwd: APP_DIR, stdio: ['ignore', 'pipe', 'pipe'] });
  let mainLog = '';
  proc.stdout.on('data', d => { mainLog += d.toString(); });
  proc.stderr.on('data', d => { mainLog += d.toString(); });

  let targets = null;
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    if (/DB initialized at (.+)/.exec(mainLog)) {
      const dbDir = RegExp.$1.trim();
      log('DB 目录 =', dbDir, dbDir.includes('jv-perf') ? '✓ 沙箱' : '✗✗✗ 真实数据目录，立即退出');
      if (!dbDir.includes('jv-perf')) { proc.kill(); process.exit(1); }
    }
    try {
      targets = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
      const page = targets.find(t => t.type === 'page');
      if (page) { log('页面 target 就绪:', (page.title || '').slice(0, 40)); break; }
    } catch { /* 还没起 */ }
  }
  if (!targets) { log('未获取到 target'); proc.kill(); process.exit(1); }
  const page = targets.find(t => t.type === 'page');

  // ---- 2. CDP 连接 ----
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise(resolve => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description || '').slice(0, 200) };
    return r.result?.result?.value;
  };

  await send('Runtime.enable');
  await send('Page.enable');

  // 长任务观测
  await evalJs(`(function(){
    window.__longtasks = [];
    try {
      new PerformanceObserver(list => { for (const e of list.getEntries()) window.__longtasks.push(Math.round(e.duration)); })
        .observe({ entryTypes: ['longtask'] });
    } catch (e) {}
    return 'observer ok';
  })()`);

  // ---- 3. CPU Profile 开始（渲染层 + 主进程）----
  await send('Profiler.enable');
  await send('Profiler.setSamplingInterval', { interval: 500 });
  await send('Profiler.start');

  // 主进程 inspector（--inspect=9229）：连 node 目标抓 main CPU profile
  let mainWs = null;
  let mainSeq = 0;
  const mainPending = new Map();
  try {
    const all = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
    const nodeT = all.find(t => t.type === 'node' || /inspector/i.test(t.title || ''));
    const mainT = nodeT || (await httpJson(`http://127.0.0.1:9229/json/list`)).find(t => t.type === 'node');
    if (mainT) {
      mainWs = new WebSocket(mainT.webSocketDebuggerUrl);
      await new Promise((res, rej) => { mainWs.onopen = res; mainWs.onerror = rej; });
      mainWs.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.id && mainPending.has(m.id)) { mainPending.get(m.id)(m); mainPending.delete(m.id); }
      };
      const msend = (method, params = {}) => new Promise(resolve => {
        const id = ++mainSeq;
        mainPending.set(id, resolve);
        mainWs.send(JSON.stringify({ id, method, params }));
      });
      await msend('Profiler.enable');
      await msend('Profiler.setSamplingInterval', { interval: 1000 });
      await msend('Profiler.start');
      globalThis.__msend = msend;
      log('主进程 profile 已启动');
    } else {
      log('主进程 inspector 目标未找到（仅渲染层 profile）');
    }
  } catch (e) { log('主进程 profile 连接失败:', String(e).slice(0, 80)); }

  const t0 = Date.now();
  // 延迟采样器：① evaluate 往返（渲染层）② 便宜 IPC 往返（主进程 IPC 全链路）③ 主进程事件循环探针
  let sampling = true;
  const latencyLog = [];
  const mainLoopLog = [];
  (async () => {
    while (sampling) {
      const s = Date.now();
      try { await evalJs('1+1'); latencyLog.push({ t: Date.now() - t0, ms: Date.now() - s }); } catch { latencyLog.push({ t: Date.now() - t0, ms: -1 }); }
      const s2 = Date.now();
      try { await evalJs(`window.api && window.api.discovery ? (window.api.discovery.netflavImageBatch({items:[]}).then(() => 'ipc-ok')) : 'no-api'`); latencyLog.push({ t: Date.now() - t0, ipc: Date.now() - s2 }); } catch { /* ignore */ }
      if (globalThis.__msend) {
        try {
          const r = await globalThis.__msend('Runtime.evaluate', {
            expression: `new Promise(res => { const s = Date.now(); setTimeout(() => res(Date.now() - s), 50) })`,
            awaitPromise: true, returnByValue: true,
          });
          const d = r.result?.result?.value;
          if (typeof d === 'number') mainLoopLog.push({ t: Date.now() - t0, loop: d });
        } catch { /* ignore */ }
      }
      await sleep(500);
    }
  })();

  // ---- 4. 驱动 UI ----
  const clickByText = async (text) => {
    const r = await evalJs(`(function(){
      const want = ${JSON.stringify(text)};
      const leaves = [...document.querySelectorAll('button, a, .el-menu-item, [class*="side"], [class*="tab"], [class*="item"], span, div')]
        .filter(e => e.children.length === 0 && e.textContent.trim() === want && e.offsetParent !== null);
      if (!leaves.length) return 'no-match';
      let el = leaves[leaves.length - 1];
      el.click();
      return 'clicked:' + el.tagName + '.' + String(el.className).slice(0, 40);
    })()`);
    log('点击', text, '→', r);
    return r;
  };

  await sleep(4000); // 应用首屏稳定
  log('--- 进入 Netflav 热门女优 ---');
  await clickByText('热门女优');
  await sleep(6000); // 等列表渲染（缓存秒回）
  const actresses = await evalJs(`document.querySelectorAll('.actress-card').length`);
  log('actress-card 数量:', actresses);

  log('--- 点击第 3 个女优进入作品（未缓存 → 活网抓取）---');
  const tClick = Date.now();
  await evalJs(`(function(){
    const el = document.querySelectorAll('.actress-card')[2];
    if (!el) return 'no-card';
    el.click();
    return 'card-3 clicked: ' + el.querySelector('.nf-name')?.textContent?.slice(0, 20);
  })()`);
  // 点击后密集采样 60 秒
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    const st = await evalJs(`(function(){
      const loading = document.querySelectorAll('.pl-slot-ph, .cover-fallback, .nf-avatar-loading').length;
      const cards = document.querySelectorAll('.grid .card').length;
      const err = document.querySelector('.nf-error, [class*="error"]')?.textContent?.slice(0, 80) || '';
      return JSON.stringify({ cards, loading, err });
    })()`);
    log(`+${Math.round((Date.now() - tClick) / 1000)}s`, st);
    if (i === 59) break;
  }

  // ---- 5. 收结果 ----
  sampling = false;
  const profile = await send('Profiler.stop');
  fs.writeFileSync(path.join(process.env.TEMP, 'jv-perf', 'profile.cpuprofile'), JSON.stringify(profile.result?.profile || {}));
  const longtasks = await evalJs('window.__longtasks');
  log('=== 长任务(>50ms) ===', JSON.stringify((longtasks || []).slice(0, 30)));
  fs.writeFileSync(path.join(process.env.TEMP, 'jv-perf', 'latency.json'), JSON.stringify({ latencyLog, mainLoopLog }));
  const slow = latencyLog.filter(x => (x.ms || 0) > 800);
  log('=== 渲染层 evaluate 延迟 >800ms ===', JSON.stringify(slow.slice(0, 20)));
  const slowIpc = latencyLog.filter(x => (x.ipc || 0) > 800);
  log('=== 主进程 IPC 延迟 >800ms ===', JSON.stringify(slowIpc.slice(0, 20)));
  const slowLoop = mainLoopLog.filter(x => (x.loop || 0) > 500);
  log('=== 主进程事件循环 >500ms ===', JSON.stringify(slowLoop.slice(0, 20)));
  log('渲染层 profile 已写入', path.join(process.env.TEMP, 'jv-perf', 'profile.cpuprofile'));

  // 主进程 profile 收尾
  if (globalThis.__msend) {
    try {
      const mp = await globalThis.__msend('Profiler.stop');
      fs.writeFileSync(path.join(process.env.TEMP, 'jv-perf', 'profile-main.cpuprofile'), JSON.stringify(mp.result?.profile || {}));
      log('主进程 profile 已写入 profile-main.cpuprofile');
    } catch { /* ignore */ }
  }

  ws.close();
  proc.kill();
  process.exit(0);
}

main().catch(e => { console.error('repro 失败:', e); process.exit(1); });
