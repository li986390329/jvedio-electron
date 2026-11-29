/**
 * probe:trailer-token —— 预告片取源协议一致性探针
 * ----------------------------------------------------------------------------
 * 用户实测「Javxy：鉴权被拒 HTTP 401」的根因是脚本升级后 token 轮换，
 * Electron 侧还留着旧版 token。这个探针直接读 Tampermonkey diff 与本地服务，
 * 断言：① 3.1.2 的 XOR37 token 解码值 == 服务里的 JAVXY_TOKEN；
 *      ② 节点链（主站 + worker）与脚本 endpoints() 一致；
 *      ③ 请求参数 client=laosiji-new / request_id 与脚本一致。
 * 只读，不改任何业务文件；产物不落盘（除 node_modules/.cache 可选）。
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const diffFile = path.join(root, 'Tampermonkey', 'other-func2.js');
const serviceFile = path.join(root, 'electron', 'services', 'trailer-source.service.ts');
let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok   ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
};

const diff = fs.readFileSync(diffFile, 'utf8');
const service = fs.readFileSync(serviceFile, 'utf8');

function tokenFromLine(line) {
  const m = line.match(/token\(\)\{return\[([\d,]+)\]/);
  if (!m) return '';
  return m[1].split(',').map(Number).filter(Number.isFinite).map(n => String.fromCharCode(n ^ 37)).join('');
}
function tokenOfSign(sign) {
  for (const raw of diff.split(/\r?\n/)) {
    if (raw[0] !== sign) continue;
    const t = tokenFromLine(raw);
    if (t) return t;
  }
  return '';
}
const oldToken = tokenOfSign('-');   // 3.0.8
const newToken = tokenOfSign('+');   // 3.1.2
const localToken = (service.match(/const JAVXY_TOKEN\s*=\s*'([^']+)'/) || [])[1] || '';

console.log('— token 轮换 —');
ok(!!oldToken, '能从 diff 的 - 行解出 3.0.8 token', oldToken);
ok(!!newToken, '能从 diff 的 + 行解出 3.1.2 token', newToken);
ok(oldToken !== newToken, '3.0.8 与 3.1.2 token 不同（服务端确实轮换过）');
ok(!!localToken && localToken === newToken, 'Electron JAVXY_TOKEN == 3.1.2 token', { local: localToken, expected: newToken });
ok(localToken !== oldToken, 'Electron 不再使用 3.0.8 旧 token');

console.log('— 节点链与请求参数 —');
const plusLines = diff.split(/\r?\n/).filter(l => l[0] === '+').join('\n');
const endpointBytes = [
  [106, 97, 118, 120, 121, 46, 99, 99, 46, 99, 100],
  [119, 111, 114, 107, 101, 114, 46, 106, 97, 118, 120, 121, 46, 99, 99, 46, 99, 100],
];
for (const bytes of endpointBytes) {
  const host = bytes.map(n => String.fromCharCode(n)).join('');
  const encoded = '[' + bytes.join(',') + ']';
  ok((plusLines.includes(host) || plusLines.includes(encoded)) && service.includes(host),
    `节点 ${host} 脚本与服务两侧一致`);
}
ok(plusLines.includes('client:"laosiji-new"') && service.includes("client: 'laosiji-new'"), 'client=laosiji-new 参数一致');
ok(plusLines.includes('request_id') && service.includes("q.set('request_id'"), 'request_id 参数一致');
ok(plusLines.includes('"X-Javxy-Principal"') && service.includes("'X-Javxy-Principal'"), '匿名设备头一致');

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
