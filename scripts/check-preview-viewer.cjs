/**
 * check:preview-viewer —— 详情面板「预览图区」三条硬约束的常驻断言
 *
 * 1. 大图查看必须交给成熟库 Viewer.js，不允许再出现自研灯箱；
 * 2. 在线预览必须详情到手后自动异步请求，且结果图不能混进预告片 / 自动弹窗；
 * 3. 加载失败的图必须在应用内「重新下载」，不能把用户甩去浏览器。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const panel = read('src/components/discover/VideoDetailPanel.vue');
const viewer = read('src/components/discover/detail-sections/PreviewImageViewer.vue');
const pkg = JSON.parse(read('package.json'));
let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); pass += 1; };

/* 1. Viewer.js 库接入 */
ok(!!pkg.dependencies.viewerjs, 'package.json 必须依赖 viewerjs');
ok(/import Viewer from 'viewerjs'/.test(viewer), '查看器必须 import Viewer.js');
ok(/viewerjs\/dist\/viewer\.css/.test(viewer), '必须引入 Viewer.js 样式');
ok(/url: 'data-full'/.test(viewer), '大图地址必须从 data-full 读取（缩略图仅作回退）');
for (const tool of ['zoomIn', 'zoomOut', 'oneToOne', 'rotateLeft', 'rotateRight', 'flipHorizontal']) {
  ok(viewer.includes(`${tool}:`), `Viewer.js 工具栏必须包含 ${tool}`);
}
ok(/<PreviewImageViewer\b/.test(panel), '详情面板必须挂载 PreviewImageViewer');
ok(!/class="lb-frame"|class="lb-nav|class="lb-strip"/.test(panel), '不得残留自研灯箱 DOM');
ok(!/用浏览器打开原图/.test(panel), '失败图不得再引导去浏览器');

/* 2. 在线预览自动异步 + 索引隔离 */
ok(!/class="online-preview-btn"/.test(panel), '在线预览不得再保留手动按钮');
ok(/void loadOnlinePreview\(\);/.test(panel), '详情到手必须自动发起在线预览请求');
ok(/previewSeq \+= 1/.test(panel), '换片/关面板必须作废在途在线预览请求');
ok(!/openLightbox\(galleryOffset\.value\)/.test(panel), '在线预览不得自动弹开大图');
ok(/coverSrc\.value \? 1 : 0\) \+ \(previewSrc\.value \? 1 : 0\)/.test(panel), '截图索引必须按当前画廊项动态计算');
ok(/class="thumb-tile trailer-tile"/.test(panel), '预告片入口必须是独立图块');

/* 3. 失败图在应用内重新下载 */
ok(/api\.download\.file\(/.test(panel), '重新下载必须走主进程 download:file（带代理与 Referer）');
ok(/skipExist: false/.test(panel), '重新下载必须强制覆盖旧缓存');
ok(/redownloaded\.value = next/.test(panel), '重下成功必须建立 原URL → 本地路径 映射');
ok(/next\[alias\] = local/.test(panel), 'thumb/full 同图地址必须一起换成新落盘文件');
ok(/toFileUrl\(r\.data\)/.test(panel), '落盘路径必须转成 file:// 供 <img> 使用');
ok(/viewerRef\.value\.open\(index\)/.test(panel), '大图重下成功必须就地重开当前张');
ok(/retryingThumb\(i\)/.test(panel), '失败图块必须显示重试中的状态');
ok(/@retry="onViewerRetry"/.test(panel), '查看器失败事件必须回落到重下链路');

/* 4. 大图 UI：两侧翻页 + 顶部位置胶囊 + 大尺寸胶片条（2026-12 重做） */
ok(/navigation: \{ prev/.test(viewer), '大图两侧必须有翻页按钮（Viewer.js 的 navigation 默认是关的）');
ok(/title: false/.test(viewer), '不得再显示 Viewer.js 自带 title（恒为「预览图」，零信息量）');
ok(/navbar: \{ position: 'bottom' \}/.test(viewer), '胶片条固定在底部，且不能传 size（viewer-large 会锁死 36×60）');
ok(/\.vd-viewer \.viewer-list > li \{[\s\S]*?width: 116px/.test(viewer), '胶片条缩略图必须放大到 116×66');
ok(/li \+ li \{ margin-left: 8px/.test(viewer), '缩略图间距只能给非首项，否则末位被挤到第二行');
ok(/function positionNav/.test(viewer), '胶片条必须自己摆位（renderList 会让首尾越界）');
ok(/vd-caption/.test(viewer), '必须有「3 / 12」位置胶囊替代原 title');
ok(/className: 'vd-viewer'/.test(viewer), '样式覆盖必须限定在自定义 className 下，不污染其它 Viewer 实例');
ok(
  /\.vd-viewer\.viewer-container \{[\s\S]*?top: var\(--titlebar-height/.test(viewer),
  '浮层必须从标题栏下方开始：Windows 的原生窗口钮画在网页之上，会压住查看器关闭钮',
);
ok(/-webkit-app-region: no-drag/.test(viewer), '浮层必须显式 no-drag，避免双击顶部把窗口最大化');

console.log(`check-preview-viewer: ${pass} assertions passed`);
