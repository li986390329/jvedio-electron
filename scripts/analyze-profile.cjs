// 分析 .cpuprofile：按 self-time 排序热点函数，输出前 N 条（含 URL:line）
const fs = require('fs');
const path = require('path');

function analyze(file, topN = 25) {
  const p = JSON.parse(fs.readFileSync(file, 'utf8'));
  const nodes = new Map();
  for (const n of p.nodes || []) nodes.set(n.id, n);
  // self time: timeDeltas/samples 命中 id
  const self = new Map();
  const samples = p.samples || [];
  const dt = p.timeDeltas || [];
  for (let i = 0; i < samples.length; i++) {
    const id = samples[i];
    const d = dt[i] || 0;
    self.set(id, (self.get(id) || 0) + d);
  }
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  const rows = [...self.entries()].map(([id, t]) => {
    const n = nodes.get(id) || {};
    const f = n.callFrame || {};
    return {
      selfMs: Math.round(t / 1000),
      fn: (f.functionName || '(anonymous)').slice(0, 60),
      url: (f.url || '').replace(/^.*[\\/](node_modules|dist|src|electron)/, '$1').slice(0, 70),
      line: f.lineNumber >= 0 ? f.lineNumber + 1 : '',
    };
  }).sort((a, b) => b.selfMs - a.selfMs).slice(0, topN);
  console.log('====', path.basename(file), 'total', Math.round(total / 1000) + 'ms', '====');
  for (const r of rows) {
    console.log(String(r.selfMs).padStart(7) + 'ms', r.fn.padEnd(62), r.url + (r.line ? ':' + r.line : ''));
  }
}

analyze(path.join(process.env.TEMP, 'jv-perf', 'profile.cpuprofile'));
analyze(path.join(process.env.TEMP, 'jv-perf', 'profile-main.cpuprofile'));
