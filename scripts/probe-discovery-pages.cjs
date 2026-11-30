/**
 * probe-discovery-pages —— 无限滚动「提前停」诊断探针
 * ----------------------------------------------------------------------------
 * 现象：JavBus 只能加载 ~149 部（5 页）、新片速递 ~119 部（3 页），
 * 主进程 loadOnePage 在「抓取失败 / 解析 0 部 / 零新增」任一条件即永久关 hasMore。
 * 本探针绕开应用逻辑，直接按真实分页 URL 逐页拉 1..N，输出：
 *   HTTP 状态 / 耗时 / 解析出的番号数 / 相对前面页的新增数 —— 判断
 *   停止到底是「超时失败」还是「站点翻页内容重叠」。
 * 用法：node scripts/probe-discovery-pages.cjs [maxPage]
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_PAGE = Number(process.argv[2] || 8);

async function get(url, cookie, timeoutMs = 45000) {
  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`timeout ${timeoutMs}ms`)), timeoutMs);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9', Cookie: cookie },
      signal: ac.signal, redirect: 'follow',
    });
    const text = await r.text();
    return { status: r.status, ms: Date.now() - t0, len: text.length, text };
  } catch (e) {
    return { status: 0, ms: Date.now() - t0, err: String((e && e.message) || e) };
  } finally { clearTimeout(timer); }
}

/** 从 HTML 提取番号集合（宽松大写码正则，仅用于重叠度诊断，不求与应用解析一致） */
function codesOf(html, re) {
  const set = new Set();
  for (const m of html.matchAll(re)) set.add(m[1]);
  return set;
}

async function probeSite(name, urlOf, cookie, re) {
  console.log(`\n===== ${name} =====`);
  const seen = new Set();
  for (let p = 1; p <= MAX_PAGE; p++) {
    const r = await get(urlOf(p), cookie);
    if (r.err) {
      console.log(`p${p} 失败 ${r.ms}ms  ${r.err}`);
      continue;
    }
    const codes = codesOf(r.text, re);
    let fresh = 0;
    for (const c of codes) if (!seen.has(c)) { seen.add(c); fresh++; }
    console.log(`p${p} HTTP${r.status} ${r.ms}ms ${r.len}B 解析=${codes.size} 新增=${fresh} 累计=${seen.size}`);
  }
}

(async () => {
  // JavBus（javsee 镜像）：/ 是第 1 页，/page/N 续页；dv=1 过年龄验证
  await probeSite(
    'JavBus javsee.bond 有码 /page/N',
    p => (p <= 1 ? 'https://www.javsee.bond/' : `https://www.javsee.bond/page/${p}`),
    'dv=1; over18=18',
    /href="https?:\/\/[^"]*?\/([A-Z]{2,6}-?\d{2,5})"/g,
  );
  // JavDB（javdb580）：?page=N；站点实测第 2 页 18~26s，超时给足 60s
  await probeSite(
    'JavDB javdb580.com 全部 ?page=N',
    p => (p <= 1 ? 'https://javdb580.com/?locale=zh-CN' : `https://javdb580.com/?locale=zh-CN&page=${p}`),
    'over18=18; locale=zh-CN',
    /href="\/v\/([a-z0-9]+)"/g,
  );
})();
