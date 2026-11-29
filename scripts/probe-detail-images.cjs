/* probe-detail-images —— 详情弹窗封面/预览图灰块回归探针
 * 验证三件事：
 *   1. imgcache 已落盘的 cover/thumb/full 能同步回填到 payload（纯函数实测）
 *   2. 主进程：新抓的 JavBus 详情会 rebase + 同步回填；后台图落盘后会推送更新
 *   3. 渲染层：thumb 远程 + full 已落盘时优先显示 local full，不等 onerror
 */
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const cacheDir = path.join(root, 'node_modules', '.cache', 'probe-detail-images');
fs.mkdirSync(cacheDir, { recursive: true });
const bundle = path.join(cacheDir, 'detail-image-cache.cjs');

let pass = 0;
let fail = 0;
function ok(cond, label) {
  if (cond) { pass++; console.log(`  ok  ${label}`); }
  else { fail++; console.log(`FAIL  ${label}`); }
}

(async () => {
  await esbuild.build({
    entryPoints: [path.join(root, 'electron/utils/detail-image-cache.ts')],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent',
  });
  const { localImageUrl, applyLocalDetailImages, detailImageSignature } = require(bundle);

  const imgDir = path.join(cacheDir, 'imgcache', 'jbus-ATID-712');
  fs.mkdirSync(imgDir, { recursive: true });
  for (const f of fs.readdirSync(imgDir)) fs.unlinkSync(path.join(imgDir, f));
  fs.writeFileSync(path.join(imgDir, 'cover.webp'), Buffer.from('cover'));
  fs.writeFileSync(path.join(imgDir, '0_full.jpg'), Buffer.from('full0'));
  fs.writeFileSync(path.join(imgDir, '1_thumb.png'), Buffer.from('thumb1'));
  fs.writeFileSync(path.join(imgDir, '2_full.jpg'), Buffer.alloc(0)); // 空文件必须忽略

  console.log('纯函数：本地图回填');
  ok(localImageUrl(imgDir, 'cover').endsWith('cover.webp'), 'cover 支持 webp 扩展名');
  ok(localImageUrl(imgDir, '2_full') === '', '零字节文件不算可用缓存');
  const detail = {
    coverUrl: 'https://www.javsee.bond/pics/cover/cphg_b.jpg',
    thumbs: [
      { thumb: 'https://www.javsee.bond/pics/sample/cphg_1.jpg', full: 'https://awsimgsrc.dmm.co.jp/1.jpg' },
      { thumb: 'https://www.javsee.bond/pics/sample/cphg_2.jpg', full: '' },
      { thumb: '', full: 'https://awsimgsrc.dmm.co.jp/3.jpg' },
    ],
  };
  const sigBefore = detailImageSignature(detail);
  const changed = applyLocalDetailImages(imgDir, detail);
  ok(changed === 3, `命中 3 条本地 URL（实际 ${changed}）`);
  ok(detail.coverUrl.startsWith('file:'), '封面改写为 file://');
  ok(detail.thumbs[0].full.startsWith('file:') && detail.thumbs[0].thumb.startsWith('https:'),
    'thumb 无本地图时保留远程，full 用本地图');
  ok(detail.thumbs[1].thumb.startsWith('file:'), 'thumb 有本地文件时优先用本地');
  ok(detail.thumbs[2].full.startsWith('https:'), '空文件不改写 full');
  ok(detailImageSignature(detail) !== sigBefore, 'URL 签名变化可触发推送');
  ok(applyLocalDetailImages(imgDir, detail) === 0, '重复回填幂等（不再重复推送）');

  console.log('主进程：刷新链路');
  const svc = fs.readFileSync(path.join(root, 'electron/services/discovery-service.ts'), 'utf8');
  const doFetchBody = svc.slice(svc.indexOf('private async doFetchDetail'), svc.indexOf('// ==================== 演员作品页'));
  const getDetailBody = svc.slice(svc.indexOf('async getVideoDetail'), svc.indexOf('/**\n   * SWR 后台刷新调度'));
  ok(/if \(isJavbus\) rebaseJavbusDetail\(detail\)/.test(doFetchBody), '实时抓取的 JavBus 详情 rebase 到最快镜像');
  ok(/applyLocalDetailImages\([\s\S]{0,160}?,\s*detail\)/.test(doFetchBody), '实时抓取同步回填已落盘图片');
  ok(/applyLocalDetailImages\([\s\S]{0,160}?,\s*p\.detail\)/.test(getDetailBody), '缓存命中同步回填已落盘图片');
  ok(/onImagesReady: \(k, p\) => opts\.onRevalidated\?\.\(k, p\)/.test(getDetailBody), '图片更新接到 detailUpdated 推送');
  ok(/detailImageSignature\(detail\) !== urlsBefore/.test(doFetchBody), '只在 URL 真变化时推送');
  ok(/o\.onImagesReady\?\.\(key, payload\)/.test(doFetchBody), '后台批次完成后推送 payload');

  console.log('主进程：图床冷却与镜像重试');
  const javbus = fs.readFileSync(path.join(root, 'electron/services/javbus-browse.service.ts'), 'utf8');
  const gateway = fs.readFileSync(path.join(root, 'electron/services/site-gateway.service.ts'), 'utf8');
  ok(/siteGateway\.pick\('javbus', preferred, true\)/.test(javbus), '构造/rebase 时跳过冷却域名');
  ok(/pick\(family: SiteFamily, preferred\?: string, quiet = false\)/.test(gateway), 'pick 支持静默批量调用');
  ok(/if \(!quiet\) logService\.warn/.test(gateway), '静默调用不刷日志');
  // 【2026-11-29】镜像重试核心下沉 image-fetch-core（discovery-service 与 image-proxy-service 共用），
  // 详情下载改为调用 javbusMirrorImageUrl；本断言随之指向新家。
  const ifc = fs.readFileSync(path.join(root, 'electron/services/image-fetch-core.ts'), 'utf8');
  ok(/javbusHosts\(\)\.has\(host\)/.test(ifc), '只对 JavBus 族图床做镜像重试');
  ok(/siteGateway\.reportFailure\('javbus', host, lastErr\)/.test(ifc), '网络失败计入网关健康');
  ok(/\^HTTP 4\\d\\d\$/.test(ifc), 'HTTP 4xx 不连累域名冷却');
  ok(/alt\.host === u\.host/.test(ifc), '镜像与失败域名不同才重试');
  ok(/javbusMirrorImageUrl\(url, lastErr\)/.test(svc), '详情下载走下沉后的镜像重试核心');
  const watch = fs.readFileSync(path.join(root, 'electron/windows/online-watch-window.ts'), 'utf8');
  ok(/session\.fromPartition\(ONLINE_WATCH_PARTITION\)\.setCertificateVerifyProc/.test(watch), '在线观看独立会话忽略证书错误');

  console.log('渲染层：候选链顺序');
  const panel = fs.readFileSync(path.join(root, 'src/components/discover/VideoDetailPanel.vue'), 'utf8');
  const chain = panel.slice(panel.indexOf('const thumbImgs'), panel.indexOf('function thumbBroken'));
  ok(/t\.full\.startsWith\('file:'\)/.test(chain), '预览砖块优先本地 full');
  ok(/it\.full\.startsWith\('file:'\)/.test(panel.slice(panel.indexOf('const stripImgs'), panel.indexOf('const currentItem'))), '胶片条优先本地 full');

  console.log(`\n结果 ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
