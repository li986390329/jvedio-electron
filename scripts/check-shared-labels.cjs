/**
 * check:labels —— 展示名单一真源的常驻回归锁
 *
 * 背景：`HwVendor` 这个联合类型和它的中文名曾同时存在于 4 处
 * （ffmpeg-service.ts 的 HW_VENDOR_LABEL + VideoCompressPanel.vue 的 HW_LABEL
 *  + CompressDialog.vue 的 HW_LABEL 与 HWACCEL_NAME），且同一项的文案各不相同
 *  （qsv 就有「Intel 核显 QSV」/「Intel QSV」/「Intel 核显」三种写法）。
 *
 * 这个脚本做两件事：
 *   ① 禁止任何地方再声明一份 HwVendor 类型或同义的标签表；
 *   ② 冻结当前用户实际看到的文案，改字必须改这里（配合 review）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === '_probe' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|vue)$/.test(e.name)) out.push(p);
  }
  return out;
}

const files = [...walk(path.join(ROOT, 'electron')), ...walk(path.join(ROOT, 'src'))];
const SHARED = path.join(ROOT, 'electron/shared/hw-labels.ts');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail ? '\n       ' + detail : '')); }
}

// ---------- ① 唯一真源 ----------
const offenders = [];
for (const f of files) {
  if (path.resolve(f) === path.resolve(SHARED)) continue;
  const s = fs.readFileSync(f, 'utf8');
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  if (/type\s+HwVendor\s*=/.test(s)) offenders.push(`${rel}: 又声明了一份 HwVendor 类型`);
  if (/type\s+SpeedTier\s*=/.test(s)) offenders.push(`${rel}: 又声明了一份 SpeedTier 类型`);
  if (/\b(?:const|let|var)\s+HW_LABEL\b/.test(s)) offenders.push(`${rel}: 又声明了一份 HW_LABEL`);
  if (/\b(?:const|let|var)\s+HWACCEL_NAME\b/.test(s)) offenders.push(`${rel}: 又声明了一份 HWACCEL_NAME`);
  // HW_VENDOR_LABEL 只允许出现在 shared（定义）与 ffmpeg-service（转出）
  if (/\b(?:const|let|var)\s+HW_VENDOR_LABEL\b/.test(s) && !/services\/ffmpeg-service\.ts$/.test(rel)) {
    offenders.push(`${rel}: 又定义了一份 HW_VENDOR_LABEL`);
  }
}
ok(offenders.length === 0, 'HwVendor / SpeedTier / 标签表仅有一份真源', offenders.join('\n       '));

// ---------- ② 文案冻结 ----------
const src = fs.readFileSync(SHARED, 'utf8');
const pick = (name) => {
  const m = src.match(new RegExp(name + ':\\s*Record<HwVendor,\\s*string>\\s*=\\s*\\{([\\s\\S]*?)\\}'));
  if (!m) return null;
  const o = {};
  for (const kv of m[1].matchAll(/(\w+)\s*:\s*'([^']*)'/g)) o[kv[1]] = kv[2];
  return o;
};

// 这些值取自改造前**真正在界面上显示**的那一份，收口不得改变可见文案
const EXPECT = {
  HW_VENDOR_LABEL: { nvenc: 'NVIDIA NVENC', qsv: 'Intel QSV', amf: 'AMD AMF' },   // ← VideoCompressPanel（在用）
  HW_VENDOR_SHORT: { nvenc: 'NVIDIA', qsv: 'Intel 核显', amf: 'AMD' },            // ← CompressDialog hwLabels（在用）
  HWACCEL_LABEL: { nvenc: 'CUDA', qsv: 'QSV', amf: 'D3D11VA' },                   // ← CompressDialog hwaccelName（在用）
};

for (const [name, want] of Object.entries(EXPECT)) {
  const got = pick(name);
  ok(!!got, `${name} 存在`);
  if (got) {
    for (const k of Object.keys(want)) {
      ok(got[k] === want[k], `${name}.${k} = '${want[k]}'`, `实际 '${got[k]}'`);
    }
  }
}

// 速度档位说明
const sp = src.match(/SPEED_LABELS:\s*Record<SpeedTier,\s*string>\s*=\s*\{([\s\S]*?)\}/);
ok(!!sp, 'SPEED_LABELS 存在');
if (sp) {
  const o = {};
  for (const kv of sp[1].matchAll(/(\w+)\s*:\s*'([^']*)'/g)) o[kv[1]] = kv[2];
  ok(o.fast === '速度优先（体积略大）' && o.balanced === '均衡' && o.quality === '压缩率优先（明显更慢）',
     'SPEED_LABELS 三档文案未变', JSON.stringify(o));
}

// ---------- ③ 主进程转出仍在（调用方 import 路径不变） ----------
// 拆分后这个转出从 ffmpeg-service 搬到了 ./ffmpeg/ffmpeg-presets（预设与参数构造那一层），
// 调用方（ffmpeg.ipc / compress-manager / trim-manager）现在也从新模块 import 类型。
// 不变量不变：**展示名的真源只有 shared/hw-labels.ts**，主进程与渲染层都只是转出/引入。
const ff = fs.readFileSync(path.join(ROOT, 'electron/services/ffmpeg/ffmpeg-presets.ts'), 'utf8');
ok(/export type \{ HwVendor, SpeedTier \}/.test(ff), 'ffmpeg 预设模块仍转出 HwVendor / SpeedTier');
ok(!/export const HW_VENDOR_LABEL/.test(ff), 'ffmpeg 预设模块不再自己定义 HW_VENDOR_LABEL');
const ffHw = fs.readFileSync(path.join(ROOT, 'electron/services/ffmpeg/ffmpeg-hw-detect.ts'), 'utf8');
ok(/export const HWACCEL_BY_VENDOR/.test(ffHw), 'ffmpeg 的 -hwaccel 实参表仍在主进程（与展示名分离）');

/* ---------- ④ 选项表（搜索字段 / 排序）单一真源 ----------
   同源问题的第二批：SEARCH_FIELDS / SORT_FIELDS 导出后零引用，
   VideoToolbar 自己内联了一份（且漏了 path），video.store 又写了一个 Set。
   三处各自增删 → store 放行 path 而下拉里没有，用户永远选不到「文件路径」。 */
const TYPES = path.join(ROOT, 'src/types/index.ts');
const TOOLBAR = path.join(ROOT, 'src/components/video/VideoToolbar.vue');
const VSTORE = path.join(ROOT, 'src/stores/video.store.ts');

const dupOpt = [];
for (const f of files) {
  if (path.resolve(f) === path.resolve(TYPES)) continue;
  const s = fs.readFileSync(f, 'utf8');
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  if (/\b(?:const|let|var)\s+SEARCH_FIELDS\b/.test(s)) dupOpt.push(`${rel}: 又声明了一份 SEARCH_FIELDS`);
  if (/\b(?:const|let|var)\s+SORT_FIELDS\b/.test(s)) dupOpt.push(`${rel}: 又声明了一份 SORT_FIELDS`);
}
ok(dupOpt.length === 0, 'SEARCH_FIELDS / SORT_FIELDS 全仓仅一份', dupOpt.join('\n       '));

const tb = fs.readFileSync(TOOLBAR, 'utf8');
ok(/import \{[^}]*\bSEARCH_FIELDS\b[^}]*\} from '@\/types'/.test(tb),
   'VideoToolbar 从 @/types 取搜索字段（不再内联）');
ok(/import \{[^}]*\bSORT_FIELDS\b[^}]*\} from '@\/types'/.test(tb),
   'VideoToolbar 从 @/types 取排序项（不再内联）');
ok(!/label:\s*'番号 \/ VID'/.test(tb), 'VideoToolbar 不再内联搜索字段文案');
ok(!/label:\s*'默认排序'/.test(tb), 'VideoToolbar 不再内联排序项文案');

const vs = fs.readFileSync(VSTORE, 'utf8');
ok(/new Set\(SEARCH_FIELDS\.map/.test(vs), 'video.store 的搜索字段白名单由 SEARCH_FIELDS 派生');
ok(!/new Set\(\[\s*'code'/.test(vs), 'video.store 不再内联字段白名单');

const ty = fs.readFileSync(TYPES, 'utf8');
// 回归点：下拉曾经漏了 path，而 store 一直放行它 —— 后端支持但界面选不到
ok(/key:\s*'path'/.test(ty), 'SEARCH_FIELDS 含「文件路径」（曾经被下拉漏掉）');
ok(/key:\s*'actor'/.test(ty), 'SEARCH_FIELDS 含「演员」');
// SORT_FIELDS 曾带 sqlField，与 video.store 里「字段 + 独立排序方向」的写法矛盾
// 只认「属性声明」，别被注释里提到的 sqlField 误伤
ok(!/\bsqlField\s*\??\s*:/.test(ty), 'SORT_FIELDS 不再挂 sqlField（排序 SQL 只在 video.store 一处）');

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
