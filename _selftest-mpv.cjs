/* ============================================================
   _selftest-mpv.cjs — mpv 播放内核全链路自测（不依赖 UI）
   ------------------------------------------------------------
   复刻 electron/services/mpv-service.ts 的关键路径：
     spawn → named pipe JSON IPC → observe_property(数字ID) →
     loadfile → file-loaded 事件 → seek → time-pos/duration 推送
   用 --vo=null --ao=null 输出到空设备，不弹窗口、不发声。
   全部 PASS = 内核链路可用，UI 问题另行排查。
   ============================================================ */
const { spawn, execFileSync } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');

const MPV = path.join(__dirname, 'tools', 'mpv', 'mpv.exe');
const PIPE = '\\\\.\\pipe\\jvedio-selftest';
const TEST_VID = path.join(__dirname, 'tools', 'mpv', 'selftest-clip.mp4');

function log(...a) { console.log(new Date().toISOString().slice(11, 23), ...a); }

function makeClip() {
  if (fs.existsSync(TEST_VID)) return;
  const installer = require('@ffmpeg-installer/ffmpeg');
  log('生成 10s 测试视频…');
  execFileSync(installer.path, [
    '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', TEST_VID,
  ], { stdio: 'ignore' });
}

async function main() {
  makeClip();
  const args = [
    `--input-ipc-server=${PIPE}`,
    '--idle=yes', '--keep-open=yes', '--force-window=yes',
    '--border=no', '--osc=no', '--no-terminal',
    '--input-default-bindings=no', '--input-cursor=no',
    '--hwdec=auto-safe',
    // 自测只关心控制链路：视频/音频输出到空设备
    '--vo=null', '--ao=null',
  ];
  log('spawn mpv…');
  const proc = spawn(MPV, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  proc.on('exit', (c) => log('mpv exit code=', c));
  proc.stderr.on('data', (d) => { const s = String(d).trim(); if (s) log('stderr:', s.slice(0, 120)); });

  let sock;
  await new Promise((res, rej) => {
    let tries = 0;
    const tryConn = () => {
      const s = net.connect(PIPE);
      s.on('connect', () => { sock = s; res(); });
      s.on('error', () => { s.destroy(); if (++tries > 30) rej(new Error('pipe 连接失败')); else setTimeout(tryConn, 100); });
    };
    tryConn();
  });
  log('IPC 已连接');

  let buf = '';
  const waiters = new Map();
  const props = {};
  let fileLoaded = false;
  let reqId = 0;
  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if ('request_id' in m) {
        const w = waiters.get(m.request_id);
        if (w) { waiters.delete(m.request_id); m.error === 'success' ? w.res(m.data) : w.rej(new Error(m.error)); }
      } else if (m.event === 'property-change') {
        props[m.name] = m.data;
      } else if (m.event === 'file-loaded') {
        fileLoaded = true;
        log('>> 事件 file-loaded');
      }
    }
  });
  const cmd = (c) => new Promise((res, rej) => {
    const id = ++reqId;
    waiters.set(id, { res, rej });
    sock.write(JSON.stringify({ command: c, request_id: id }) + '\n');
    setTimeout(() => { if (waiters.has(id)) { waiters.delete(id); rej(new Error('命令超时: ' + c.join(' '))); } }, 8000);
  });

  // 验证点 1：observe_property 用【数字】ID（此前传字符串 → 全部静默失败）
  const PROPS = ['time-pos', 'duration', 'pause', 'eof-reached'];
  for (let k = 0; k < PROPS.length; k++) {
    await cmd(['observe_property', k + 1, PROPS[k]]);
  }
  log('observe_property(数字ID) 完成');

  // 验证点 2：loadfile
  await cmd(['loadfile', TEST_VID, 'replace']);
  log('loadfile 已发送');
  await cmd(['set_property', 'pause', false]);

  // 验证点 3：等 file-loaded 再 seek（与 service 的续播路径一致）
  const t0 = Date.now();
  while (!fileLoaded && Date.now() - t0 < 10000) await new Promise(r => setTimeout(r, 100));
  log('file-loaded =', fileLoaded);
  if (fileLoaded) {
    await cmd(['seek', 3, 'absolute']);
    log('seek 3s 已发送（file-loaded 后）');
  }

  // 等播放推进，收集属性推送
  await new Promise(r => setTimeout(r, 4000));

  log('──────── 自测结果 ────────');
  const dur = Number(props['duration']) || 0;
  const pos = Number(props['time-pos']) || 0;
  const r1 = fileLoaded;
  const r2 = dur > 0;
  const r3 = pos > 0;
  const r4 = Number(props['pause']) === 0;
  log(`file-loaded          : ${r1 ? 'PASS' : 'FAIL'}`);
  log(`duration 推送        : ${r2 ? 'PASS (' + dur + 's)' : 'FAIL'}`);
  log(`time-pos 推送        : ${r3 ? 'PASS (' + pos.toFixed(2) + 's)' : 'FAIL'}`);
  log(`正在播放(pause=0)    : ${r4 ? 'PASS' : 'FAIL (pause=' + props['pause'] + ')'}`);
  const pass = r1 && r2 && r3 && r4;
  log(pass ? '>>> 内核链路自测通过 <<<' : '>>> 自测未通过 <<<');
  try { sock.write(JSON.stringify({ command: ['quit'] }) + '\n'); } catch { /* ignore */ }
  setTimeout(() => { try { proc.kill(); } catch { /* ignore */ } fs.unlinkSync(TEST_VID); process.exit(pass ? 0 : 1); }, 800);
}

main().catch((e) => { console.error('SELFTEST ERROR:', e); process.exit(2); });
