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

/** 完整「有效视频」作用域：DataType=0（影片）且存在本地路径 */
export const VALID_VIDEO_SQL = (alias = 'm'): string => `${col(alias, 'DataType')}=0 AND ${HAS_PATH_SQL(alias)}`
