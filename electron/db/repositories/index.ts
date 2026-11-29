// 15 个仓储完整导出，对应 01-数据层迁移.md §A2 列表 + label（metadata_to_label 关联）
// 注意：无 common_label / common_genre / common_series / common_studio / common_director 独立表！
//       这些直接存字符串字段（metadata.Genre、metadata_video.Series/Studio/Director、metadata_to_label.LabelName）

export * from './app-config.repo'
export * from './app-databases.repo'
export * from './metadata.repo'
export * from './metadata-video.repo'
export * from './picture.repo'
export * from './comic.repo'
export * from './game.repo'
export * from './actor.repo'
export * from './tagstamp.repo'
export * from './magnet.repo'
export * from './translation.repo'
export * from './search-history.repo'
export * from './url-code.repo'
export * from './association.repo'
export * from './common-image.repo'
export * from './label.repo'
export * from './recommend.repo'
export * from './disk-analyze.repo'
