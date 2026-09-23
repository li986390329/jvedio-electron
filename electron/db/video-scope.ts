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
 * 「信息残缺」判定 —— 需要（重新）进入刮削队列的影片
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
