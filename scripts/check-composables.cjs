/**
 * check:composables —— 渲染层公共件的常驻行为断言
 *
 * 项目至今仍是 0 个 `*.test.ts`（没有单测框架）。之前的做法是每次重构
 * 在 `_probe/` 里临时写一份断言脚本、跑完删掉 —— 断言随临时目录一起消失，
 * 下次改同一个 composable 不会有任何东西拦你。
 *
 * 这里把「渲染层 composable 可以脱离浏览器直接跑」这条路固化下来：
 *   esbuild 打包（element-plus 换成桩）→ Node 里用**真的 Vue** 跑 ref/computed/watch
 *   → 断言。不需要 Chromium / CDP，几百毫秒出结果。
 *
 * 覆盖：
 *   - stores：currentDbId / databases 的单一真源（app.store 转发到 database.store）
 *   - use-context-menu：开/关、靠边翻转、ignore 豁免
 *   - view-state：三态块（错误 / 加载 / 空 / 内容）的判定
 *
 * 新增 composable 时往下面的 `cases()` 里加一组即可。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

/* ---------- 0. 环境 ---------- */
// store 里 useApi 会摸 window；**不要伪造 document** —— 留 undefined 时
// @vue/runtime-dom 走 doc = null 分支，给个半成品反而会在求值阶段炸。
globalThis.window = globalThis.window || globalThis;
globalThis.window.innerWidth = 1280;
globalThis.window.innerHeight = 720;
if (!globalThis.localStorage) {
  const mem = {};
  globalThis.localStorage = {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
    removeItem: (k) => { delete mem[k]; },
  };
}

/* ---------- 1. 打包 ---------- */
function build() {
  // 临时目录必须落在**项目内**：entry.ts 里 import 了 pinia / vue，
  // esbuild 是按「导入文件所在目录向上找 node_modules」解析的，
  // 放到系统 Temp 里会直接找不到依赖。
  const cacheRoot = path.join(ROOT, 'node_modules', '.cache', 'jv-cc');
  fs.mkdirSync(cacheRoot, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(cacheRoot, 'run-'));
  // 一律转成正斜杠：esbuild 的 --alias 值里出现反斜杠会被当成转义
  const fwd = (p) => p.replace(/\\/g, '/');
  const entry = fwd(path.join(tmp, 'entry.ts'));
  const stub = fwd(path.join(tmp, 'el-plus.js'));
  const out = fwd(path.join(tmp, 'bundle.cjs'));

  fs.writeFileSync(entry, [
    "export { createPinia, setActivePinia } from 'pinia'",
    "export { nextTick } from 'vue'",
    "export { useAppStore } from '" + path.join(ROOT, 'src/stores/app.store').replace(/\\/g, '/') + "'",
    "export { useDatabaseStore } from '" + path.join(ROOT, 'src/stores/database.store').replace(/\\/g, '/') + "'",
    "export * from '" + path.join(ROOT, 'src/composables/use-context-menu').replace(/\\/g, '/') + "'",
    "export * from '" + path.join(ROOT, 'src/utils/view-state').replace(/\\/g, '/') + "'",
    /* 【2026-11-22 扩覆盖】P0-2/P1-5 抽出的三个 composables 目录此前不在本检查的
       打包范围内，`|| ??` 混用这类 esbuild 才报、vue-tsc 静默的语法错只能靠
       vite build 兜底 —— 现在全部纳入打包闸（能被 esbuild 打包 = 语法/导入成立）。 */
    "export * from '" + path.join(ROOT, 'src/components/discover/composables/use-discovery-list').replace(/\\/g, '/') + "'",
    "export * from '" + path.join(ROOT, 'src/components/discover/composables/use-streaming-probe').replace(/\\/g, '/') + "'",
    "export * from '" + path.join(ROOT, 'src/components/discover/composables/use-magnet-aggregate').replace(/\\/g, '/') + "'",
    "export * from '" + path.join(ROOT, 'src/components/discover/composables/use-trailer-player').replace(/\\/g, '/') + "'",
    "export * from '" + path.join(ROOT, 'src/views/composables/use-batch-ops').replace(/\\/g, '/') + "'",
    "export * from '" + path.join(ROOT, 'src/views/composables/use-drive-watch').replace(/\\/g, '/') + "'",
    "export * from '" + path.join(ROOT, 'src/views/composables/use-ffmpeg-tasks').replace(/\\/g, '/') + "'",
    "export * from '" + path.join(ROOT, 'src/composables/use-scan-launch').replace(/\\/g, '/') + "'",
    '',
  ].join('\n'));

  fs.writeFileSync(stub, [
    "globalThis.__MSGS = globalThis.__MSGS || [];",
    "const push = (type) => (text) => { globalThis.__MSGS.push({ type, text: String(text) }); return { close() {} }; };",
    "export const ElMessage = { success: push('success'), error: push('error'), warning: push('warning'), info: push('info') };",
    "export const ElMessageBox = { confirm: () => Promise.reject(new Error('cancel')), alert: () => Promise.resolve() };",
    "export default { ElMessage, ElMessageBox };",
    '',
  ].join('\n'));

  // 走 esbuild 的 JS 入口 + 当前 node，不用 .bin/esbuild.cmd：
  // 在 Git Bash / PowerShell 下 execFileSync 直接跑 .cmd 会报 EINVAL。
  const esbuildJs = path.join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild');
  execFileSync(process.execPath, [
    esbuildJs, entry, '--bundle', '--platform=node', '--format=cjs',
    '--outfile=' + out,
    '--alias:@=' + fwd(path.join(ROOT, 'src')),
    '--alias:element-plus=' + stub,
    '--log-level=error',
  ], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });

  return { out, tmp };
}

/* ---------- 2. 断言 ---------- */
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ok   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + (e && e.message)); fail++; }
}
async function ta(name, fn) {
  try { await fn(); console.log('  ok   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + (e && e.message)); fail++; }
}

async function cases(M) {
  /* ===== store：currentDbId / databases 单一真源 ===== */
  const { createPinia, setActivePinia, useAppStore, useDatabaseStore } = M;
  setActivePinia(createPinia());
  const app = useAppStore();
  const db = useDatabaseStore();

  console.log('— app.store currentDbId / databases 转发到 database.store —');
  t('初值两边都是 0', () => {
    assert.strictEqual(app.currentDbId, 0);
    assert.strictEqual(db.currentDbId, 0);
  });
  t('写 appStore.currentDbId → dbStore 同步（转发生效）', () => {
    app.currentDbId = 7;
    assert.strictEqual(db.currentDbId, 7);
    assert.strictEqual(app.currentDbId, 7);
  });
  t('写 dbStore.selectDatabase() → appStore 同步', () => {
    db.selectDatabase(12);
    assert.strictEqual(app.currentDbId, 12);
  });
  t('只写 appStore 时读 dbStore 也正确（不再会错位）', () => {
    app.currentDbId = 42;
    assert.strictEqual(db.currentDbId, 42);
  });
  t('databases 两边是同一引用而非副本', () => {
    db.databases = [{ DBId: 5, Name: 'x', Count: 0 }];
    assert.strictEqual(app.databases, db.databases);
    assert.strictEqual(app.databases.length, 1);
  });
  t('app.store 自有状态未受影响', () => {
    app.showFilter = false;
    assert.strictEqual(app.showFilter, false);
    app.setSideWidth(260);
    assert.strictEqual(app.sideGridWidth, 260);
  });

  /* ===== use-context-menu ===== */
  const { useContextMenu, nextTick } = M;
  const evt = (x, y, target) => {
    let prevented = false;
    return {
      clientX: x, clientY: y, target: target || null,
      preventDefault() { prevented = true; },
      get __prevented() { return prevented; },
    };
  };
  const mount = (h, w, hgt) => { h.menuRef.value = { offsetWidth: w, offsetHeight: hgt }; };

  console.log('— use-context-menu —');
  await ta('open 会 preventDefault', async () => {
    const h = useContextMenu();
    const e = evt(100, 100);
    h.open(e);
    assert.strictEqual(e.__prevented, true);
    h.close();
  });
  await ta('take() 返回数据并立即关闭', async () => {
    const h = useContextMenu();
    h.open(evt(10, 10), { id: 9 });
    assert.deepStrictEqual(h.take(), { id: 9 });
    assert.strictEqual(h.state.value, null);
    assert.strictEqual(h.take(), null);
  });
  await ta('菜单未渲染时不崩，坐标原样', async () => {
    const h = useContextMenu();
    h.open(evt(300, 200), 1);
    await nextTick();
    assert.strictEqual(h.state.value.x, 300);
    h.close();
  });
  await ta('靠右下：按真实尺寸向左上翻转', async () => {
    const h = useContextMenu();
    h.open(evt(1270, 710), 'x');
    mount(h, 200, 300);
    await nextTick();
    const p = h.state.value;
    assert.ok(p.x <= 1280 - 200 - 6 + 1, 'x=' + p.x);
    assert.ok(p.y <= 720 - 300 - 6 + 1, 'y=' + p.y);
    h.close();
  });
  await ta('修复点：菜单高于旧硬编码的 190px 也不被截断', async () => {
    const h = useContextMenu();
    h.open(evt(50, 600), 'tall');
    mount(h, 220, 400);
    await nextTick();
    assert.ok(h.state.value.y + 400 <= 720 - 6 + 1, 'y=' + h.state.value.y);
    h.close();
  });
  await ta('菜单比窗口还大时仍贴住 margin', async () => {
    const h = useContextMenu();
    h.open(evt(1270, 710), 'huge');
    mount(h, 2000, 1500);
    await nextTick();
    assert.ok(h.state.value.x >= 6 && h.state.value.y >= 6);
    h.close();
  });
  await ta('ignore 命中时不接管', async () => {
    const h = useContextMenu({ ignore: ['.el-dialog'] });
    const target = { closest: (s) => (s === '.el-dialog' ? {} : null) };
    assert.strictEqual(h.open(evt(50, 50, target), 'x'), false);
    assert.strictEqual(h.state.value, null);
  });
  await ta('visible / style 与 state 同步', async () => {
    const h = useContextMenu();
    assert.strictEqual(h.visible.value, false);
    h.open(evt(33, 44), 'x');
    assert.strictEqual(h.style.value.left, '33px');
    assert.strictEqual(h.style.value.top, '44px');
    h.close();
    assert.strictEqual(h.visible.value, false);
  });

  /* ===== view-state：三态块判定（发现页 4 个面板共用） ===== */
  const { resolveViewState, showStateNote } = M;
  console.log('— view-state（三态块判定）—');
  t('无数据 + loading → loading', () => {
    assert.strictEqual(resolveViewState({ loading: true, hasData: false }), 'loading');
  });
  t('无数据 + 错误 → error（默认独占）', () => {
    assert.strictEqual(resolveViewState({ error: '网络错误', hasData: false }), 'error');
  });
  t('有数据 + 错误 → content（缓存还在时错误只能降级，不能抹掉内容）', () => {
    assert.strictEqual(resolveViewState({ error: '网络错误', hasData: true }), 'content');
    assert.strictEqual(showStateNote({ error: '网络错误', hasData: true }), true);
  });
  t('有数据 + loading → content（就地刷新不闪回骨架）', () => {
    assert.strictEqual(resolveViewState({ loading: true, hasData: true }), 'content');
  });
  t('无数据 + 无 loading + 无错误 → empty', () => {
    assert.strictEqual(resolveViewState({}), 'empty');
    assert.strictEqual(resolveViewState({ loading: false, hasData: false }), 'empty');
  });
  t('blocking:false 时错误不独占（榜单面板：报错也照常走空态/骨架）', () => {
    assert.strictEqual(resolveViewState({ error: 'x', hasData: false, blocking: false }), 'empty');
    assert.strictEqual(
      resolveViewState({ error: 'x', loading: true, hasData: false, blocking: false }), 'loading');
    // 降级成提示条，而不是替换掉整块
    assert.strictEqual(showStateNote({ error: 'x', hasData: false, blocking: false }), true);
  });
  t('空串 error 视为无错误', () => {
    assert.strictEqual(resolveViewState({ error: '', hasData: false }), 'empty');
    assert.strictEqual(showStateNote({ error: '', hasData: true }), false);
  });
  t('error 块与 note 互斥（同一输入不可能既独占又提示）', () => {
    for (const input of [
      {}, { loading: true }, { hasData: true }, { error: 'e' },
      { error: 'e', hasData: true }, { error: 'e', hasData: false, blocking: false },
    ]) {
      assert.ok(
        !(resolveViewState(input) === 'error' && showStateNote(input)),
        JSON.stringify(input));
    }
  });
}

/* ---------- 3. 入口 ---------- */
(async () => {
  let tmp = null;
  try {
    const built = build();
    tmp = built.tmp;
    const M = require(built.out);
    await cases(M);
  } catch (e) {
    const detail = [e && e.message, e && e.stderr && String(e.stderr).trim()].filter(Boolean).join('\n       ');
    console.log('  FAIL 打包/运行失败\n       ' + detail);
    fail++;
  } finally {
    if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
