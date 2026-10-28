/**
 * check:dead —— 防止「新的死导出」再长出来
 *
 * 2026-10-23 清理过一轮：主进程 37 个零引用导出删掉 19 个（详见
 * docs/architecture-review.md 的 P2-4）。留着的要么是有意保留，要么是回归脚本在用。
 *
 * 这个脚本不追求「零死代码」，只做两件事：
 *   ① 已知保留项列白名单 —— 想再删一个必须从白名单里拿出来（有据可查）；
 *   ② 白名单之外若新增零引用导出，直接失败。
 *
 * 判定口径：除了自身定义处，整个 electron/ + src/ + scripts/ 里没有第二个出现点。
 * 这会把「只被 IPC 通道字符串引用」也算成死的 —— 那类需要走 check:channels 兜，
 * 这里宁可漏报也不误删。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

/** 有意保留的零引用导出（改动这里请在 commit message 里说明理由） */
const ALLOW = new Set([
  // db/repositories：C# 多 DataType 的对应实现，Electron 版尚未接入，保留作为对照
  'AssociationRepo', 'ComicRepo', 'CommonImageRepo', 'GameRepo', 'LabelRepo',
  'MagnetRepo', 'PictureRepo', 'SearchHistoryRepo', 'TranslationRepo',
  // 领域词汇表：主/渲是两个 TS 工程，各需一份类型
  'DataBaseType', 'DownLoadState', 'RelevanceType', 'TranslationPlatform',
  'ViewMode', 'WindowState',
  // 这轮新抽出的类型别名，暂无引用但属于对外 API 面
  'RenameVariable', 'ScalarField',

  // ---- 渲染层 ----
  // 异步样板还有 30+ 处没迁完，useAsyncAction 就是剩下 33 个
  // `const xxing = ref(false)` 要换成的东西，先留着。
  'useAsyncAction',
  // 播放器字幕解析：当前走的是另一条路径，这两个是留给外挂字幕的
  'findSubtitle',
  // 选项/枚举表：UI 目前是内联硬编码的（与 HW_LABEL 同类问题，见 P2-6）
  // SEARCH_FIELDS / SORT_FIELDS 已于 P2-7 收口为唯一真源（VideoToolbar + video.store 都从这里取），
  // VIDEO_VIEW_MODES / VIEW_MODES 是零引用的第三份副本，已删。
  'TAG_ID_NEW_ADD',
  // 主题模式类型：与 src/utils/theme 的实现同文件，作为对外类型保留
  'ThemeMode',
]);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === '_probe' ||
        e.name === 'dist-probe' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|vue|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

const files = [...walk(path.join(ROOT, 'electron')), ...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'scripts'))];
const texts = files.map((f) => [path.relative(ROOT, f).replace(/\\/g, '/'), fs.readFileSync(f, 'utf8')]);

// 语料只取 electron/ 与 src/，**不含 scripts/**。
// 原因：scripts 下的回归脚本会成串引用被测的名字（白名单字符串、断言里的
// store/composable 名），把它们算进来会让几乎所有导出都「看起来有人用」。
// 代价是「只被回归脚本引用」的导出会被判成死的 —— 这类在 ALLOW 里单列。
const corpus = texts
  .filter(([rel]) => /^(electron|src)\//.test(rel))
  .map(([, s]) => s)
  .join('\n');

const found = [];
for (const [rel, s] of texts) {
  if (!/^(electron|src)\//.test(rel)) continue;
  const re = /^export\s+(?:async\s+)?(?:function|const|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
  let m;
  while ((m = re.exec(s))) found.push([m[1], rel]);
}

// 同一个名字可能在多个文件里各定义一次（主/渲两套 enums 就是这样），
// 判定要扣掉声明本身的出现次数，否则「定义两遍」会被误当成「被引用了一次」。
const declCount = {};
for (const [name] of found) declCount[name] = (declCount[name] || 0) + 1;

const dead = [];
for (const [name, rel] of found) {
  const hits = corpus.match(new RegExp('\\b' + name.replace(/\$/g, '\\$') + '\\b', 'g'));
  if ((hits ? hits.length : 0) <= declCount[name]) dead.push({ name, rel });
}

const unexpected = dead.filter((d) => !ALLOW.has(d.name));
const staleAllow = [...ALLOW].filter((a) => !dead.some((d) => d.name === a));

let fail = 0;
if (unexpected.length) {
  fail += unexpected.length;
  console.log('发现新的零引用导出（请删除，或把它加进白名单并说明理由）：');
  for (const d of unexpected) console.log(`  - ${d.name}   (${d.rel})`);
} else {
  console.log('  ok   无新增零引用导出');
}
if (staleAllow.length) {
  console.log(`  ok   白名单里有 ${staleAllow.length} 项已重新被引用（可从白名单移除）：${staleAllow.join(', ')}`);
}

console.log(`\n导出 ${found.length} 个，零引用 ${dead.length} 个（其中白名单保留 ${dead.length - unexpected.length} 个）`);
console.log(`结果：${unexpected.length ? 'FAIL' : 'PASS'}`);
process.exit(fail ? 1 : 0);
