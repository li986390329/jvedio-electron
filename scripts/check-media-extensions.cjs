/* 临时验证：图片扩展名补全后的一致性 + 渲染层白名单行为 */
const esbuild = require('esbuild')
const path = require('path')
const fs = require('fs')

const root = __dirname + '/..'
let pass = 0, fail = 0, skipped = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  OK   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')) }
}

/** C# 原版 ScanTask.cs 的可能落点（参考仓库不属于本项目，允许不存在） */
const CS_SOURCE_CANDIDATES = [
  'D:/JveEle/Jvedio-master/Jvedio/Core/Scan/ScanTask.cs',
  'D:/JveEle/jvedio-master/Jvedio/Core/Scan/ScanTask.cs',
  path.resolve(root, '..', 'Jvedio-master', 'Jvedio', 'Core', 'Scan', 'ScanTask.cs'),
]

// 打包产物写到缓存目录而不是 scripts/ 下：早先落在 scripts/_media.bundle.cjs
// 与 scripts/_img.bundle.cjs，这两个文件还被提交进了仓库，于是每次跑检查都会
// 在工作区留下一坨与代码无关的 diff。
const CACHE = path.join(root, 'node_modules', '.cache', 'jv-media')
fs.mkdirSync(CACHE, { recursive: true })

async function bundle(entry, name) {
  const out = path.join(CACHE, name)
  await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs',
    outfile: out, external: ['electron', 'better-sqlite3', 'electron-log'],
    absWorkingDir: root, logLevel: 'error',
  })
  const m = require(out)
  return m
}

/**
 * 与 C# 原版逐项比对（ScanTask.cs 的 DEFAULT_VIDEO_EXT / DEFAULT_IMAGE_EXT）：
 * 迁移过程中漏一项就是「某类视频突然扫不出来」，靠肉眼比对 70 项不现实。
 * 两组常量都可能缺失/改名，取不到就报 FAIL（宁可响也不要静默降级）。
 */
function compareWithCSharp(csPath, VIDEO_EXT, PICTURE_EXT) {
  console.log('\n=== B. 与 C# 原版比对（' + csPath + '）===')
  const csRaw = fs.readFileSync(csPath, 'utf8')
  const m1 = /const string DEFAULT_VIDEO_EXT = "([^"]+)"/.exec(csRaw)
  const m2 = /const string DEFAULT_IMAGE_EXT = "([^"]+)"/.exec(csRaw)
  if (!m1 || !m2) {
    ok(false, '取到 C# 的扩展名常量（DEFAULT_VIDEO_EXT / DEFAULT_IMAGE_EXT）')
    return
  }
  ok(true, '取到 C# 扩展名常量')
  const csVideo = new Set(m1[1].split(',').map(e => '.' + e.toLowerCase()))
  const csPic = new Set(m2[1].split(',').map(e => '.' + e.toLowerCase()))
  const vDiff = [...csVideo].filter(e => !VIDEO_EXT.has(e))
  const vExtra = [...VIDEO_EXT].filter(e => !csVideo.has(e))
  ok(vDiff.length === 0, 'VIDEO_EXT 未漏掉 C# 的任何一项', vDiff)
  ok(vExtra.length === 0, 'VIDEO_EXT 未比 C# 多出野扩展名', vExtra)
  ok(VIDEO_EXT.size === csVideo.size, `VIDEO_EXT 与 C# 条目数一致（${VIDEO_EXT.size} vs ${csVideo.size}）`)
  ok([...csPic].every(e => PICTURE_EXT.has(e)), 'PICTURE_EXT 完整包含 C# 的项')
  const picAdded = [...PICTURE_EXT].filter(e => !csPic.has(e))
  ok(picAdded.length === 3 && picAdded.every(e => ['.webp', '.tif', '.tiff'].includes(e)),
    '相对 C# 只新增了 webp / tif / tiff 三项', picAdded)
}

;(async () => {
  console.log('=== bundle ===')
  const media = await bundle('electron/utils/media-extensions.ts', 'media.bundle.cjs')
  const img = await bundle('src/utils/image.utils.ts', 'img.bundle.cjs')
  // path-resolver 依赖 electron.app / resource-paths，用 esbuild 打桩成本高；
  // 这里只验证 findImageWithExt 的候选来源（探测顺序数组本身）
  const { VIDEO_EXT, PICTURE_EXT, PICTURE_EXT_PROBE_ORDER, lowerExt } = media

  console.log('\n=== A. 集合内容 ===')
  ok(PICTURE_EXT.size === 10, `PICTURE_EXT 10 项（实际 ${PICTURE_EXT.size}）`)
  for (const e of ['png', 'jpg', 'jpeg', 'bmp', 'jpe', 'ico', 'gif', 'webp', 'tif', 'tiff']) {
    ok(PICTURE_EXT.has('.' + e), `包含 .${e}`)
  }
  ok(!PICTURE_EXT.has('avif'), '不含 avif（尚未成为扫描源，保持与 C# 同口径）')
  // 【C# 原版不该是硬依赖】它对得上的时候是「口径锚」，对不上（仓库没拉 / 换路径 / CI 环境）
  // 只能跳过对应的那几条断言 —— 直接 readFileSync 抛异常会让整条 check:all 断在这里，
  // 后面 6 个脚本一个都不跑，比少对几条 C# 扩展名严重得多。
  const csPath = CS_SOURCE_CANDIDATES.find(p => fs.existsSync(p))
  if (!csPath) {
    console.log('\n=== B. 与 C# 原版比对：跳过 ===')
    console.log('  SKIP 未找到 ScanTask.cs（参考仓库不在这些位置，非本项目的一部分）')
    for (const p of CS_SOURCE_CANDIDATES) console.log('       - ' + p)
    skipped += 10
  } else {
    compareWithCSharp(csPath, VIDEO_EXT, PICTURE_EXT)
  }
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

  console.log('\n=== F. 主进程「是否算图片」唯一入口 ===')
  const { hasPictureExt, PICTURE_EXT: PIC } = media
  ok(hasPictureExt('a.jpg') === true, '.jpg 算图片')
  ok(hasPictureExt('a.JPG') === true, '大写 .JPG 也算（统一转小写）')
  ok(hasPictureExt('a.mp4') === false, '.mp4 不算图片')
  ok(hasPictureExt('noext') === false, '无扩展名不算图片')
  ok(hasPictureExt('') === false, '空串不算图片')
  // 与 PICTURE_EXT 严格同源（曾经两处各写一个只含 6 项的正则）
  for (const e of ['.png', '.jpg', '.jpeg', '.bmp', '.jpe', '.ico', '.gif', '.webp', '.tif', '.tiff']) {
    ok(hasPictureExt('x' + e) === PIC.has(e), `hasPictureExt 与 PICTURE_EXT 对 ${e} 判定一致`)
  }

  // 主进程里不许再出现内联的图片扩展名正则
  function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p, out)
      else if (/\.ts$/.test(e.name)) out.push(p)
    }
    return out
  }
  const inlineImg = []
  for (const f of walk(path.join(root, 'electron'))) {
    if (/media-extensions\.ts$/.test(f)) continue
    const rel = path.relative(root, f).replace(/\\/g, '/')
    fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      const t = line.trim()
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return
      if (/\.\(jpg\|jpeg\|png/.test(line)) inlineImg.push(`${rel}:${i + 1}`)
    })
  }
  ok(inlineImg.length === 0, '主进程不再内联图片扩展名正则（一律走 hasPictureExt）', inlineImg)

  const note = skipped ? `（另有 ${skipped} 条因缺少 C# 参考仓库而跳过）` : ''
  console.log(`\n结果：${pass} 通过 / ${fail} 失败${note}`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
