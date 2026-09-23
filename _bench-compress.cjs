/* 一次性基准：验证「速度档位」对压缩耗时的影响（此前该选项被 manager 丢弃，始终按 medium 跑） */
const { execFileSync, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = path.join(os.tmpdir(), 'jv-bench');
try { fs.mkdirSync(dir, { recursive: true }) } catch {}
const src = path.join(dir, 'src.mp4');

// 6 秒 1080p 测试片（testsrc 有细节变化，编码量接近真实片源）
execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i',
  'testsrc=size=1920x1080:rate=30:duration=6', '-pix_fmt', 'yuv420p', src]);
const srcSize = fs.statSync(src).size;
console.log(`测试片：1080p 6s，${(srcSize / 1024 / 1024).toFixed(1)} MB`);

function encode(codec, speedArgs, out) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    execFile('ffmpeg', ['-y', '-v', 'error', '-i', src, ...speedArgs, '-c:a', 'copy', out],
      () => {
        const ms = Date.now() - t0;
        let size = 0;
        try { size = fs.statSync(out).size } catch {}
        resolve({ ms, size });
      });
  });
}

(async () => {
  const cases = [
    ['x264 medium   （修复前的实际行为）', ['-c:v', 'libx264', '-crf', '22', '-preset', 'medium']],
    ['x264 veryfast （speed=fast 应用后）', ['-c:v', 'libx264', '-crf', '22', '-preset', 'veryfast']],
    ['x265 medium   （修复前的实际行为）', ['-c:v', 'libx265', '-crf', '22', '-preset', 'medium']],
    ['x265 veryfast （speed=fast 应用后）', ['-c:v', 'libx265', '-crf', '22', '-preset', 'veryfast']],
  ];
  const rows = [];
  for (let i = 0; i < cases.length; i++) {
    const [name, args] = cases[i];
    const out = path.join(dir, `out${i}.mp4`);
    const r = await encode(name, args, out);
    rows.push({ name, ms: r.ms, size: r.size });
    console.log(`${name}: ${(r.ms / 1000).toFixed(2)}s, 输出 ${(r.size / 1024 / 1024).toFixed(1)} MB`);
  }
  const a = rows[0], b = rows[1];
  const c = rows[2], d = rows[3];
  console.log(`\nx264: veryfast 比 medium 快 ${(a.ms / b.ms).toFixed(2)}x（体积 +${(((b.size - a.size) / a.size) * 100).toFixed(1)}%）`);
  console.log(`x265: veryfast 比 medium 快 ${(c.ms / d.ms).toFixed(2)}x（体积 +${(((d.size - c.size) / c.size) * 100).toFixed(1)}%）`);
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  process.exit(0);
})();
