// 其余实体：Translation/Magnet/UrlCode/Association/TagStamp/AIFaceInfo/SearchHistory/AppConfig/CommonImage/PictureExist

/** common_translations（注意正确拼写，非 transaltions） */
export interface Translation {
  TranslationID: number     // 旧计划误写 TransaltionID
  SourceLang: string
  TargetLang: string
  SourceText: string
  TargetText: string
  Platform: string          // youdao/baidu/google
  CreateDate: string
  UpdateDate: string
}

/** common_magnets。⚠️ SQL 列 VID 是 INTEGER，但 C# 实体 Magnet.VID 是 string —— 此不匹配需注意 */
export interface Magnet {
  MagnetID: number
  MagnetLink: string        // VARCHAR(40) UNIQUE
  TorrentUrl: string
  DataID: number
  VID: number | string      // 🔍 SQL=INTEGER / C#=string，读写时注意转换
  Title: string
  Size: number
  Releasedate: string       // 默认 '1900-01-01'
  Tag: string               // 空格分隔
  DownloadNumber: number
  ExtraInfo: string         // JSON: {Seeds,Peers}
  CreateDate: string
  UpdateDate: string
}

export interface UrlCode {
  CodeId: number
  LocalValue: string        // 本地 VID 或演员名
  ValueType: string         // 'video' | 'actor'
  RemoteValue: string       // 远程识别码
  WebType: string           // db/library/bus
  CreateDate: string
  UpdateDate: string
}

export interface Association {
  AID: number
  MainDataID: number
  SubDataID: number
  AssociationType: number   // 0-SameActor 1-Sequel
  CreateDate: string
  UpdateDate: string
}

export interface TagStamp {
  TagID: number
  Foreground: string         // RGBA "R,G,B,A"
  Background: string
  TagName: string
  ExtraInfo: string
  CreateDate: string
  UpdateDate: string
}
export const TAG_ID_HD = 1
export const TAG_ID_TRANSLATED = 2
export const TAG_ID_NEW_ADD = 10000

export interface AIFaceInfo {
  AIID: number
  Age: number
  Beauty: number
  Expression: string
  FaceShape: string
  Gender: number
  Glasses: number
  Race: string
  Emotion: string
  Mask: number
  Platform: string          // "baidu"
  ExtraInfo: string
  CreateDate: string
  UpdateDate: string
}

export interface SearchHistory {
  ID: number
  SearchMode: number
  SearchField: string
  SearchValue: string
  CreateYear: number
  CreateMonth: number
  CreateDay: number
  ExtraInfo: string
  CreateDate: string
  UpdateDate: string
  TypeMode?: number          // ALTER 新增 Sqlite.SQL:13
}

export interface AppConfig {
  ConfigId: number
  ConfigName: string        // UNIQUE
  ConfigValue: string       // JSON
  CreateDate: string
  UpdateDate: string
}

export interface CommonImage {
  ImageID: number
  Name: string
  Path: string
  PathType: number
  Ext: string
  Size: number
  Height: number
  Width: number
  Url: string
  ExtraInfo: string
  Source: string
  CreateDate: string
  UpdateDate: string
}

/** common_picture_exist：图片存在性索引 */
export interface PictureExist {
  id: number
  DataID: number
  PathType: number
  ImageType: number         // ImageType 枚举
  Exist: number             // 0/1
  CreateDate: string
  UpdateDate: string
}

/** metadata_picture 子类型 */
export interface Picture {
  PID: number
  DataID: number
  Director: string
  Studio: string
  Publisher: string
  Plot: string
  Outline: string
  PicCount: number
  PicPaths: string
  VideoPaths: string
  ExtraInfo: string
}

/** metadata_comic 子类型 */
export interface Comic {
  CID: number
  DataID: number
  Language: string
  ComicType: number
  Artist: string
  Plot: string
  Outline: string
  PicCount: number
  PicPaths: string
  WebType: string
  WebUrl: string
  ExtraInfo: string
}

/** metadata_game 子类型 */
export interface Game {
  GID: number
  DataID: number
  Branch: string
  OriginalPainting: string
  VoiceActors: string
  Play: string
  Music: string
  Singers: string
  Plot: string
  Outline: string
  ExtraName: string
  Studio: string
  Publisher: string
  WebType: string
  WebUrl: string
  ExtraInfo: string
}
