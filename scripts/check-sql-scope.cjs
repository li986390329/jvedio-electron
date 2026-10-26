/**
 * check:sql-scope —— SQL 作用域单一真源的常驻回归锁
 *
 * 背景：「有本地路径的有效影片」这条业务规则曾以**字面量**的形式散落在 10 处
 *       （`(Path IS NOT NULL AND Path <> '')` / `Path<>''` 各种写法），
 *       而 `db/video-scope.ts` 里早就有 HAS_PATH_SQL() 做同一件事。
 *       两份定义的后果和常量表漂移一样：改一处只会改到你打开的那处，
 *       于是「启动页数量」和「列表数量」这类本该一致的数字悄悄对不上。
 *
 * 更典型的一处：`database.ipc.ts` 的 db:list 把 `app_databases.repo.updateCount()`
 * 的整条 COUNT 语句内联复制了一遍 —— 同一条规则、同一个库、两份代码。
 *
 * 这里锁三件事：
 *   ① 除了 video-scope.ts，任何文件都不许再内联「有本地路径」判定；
 *   ② db:list 必须走 repo.countValid()，不许自己 prepare COUNT；
 *   ③ video-scope.ts 导出的作用域片段仍然有人用（防止误删后没人发现）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === '_probe' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail ? '\n       ' + detail : '')); }
}

const files = walk(path.join(ROOT, 'electron'));
const SCOPE = path.join(ROOT, 'electron/db/video-scope.ts');

/* ---------- ① 「有本地路径」判定不许内联 ---------- */
// 命中形式：`Path IS NOT NULL` 或 `Path<>''` / `Path <> ''`（含带别名前缀的 m.Path / v.Path…）
const INLINE = /(\w+\.)?Path\s+IS\s+NOT\s+NULL|(\w+\.)?Path\s*<>\s*''/i;
const offenders = [];
for (const f of files) {
  if (path.resolve(f) === path.resolve(SCOPE)) continue;   // 唯一真源自己当然要写
  const s = fs.readFileSync(f, 'utf8');
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  s.split('\n').forEach((line, i) => {
    // 注释里提到这条规则不算内联（video-ops.ipc.ts 的注释就写着 HAS_PATH_SQL（Path<>''））
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
    if (INLINE.test(line)) offenders.push(`${rel}:${i + 1}: ${t}`);
  });
}
ok(offenders.length === 0, '「有本地路径」判定只在 video-scope.ts 定义一次', offenders.join('\n       '));

/* ---------- ② db:list 不再自己拼 COUNT ---------- */
const dbipc = fs.readFileSync(path.join(ROOT, 'electron/ipc/database.ipc.ts'), 'utf8');
ok(/repo\.countValid\(/.test(dbipc), 'db:list 走 repo.countValid()（不再内联 COUNT）');
ok(!/SELECT COUNT\(\*\) AS c FROM metadata/.test(dbipc),
   'db:list 不再内联 SELECT COUNT(*) FROM metadata');

const repo = fs.readFileSync(path.join(ROOT, 'electron/db/repositories/app-databases.repo.ts'), 'utf8');
ok(/countValid\(dbId/.test(repo), 'app-databases.repo 暴露 countValid()');
ok(/updateCount[\s\S]{0,400}?this\.countValid\(/.test(repo),
   'updateCount() 复用 countValid()（两处口径同一份）');

/* ---------- ③ 作用域片段仍在使用 ---------- */
const corpus = files
  .filter(f => path.resolve(f) !== path.resolve(SCOPE))
  .map(f => fs.readFileSync(f, 'utf8'))
  .join('\n');
for (const fn of ['HAS_PATH_SQL', 'NOT_OFFLINE_SQL', 'VALID_VIDEO_SQL', 'HAS_VID_SQL', 'GENRE_EXACT_SQL', 'INCOMPLETE_INFO_SQL']) {
  ok(new RegExp('\\b' + fn + '\\b').test(corpus), `${fn} 仍被使用（未被误删）`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
