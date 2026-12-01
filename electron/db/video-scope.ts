// video-scope.ts：统一「有效视频」判定作用域（有本地路径、可播放）
//
// 背景：老库迁移导入、或扫描后未成功关联的影片，会以「Path 为空」的形式留在 metadata 里。
//       这类脏数据「看似存在但无法播放」，必须统一剔除，否则会出现
//       「启动页显示 1700 条、实际能播放只有 10 条」这种严重失真的展示。
//
// 约定：所有面向用户的「影片查询 / 计数 / 分类聚合 / 演员作品数」都必须叠加本作用域，
//       避免各处各写一份条件导致计数与列表不一致。

/** 拼出 alias.column（alias 为空时只返回 column，用于无别名的单表查询） */
const col = (alias: string, name: string): string => (alias ? `${alias}.${name}` : name)

/** metadata 表别名 alias 下，「存在本地路径」的 SQL 片段（alias 传 '' 表示无别名） */
export const HAS_PATH_SQL = (alias = 'm'): string => {
  const p = col(alias, 'Path')
  return `(${p} IS NOT NULL AND ${p} <> '')`
}

/**
 * 「外接磁盘在线」判定 —— 盘符/挂载点当前可用（U 盘没拔、移动硬盘通着电）。
 * DriveOffline 由 drive-watcher 维护：盘符消失置 1，重新出现置 0。
 * 默认值为 0（在线），老库补列后也不会误隐藏影片。
 */
export const NOT_OFFLINE_SQL = (alias = 'm'): string => {
  const c = col(alias, 'DriveOffline')
  return `(${c} IS NULL OR ${c} = 0)`
}

/** 完整「有效视频」作用域：影片类型 + 有本地路径 + 所在磁盘当前在线 */
export const VALID_VIDEO_SQL = (alias = 'm'): string =>
  `${col(alias, 'DataType')}=0 AND ${HAS_PATH_SQL(alias)} AND ${NOT_OFFLINE_SQL(alias)}`

/** metadata_video 别名下「已识别出番号（VID 非空）」 */
export const HAS_VID_SQL = (alias = 'v'): string => {
  const v = col(alias, 'VID')
  return `(${v} IS NOT NULL AND ${v} <> '')`
}

/**
 * 拆分「多值字段」：Genre 这类字段把多个值用分隔符连成一个串存
 * （形如 '单体作品 中出 巨乳'），库里混用空格 / 逗号 / 顿号 / 分号 / 斜杠。
 *
 * 【为什么必须共用这一份】此前「侧栏计数」与「分类聚合」各写了一份拆分正则
 * （stats 用宽分隔符、classify 只用空格），同一份数据算出 193 vs 189 两个数字 ——
 * 侧栏写 193、点进去只有 189 项，用户只看到「数量对不上」却说不清哪里错。
 * 凡是要按「单个类型」计数的场合都必须走这里。
 */
export function splitMultiValue(v: string | null | undefined): string[] {
  return String(v ?? '')
    .split(/[,，、;；/\s]+/)
    .map(s => s.trim())
    .filter(Boolean)
}

/**
 * Genre 多值字段的「整段精确匹配」SQL 片段。
 *
 * 【必须与 splitMultiValue 严格同源】上面按 `[,，、;；/\s]+` 切分，这里就必须把
 * 同一批分隔符全部归一化成空格，再用「空格 + 值 + 空格」整段夹住。
 * 曾经这里只替换了 `,，、;/` 五个字符 —— 只要库里出现 `\s`（制表/换行/全角空格）
 * 或 `；` 分隔的类型串，就会出现「分类页列出了这个类型、点进去一条都没有」：
 * 聚合按宽分隔符切出了值，筛选却按窄分隔符拼不出「 值 」，两边必然对不上。
 *
 * 之所以要整段夹住而不是 `LIKE '%值%'`：子串命中会把「潮吹」捞进「男潮吹」，
 * 表现为「点一个类型却看到别的类型」。
 *
 * @param alias metadata 表别名
 * @param param 绑定参数名（调用方需提供形如 `% 值 %` 的值）
 */
export const GENRE_EXACT_SQL = (alias = 'm', param = '@cv'): string => {
  const g = col(alias, 'Genre')
  // \s 在 JS 正则里覆盖的空白：空格/制表/换行/垂直制表/换页/回车 + NBSP/全角空格/BOM
  const SEPS = [
    `','`, `'，'`, `'、'`, `';'`, `'；'`, `'/'`,
    `char(9)`, `char(10)`, `char(11)`, `char(12)`, `char(13)`, `char(32)`,
    `char(160)`, `char(12288)`, `char(65279)`,
  ]
  const norm = SEPS.reduce((acc, ch) => `replace(${acc},${ch},' ')`, `COALESCE(${g},'')`)
  return `(' ' || ${norm} || ' ') LIKE ${param}`
}

/** 「信息残缺」判定 —— 需要（重新）进入刮削队列的影片
 *
 * 旧口径只判 Title / WebUrl / ImageUrls 是否为空，会漏掉两类常见残缺：
 *  1. 标题仍是番号：Title 被填成了番号本身（或被前端回退显示成番号），等于没有真实标题；
 *  2. 没有发行日期：ReleaseDate 为空或仍是 1900 年占位值。
 * 这两类影片有番号却没内容，若不纳入筛选就会永远留在库里不再被补全。
 *
 * 说明：比较标题与番号时先归一化（去掉 - _ 空格 + 转大写），
 *       避免 `ABC-123` 与 `abc123` 这类格式差异导致漏判。
 *
 * @param mAlias metadata 表别名
 * @param vAlias metadata_video 表别名
 */
export const INCOMPLETE_INFO_SQL = (mAlias = 'm', vAlias = 'v'): string => {
  const norm = (c: string): string => `UPPER(REPLACE(REPLACE(REPLACE(${c},'-',''),'_',''),' ',''))`
  const title = col(mAlias, 'Title')
  const vid = col(vAlias, 'VID')
  const date = col(mAlias, 'ReleaseDate')
  const webUrl = col(vAlias, 'WebUrl')
  const imageUrls = col(vAlias, 'ImageUrls')
  return `(
    ${title} IS NULL OR ${title} = ''
    OR (${vid} IS NOT NULL AND ${vid} <> '' AND ${norm(title)} = ${norm(vid)})
    OR ${date} IS NULL OR ${date} = '' OR ${date} LIKE '1900%'
    OR ${webUrl} IS NULL OR ${webUrl} = ''
    OR ${imageUrls} IS NULL OR ${imageUrls} = ''
  )`
}

/**
 * 「今天是否仍应跳过刮削」判定 —— HideSync 只在当天有效，跨天自动恢复请求。
 *
 * 语义：当天失败累计 3 次后置 HideSync=1 + SyncFailDate=今天，当天不再入队；
 *      到了次日 COALESCE(SyncFailDate,'') <> date('now','localtime')，条件不成立，
 *      影片自然重新进入扫描新增 / 批量刮削队列，不需要用户手动「重试已放弃」。
 * 老库 SyncFailDate 为空（NULL/''）→ 同样视为已跨天，立即恢复请求。
 *
 * @param alias metadata 表别名
 */
export const EFFECTIVE_HIDE_SQL = (alias = 'm'): string => {
  const hide = col(alias, 'HideSync')
  const date = col(alias, 'SyncFailDate')
  return `NOT (COALESCE(${hide},0)=1 AND COALESCE(${date},'')=date('now','localtime'))`
}
