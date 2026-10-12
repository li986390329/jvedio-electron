// 来源：Sqlite.cs:244-303 metadata + metadata_video 表
// MetaData 是主表，Video 是 MetaData JOIN metadata_video 的展平结果

/** metadata 表 */
export interface MetaData {
  DataID: number
  DBId: number
  Title: string
  Size: number
  Path: string
  Hash: string              // VARCHAR(32) MD5
  Country: string
  ReleaseDate: string
  ReleaseYear: number       // default 1900
  ViewCount: number
  DataType: number
  Rating: number            // 刮削评分
  RatingCount: number
  FavoriteCount: number
  Genre: string             // 分隔符分隔
  Grade: number             // 用户评分
  ViewDate: string
  FirstScanDate: string
  LastScanDate: string
  CreateDate: string
  UpdateDate: string
  PathExist: number         // ALTER 新增（Sqlite.SQL:11），0/1
}

/** metadata_video 表 */
export interface MetadataVideo {
  MVID: number
  DataID: number
  VID: string               // VARCHAR(500)
  VideoType: number
  Series: string
  Director: string
  Studio: string
  Publisher: string
  Plot: string
  Outline: string
  Duration: number          // 分钟
  SubSection: string
  ImageUrls: string         // JSON: {actress:[],smallimage,bigimage,extraimages:[]}
  WebType: string            // bus/db/library/fc2
  WebUrl: string
  ExtraInfo: string
}

/** Video：metadata JOIN metadata_video（展平）+ 运行时计算字段 */
export interface Video extends MetaData, Partial<Omit<MetadataVideo, 'DataID'>> {
  // 运行时字段（不存 DB，由关联表聚合）
  ActorNames?: string        // 演员名，分隔符分隔
  Label?: string             // 标签名聚合（逗号分隔，列表查询返回）
  LabelList?: string[]       // 标签列表
  TagIDs?: string            // 关联 tagstamp ID，分隔符分隔
  MagnetCount?: number       // 磁链数（common_magnets 聚合）
}

/** 视频分页查询参数 */
export interface VideoListQuery {
  dbId: number
  dataType: number
  page: number
  pageSize: number
  sortField: string
  sortOrder: 'ASC' | 'DESC'
  keyword?: string
  filterField?: string
  filterValue?: string | number
  actorId?: number
  labelName?: string
  /** 自定义清单名（custom_list.ListName）精确匹配 */
  listName?: string
  tagId?: number
  favoriteOnly?: boolean
  videoType?: number
  releaseYearFrom?: number
  releaseYearTo?: number
  /** 发行年月区间下界（'YYYY-MM'，含当月） */
  releaseDateFrom?: string
  /** 发行年月区间上界（'YYYY-MM'，含当月） */
  releaseDateTo?: string
  gradeFrom?: number
  gradeTo?: number
  /** 时长区间（分钟，metadata_video.Duration） */
  durationFrom?: number
  durationTo?: number
  /** 文件大小区间（字节，metadata.Size） */
  sizeFrom?: number
  sizeTo?: number
  // 分类筛选（类型/系列/工作室/导演/标签）：按 classify 字段精确/模糊匹配
  classify?: string
  classifyValue?: string
  // 按演员名模糊匹配（详情页演员跳转兜底）
  actorName?: string
  // 【P0 修复】为 true 时仅返回「有本地路径」的影片，过滤掉迁移产生/扫描未关联的脏数据
  // （无本地路径的记录看似存在却无法播放，不应在片库展示）
  hideNoPath?: boolean
  // 刮削信息筛选：'scraped'=有刮削信息 / 'unscraped'=无刮削信息（信息残缺，需重新入队）/ 不填=全部
  scraped?: 'all' | 'scraped' | 'unscraped'
  // 收藏筛选：favNot=true 表示"未收藏"（FavoriteCount 为空或 0）
  favNot?: boolean
  // 观看筛选：watched=已看 / unwatched=未看（按 ViewDate 是否非空判断）
  watched?: 'watched' | 'unwatched' | null
}

export interface VideoListResult {
  total: number
  list: Video[]
}
