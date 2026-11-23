// 克隆 userData 到临时沙箱 v2：手动 walk（跳过锁住的文件），排除大图/GPU 缓存/网络库/任务状态
const fs = require('fs');
const path = require('path');

const src = 'C:/Users/MrLi/AppData/Roaming/jvedio-electron';
const dst = path.join(process.env.TEMP, 'jv-perf', 'jvedio-electron');

fs.rmSync(path.join(process.env.TEMP, 'jv-perf'), { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });

const SKIP_DIRS = /(pic|Cache|GPUCache|Code Cache|DawnGraphiteCache|DawnWebGPUCache|Crashpad|Network|Local Storage|Session Storage|IndexedDB|blob_storage|Partitions|VideoDecodeStats|Shared Dictionary|WebStorage|Crashes|DPatch)/i;
let n = 0, skipped = 0;
const walk = (d, rel) => {
  let names = [];
  try { names = fs.readdirSync(d); } catch { return; }
  for (const f of names) {
    const s = path.join(d, f);
    const t = path.join(dst, rel, f);
    const r = rel ? rel + '/' + f : f;
    if (SKIP_DIRS.test(r)) { skipped++; continue; }
    if (/\.(sqlite-shm|sqlite-wal|log|ldb)$/.test(f)) { continue; }
    let st;
    try { st = fs.statSync(s); } catch { skipped++; continue; }
    if (st.isDirectory()) {
      try { fs.mkdirSync(t, { recursive: true }); } catch { continue; }
      walk(s, r);
    } else {
      try { fs.copyFileSync(s, t); n++; } catch { skipped++; }
    }
  }
};
walk(src, '');
try { fs.unlinkSync(path.join(dst, 'task-state.json')); } catch { /* ignore */ }
console.log('clone files:', n, 'skipped:', skipped);
console.log('dst:', dst);
console.log('顶层:', fs.readdirSync(dst).join(', '));
try { console.log('data:', fs.readdirSync(path.join(dst, 'data')).join(', ').slice(0, 200)); } catch { /* ignore */ }
