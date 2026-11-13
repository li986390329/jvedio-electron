// streaming-source.config.ts：在线片源站点配置（从 Tampermonkey 脚本 jumpvideo/online-view 转录）
// 设计目标：配置驱动、易扩展。新增站点只需在此追加一条记录 + 在 service 里复用通用 get/parser 引擎。
//
// fetchType 语义（与脚本一致）：
//   'get'    —— 直接按 vid 打开影片页，解析该页判断「有资源」+ 字幕/无码标签
//   'parser' —— 打开搜索页，在结果里按番号匹配，命中则取结果链接
//   'direct' —— 脚本里记作 'false'：不抓取验证，直接给出搜索页链接（如 JAVLib）
//
// 字幕/无码检测：统一用正则 (中文|字幕|subtitle) / (无码|無碼|泄漏|泄露|Uncensored) 匹配页面文本。
export const SP_PREFIX = '300'

export type StreamingFetchType = 'get' | 'parser' | 'direct'

export interface StreamingDomQuery {
  subQuery?: string
  leakQuery?: string
  videoQuery?: string
  linkQuery?: string
  titleQuery?: string
  listIndex?: number
  strictParser?: boolean
}

export interface StreamingSite {
  name: string
  hostname: string
  url: string
  fetchType: StreamingFetchType
  codeFormater?: (code: string) => string
  domQuery?: StreamingDomQuery
}

/** 默认隐藏的站点（脚本里的 DEF_DIS 名单）：减少噪声、避免一打开就打一堆大概率无资源的站 */
export const DEFAULT_DISABLED = [
  'AvJoy', 'baihuse', 'GGJAV', 'AV01', '18sex', 'highporn', 'evojav', 'HAYAV',
  'JavBus', 'JavDB', 'JAVLib', 'MISSAV', '123av', 'javhub', 'javgo', 'JAVMENU',
]

export const STREAMING_SITES: StreamingSite[] = [
  {
    name: 'FANZA 動画', hostname: 'dmm.co.jp',
    url: 'https://www.dmm.co.jp/digital/videoa/-/detail/=/cid={{code}}/',
    fetchType: 'get',
    codeFormater: (preCode: string) => {
      const [pre, num] = preCode.split('-')
      const padNum = (num || '').padStart(5, '0')
      if (pre.toLowerCase().startsWith('start')) return `1${pre.toLowerCase()}${padNum}`
      return `${pre}${padNum}`
    },
    domQuery: {},
  },
  // jable 的 slug 是小写番号（other-func2 videoUrlMap 的 k = trim().toLowerCase()）
  { name: 'Jable', hostname: 'jable.tv', url: 'https://jable.tv/videos/{{code}}/',
    fetchType: 'get', domQuery: { subQuery: '.info-header', leakQuery: '.info-header' },
    codeFormater: (code: string) => code.toLowerCase() },
  // 【2026-11-12 修正】missav.ws 已失效，改用 other-func2 videoUrlMap 当前维护的域名
  //（missav123.com/cn/{code}）；字幕标签选择器的 href 同步更新；
  // slug 用小写番号（videoUrlMap 的 k = trim().toLowerCase()）
  { name: 'MISSAV', hostname: 'missav123.com', url: 'https://missav123.com/cn/{{code}}',
    fetchType: 'get', domQuery: {
      subQuery: '.space-y-2 a.text-nord13[href="https://missav123.com/chinese-subtitle"]',
      leakQuery: '.order-first div.rounded-md a[href]:last-child',
    },
    codeFormater: (code: string) => code.toLowerCase() },
  { name: '123av', hostname: '123av.com', url: 'https://123av.com/zh/search?keyword={{code}}',
    fetchType: 'parser',
    domQuery: { strictParser: true, linkQuery: '.detail>a[href*=\'v/\']', titleQuery: '.detail>a[href*=\'v/\']' } },
  { name: 'Supjav', hostname: 'supjav.com', url: 'https://supjav.com/zh/?s={{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: '.posts.clearfix>.post>a.img[title]', titleQuery: 'h3>a[rel="bookmark"][itemprop="url"]' } },
  { name: 'NETFLAV', hostname: 'netflav5.com', url: 'https://netflav5.com/search?type=title&keyword={{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: '.grid_0_cell>a[href^=\'/video?\']', titleQuery: '.grid_0_cell>a[href^=\'/video?\'] .grid_0_title' } },
  { name: 'Avgle', hostname: 'avgle.com', url: 'https://avgle.com/search/videos?search_query={{code}}&search_type=videos',
    fetchType: 'parser',
    domQuery: { linkQuery: '.container>.row .row .well>a[href]', titleQuery: '.container>.row .row .well .video-title' } },
  { name: 'JAVHHH', hostname: 'javhhh.com', url: 'https://javhhh.com/v/?wd={{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: '.typelist>.i-container>a[href]', titleQuery: '.typelist>.i-container>a[href]' } },
  { name: 'BestJP', hostname: 'bestjavporn.com', url: 'https://www3.bestjavporn.com/search/{{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: 'article.thumb-block>a', titleQuery: 'article.thumb-block>a' } },
  { name: 'JAVMENU', hostname: 'javmenu.com', url: 'https://javmenu.com/{{code}}',
    fetchType: 'get', domQuery: { videoQuery: 'a.nav-link[aria-controls=\'pills-0\']' } },
  { name: 'Jav.Guru', hostname: 'jav.guru', url: 'https://jav.guru/?s={{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: '.imgg>a[href]', titleQuery: '.inside-article>.grid1 a[title]' } },
  { name: 'JAVMOST', hostname: 'javmost.cx', url: 'https://javmost.cx/search/{{code}}/',
    fetchType: 'parser',
    domQuery: { linkQuery: '.card #myButton', titleQuery: '.card-block h4.card-title' } },
  { name: 'HAYAV', hostname: 'hayav.com', url: 'https://hayav.com/video/{{code}}/',
    fetchType: 'get', domQuery: {} },
  { name: 'AvJoy', hostname: 'avjoy.me', url: 'https://avjoy.me/search/videos/{{code}}',
    fetchType: 'parser',
    domQuery: { titleQuery: '#wrapper .row .content-info span.content-title', linkQuery: '#wrapper .row a[href^="/video/"]' } },
  { name: 'JAVFC2', hostname: 'javfc2.net', url: 'https://javfc2.net/?s={{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: 'article.loop-video>a[href]', titleQuery: 'article.loop-video .entry-header' } },
  { name: 'baihuse', hostname: 'paipancon.com', url: 'https://paipancon.com/search/{{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: 'div.col>div.card>a[href]', titleQuery: 'div.card img.card-img-top' } },
  { name: 'GGJAV', hostname: 'ggjav.com', url: 'https://ggjav.com/main/search?string={{code}}',
    fetchType: 'parser',
    domQuery: { listIndex: 1, titleQuery: 'div.columns.large-3.medium-6.small-12.item.float-left>div.item_title>a.gray_a', linkQuery: 'div.columns.large-3.medium-6.small-12.item.float-left>div.item_title>a.gray_a' } },
  { name: 'AV01', hostname: 'www.av01.tv', url: 'https://www.av01.tv/search/videos?search_query={{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: 'div.well>a[href^=\'/video/\']', titleQuery: 'div.well>a[href^=\'/video/\']' } },
  { name: '18sex', hostname: '18sex.org', url: 'https://www.18sex.org/cn/search/{{code}}/',
    fetchType: 'parser',
    domQuery: { linkQuery: '.white_link[href]', titleQuery: '.white_link>.card-title' } },
  { name: 'highporn', hostname: 'highporn.net', url: 'https://highporn.net/search/videos?search_query={{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: '.well>a[href]', titleQuery: '.well>a[href]>span.video-title' } },
  { name: 'evojav', hostname: 'evojav.pro', url: 'https://evojav.pro/video/{{code}}/',
    fetchType: 'get', domQuery: {} },
  { name: '18av', hostname: '18av.mm-cg.com', url: 'https://18av.mm-cg.com/zh/fc_search/all/{{code}}/1.html',
    fetchType: 'parser',
    domQuery: { linkQuery: '.posts h3>a[href]', titleQuery: '.posts h3>a[href]' } },
  { name: 'javgo', hostname: 'javgo.to', url: 'https://javgo.to/zh/v/{{code}}',
    fetchType: 'get', domQuery: {} },
  { name: 'javhub', hostname: 'javhub.net', url: 'https://javhub.net/search/{{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: 'a.card-text[href*=\'play\']', titleQuery: 'a.card-text[href*=\'play\']' } },
  { name: 'JavBus', hostname: 'javbus.com', url: 'https://javbus.com/{{code}}',
    fetchType: 'get',
    codeFormater: (preCode: string) => (preCode.startsWith('MIUM') ? `${SP_PREFIX}${preCode}` : preCode) },
  { name: 'JavDB', hostname: 'javdb.com', url: 'https://javdb.com/search?q={{code}}',
    fetchType: 'parser',
    domQuery: { linkQuery: '.movie-list>.item:first-child>a', titleQuery: '.video-title' } },
  { name: 'JAVLib', hostname: 'javlibrary.com', url: 'https://www.javlibrary.com/cn/vl_searchbyid.php?keyword={{code}}',
    fetchType: 'direct' },
  // ---- 来自 online-view2.js（Njav 的 URL 模板结构完整，direct 只给链接）----
  // 【2026-11-12 审计删除】Javgg（原模板写死示例番号 /jav/sdam-074/，无有效路径依据）、
  // Javmost www5.javmost.com（与 javmost.cx 同站不同期域名，业务重复）
  { name: 'Njav', hostname: 'njav.tv', url: 'https://njav.tv/zh/v/{{code}}', fetchType: 'direct' },
  // ---- 以下两个来自 other-func.js 的 VIDEO_ENGINES（正片引擎站）：
  //      WordPress 系搜索页，get+空 domQuery = 页面可达即算有资源（链接到搜索页）----
  // 【2026-11-12 按 other-func2 videoUrlMap 修正】JavRate 是 www 域名 + /search/{编码番号}；
  // JavDay 是 /videos/{无连字符小写番号}/（不是 ?s= 搜索）——两者都是影片/搜索页
  // 可达性探测（get+空 domQuery），番号变换用 codeFormater 对齐 videoUrlMap
  { name: 'JavRate', hostname: 'www.javrate.com', url: 'https://www.javrate.com/search/{{code}}',
    fetchType: 'get', domQuery: {} },
  { name: 'JavDay', hostname: 'javday.app', url: 'https://javday.app/videos/{{code}}/',
    fetchType: 'get', domQuery: {},
    // videoUrlMap: javday 用无连字符的小写番号（ABP-123 → abp123）
    codeFormater: (code: string) => code.replace(/-/g, '').toLowerCase() },
  // ---- 【2026-11-12 补全】other-func2 跳转表「资料库」分类的 3 个资源站（URL 原样转录）----
  // 【证据 other-func2@802372】脚本对 JavFree 有完整解析：搜索页 .entry-title>a
  // 标题匹配番号 → 详情页。单段 parser 即可表达（标题即链接文本，含番号）。
  { name: 'JavFree', hostname: 'javfree.me', url: 'https://javfree.me/search/{{code}}',
    fetchType: 'parser',
    domQuery: { strictParser: true, linkQuery: '.entry-title>a', titleQuery: '.entry-title>a' } },
  // 【证据 other-func2@803017/805255】JavStore（URL 路径尾段匹配番号）与 ProjectJav
  // （搜索→/movie/ 详情两段式）的解析需要专用 fetcher，暂保持 direct 只给链接
  { name: 'JavStore', hostname: 'javstore.net', url: 'https://javstore.net/search?q={{code}}', fetchType: 'direct' },
  { name: 'ProjectJav', hostname: 'projectjav.com', url: 'https://projectjav.com/?searchTerm={{code}}', fetchType: 'direct' },
]
