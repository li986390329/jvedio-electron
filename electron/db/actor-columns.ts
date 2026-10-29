// actor-columns：actor_info「查询哪些列」的唯一真源，来源：Mapper/Common/ActorMapper.cs
//
// 【为什么要收口】此前同一张表至少有 4 份手写列清单：
//   actor.repo.ts FIELDS（24 列）、stats.ipc.ts ACTOR_COLS（19 列，别名 a）、
//   discovery-library 里两处 `ActorID, ActorName, ImagePath, ImageUrl`、
//   image-path-service 里两处 `ActorID, ActorName, ImagePath`。
//   它们的差别没有一处是「故意的」，纯粹是各处按需拼出来的：
//     · schema 加列后，只有当时被改动的那一份会跟上，其余的悄悄少列直到某次读取变 undefined；
//     · 同一处 purpose 的两段 SQL（discovery-library 精确/宽松两条）还会互相漂移；
//     · 谁都不知道 actor_info 到底应该读哪些列，改 schema 时无从判断影响面。
//   现在按**用途**分组，写 SQL 只需挑一个组 +（可选）表别名，不再出现裸列名。

/** actor_info 全部业务列（不含 CreateDate/UpdateDate 之外的内部元信息） */
export const ACTOR_FULL_COLUMNS = [
  'ActorID', 'ActorName', 'Country', 'Nation', 'BirthPlace', 'Birthday', 'Age', 'BloodType',
  'Height', 'Weight', 'Gender', 'Hobby', 'Cup', 'Chest', 'Waist', 'Hipline', 'WebType', 'WebUrl',
  'Grade', 'ExtraInfo', 'CreateDate', 'UpdateDate', 'ImageUrl', 'ImagePath',
] as const

/**
 * 演员「列表」用列：演员页/侧栏计数/排行榜要展示的字段。
 * 刻意不带 ExtraInfo（可能很大的 JSON 文本）与 CreateDate/UpdateDate/BloodType —— 列表一次
 * 可能几百行，不带这些能省掉大量无谓传输。**不要**为了「顺手」往这组里加列。
 */
export const ACTOR_LIST_COLUMNS = [
  'ActorID', 'ActorName', 'Country', 'Nation', 'Birthday', 'Age', 'Height', 'Weight',
  'Cup', 'Chest', 'Waist', 'Hipline', 'Gender', 'Grade', 'ImageUrl', 'WebUrl', 'WebType',
  'BirthPlace', 'Hobby', 'ImagePath',
] as const

/** 头像相关：够「判有没有本地头像 + 拿到远程兜底地址」的最小集 */
export const ACTOR_AVATAR_COLUMNS = ['ActorID', 'ActorName', 'ImagePath', 'ImageUrl'] as const

/** 只认人：做映射/去重时用 */
export const ACTOR_MIN_COLUMNS = ['ActorID', 'ActorName'] as const

export type ActorColumn = (typeof ACTOR_FULL_COLUMNS)[number]

/**
 * 生成 SELECT 片段：`a.ActorID, a.ActorName, ...`
 * @param cols 上面某一组（或它们的子集）
 * @param alias 表别名，聚合查询里 actor_info 固定用 `a`；空串表示不加前缀
 */
export function actorSelect(cols: readonly ActorColumn[], alias = ''): string {
  const p = alias ? `${alias}.` : ''
  return cols.map(c => p + c).join(',')
}
