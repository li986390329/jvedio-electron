// ConfigService：从 SQLite app_configs 表读写配置（非 config.ini
// 来源：Core/Config/Base/AbstractConfig.cs:34-80 + ConfigManager.cs:67-157
import { DBConnection } from '../db/connection'
import type { AppConfigRepo } from '../db/repositories/app-config.repo'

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
  available: number  // -1/1/2
  lastRefreshDate?: string
}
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

export interface AllConfigKeys {
  ScanConfig: ScanConfigDefaults
  FFmpegConfig: FFmpegConfigDefaults
  ProxyConfig: ProxyConfigDefaults
  DownloadConfig: DownloadConfigDefaults
  RenameConfig: RenameConfigDefaults
  PluginConfig: PluginConfigDefaults
  ThemeConfig: ThemeConfigDefaults
  Servers: ServersDefaults
  VideoConfig: VideoConfigDefaults
  FilterConfig: FilterConfigDefaults
  'WindowConfig.Settings': WindowSettingsConfig
  'WindowConfig.Main': WindowMainConfig
  'WindowConfig.StartUp': WindowStartUpConfig
  'WindowConfig.MetaData': WindowMetaDataConfig
  'WindowConfig.Edit': WindowEditConfig
  'WindowConfig.Detail': WindowDetailConfig
  'WindowConfig.Filter': WindowFilterConfig
}

// ========== 默认值表
export const CONFIG_DEFAULTS: AllConfigKeys = {
  ScanConfig: {
    MinFileSize: 0, ScanOnStartUp: false, CopyNFOOverwriteImage: false,
    CopyNFOPicture: true, CopyNFOActorPicture: true, CopyNFOPreview: true,
    CopyNFOScreenShot: true, CopyNFOActorPath: '.actor',
    CopyNFOScreenShotPath: '.screenshot', CopyNFOPreviewPath: '.preview',
    FetchVID: true, LoadDataAfterScan: true,
    DataExistsIndexAfterScan: true, ImageExistsIndexAfterScan: true, ScanNfo: true
  },
  FFmpegConfig: {
    Path: null, ThreadNum: 2, TimeOut: 0, ScreenShotNum: 5,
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
  Servers: [],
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
    PicPathMode: 1, AutoGenScreenShot: true, CloseToTaskBar: true, TeenMode: true,
    AutoAddPrefix: true, Prefix: '', AutoBackupPeriodIndex: 1, AutoBackup: true,
    DetailShowBg: true, CurrentLanguage: 'zh-CN', DownloadWhenTitleNull: true,
    IgnoreCertVal: true, HotKeyEnable: false, HotKeyModifiers: 0, HotKeyVK: 0,
    Debug: false, ImageCache: true, DelInfoAfterDelFile: true,
    SaveInfoToNFO: false, OverwriteNFO: false, NFOSavePath: '',
    ListenEnabled: false, ListenPort: '', VideoPlayerPath: '',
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
  'WindowConfig.Filter': { X: 0, Y: 0, Width: 400, Height: 600 }
}

export type ConfigKeyName = keyof AllConfigKeys

export class ConfigService {
  private static repo: AppConfigRepo | null = null
  private static cache: Partial<AllConfigKeys> = {}

  private static getRepo(): AppConfigRepo {
    if (!this.repo) {
      const db = DBConnection.getConfigDB()
      // 动态导入避免循环依赖
      const { AppConfigRepo } = require('../db/repositories/app-config.repo')
      this.repo = new AppConfigRepo(db)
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
        // 合并默认值，确保新增键存在
        const merged = { ...def, ...val } as AllConfigKeys[K]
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
   */
  static get<T = any>(key: string, def?: T): T {
    const parts = key.split('.')
    if (parts.length >= 2) {
      const [cfgName, ...rest] = parts
      const cfg = this.read(cfgName as ConfigKeyName)
      let result: any = cfg
      for (const p of rest) {
        if (result === undefined || result === null) break
        result = result[p]
      }
      return (result === undefined || result === null ? def : result) as T
    }
    // 整体配置
    const all = this.read(key as ConfigKeyName)
    return (all ?? def) as unknown as T
  }

  /** 设置单个键 */
  static set(key: string, value: any): void {
    const parts = key.split('.')
    if (parts.length >= 2) {
      const [cfgName, ...rest] = parts
      const cfg = this.read(cfgName as ConfigKeyName) as any
      let target = cfg
      for (let i = 0; i < rest.length - 1; i++) {
        if (!target[rest[i]]) target[rest[i]] = {}
        target = target[rest[i]]
      }
      target[rest[rest.length - 1]] = value
      this.save(cfgName as ConfigKeyName, cfg)
      return
    }
    this.save(key as ConfigKeyName, value)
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
