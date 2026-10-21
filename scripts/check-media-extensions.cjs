/* 临时验证：图片扩展名补全后的一致性 + 渲染层白名单行为 */
const esbuild = require('esbuild')
const path = require('path')
const fs = require('fs')

const root = __dirname + '/..'
let pass = 0, fail = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  OK   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')) }
}

async function bundle(entry, out) {
  await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs',
    outfile: out, external: ['electron', 'better-sqlite3', 'electron-log'],
    absWorkingDir: root, logLevel: 'error',
  })
  const m = require(out)
  return m
}

;(async () => {
  console.log('=== bundle ===')
  const media = await bundle('electron/utils/media-extensions.ts', path.join(__dirname, '_media.bundle.cjs'))
  const img = await bundle('src/utils/image.utils.ts', path.join(__dirname, '_img.bundle.cjs'))
  // path-resolver 依赖 electron.app / resource-paths，用 esbuild 打桩成本高；
  // 这里只验证 findImageWithExt 的候选来源（探测顺序数组本身）
  const { VIDEO_EXT, PICTURE_EXT, PICTURE_EXT_PROBE_ORDER, lowerExt } = media

  console.log('\n=== A. 集合内容 ===')
  ok(PICTURE_EXT.size === 10, `PICTURE_EXT 10 项（实际 ${PICTURE_EXT.size}）`)
  for (const e of ['png', 'jpg', 'jpeg', 'bmp', 'jpe', 'ico', 'gif', 'webp', 'tif', 'tiff']) {
    ok(PICTURE_EXT.has('.' + e), `包含 .${e}`)
  }
  ok(!PICTURE_EXT.has('avif'), '不含 avif（尚未成为扫描源，保持与 C# 同口径）')
  // 与 C# 原版逐项比对（ScanTask.cs:24 DEFAULT_VIDEO_EXT）：迁移过程中漏一项就是
  // 「某类视频突然扫不出来」，靠肉眼比对 70 项不现实
  const csRaw = fs.readFileSync('D:/JveEle/Jvedio-master/Jvedio/Core/Scan/ScanTask.cs', 'utf8')
  const m1 = /const string DEFAULT_VIDEO_EXT = "([^"]+)"/.exec(csRaw)
  const m2 = /const string DEFAULT_IMAGE_EXT = "([^"]+)"/.exec(csRaw)
  ok(!!m1, '取到 C# DEFAULT_VIDEO_EXT')
  const csVideo = new Set(m1[1].split(',').map(e => '.' + e.toLowerCase()))
  const csPic = new Set(m2[1].split(',').map(e => '.' + e.toLowerCase()))
  const vDiff = [...csVideo].filter(e => !VIDEO_EXT.has(e))
  const vExtra = [...VIDEO_EXT].filter(e => !csVideo.has(e))
  ok(vDiff.length === 0, 'VIDEO_EXT 未漏掉 C# 的任何一项', vDiff)
  ok(vExtra.length === 0, 'VIDEO_EXT 未比 C# 多出野扩展名', vExtra)
  ok(VIDEO_EXT.size === csVideo.size, `VIDEO_EXT 与 C# 条目数一致（${VIDEO_EXT.size} vs ${csVideo.size}）`)
  ok([...csPic].every(e => PICTURE_EXT.has(e)), 'PICTURE_EXT 完整包含 C# 的 7 项')
  const picAdded = [...PICTURE_EXT].filter(e => !csPic.has(e))
  ok(picAdded.length === 3 && picAdded.every(e => ['.webp', '.tif', '.tiff'].includes(e)),
    '相对 C# 只新增了 webp / tif / tiff 三项', picAdded)
  ok(VIDEO_EXT.has('.mkv') && VIDEO_EXT.has('.mp4') && VIDEO_EXT.has('.wmv'), '常见视频格式在集合内')
  ok(!VIDEO_EXT.has('.tiff') && !VIDEO_EXT.has('.webp'), '图片格式未混进 VIDEO_EXT')

  console.log('\n=== B. 两份集合一致性（历史 bug：曾互相漂移）===')
  const order = new Set(PICTURE_EXT_PROBE_ORDER)
  ok(order.size === PICTURE_EXT.size, `探测顺序条目数 == PICTURE_EXT 条目数（${order.size} vs ${PICTURE_EXT.size}）`)
  const missing = [...PICTURE_EXT].filter(e => !order.has(e))
  ok(missing.length === 0, 'PICTURE_EXT 每一项都能被 findImageWithExt 探到', missing)
  const extra = [...order].filter(e => !PICTURE_EXT.has(e))
  ok(extra.length === 0, '探测顺序里没有超出 PICTURE_EXT 的野扩展名', extra)
  ok(PICTURE_EXT_PROBE_ORDER[0] === '.jpg', '最常见的 .jpg 排第一（省 stat）')

  console.log('\n=== C. 扫描过滤（扩展名大小写/多点/无扩展名）===')
  const accepts = (name, set) => set.has(lowerExt(name))
  ok(accepts('a.WEBP', PICTURE_EXT), '大写 .WEBP 接受')
  ok(accepts('a.TiFf', PICTURE_EXT), '大小写混合 .TiFf 接受')
  ok(accepts('a.b.tiff', PICTURE_EXT), '多点文件名按最后一段判定')
  ok(!accepts('a', PICTURE_EXT), '无扩展名拒绝')
  ok(!accepts('.webp', PICTURE_EXT), 'dotfile「.webp」被 path.extname 视为无扩展名（与 C# 一致）')
  ok(lowerExt('') === '' && lowerExt(null) === '', '空值不抛异常')

  console.log('\n=== D. 渲染层可解码白名单 ===')
  const { isDecodableImage, hasImageExt } = img
  ok(isDecodableImage('file:///D:/x/a.tif') === false, '本地 .tif 判为不可解码')
  ok(isDecodableImage('file:///D:/x/a.tiff') === false, '本地 .tiff 判为不可解码')
  ok(isDecodableImage('file:///D:/x/a.webp') === true, '本地 .webp 可解码')
  ok(isDecodableImage('file:///D:/x/a.JPG') === true, '本地大写 .JPG 可解码')
  ok(isDecodableImage('https://a.com/x.tif') === true, '远程地址无从判断，放行')
  ok(isDecodableImage('file:///D:/x/a.webp?w=200') === true, '带 query 的本地路径正确判定')
  ok(isDecodableImage('') === false, '空串不可解码')

  console.log('\n=== E. 另存为文件名兜底 ===')
  ok(hasImageExt('ABC-123.jpg'), '.jpg 已带扩展名')
  ok(hasImageExt('scan%20.tiff'), '.tiff 已带扩展名（不会被改成 .jpg）')
  ok(hasImageExt('a.jpg?token=1') === true, '带 query/锚点仍能认出真实扩展名')
  ok(hasImageExt('ABC-123') === false, '纯番号需要补扩展名')
  ok(hasImageExt('noext') === false, '无扩展名需要补')

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
