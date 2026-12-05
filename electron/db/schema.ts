// 建表 SQL + 索引 + 初始化数据
// 权威来源：Jvedio-master/Jvedio/Core/DataBase/Tables/Sqlite.cs
// 注意：所有表结构、索引名称、UNIQUE 约束必须与 C# 完全一致，保证旧库零迁移可读

// ==================== app_configs.sqlite ====================
export const APP_CONFIG_TABLES: Record<string, string> = {
  app_configs: `
    CREATE TABLE IF NOT EXISTS app_configs (
      ConfigId INTEGER PRIMARY KEY AUTOINCREMENT,
      ConfigName VARCHAR(100),
      ConfigValue TEXT DEFAULT '',
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UNIQUE(ConfigName)
    )`,

  // ---- 内置播放器：播放进度（按文件路径唯一，跨库共享；用于「续播上次进度」）----
  common_playback_progress: `
    CREATE TABLE IF NOT EXISTS common_playback_progress (
      Path TEXT PRIMARY KEY,
      DataID INTEGER DEFAULT 0,
      DBId INTEGER DEFAULT 0,
      PositionSec REAL DEFAULT 0,
      DurationSec REAL DEFAULT 0,
      Finished INT DEFAULT 0,
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime'))
    )`,

  // ---- 内置播放器：播放记录（每次播放追加一条，供「最近播放」展示）----
  common_playback_history: `
    CREATE TABLE IF NOT EXISTS common_playback_history (
      Id INTEGER PRIMARY KEY AUTOINCREMENT,
      Path TEXT,
      DataID INTEGER DEFAULT 0,
      DBId INTEGER DEFAULT 0,
      Title TEXT,
      VID TEXT,
      DurationSec REAL DEFAULT 0,
      PlayDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime'))
    )`,
}

// ==================== app_datas.sqlite：21 张业务表 ====================
export const APP_DATAS_TABLES: Record<string, string> = {
  // ---- app_databases（多库管理）----
  app_databases: `
    CREATE TABLE IF NOT EXISTS app_databases (
      DBId INTEGER PRIMARY KEY AUTOINCREMENT,
      Name VARCHAR(500),
      Count INTEGER DEFAULT 0,
      DataType INT DEFAULT 0,
      ImagePath TEXT DEFAULT '',
      ViewCount INT DEFAULT 0,
      Hide INT DEFAULT 0,
      ScanPath TEXT,
      ExtraInfo TEXT,
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime'))
    )`,

  // ---- common_* 通用表 ----
  common_translations: `
    CREATE TABLE IF NOT EXISTS common_translations (
      TranslationID INTEGER PRIMARY KEY AUTOINCREMENT,
      SourceLang VARCHAR(100), TargetLang VARCHAR(100),
      SourceText TEXT, TargetText TEXT,
      Platform VARCHAR(100),
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime'))
    )`,

  common_magnets: `
    CREATE TABLE IF NOT EXISTS common_magnets (
      MagnetID INTEGER PRIMARY KEY AUTOINCREMENT,
      MagnetLink VARCHAR(40),
      TorrentUrl VARCHAR(2000),
      DataID INTEGER,
      VID INTEGER,
      Title TEXT,
      Size INTEGER DEFAULT 0,
      Releasedate VARCHAR(10) DEFAULT '1900-01-01',
      Tag TEXT,
      DownloadNumber INT DEFAULT 0,
      ExtraInfo TEXT,
      CreateDate VARCHAR(30) NOT NULL DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) NOT NULL DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UNIQUE(MagnetLink)
    )`,

  common_url_code: `
    CREATE TABLE IF NOT EXISTS common_url_code (
      CodeId INTEGER PRIMARY KEY AUTOINCREMENT,
      LocalValue VARCHAR(500),
      ValueType VARCHAR(20) DEFAULT 'video',
      RemoteValue VARCHAR(100),
      WebType VARCHAR(100),
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UNIQUE(ValueType,WebType,LocalValue,RemoteValue)
    )`,

  common_ai_face: `
    CREATE TABLE IF NOT EXISTS common_ai_face (
      AIId INTEGER PRIMARY KEY AUTOINCREMENT,
      Age INT DEFAULT 0, Beauty FLOAT DEFAULT 0,
      Expression VARCHAR(100), FaceShape VARCHAR(100),
      Gender INT DEFAULT 0, Glasses INT DEFAULT 0,
      Race VARCHAR(100), Emotion VARCHAR(100), Mask INT DEFAULT 0,
      Platform VARCHAR(100), ExtraInfo TEXT,
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime'))
    )`,

  common_search_histories: `
    CREATE TABLE IF NOT EXISTS common_search_histories (
      ID INTEGER PRIMARY KEY AUTOINCREMENT,
      SearchMode INT DEFAULT 0,
      SearchField VARCHAR(200),
      SearchValue TEXT,
      CreateYear INT DEFAULT 2022, CreateMonth INT DEFAULT 7, CreateDay INT DEFAULT 3,
      ExtraInfo TEXT,
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime'))
    )`,

  common_tagstamp: `
    CREATE TABLE IF NOT EXISTS common_tagstamp (
      TagID INTEGER PRIMARY KEY AUTOINCREMENT,
      Foreground VARCHAR(100), Background VARCHAR(100),
      TagName VARCHAR(200), ExtraInfo TEXT,
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime'))
    )`,

  common_association: `
    CREATE TABLE IF NOT EXISTS common_association (
      AID INTEGER PRIMARY KEY AUTOINCREMENT,
      MainDataID INTEGER, SubDataID INTEGER,
      AssociationType INT DEFAULT 0,
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UNIQUE(MainDataID,SubDataID,AssociationType)
    )`,

  // ---- 已扫描目录历史（记录每个库从哪些文件夹扫过影片，含最近扫描时间/次数）----
  common_scan_folders: `
    CREATE TABLE IF NOT EXISTS common_scan_folders (
      Id INTEGER PRIMARY KEY AUTOINCREMENT,
      DBId INTEGER,
      Folder TEXT,
      FirstScanDate VARCHAR(30),
      LastScanDate VARCHAR(30),
      ScanCount INTEGER DEFAULT 0,
      VideoCount INTEGER DEFAULT 0,
      FileCount INTEGER DEFAULT 0,
      AutoScan INTEGER DEFAULT 0,
      LastScanStatus TEXT,
      LastNewAdded INTEGER DEFAULT 0,
      LastFileCount INTEGER DEFAULT 0,
      LastDurationMs INTEGER DEFAULT 0,
      UNIQUE(DBId,Folder)
    )`,

  common_picture_exist: `
    CREATE TABLE IF NOT EXISTS common_picture_exist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER, PathType INT DEFAULT 0, ImageType INT DEFAULT 0,
      Exist INT DEFAULT 0,
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UNIQUE(DataID,PathType,ImageType,Exist)
    )`,

  common_images: `
    CREATE TABLE IF NOT EXISTS common_images (
      ImageID INTEGER PRIMARY KEY AUTOINCREMENT,
      Name VARCHAR(500), Path VARCHAR(1000),
      PathType INT DEFAULT 0, Ext VARCHAR(100),
      Size INTEGER, Height INT, Width INT, Url TEXT,
      ExtraInfo TEXT, Source VARCHAR(100),
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UNIQUE(PathType,Path)
    )`,

  // ---- metadata 主表 ----
  metadata: `
    CREATE TABLE IF NOT EXISTS metadata (
      DataID INTEGER PRIMARY KEY AUTOINCREMENT,
      DBId INTEGER,
      Title TEXT, Size INTEGER DEFAULT 0, Path TEXT,
      Hash VARCHAR(32), Country VARCHAR(50),
      ReleaseDate VARCHAR(30), ReleaseYear INT DEFAULT 1900,
      ViewCount INT DEFAULT 0, DataType INT DEFAULT 0,
      Rating FLOAT DEFAULT 0.0, RatingCount INT DEFAULT 0, FavoriteCount INT DEFAULT 0,
      Genre TEXT, Grade FLOAT DEFAULT 0.0,
      ViewDate VARCHAR(30), FirstScanDate VARCHAR(30), LastScanDate VARCHAR(30),
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      PathExist INT DEFAULT 0,
      HideSync INT DEFAULT 0,
      SyncFailCount INT DEFAULT 0,
      SyncFailDate TEXT DEFAULT ''
    )`,

  metadata_video: `
    CREATE TABLE IF NOT EXISTS metadata_video (
      MVID INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER,
      VID VARCHAR(500), VideoType INT DEFAULT 0,
      Series TEXT, Director VARCHAR(100), Studio TEXT, Publisher TEXT,
      Plot TEXT, Outline TEXT, Duration INT DEFAULT 0,
      SubSection TEXT, ImageUrls TEXT DEFAULT '',
      WebType VARCHAR(100), WebUrl VARCHAR(2000), ExtraInfo TEXT,
      UNIQUE(DataID,VID)
    )`,

  // ---- 子类型表 ----
  metadata_picture: `
    CREATE TABLE IF NOT EXISTS metadata_picture (
      PID INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER,
      Director VARCHAR(100), Studio TEXT, Publisher TEXT,
      Plot TEXT, Outline TEXT,
      PicCount INTEGER DEFAULT 0, PicPaths TEXT, VideoPaths TEXT,
      ExtraInfo TEXT,
      UNIQUE(DataID,PID)
    )`,

  metadata_comic: `
    CREATE TABLE IF NOT EXISTS metadata_comic (
      CID INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER,
      Language VARCHAR(100), ComicType INT DEFAULT 0,
      Artist TEXT, Plot TEXT, Outline TEXT,
      PicCount INTEGER DEFAULT 0, PicPaths TEXT,
      WebType VARCHAR(100), WebUrl VARCHAR(2000), ExtraInfo TEXT,
      UNIQUE(DataID,CID)
    )`,

  metadata_game: `
    CREATE TABLE IF NOT EXISTS metadata_game (
      GID INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER,
      Branch VARCHAR(100), OriginalPainting VARCHAR(200),
      VoiceActors VARCHAR(200), Play VARCHAR(200),
      Music VARCHAR(200), Singers VARCHAR(200),
      Plot TEXT, Outline TEXT, ExtraName TEXT,
      Studio TEXT, Publisher TEXT,
      WebType VARCHAR(100), WebUrl VARCHAR(2000), ExtraInfo TEXT,
      UNIQUE(DataID,GID)
    )`,

  // ---- 关联表 ----
  metadata_to_translation: `
    CREATE TABLE IF NOT EXISTS metadata_to_translation (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER, FieldType VARCHAR(100), TranslationID INTEGER,
      UNIQUE(DataID,FieldType,TranslationID)
    )`,

  metadata_to_tagstamp: `
    CREATE TABLE IF NOT EXISTS metadata_to_tagstamp (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER, TagID INTEGER,
      UNIQUE(DataID,TagID)
    )`,

  metadata_to_label: `
    CREATE TABLE IF NOT EXISTS metadata_to_label (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER, LabelName VARCHAR(200),
      UNIQUE(DataID,LabelName)
    )`,

  metadata_to_actor: `
    CREATE TABLE IF NOT EXISTS metadata_to_actor (
      ID INTEGER PRIMARY KEY AUTOINCREMENT,
      ActorID INTEGER, DataID INT,
      UNIQUE(ActorID,DataID)
    )`,

  /**
   * 用户自定义「清单」（想看 / 已下载 / 待整理 …）。
   * 此前只在 video:addToList 里临时 CREATE TABLE IF NOT EXISTS，
   * schema 初始化时并不建表 —— 「列出所有清单」的查询在这张表上直接 no such table，
   * 于是加入清单后永远找不到查看入口。这里纳入统一建表。
   */
  custom_list: `
    CREATE TABLE IF NOT EXISTS custom_list (
      DataID INTEGER NOT NULL,
      ListName TEXT NOT NULL,
      AddDate TEXT,
      PRIMARY KEY (DataID, ListName)
    )`,

  // ---- 演员表 ----
  actor_info: `
    CREATE TABLE IF NOT EXISTS actor_info (
      ActorID INTEGER PRIMARY KEY AUTOINCREMENT,
      ActorName VARCHAR(500),
      Country VARCHAR(500), Nation VARCHAR(500), BirthPlace VARCHAR(500),
      Birthday VARCHAR(100), Age INT, BloodType VARCHAR(100),
      Height INT, Weight INT, Gender INT DEFAULT 0, Hobby VARCHAR(500),
      Cup VARCHAR(1) DEFAULT 'Z',
      Chest INT, Waist INT, Hipline INT,
      WebType VARCHAR(100), WebUrl VARCHAR(2000), Grade FLOAT DEFAULT 0.0,
      ExtraInfo TEXT,
      CreateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      UpdateDate VARCHAR(30) DEFAULT(STRFTIME('%Y-%m-%d %H:%M:%S','NOW','localtime')),
      ImageUrl TEXT,
      ImagePath TEXT
    )`,

  // ---- 发现栏：详情 payload 持久化（入库替代 detail/*.json 文件缓存）----
  discovery_detail_cache: `
    CREATE TABLE IF NOT EXISTS discovery_detail_cache (
      CacheKey TEXT PRIMARY KEY,
      Payload TEXT NOT NULL,
      FetchedAt INTEGER NOT NULL
    )`,
  // ---- 发现栏：在线影片「查看过」历史（跨库，按 vid 宽松键 / 缓存键去重）----
  discovery_view_history: `
    CREATE TABLE IF NOT EXISTS discovery_view_history (
      DedupeKey TEXT PRIMARY KEY,
      CacheKey TEXT,
      VideoId TEXT,
      VID TEXT,
      Title TEXT,
      CoverUrl TEXT,
      DetailUrl TEXT,
      Site TEXT,
      ViewedAt INTEGER NOT NULL,
      FirstViewedAt INTEGER NOT NULL
    )`,
  // ---- 发现栏：在线片源探测结果持久化（本地优先 + 24h 增量更新）----
  discovery_streaming_cache: `
    CREATE TABLE IF NOT EXISTS discovery_streaming_cache (
      VID TEXT PRIMARY KEY,
      Results TEXT NOT NULL,
      UpdateDate INTEGER NOT NULL
    )`,

  // ---- 猜你喜欢（v1.4）：只存显式偏好 / 负反馈 / 曝光，不复制影片资料或训练样本 ----
  recommend_feature_pref: `
    CREATE TABLE IF NOT EXISTS recommend_feature_pref (
      FeatureKey TEXT PRIMARY KEY,
      GroupName TEXT NOT NULL,
      FeatureName TEXT NOT NULL,
      PrefValue INTEGER NOT NULL,
      UpdateDate INTEGER NOT NULL
    )`,
  recommend_dislike: `
    CREATE TABLE IF NOT EXISTS recommend_dislike (
      DataID INTEGER PRIMARY KEY,
      CreateDate INTEGER NOT NULL
    )`,
  recommend_exposure: `
    CREATE TABLE IF NOT EXISTS recommend_exposure (
      ExposureID INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER NOT NULL,
      SnapshotID TEXT NOT NULL,
      ExposureAt INTEGER NOT NULL,
      UNIQUE(SnapshotID, DataID)
    )`,
  /** 详情浏览事件（v1.8）：弱兴趣信号源；Kind 目前只有 'detail-open'，90 天外由写入路径修剪 */
  recommend_event: `
    CREATE TABLE IF NOT EXISTS recommend_event (
      EventID INTEGER PRIMARY KEY AUTOINCREMENT,
      DataID INTEGER NOT NULL,
      Kind TEXT NOT NULL,
      EventAt INTEGER NOT NULL
    )`,
  /** PRD 14.3：写请求按 opId 幂等；只存本功能操作结果与关联键，不存影片/特征名 */
  recommend_operation: `
    CREATE TABLE IF NOT EXISTS recommend_operation (
      OpId TEXT PRIMARY KEY,
      Kind TEXT NOT NULL,
      Result TEXT NOT NULL,
      CreateDate INTEGER NOT NULL
    )`,
}

// ==================== 索引（名称与 Sqlite.cs 完全一致）====================
export const INDEXES: string[] = [
  // app_configs
  "CREATE INDEX IF NOT EXISTS app_configs_idx_ConfigName ON app_configs (ConfigName)",
  // 内置播放器：播放进度 / 播放记录
  "CREATE INDEX IF NOT EXISTS common_playback_progress_idx_DataID ON common_playback_progress (DataID)",
  "CREATE INDEX IF NOT EXISTS common_playback_history_idx_PlayDate ON common_playback_history (PlayDate)",
  "CREATE INDEX IF NOT EXISTS common_playback_history_idx_Path ON common_playback_history (Path)",
  // app_databases
  "CREATE INDEX IF NOT EXISTS name_idx ON app_databases (Name)",
  "CREATE INDEX IF NOT EXISTS type_idx ON app_databases (DataType)",
  // common_magnets
  "CREATE INDEX IF NOT EXISTS common_magnets_idx_DataID ON common_magnets (DataID)",
  "CREATE INDEX IF NOT EXISTS common_magnets_idx_VID ON common_magnets (VID)",
  // common_url_code
  "CREATE INDEX IF NOT EXISTS common_url_code_idx_ValueType_WebType_LocalValue ON common_url_code (ValueType,WebType,LocalValue)",
  // common_search_histories
  "CREATE INDEX IF NOT EXISTS common_search_histories_idx_SearchMode_SearchField_CreateYear_CreateMonth_CreateDay ON common_search_histories (SearchMode,SearchField,CreateYear,CreateMonth,CreateDay)",
  "CREATE INDEX IF NOT EXISTS common_search_histories_idx_SearchMode_SearchField_CreateDate ON common_search_histories (SearchMode,SearchField,CreateDate)",
  // common_association
  "CREATE INDEX IF NOT EXISTS common_association_idx_MainDataID ON common_association (MainDataID)",
  "CREATE INDEX IF NOT EXISTS common_association_idx_SubDataID ON common_association (SubDataID)",
  "CREATE INDEX IF NOT EXISTS common_association_idx_MainDataID_SubDataID ON common_association (MainDataID,SubDataID)",
  // common_scan_folders
  "CREATE INDEX IF NOT EXISTS common_scan_folders_idx_DBId_Folder ON common_scan_folders (DBId,Folder)",
  // common_picture_exist
  "CREATE INDEX IF NOT EXISTS common_picture_exist_idx_DataID_PathType_ImageType ON common_picture_exist (DataID,PathType,ImageType)",
  // metadata
  "CREATE INDEX IF NOT EXISTS metadata_idx_DataID ON metadata (DataID)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_DBId_DataID ON metadata (DBId,DataType)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_Hash ON metadata (Hash)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_DBId_Hash ON metadata (DBId,Hash)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_DBId_DataType_Hash ON metadata (DBId,DataType,Hash)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_DBId_DataType_ReleaseDate ON metadata (DBId,DataType,ReleaseDate)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_DBId_DataType_FirstScanDate ON metadata (DBId,DataType,FirstScanDate)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_DBId_DataType_LastScanDate ON metadata (DBId,DataType,LastScanDate)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_DBId_DataType_Grade ON metadata (DBId,DataType,Grade)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_DBId_DataType_Size ON metadata (DBId,DataType,Size)",
  "CREATE INDEX IF NOT EXISTS metadata_idx_DBId_DataType_ViewDate ON metadata (DBId,DataType,ViewDate)",
  // metadata_video
  "CREATE INDEX IF NOT EXISTS metadata_video_idx_DataID_VID ON metadata_video (DataID,VID)",
  "CREATE INDEX IF NOT EXISTS metadata_video_idx_VID ON metadata_video (VID)",
  "CREATE INDEX IF NOT EXISTS metadata_video_idx_VideoType ON metadata_video (VideoType)",
  // metadata_picture / metadata_comic / metadata_game
  "CREATE INDEX IF NOT EXISTS metadata_picture_idx_DataID_PID ON metadata_picture (DataID,PID)",
  "CREATE INDEX IF NOT EXISTS metadata_comic_idx_DataID_CID ON metadata_comic (DataID,CID)",
  "CREATE INDEX IF NOT EXISTS metadata_game_idx_DataID_GID ON metadata_game (DataID,GID)",
  // 自定义清单：按清单名筛选影片（侧栏「我的清单」）
  "CREATE INDEX IF NOT EXISTS custom_list_idx_ListName ON custom_list (ListName)",
  // metadata_to_*
  "CREATE INDEX IF NOT EXISTS metadata_to_translation_idx_DataID_FieldType ON metadata_to_translation (DataID,FieldType)",
  "CREATE INDEX IF NOT EXISTS metadata_to_tagstamp_idx_DataID ON metadata_to_tagstamp (DataID)",
  "CREATE INDEX IF NOT EXISTS metadata_to_tagstamp_idx_TagID ON metadata_to_tagstamp (TagID)",
  "CREATE INDEX IF NOT EXISTS metadata_to_label_idx_DataID ON metadata_to_label (DataID)",
  "CREATE INDEX IF NOT EXISTS metadata_to_label_idx_LabelName ON metadata_to_label (LabelName)",
  "CREATE INDEX IF NOT EXISTS metadata_to_actor_idx_ActorID ON metadata_to_actor (ActorID,DataID)",
  "CREATE INDEX IF NOT EXISTS metadata_to_actor_idx_DataID ON metadata_to_actor (DataID,ActorID)",
  // actor_info
  "CREATE INDEX IF NOT EXISTS actor_info_idx_ActorName ON actor_info (ActorName)",
  // 猜你喜欢：曝光冷却查询按影片 + 时间范围
  "CREATE INDEX IF NOT EXISTS recommend_exposure_idx_DataID_Time ON recommend_exposure (DataID,ExposureAt)",
  "CREATE INDEX IF NOT EXISTS recommend_event_idx_DataID_At ON recommend_event (DataID,EventAt)",
]

// ==================== 初始化数据（Sqlite.cs:166-167 + Sqlite.SQL:14-15）====================
export const INIT_DATA = {
  common_tagstamp: [
    { TagID: 1, TagName: 'HD', Background: '154,88,183,255', Foreground: '255,255,255,255' },
    { TagID: 2, TagName: 'Translated', Background: '154,205,50,255', Foreground: '255,255,255,255' },
    // Sqlite.SQL:14-15 ALTER 后新增
    { TagID: 10000, TagName: '新加入', Background: '255,165,0,255', Foreground: '255,255,255,255' },
  ],
}

// ==================== 初始化工具函数 ====================
import type Database from 'better-sqlite3'

/**
 * 增量列（对应 C# Sqlite.SQL 的 ALTER TABLE 语句）
 * CREATE TABLE IF NOT EXISTS 不会给已存在的库补列，这里做幂等兜底，
 * 保证老版本升级上来的数据库也有新字段。
 */
export const EXTRA_COLUMNS: Record<string, Record<string, string>> = {
  custom_list: {
    // 加入清单的时间：清单内按此排序（后加入的在前）。
    // 【坑】这一列是后加的，而老库里 custom_list 早已以两列形式存在 ——
    //       CREATE TABLE IF NOT EXISTS 对已存在的表什么都不做，于是写入时
    //       「no column named AddDate」直接炸掉整个「加入清单」。
    //       凡是给既有表加列，都必须经由这里做幂等 ALTER。
    AddDate: 'TEXT',
  },
  actor_info: {
    // 头像的本地落盘路径（展示优先用本地，没有再回落到远程 ImageUrl）
    ImagePath: 'TEXT',
  },
  metadata: {
    // 「当天不同步」标记：当天失败达 MAX_SCRAPE_FAILS(3) 次后置 1，
    // 扫描新增 / 批量刮削当天不再请求；跨天自动失效，后续仍可重试。
    // 生效条件见 EFFECTIVE_HIDE_SQL（HideSync=1 且 SyncFailDate=今天）。
    HideSync: 'INTEGER DEFAULT 0',
    // 当天的刮削失败次数（跨天首次失败重置为 1）；成功刮削会清零
    SyncFailCount: 'INTEGER DEFAULT 0',
    // HideSync 置位当天的本地日期 YYYY-MM-DD。老数据该列为空 → 视为跨天，立即恢复请求。
    SyncFailDate: "TEXT DEFAULT ''",
    // 【外接磁盘】所在盘符/挂载点当前不可用（U 盘拔出、移动硬盘断电）。
    // 由 drive-watcher 在检测到盘符消失时批量置 1，重新插入时置 0。
    // 与 PathExist 的区别：PathExist 是「文件是否存在」（扫描时回填，老库可能全为 0，
    // 不能直接拿它做显示过滤），DriveOffline 只表示「整块盘当前不在」。
    DriveOffline: 'INTEGER DEFAULT 0',
    // 【磁盘归档】该片最近一次成功归档到本地的日期（YYYY-MM-DD HH:mm:ss）。
    // 非空即「已归档」：归档清单据此显示标签、区分已归档/未归档；
    // 换方案重组会覆盖为最新时间。重新刮削/扫描不碰这一列。
    ArchiveDate: "TEXT DEFAULT ''",
  },
  // 已扫描目录：自动扫描相关列（老库升级补列）
  common_scan_folders: {
    // 是否参与「自动扫描」（用户可逐目录勾选）
    AutoScan: 'INTEGER DEFAULT 0',
    // 最近一次扫描结果：ok / fail / cancel
    LastScanStatus: 'TEXT',
    LastNewAdded: 'INTEGER DEFAULT 0',
    LastFileCount: 'INTEGER DEFAULT 0',
    LastDurationMs: 'INTEGER DEFAULT 0',
  },
}

/** 幂等补列：列不存在才 ALTER TABLE ADD COLUMN */
export function ensureExtraColumns(db: Database.Database): void {
  for (const [table, cols] of Object.entries(EXTRA_COLUMNS)) {
    let existing = new Set<string>()
    try {
      const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
      existing = new Set(rows.map(r => r.name))
    } catch {
      continue // 表不存在（可能属于另一个库）
    }
    for (const [col, ddl] of Object.entries(cols)) {
      if (existing.has(col)) continue
      try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`)
      } catch (_e) {
        // 并发/异常场景静默，下次启动会再试
      }
    }
  }
}

/** 对给定 DB 执行建表 + 建索引 + 初始数据 */
export function initializeDB(db: Database.Database, tables: Record<string, string>): void {
  // 建表
  for (const sql of Object.values(tables)) {
    db.exec(sql)
  }
  // 建索引（忽略 no such table 错误——索引分属 config/datas 两个库）
  for (const idxSql of INDEXES) {
    try {
      db.exec(idxSql)
    } catch (_e) {
      // 索引属于另一个库时会报错，静默忽略
    }
  }
}

/** 插入初始数据（已用 INSERT OR IGNORE 幂等） */
export function seedInitialData(db: Database.Database): void {
  const insertTag = db.prepare(
    `INSERT OR IGNORE INTO common_tagstamp (TagID,TagName,Background,Foreground) VALUES (?,?,?,?)`
  )
  const tx = db.transaction(() => {
    for (const t of INIT_DATA.common_tagstamp) {
      insertTag.run(t.TagID, t.TagName, t.Background, t.Foreground)
    }
  })
  try {
    tx()
  } catch (_e) {
    // 另一个库（config）没有 common_tagstamp 时静默
  }
}

/**
 * 【一次性数据迁移】解封被旧逻辑误永久标记的影片
 *
 * 背景：早期 scrape-task 在「首次未找到」时就把 HideSync 直接置 1，
 *       于是大量只是偶发查不到的影片被永久排除在「扫描新增 / 批量刮削」之外，
 *       表现为「库里还有很多没补全的影片，但扫描新增只筛得出十几部」。
 *
 * 修正：HideSync=1 的语义改为「累计失败已达阈值(3)」。这里把历史遗留的
 *       HideSync=1 记为「已失败 1 次」并解封，让它们还能被重试 2 次，
 *       真正达到 3 次失败后才重新置 HideSync=1。
 *
 * 用 PRAGMA user_version 做一次性标记，保证不会每次启动都重复解封。
 */
function unstickPrematureHideSync(db: Database.Database): void {
  try {
    const ver = Number(db.pragma('user_version', { simple: true }) || 0)
    if (ver >= 1) return
    const r = db.prepare(`
      UPDATE metadata
         SET SyncFailCount = CASE WHEN COALESCE(SyncFailCount,0) < 1 THEN 1 ELSE SyncFailCount END,
             HideSync = 0
       WHERE COALESCE(HideSync,0) = 1
    `).run()
    db.pragma('user_version = 1')
    if (r.changes > 0) {
      console.log(`[schema] 已解封 ${r.changes} 条被过早标记为「不需要同步」的影片（记为已失败1次，可再重试2次）`)
    }
  } catch (_e) {
    // 迁移失败不影响启动，下次再试
  }
}

/** 一键初始化所有库（datas + configs） */
export function initializeAll(datasDB: Database.Database, configDB: Database.Database): void {
  initializeDB(datasDB, APP_DATAS_TABLES)
  initializeDB(configDB, APP_CONFIG_TABLES)
  ensureExtraColumns(datasDB)
  unstickPrematureHideSync(datasDB)
  seedInitialData(datasDB)
}
