/**
 * probe:trailer-token —— 预告片取源协议一致性探针（3.4.0）
 * ----------------------------------------------------------------------------
 * 脚本 3.4 把内置 token（3.1.2 的 X-Javxy-Token: GzXHvRXu…）换成了
 * 用户个人口令：Authorization: Bearer jxk_xxx.xxx。本探针断言：
 *   ① 脚本 + 行里 token() 内置字节数组已删除、出现 jxk_ 口令正则与 Bearer；
 *   ② Electron 侧无硬编码 token，鉴权收敛到 javxy-account.service；
 *   ③ 口令正则 / 鉴权头 / 错误分类 / 节点链 / 请求参数与脚本一致；
 *   ④ 设置页已接入口令面板与 IPC。
 * 只读，不改任何业务文件。
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const diffFile = path.join(root, 'Tampermonkey', 'other-func2.js');
const serviceFile = path.join(root, 'electron', 'services', 'trailer-source.service.ts');
const accountFile = path.join(root, 'electron', 'services', 'javxy-account.service.ts');
const settingsFile = path.join(root, 'src', 'views', 'SettingsView.vue');
const panelFile = path.join(root, 'src', 'components', 'settings', 'JavxyPanel.vue');
const contractFile = path.join(root, 'electron', 'shared', 'api-contract.ts');
let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok   ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
};

const diff = fs.readFileSync(diffFile, 'utf8');
const lines = diff.split(/\r?\n/);
const plus = lines.filter(l => l[0] === '+').join('\n');
const minus = lines.filter(l => l[0] === '-').join('\n');
const service = fs.readFileSync(serviceFile, 'utf8');
const account = fs.readFileSync(accountFile, 'utf8');
const settings = fs.readFileSync(settingsFile, 'utf8');
const panel = fs.readFileSync(panelFile, 'utf8');
const contract = fs.readFileSync(contractFile, 'utf8');

console.log('— 3.4 鉴权换代 —');
ok(/\/\/\s*@version\s+3\.4\.0/.test(plus), '脚本新版本为 3.4.0');
ok(minus.includes('token(){return[') && !plus.includes('token(){return['),
  '新版已删除内置 token() 字节数组（旧版仍有）');
ok(/jxk_\[A-Za-z0-9_-/.test(plus), '新版出现 jxk_ 个人口令正则');
ok(plus.includes('Authorization:"Bearer "+') || plus.includes('Authorization:"Bearer "'),
  '新版请求头使用 Bearer 个人口令');
ok(!/const JAVXY_TOKEN/.test(service), 'Electron 取源服务已无硬编码 JAVXY_TOKEN');
ok(/javxyAccount\.authHeaders\(\)/.test(service), '取源请求头统一走 javxyAccount.authHeaders()');

console.log('— 口令服务 —');
const tokenRe = /TOKEN_RE\s*=\s*\/\^jxk_\[A-Za-z0-9_-\]\{16\}\\\.\[A-Za-z0-9_-\]\{43\}\$\//;
ok(tokenRe.test(account), '口令正则 = /^jxk_[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{43}$/');
const sampleToken = 'jxk_' + 'A'.repeat(16) + '.' + 'B'.repeat(43);
ok(sampleToken.length === 4 + 16 + 1 + 43, '样例口令长度 64（jxk_16.43）');
if (tokenRe.test(account)) {
  const re = /^jxk_[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/;
  ok(re.test(sampleToken), '合法口令通过校验');
  ok(!re.test('jxk_short.bad'), '非法口令被拒');
  ok(!re.test('GzXHvRXuKzKZUUQ6l8HCJlxi811Y-c2U8gciwyPowmI'), '3.1.2 旧内置 token 不再合法');
}
ok(/Authorization:\s*`Bearer \$\{t\}`/.test(account) || /Authorization.*Bearer/.test(account),
  'authHeaders 生成 Bearer 头');
ok(/verifyToken/.test(account) && /\/api\/user\/me/.test(account), 'verifyToken 走 /api/user/me');
ok(/permissions\.includes\('media'\)/.test(account), '校验 media 权限');
ok(/proxyStatus/.test(account) && /\/api\/trailers\/proxy\/status/.test(account),
  '中转探测走 /api/trailers/proxy/status');
['account_required', 'invalid_token', 'permission_required', 'account_blocked',
  'relay_permission_required', 'account_daily_limit', 'rate_limited', 'ip_banned'].forEach(code => {
  ok(account.includes(code + ':'), `错误分类含 ${code}`);
});

console.log('— 节点链与请求参数 —');
const endpointBytes = [
  [106, 97, 118, 120, 121, 46, 99, 99, 46, 99, 100],
  [119, 111, 114, 107, 101, 114, 46, 106, 97, 118, 120, 121, 46, 99, 99, 46, 99, 100],
];
for (const bytes of endpointBytes) {
  const host = bytes.map(n => String.fromCharCode(n)).join('');
  const encoded = '[' + bytes.join(',') + ']';
  const inScript = plus.includes(host) || plus.includes(encoded);
  const inService = account.includes(host) || service.includes(host);
  if (host === 'javxy.cc.cd') {
    ok(inScript && inService, `主站 ${host} 脚本与 Electron 两侧一致`);
  } else {
    // 3.4 脚本 endpoints() 已删掉 worker，仅保留 Electron 侧的额外兜底（匿名可用）
    ok(!inScript && inService, `worker ${host} 脚本已移除、Electron 保留为兜底`);
  }
}
ok((plus.includes('client:"laosiji-new"') || plus.includes('client:"laosiji-new"'))
  && service.includes("client: 'laosiji-new'"), 'client=laosiji-new 参数一致');
ok(plus.includes('request_id') && service.includes("q.set('request_id'"), 'request_id 参数一致');
ok(plus.includes('"X-Javxy-Principal"') && account.includes("'X-Javxy-Principal'"),
  '匿名设备头一致');
ok(plus.includes('"purpose","proxy-playback"') && service.includes("'proxy-playback'"),
  'proxy-playback purpose 参数一致');

console.log('— JavDB 兜底源 —');
ok(plus.includes('javdbWebPreview'), '脚本含 javdbWebPreview');
ok(service.includes('tryJavdbPreview') && service.includes('/preview_url'),
  'Electron 实现 tryJavdbPreview + preview_url');
ok(plus.includes('X-CSRF-Token') && service.includes("'X-CSRF-Token'"), 'CSRF 头一致');
ok(plus.includes('data-movie-detail-target="previewVideo"')
  && service.includes('previewVideo'), 'previewVideo 视频元素识别一致');

console.log('— 设置页接线 —');
ok(settings.includes('javxy') && settings.includes('JavxyPanel'), '设置页注册了 JavxyPanel');
ok(panel.includes('javxySetToken') && panel.includes('javxyClearToken'), '面板接了口令保存/清除');
ok(contract.includes('javxyAccount') && contract.includes('javxySetToken')
  && contract.includes('javxyProxyStatus'), 'API 契约含账号/口令/中转方法');

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
