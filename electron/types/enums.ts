// 完整 18 个枚举，来源：Jvedio-master/Jvedio/Core/Enums/*.cs
// 注：此处为 Electron 主进程侧副本，与 src/types/enums.ts 保持同步

export enum DataType {
  Video = 0,
  Picture = 1,
  Game = 2,
  Comics = 3,
}

export enum VideoType {
  Normal = 0,
  UnCensored = 1,
  Censored = 2,
  Europe = 3,
}

export enum Gender {
  Unknown = 0,
  Girl = 1,
  Boy = 2,
}

export enum PathType {
  Absolute = 0,
  RelativeToApp = 1,
  RelativeToData = 2,
  AbsoluteUrl = 3,
}

export enum ImageType {
  Small = 0,
  Big = 1,
  Preview = 2,
  ScreenShot = 3,
  Gif = 4,
  Actor = 5,
}

export enum OpenPathType {
  Video = 0,
  Poster = 1,
  Thumnail = 2,
  Preview = 3,
  ScreenShot = 4,
  Gif = 5,
}

export enum SearchField {
  VID = 0,
  Title = 1,
  Path = 2,
  ActorName = 3,
  LabelName = 4,
  Genre = 5,
  Series = 6,
  Studio = 7,
  Director = 8,
}

export enum SearchMode {
  Video = 0,
  Actor = 1,
  Label = 2,
  Classify = 3,
}

export enum TranslationPlatform {
  youdao = 0,
  baidu = 1,
  google = 2,
}

export enum ViewMode {
  Thumbnail = 0,
  Poster = 1,
  GIF = 2,
  TextList = 3,
}

export enum DownLoadState {
  DownLoading = 0,
  Completed = 1,
  Pause = 2,
  Fail = 3,
}

export enum AssociationType {
  SameActor = 0,
  Sequel = 1,
}

export enum DataBaseType {
  SQLite = 0,
  MySQL = 1,
  PostgreSql = 2,
}

export enum RelevanceType {
  Segmented = 0,
  SameActor = 1,
}

export enum ComicType {
  Doujinshi = 0,
  Manga = 1,
  ArtistCG = 2,
  GameCG = 3,
  Western = 4,
  NonH = 5,
  ImageSet = 6,
  Cosplay = 7,
  Asian = 8,
  Misc = 9,
}

export enum Language {
  Chinese = 0,
  English = 1,
  Japanese = 2,
}

export enum WindowState {
  Normal = 0,
  Minimized = 1,
  Maximized = 2,
  FullScreen = 3,
  None = 4,
}

export enum NotImportReason {
  NotInExtension = 0,
  SizeTooSmall = 1,
  SizeTooLarge = 2,
  RepetitiveVideo = 3,
  RepetitiveVID = 4,
}
