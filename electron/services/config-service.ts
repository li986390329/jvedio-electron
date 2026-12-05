// ConfigService：从 SQLite app_configs 表读写配置（非 config.ini
// 来源：Core/Config/Base/AbstractConfig.cs:34-80 + ConfigManager.cs:67-157
import { DBConnection } from '../db/connection'
import type { AppConfigRepo } from '../db/repositories/app-config.repo'
import { AppConfigRepo as _AppConfigRepoCls } from '../db/repositories/app-config.repo'
// r18 离线数据源配置：types.ts 为零依赖（只定义接口与默认值），引入不会产生循环依赖
import type { R18Config } from './r18/types'
import { R18_CONFIG_DEFAULT } from './r18/types'

// ========== 配置默认值（来源：Core/Config/Common/*.cs + WindowConfig/*.cs + Data/VideoConfig.cs ==========

export interface ScanConfigDefaults {
  MinFileSize: number
  ScanOnStartUp: boolean
  CopyNFOOverwriteImage: boolean
  CopyNFOPicture: boolean
  CopyNFOActorPicture: boolean
  CopyNFOPreview: boolean
  CopyNFOScreenShot: boolean
  CopyNFOActorPath: string
  CopyNFOScreenShotPath: string
  CopyNFOPreviewPath: string
  FetchVID: boolean
  LoadDataAfterScan: boolean
  DataExistsIndexAfterScan: boolean
  ImageExistsIndexAfterScan: boolean
  ScanNfo: boolean
  /** 自动扫描总开关：到点后扫描所有勾选了「自动扫描」的目录 */
  AutoScanEnabled: boolean
  /** 自动扫描模式：daily=每天固定时间；interval=每隔 N 小时 */
  AutoScanMode: 'daily' | 'interval'
  /** daily 模式的触发时间（HH:mm，24 小时制，如 '03:00'） */
  AutoScanTime: string
  /** interval 模式的间隔小时数（>=1） */
  AutoScanIntervalHours: number
  /** 自动扫描入库后是否顺带把未同步影片投进刮削队列 */
  AutoScanAutoSync: boolean
}

export interface FFmpegConfigDefaults {
  Path: string | null
  ThreadNum: number
  TimeOut: number
  ScreenShotNum: number
  ScreenShotIgnoreStart: number
  ScreenShotIgnoreEnd: number
  SkipExistScreenShot: boolean
  ScreenShotAfterImport: boolean
  SkipExistGif: boolean
  GifAutoHeight: boolean
  GifWidth: number
  GifHeight: number
  GifDuration: number
}

export interface ProxyConfigDefaults {
  ProxyMode: number   // 0=None, 1=System, 2=Custom
  ProxyType: number  // 0=HTTP, 1=SOCKS
  Server: string | null
  Port: number
  UserName: string | null
  Password: string | null  // AES加密
  HttpTimeout: number
}

export interface DownloadConfigDefaults {
  DownloadInfo: boolean
  DownloadThumbNail: boolean
  DownloadPoster: boolean
  DownloadPreviewImage: boolean
  DownloadActor: boolean
  OverrideInfo: boolean
}

export interface RenameConfigDefaults {
  RemoveTitleSpace: boolean
  AddRenameTag: boolean
  OutSplit: string | null
  InSplit: string | null
  FormatString: string
  DEFAULT_NULL_STRING: string
}

export interface PluginConfigDefaults {
  PluginList: string
  DeleteList: string
  DownloadInfo: boolean
  DownloadThumbNail: boolean
  DownloadPoster: boolean
  DownloadPreviewImage: boolean
  DownloadActor: boolean
  OverrideInfo: boolean
}

export interface ThemeConfigDefaults { ThemeID: string; ThemeIndex: number }

export interface CrawlerServerConfig {
  pluginID: string
  url: string
  cookies?: string
  enabled: boolean
  headers?: Record<string, string>
  available: number  // -1 不可用 / 1 可用 / 2 测试中 / 0 未检测（默认）
  isDefault?: boolean  // 是否设为默认影片源（主页面自动选站时优先）
  lastRefreshDate?: string
  /** 地址来源：accel=跟随站点加速最快节点（可被自动更新）；manual=用户手动指定（不被自动覆盖）。缺省视为 accel */
  baseSource?: 'accel' | 'manual'
  /** 最近一次自动同步到最快地址的时间（ISO），仅供设置页展示 */
  autoSyncedAt?: string
}
/**
 * 演员信息数据源配置（设置页「演员信息数据源」增删改查的持久化模型）
 * 一条记录对应一个演员档案/头像站；enabled=false 的源不参与同步。
 */
export interface ActorSourceSetting {
  /** 站点标识，与 ActorSourceProfile.name 对齐：minnano / gfriends / theporndb / javdb / wikidata */
  name: string
  /** 站点根地址（可换镜像） */
  baseUrl: string
  /** 是否参与演员信息同步 */
  enabled: boolean
  /** 源能力：profile=档案字段 / image=头像 */
  capabilities: ('profile' | 'image')[]
  /** 需要鉴权的站点（如 theporndb）的 Token */
  apiToken?: string
  /** 备注说明 */
  note?: string
  /** 连通性检测结果：-1 不可用 / 1 可用 / 2 测试中 / 0 未检测（默认） */
  available?: number
  /** 是否设为默认演员源（同步演员信息时优先） */
  isDefault?: boolean
  /**
   * 地址来源（仅 javdb 等参与站点加速的源有意义，与 CrawlerServerConfig.baseSource 同义）：
   * accel=跟随站点加速最快节点（可被自动更新）；manual=用户手动指定（不被自动覆盖）。缺省视为 accel
   */
  baseSource?: 'accel' | 'manual'
  /** 最近一次自动同步到最快地址的时间（ISO），仅供设置页展示 */
  autoSyncedAt?: string
}
export type ActorSourcesDefaults = ActorSourceSetting[]

export type ServersDefaults = CrawlerServerConfig[]

export interface VideoConfigDefaults {
  PageSize: number
  ImageMode: number
  GlobalImageWidth: number
  SmallImage_Width: number
  SmallImage_Height: number
  BigImage_Width: number
  BigImage_Height: number
  GifImage_Width: number
  GifImage_Height: number
  SortType: number
  SortDescending: boolean
  OnlyShowSubSection: boolean
  DisplayID: boolean
  DisplayTitle: boolean
  DisplayDate: boolean
  DisplayStamp: boolean
  DisplayFavorites: boolean
  MainImageAutoMode: boolean
  MovieOpacity: number
  ShowCreateDateIfReleaseDateEmpty: boolean
  ShowFileNameIfTitleEmpty: boolean
  ActorEditMode: boolean
  ActorSortDescending: boolean
  ActorViewMode: number
  ActorSortType: number
  ActorShowCount: boolean
  ShowFilter: boolean
  BlurBackground: boolean
}

export interface FilterConfigDefaults {
  ExpandTag: boolean
  ExpandCommon: boolean
  ExpandGenre: boolean
  ExpandSeries: boolean
  ExpandDirector: boolean
  ExpandStudio: boolean
}

export interface WindowSettingsConfig {
  PicPathMode: number
  AutoGenScreenShot: boolean
  CloseToTaskBar: boolean
  /** 托盘气泡通知（任务全部完成 / 外接盘插拔提醒）；false 时托盘保持静默 */
  TrayNotifications: boolean
  TeenMode: boolean
  AutoAddPrefix: boolean
  Prefix: string
  AutoBackupPeriodIndex: number
  AutoBackup: boolean
  DetailShowBg: boolean
  CurrentLanguage: string
  DownloadWhenTitleNull: boolean
  IgnoreCertVal: boolean
  HotKeyEnable: boolean
  HotKeyModifiers: number
  HotKeyVK: number
  Debug: boolean
  ImageCache: boolean
  DelInfoAfterDelFile: boolean
  SaveInfoToNFO: boolean
  OverwriteNFO: boolean
  NFOSavePath: string
  ListenEnabled: boolean
  ListenPort: string
  VideoPlayerPath: string
  /**
   * 是否使用内置播放器。
   * true  = 用自研播放器窗口播放（带播放记录 / 续播进度）
   * false = 用系统默认或 VideoPlayerPath 指定的外部播放器播放
   * 注意：即便为 true，也随时可通过「用外部播放器打开」或外部通路降级，
   *       VideoPlayerPath 同时作为内置模式下的备用外播程序。
   */
  UseInternalPlayer: boolean
  /** 内置播放器：← / → 每次快退 / 快进的秒数（1~120，默认 5） */
  PlayerSeekSeconds: number
  DefaultDBID: number
  CrawlerSelectedIndex: number
  TabControlSelectedIndex: number
  OpenDataBaseDefault: boolean
  SkipExistImage: boolean
  AutoHandleHeader: boolean
}

export interface WindowMainConfig {
  X: number; Y: number; Width: number; Height: number
  CurrentDBId: number
  SideGridWidth: number
  FirstRun: boolean
  ShowSearchHistory: boolean
  SideDefaultExpanded: boolean
  SideClassifyExpanded: boolean
  SideTagStampExpanded: boolean
  PaginationCombobox: boolean
  DisplayFunBar: boolean
  DisplayNavigation: boolean
  DisplayPage: boolean
  DisplaySearchBox: boolean
  DisplayStatusBar: boolean
  DetailWindowShowAllMovie: boolean
  ScrollSpeedFactor: number
  LatestNotice: string
}

export interface WindowStartUpConfig {
  Tile: boolean
  ShowHideItem: boolean
  SideIdx: number
  SortType: string
  Sort: boolean
}

export interface WindowMetaDataConfig {
  SearchSelectedIndex: number
  ClassifySelectedIndex: number
  SideGridWidth: number
  SortDescending: boolean
  SortIndex: number
  PageSize: number
}

export interface WindowEditConfig { MoreExpanded: boolean }
export interface WindowDetailConfig { ShowScreenShot: boolean; InfoSelectedIndex: number }
export interface WindowFilterConfig { X: number; Y: number; Width: number; Height: number }

/** 视频压缩（无损 / 视觉无损）默认参数 */
export interface CompressConfigDefaults {
  /** 压缩预设 id（见 ffmpeg-service.COMPRESS_PRESETS）；'auto' = 跟随本机硬件自动选最优档 */
  PresetId: string
  /** replace = 压缩后替换原文件；new-file = 保留原文件另存一份 */
  Mode: 'replace' | 'new-file'
  /** replace 模式下是否保留原文件备份（.jvbackup） */
  KeepBackup: boolean
  /** 同时编码的任务数（1~4，默认 1，避免占满 CPU 影响界面） */
  Concurrency: number
  /** 每个任务的编码线程数上限（0 = ffmpeg 自动） */
  Threads: number
  /** ffmpeg 可执行文件路径（留空 = 自动探测：系统 PATH → 内置） */
  FFmpegPath: string | null
}

/** 外接磁盘自动隐藏配置 */
export interface DriveConfigDefaults {
  /**
   * 是否启用「外接磁盘自动隐藏」：
   * true  = 移动硬盘/U盘拔出后自动隐藏其影片，插回自动恢复（默认）
   * false = 不做任何隐藏（此前已隐藏的影片立即恢复可见）
   */
  AutoHide: boolean
}

/** 视频截断（去片头广告）配置 */
export interface TrimConfigDefaults {
  /** 预设秒数列表（右键菜单里以快捷选项呈现，方便反复选择） */
  Presets: number[]
  /** 默认选中的秒数 */
  DefaultSeconds: number
  /** 截断方式：copy = 流拷贝（快、无损、起点吸附关键帧）；encode = 重新编码（精确但慢） */
  Mode: 'copy' | 'encode'
  /** 输出文件名后缀（同目录另存，原文件保留） */
  Suffix: string
  /** encode 模式的画质 crf（越小越清晰） */
  Crf: number
  /** 同时执行的截断任务数（1~4） */
  Concurrency: number
  /** encode 模式的编码速度档：ultrafast / superfast / veryfast / faster / fast / medium… */
  Preset: string
  /**
   * 是否把 mp4 的 moov box 移到文件头（`-movflags +faststart`）。
   * 只有放到网上「边下边播」才需要；开启后 ffmpeg 会把整个文件再重写一遍，
   * 数 GB 的文件耗时几乎翻倍，因此默认关闭。
   */
  Faststart: boolean
  /**
   * 输出目录（留空 = 与源文件同目录）。
   * 机械硬盘上把输出指到**另一块物理磁盘**可显著加快——读写不再争抢同一磁头。
   */
  OutputDir: string | null
  /**
   * 截断后是否覆盖原文件。
   * true  = 直接替换源文件（默认：省空间、不生成多余文件，且会先做可播放性校验，
   *         校验不过则自动退化为「另存一份」而非丢片）
   * false = 保留源文件，同目录另存一份带后缀的新文件
   */
  Overwrite: boolean
}

/** 同步（补全）任务调度配置 */
export interface ScrapeConfigDefaults {
  /**
   * 同时进行的同步（补全）请求数（1~8，默认 2）。
   * 运行中修改会即时生效：调大则调度器立刻拉起更多排队任务，
   * 调小则已启动的任务跑完不再补充直至降到新上限。
   */
  Concurrency: number
}

/** 字幕生成配置（离线 ASR + 离线翻译） */
export interface SubtitleConfigDefaults {
  /** 是否启用字幕生成功能 */
  Enabled: boolean
  /** whisper.cpp 可执行文件（whisper-cli.exe）完整路径；留空则按 AsrRoot / 默认位置查找 */
  AsrExePath: string
  /** ggml 模型文件完整路径，如 ggml-small.bin；留空则按 AsrModelDir / AsrRoot 下查找 */
  AsrModelPath: string
  /**
   * ASR 根目录：whisper-cli.exe 与 models 所在的那一级目录。
   * 例：D:\JveEle\jvedio-electron\whisper
   * 引擎在 <root>/whisper-cli.exe 或 <root>/Release/ 下找；
   * 模型在 <root>/models/ 下找。留空才回落到内置默认目录。
   */
  AsrRoot: string
  /** 模型目录；留空则用 <AsrRoot>/models */
  AsrModelDir: string
  /** whisper 计算线程数（-t）；留空取 CPU 逻辑核数 */
  AsrThreads: number
  /** 是否关闭 beam search（-bo 1 -bs 1）。关掉约快 2~4 倍，准确率轻微下降 */
  AsrBeam: boolean
  /**
   * whisper 上下文长度（-mc）。默认 0 = 不把上一段文本带进下一段解码。
   * 长音频上 whisper 会拿自己刚生成的文本续写，陷入「同一句反复输出」的幻觉
   * （实测某部片子 3549 行里只有 169 行不重复，单行重复 2310 次）。
   * 0 是 whisper.cpp 官方给的抑制手段；想恢复旧行为填 -1。
   */
  AsrMaxContext: number
  /** whisper processors 数（-p），1 为关闭；多核机器可试 2 */
  AsrProcessors: number
  /** 音频语言（whisper -l 参数），默认 ja */
  Language: string
  /**
   * 并发数（默认 1）。ASR 非常吃 CPU/GPU，
   * 并发 >1 在低配机上容易把机器拖到卡死，故默认串行。
   */
  Concurrency: number
  /** 抽音时是否做预处理（响度归一 + 轻量降噪 + 高通），能提升识别率 */
  AudioPreprocess: boolean
  /** 优先抽取视频内封字幕流（有则免 ASR，又快又准） */
  PreferEmbedded: boolean
  /** 优先使用同目录已有的外挂字幕（srt/ass/vtt） */
  PreferExternal: boolean
  /**
   * 翻译后端：
   *  none    = 不翻译，直接输出识别到的日语字幕
   *  command = 调用外部命令翻译（见 TranslateCommand，离线 argos，日→英→中两跳）
   *  nllb    = 调用外部命令翻译（离线 NLLB，**日→中一步直连**，不经英文中转）
   *  online  = 走免费在线翻译（见 TranslateOnlineProvider，不占 CPU/GPU）
   *
   * 三者共用 TranslateCommand 这个命令位：脚本不同，机制相同。
   * 想换后端就重新点一次对应的「生成脚本」按钮，命令会被覆盖。
   */
  TranslateBackend: 'none' | 'command' | 'nllb' | 'online'
  /**
   * 外部翻译命令。约定：把待翻译文本按行写入临时文件，
   * 用 {in} 占位输入文件、{out} 占位输出文件，程序需把译文按行写回 {out}。
   * 例（argos-translate 的包装脚本）：
   *   python C:\tools\tr.py --in {in} --out {out}
   */
  TranslateCommand: string
  /**
   * 离线翻译用什么设备跑推理。
   *  auto = 检测到 CUDA 就用显卡，否则回 CPU（推荐）
   *  cuda = 强制显卡，没有显卡直接报错，避免「以为在用显卡其实在 CPU 上干耗」
   *  cpu  = 锁 CPU
   */
  TranslateDevicePolicy: 'auto' | 'cuda' | 'cpu'
  /** 在线翻译提供方：mymemory（实测可用）/ google（需系统代理）/ libretranslate（自建实例） */
  TranslateOnlineProvider: 'mymemory' | 'google' | 'libretranslate'
  /** 在线翻译并发路数，越大越快，但容易被限流；默认 8 */
  TranslateOnlineConcurrency: number
  /** 在线翻译单条超时（毫秒） */
  TranslateOnlineTimeoutMs: number
  /** 自定义 LibreTranslate 实例地址 */
  TranslateOnlineEndpoint: string
  /** LibreTranslate 的 apiKey（mymemory 用不到） */
  TranslateOnlineKey: string
  /** MyMemory 注册邮箱：填了每天额度从 5000 字符提到 5 万字符（官方口径） */
  TranslateOnlineEmail: string
  /** 字幕输出后缀（生成到视频同目录，不覆盖原文件/原字幕） */
  OutputSuffix: string
}

export interface AllConfigKeys {
  ScanConfig: ScanConfigDefaults
  CompressConfig: CompressConfigDefaults
  TrimConfig: TrimConfigDefaults
  FFmpegConfig: FFmpegConfigDefaults
  ProxyConfig: ProxyConfigDefaults
  DownloadConfig: DownloadConfigDefaults
  RenameConfig: RenameConfigDefaults
  PluginConfig: PluginConfigDefaults
  ThemeConfig: ThemeConfigDefaults
  Servers: ServersDefaults
  ActorSources: ActorSourcesDefaults
  R18Config: R18Config
  DriveConfig: DriveConfigDefaults
  ScrapeConfig: ScrapeConfigDefaults
  SubtitleConfig: SubtitleConfigDefaults
  VideoConfig: VideoConfigDefaults
  FilterConfig: FilterConfigDefaults
  'WindowConfig.Settings': WindowSettingsConfig
  'WindowConfig.Main': WindowMainConfig
  'WindowConfig.StartUp': WindowStartUpConfig
  'WindowConfig.MetaData': WindowMetaDataConfig
  'WindowConfig.Edit': WindowEditConfig
  'WindowConfig.Detail': WindowDetailConfig
  'WindowConfig.Filter': WindowFilterConfig
  /**
   * 自动更新源（自建静态目录 / 内网发布）；留空则用打包时 electron-builder.yml
   * 的 publish 配置。也可用环境变量 JVEDIO_UPDATE_URL 覆盖。
   */
  UpdateFeedUrl: string
  /** 站点访问加速配置（方案A镜像池 / B DoH / C IP映射开关）；默认全关 */
  SiteAccel: SiteAccelConfigDefaults
}

/** 站点加速配置（与 site-accel-config.service.ts 的类型保持一致，此处仅定义避免循环依赖） */
export interface SiteAccelConfigDefaults {
  dohMode: 'off' | 'automatic' | 'secure'
  dohServers: string[]
  mirrors: Record<string, string[]>
  ipMapEnabled: boolean
  /** 直连下成功后自动收集域名解析 IP（默认关，避免非预期固化） */
  autoIpCollect: boolean
}

// ========== 默认值表
export const CONFIG_DEFAULTS: AllConfigKeys = {
  ScanConfig: {
    MinFileSize: 0, ScanOnStartUp: false, CopyNFOOverwriteImage: false,
    CopyNFOPicture: true, CopyNFOActorPicture: true, CopyNFOPreview: true,
    CopyNFOScreenShot: true, CopyNFOActorPath: '.actor',
    CopyNFOScreenShotPath: '.screenshot', CopyNFOPreviewPath: '.preview',
    FetchVID: true, LoadDataAfterScan: true,
    DataExistsIndexAfterScan: true, ImageExistsIndexAfterScan: true, ScanNfo: true,
    AutoScanEnabled: false, AutoScanMode: 'daily', AutoScanTime: '03:00',
    AutoScanIntervalHours: 6, AutoScanAutoSync: false,
  },
  FFmpegConfig: {
    Path: null, ThreadNum: 2, TimeOut: 0, ScreenShotNum: 10,
    ScreenShotIgnoreStart: 1, ScreenShotIgnoreEnd: 1,
    SkipExistScreenShot: true, ScreenShotAfterImport: true, SkipExistGif: true,
    GifAutoHeight: true, GifWidth: 300, GifHeight: 168, GifDuration: 3
  },
  ProxyConfig: {
    ProxyMode: 1, ProxyType: 1, Server: null, Port: 0,
    UserName: null, Password: null, HttpTimeout: 10
  },
  DownloadConfig: {
    DownloadInfo: true, DownloadThumbNail: true, DownloadPoster: true,
    DownloadPreviewImage: false, DownloadActor: true, OverrideInfo: false
  },
  CompressConfig: {
    // 'auto'：有可用硬件编码器时自动选显卡档，否则回落 CPU 档
    PresetId: 'auto', Mode: 'replace', KeepBackup: false,
    Concurrency: 1, Threads: 0, FFmpegPath: null
  },
  TrimConfig: {
    // 片头广告常见时长：90 / 100 / 120 / 150 秒
    Presets: [90, 100, 120, 150], DefaultSeconds: 90,
    Mode: 'copy', Suffix: '_cut', Crf: 20, Concurrency: 1,
    // 默认不做 faststart：它会让 ffmpeg 把大文件再重写一遍，耗时几乎翻倍
    Preset: 'veryfast', Faststart: false, OutputDir: null, Overwrite: true
  },
  RenameConfig: {
    RemoveTitleSpace: false, AddRenameTag: false,
    OutSplit: null, InSplit: null, FormatString: '', DEFAULT_NULL_STRING: 'NULL'
  },
  PluginConfig: {
    PluginList: '', DeleteList: '',
    DownloadInfo: true, DownloadThumbNail: true, DownloadPoster: true,
    DownloadPreviewImage: false, DownloadActor: true, OverrideInfo: false
  },
  ThemeConfig: { ThemeID: '', ThemeIndex: 0 },
  R18Config: { ...R18_CONFIG_DEFAULT },
  DriveConfig: { AutoHide: true },
  ScrapeConfig: { Concurrency: 2 },
  SubtitleConfig: {
    Enabled: false,
    AsrExePath: '',
    AsrModelPath: '',
    AsrRoot: '',
    AsrModelDir: '',
    AsrThreads: 0,
    AsrBeam: true,
    AsrMaxContext: 0,
    AsrProcessors: 1,
    Language: 'ja',
    Concurrency: 1,
    AudioPreprocess: true,
    PreferEmbedded: true,
    PreferExternal: true,
    TranslateBackend: 'none',
    TranslateCommand: '',
    TranslateDevicePolicy: 'auto',
    TranslateOnlineProvider: 'mymemory',
    TranslateOnlineConcurrency: 8,
    TranslateOnlineTimeoutMs: 20000,
    TranslateOnlineEndpoint: '',
    TranslateOnlineKey: '',
    TranslateOnlineEmail: '',
    OutputSuffix: '.zh',
  },
  Servers: [],
  ActorSources: [
    { name: 'minnano',   baseUrl: 'https://www.minnano-av.com', enabled: true,  capabilities: ['profile'], note: '日本女优档案（生日/三围/血型）' },
    { name: 'gfriends',  baseUrl: 'https://raw.githubusercontent.com/gfriends/gfriends/master', enabled: true, capabilities: ['image'], note: '头像仓库（GitHub 源，可换镜像）' },
    { name: 'theporndb', baseUrl: 'https://theporndb.net/graphql', enabled: true, capabilities: ['profile'], apiToken: '', note: '欧美演员档案（需 API Token）' },
    { name: 'javdb',     baseUrl: 'https://javdb580.com', enabled: false, capabilities: ['profile'], note: '默认关闭：需要登录 Cookie 才能搜演员' },
    { name: 'wikidata',  baseUrl: 'https://www.wikidata.org', enabled: false, capabilities: ['profile'], note: '默认关闭：请求慢，仅用于补充简介' },
    { name: 'r18',       baseUrl: 'postgres://r18_db', enabled: false, capabilities: ['image', 'profile'], note: '本地 R18 镜像演员库（需先在「R18 数据源」启用并连接）；按名查头像' },
  ],
  VideoConfig: {
    PageSize: 20, ImageMode: 1, GlobalImageWidth: 300,
    SmallImage_Width: 180, SmallImage_Height: 150,
    BigImage_Width: 250, BigImage_Height: 200,
    GifImage_Width: 250, GifImage_Height: 200,
    SortType: 0, SortDescending: false, OnlyShowSubSection: false,
    DisplayID: true, DisplayTitle: true, DisplayDate: true, DisplayStamp: true, DisplayFavorites: true,
    MainImageAutoMode: true, MovieOpacity: 1,
    ShowCreateDateIfReleaseDateEmpty: true, ShowFileNameIfTitleEmpty: true,
    ActorEditMode: false, ActorSortDescending: true, ActorViewMode: 0,
    ActorSortType: 0, ActorShowCount: true, ShowFilter: true, BlurBackground: true
  },
  FilterConfig: {
    ExpandTag: true, ExpandCommon: false, ExpandGenre: false,
    ExpandSeries: false, ExpandDirector: false, ExpandStudio: false
  },
  'WindowConfig.Settings': {
    PicPathMode: 1, AutoGenScreenShot: true, CloseToTaskBar: true, TrayNotifications: true, TeenMode: true,
    AutoAddPrefix: true, Prefix: '', AutoBackupPeriodIndex: 1, AutoBackup: true,
    DetailShowBg: true, CurrentLanguage: 'zh-CN', DownloadWhenTitleNull: true,
    IgnoreCertVal: true, HotKeyEnable: false, HotKeyModifiers: 0, HotKeyVK: 0,
    Debug: false, ImageCache: true, DelInfoAfterDelFile: true,
    SaveInfoToNFO: false, OverwriteNFO: false, NFOSavePath: '',
    ListenEnabled: false, ListenPort: '', VideoPlayerPath: '',
    UseInternalPlayer: true,
    PlayerSeekSeconds: 5,
    DefaultDBID: 0, CrawlerSelectedIndex: 0, TabControlSelectedIndex: 0,
    OpenDataBaseDefault: false, SkipExistImage: false, AutoHandleHeader: false
  },
  'WindowConfig.Main': {
    X: 0, Y: 0, Width: 0, Height: 0,
    CurrentDBId: 0, SideGridWidth: 200, FirstRun: true,
    ShowSearchHistory: true, SideDefaultExpanded: true,
    SideClassifyExpanded: true, SideTagStampExpanded: true,
    PaginationCombobox: true, DisplayFunBar: true, DisplayNavigation: false,
    DisplayPage: true, DisplaySearchBox: true, DisplayStatusBar: true,
    DetailWindowShowAllMovie: false, ScrollSpeedFactor: 1.5, LatestNotice: ''
  },
  'WindowConfig.StartUp': { Tile: false, ShowHideItem: false, SideIdx: 0, SortType: '', Sort: true },
  'WindowConfig.MetaData': {
    SearchSelectedIndex: 0, ClassifySelectedIndex: 0, SideGridWidth: 0,
    SortDescending: false, SortIndex: 0, PageSize: 0
  },
  'WindowConfig.Edit': { MoreExpanded: false },
  'WindowConfig.Detail': { ShowScreenShot: false, InfoSelectedIndex: 0 },
  'WindowConfig.Filter': { X: 0, Y: 0, Width: 400, Height: 600 },
  UpdateFeedUrl: '',
  SiteAccel: { dohMode: 'off', dohServers: [], mirrors: {}, ipMapEnabled: false, autoIpCollect: false }
}

export type ConfigKeyName = keyof AllConfigKeys

/**
 * 切分点路径键：配置名本身可能含点（'WindowConfig.Settings'），
 * 因此按「最长已知配置名」匹配，而不是简单地按第一个点切。
 * 例：'WindowConfig.Settings.PicPathMode' → { name:'WindowConfig.Settings', path:['PicPathMode'] }
 *     'ScanConfig.MinFileSize'            → { name:'ScanConfig',           path:['MinFileSize'] }
 */
function splitConfigKey(key: string): { name: string; path: string[] } {
  let best = ''
  for (const n of Object.keys(CONFIG_DEFAULTS)) {
    if ((key === n || key.startsWith(n + '.')) && n.length > best.length) best = n
  }
  if (best) {
    const rest = key.slice(best.length)
    return { name: best, path: rest ? rest.slice(1).split('.') : [] }
  }
  const parts = key.split('.')
  return { name: parts[0], path: parts.slice(1) }
}

export class ConfigService {
  private static repo: AppConfigRepo | null = null
  private static cache: Partial<AllConfigKeys> = {}

  private static getRepo(): AppConfigRepo {
    if (!this.repo) {
      const db = DBConnection.getConfigDB()
      this.repo = new _AppConfigRepoCls(db)
    }
    return this.repo!
  }

  /**
   * 读取配置（从 app_configs 表；没有则返回 defaults 并保存）
   */
  static read<K extends ConfigKeyName>(configName: K, defaults?: AllConfigKeys[K]): AllConfigKeys[K] {
    if (this.cache[configName]) {
      return this.cache[configName] as AllConfigKeys[K]
    }
    const def = defaults ?? CONFIG_DEFAULTS[configName]
    try {
      const repo = this.getRepo()
      const val = repo.get<AllConfigKeys[K]>(configName, undefined)
      if (val !== undefined && val !== null) {
        // 合并默认值，确保新增键存在。
        // 【关键修复】数组类型配置（ActorSources / Servers …）不能用浅合并 { ...def, ...val }：
        // 把数组展开进对象字面量会得到「索引键对象」{0:.., 1:..}（不再是数组），
        // 下游 for...of 它就会抛 (list || []) is not iterable。
        // 数组直接用存储值（存储值不是数组则回退默认数组），仅 object 类型做浅合并。
        if (Array.isArray(val) || Array.isArray(def as unknown as any)) {
          const arr = Array.isArray(val) ? val : (def as unknown as any)
          this.cache[configName] = arr
          return arr
        }
        const isPlainObject = (x: any): boolean => !!x && typeof x === 'object' && !Array.isArray(x)
        // 标量配置（如 UpdateFeedUrl 字符串）不能展开：直接取存储值
        if (!isPlainObject(def) || !isPlainObject(val)) {
          const scalar = val as AllConfigKeys[K]
          this.cache[configName] = scalar
          return scalar
        }
        const merged = { ...(def as any), ...(val as any) } as AllConfigKeys[K]
        this.cache[configName] = merged
        return merged
      }
    } catch (e) {
      // 表不存在等情况，返回默认并保存
    }
    // 无数据时保存默认值
    try { this.save(configName, def) } catch {}
    this.cache[configName] = def
    return def
  }

  /**
   * 保存配置（Upsert 到 app_configs 表，ConfigValue 存 JSON）
   */
  static save<K extends ConfigKeyName>(configName: K, value: AllConfigKeys[K]): void {
    const repo = this.getRepo()
    repo.set(configName, value)
    this.cache[configName] = value
  }

  /**
   * 读取单个键（支持点路径如 'ScanConfig.MinFileSize'）
   *
   * 【修复】配置名本身就可能含点（'WindowConfig.Settings'、'WindowConfig.Main' …），
   * 此前一律按「第一个点」切分，于是 read('WindowConfig') 恒为 undefined，
   * 导致 'WindowConfig.Settings.PicPathMode' 之类永远只能拿到调用方传入的默认值，
   * 用户的设置（图片路径模式、保存 NFO、忽略证书、标题为空时下载…）形同虚设。
   * 改为按「最长已知配置名」切分。
   */
  static get<T = any>(key: string, def?: T): T {
    const { name, path: rest } = splitConfigKey(key)
    if (rest.length) {
      const cfg = this.read(name as ConfigKeyName) as any
      let result: any = cfg
      for (const p of rest) {
        if (result === undefined || result === null) break
        result = result[p]
      }
      return (result === undefined || result === null ? def : result) as T
    }
    // 整体配置
    const all = this.read(name as ConfigKeyName)
    return (all ?? def) as unknown as T
  }

  /** 设置单个键 */
  static set(key: string, value: any): void {
    const { name, path: rest } = splitConfigKey(key)
    if (rest.length) {
      const cfg = this.read(name as ConfigKeyName) as any
      let target = cfg
      for (let i = 0; i < rest.length - 1; i++) {
        if (!target[rest[i]]) target[rest[i]] = {}
        target = target[rest[i]]
      }
      target[rest[rest.length - 1]] = value
      this.save(name as ConfigKeyName, cfg)
      return
    }
    this.save(name as ConfigKeyName, value)
  }

  /**
   * 启动时读所有配置（预热缓存）
   */
  static readAll(): AllConfigKeys {
    const result: Partial<AllConfigKeys> = {}
    for (const name of Object.keys(CONFIG_DEFAULTS) as ConfigKeyName[]) {
      ;(result as any)[name] = this.read(name)
    }
    return result as AllConfigKeys
  }

  /** 获取所有配置键值对（IPC 返回用） */
  static getAll(): Record<string, any> {
    const all = this.readAll()
    return all as unknown as Record<string, any>
  }

  /** 清空缓存（DB 重置后调用） */
  static clearCache(): void {
    this.cache = {}
  }
}

export const configService = ConfigService
