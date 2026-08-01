import { Language, ViewMode } from '../types/enums';

export const DEFAULT_WINDOW_CONFIG = {
  mainWindow: { width: 1200, height: 700, minWidth: 800, minHeight: 500, maximized: false },
  sideBarWidth: 200, statusBarHeight: 30, tabHeight: 30, titleBarHeight: 30
};
export const DEFAULT_UI_CONFIG = {
  language: Language.Chinese, viewMode: ViewMode.Thumbnail, cardWidth: 200,
  cardRadius: 10, darkMode: false, scrollSpeedFactor: 1.5
};
export const DEFAULT_SCAN_CONFIG = {
  videoExtensions: ['.mp4','.mkv','.avi','.wmv','.mov','.rmvb','.rm','.flv','.m4v','.ts','.tp','.iso','.m2ts','.mpg','.mpeg','.webm'],
  pictureExtensions: ['.jpg','.jpeg','.png','.bmp','.gif','.tiff','.webp'],
  comicExtensions: ['.zip','.rar','.7z','.cbz','.cbr','.pdf'],
  gameExtensions: ['.exe','.swf','.html','.apk'],
  excludePatterns: ['$RECYCLE.BIN','System Volume Information','@eadir'],
  autoScanOnStart: false, useUSNJournal: true, dedupByHash: true, dedupByVID: true
};
export const DEFAULT_DOWNLOAD_CONFIG = {
  concurrency: 2, taskInterval: 3000, longPauseEveryN: 5, longPauseMs: 10000,
  randomPauseMax: 3000, retries: 3, retryInterval: 5000, connectTimeout: 15000, readTimeout: 30000
};
export const DEFAULT_SCREENSHOT_CONFIG = {
  concurrency: 5, count: 5, gifDuration: 3, gifWidth: 320, outputWidth: 1280, prefix: 'ScreenShot'
};
export const DEFAULT_FFMPEG_CONFIG = { customPath: '', threads: 1, quality: 2 };
export const DEFAULT_CRAWLER_CONFIG = {
  enabledSites: ['bus','db','library','fc2'], autoScrape: true, timeout: 15000,
  proxy: { enabled: false, host: '', port: 0, username: '', password: '' },
  cookies: { bus: '', db: '', library: '', fc2: '' }
};
export const DEFAULT_RENAME_CONFIG = {
  pattern: '[{VID}] {Title}', keepSubsection: true, replaceIllegalChars: true, illegalReplacement: '_'
};
export const DEFAULT_THEME_CONFIG = {
  primaryColor: '#409EFF', successColor: '#67C23A', warningColor: '#E6A23C',
  dangerColor: '#F56C6C', infoColor: '#909399', accentColor: '#E07C4A',
  darkBackground: '#1E1E1E', darkPanel: '#2D2D30'
};
export const ALL_DEFAULT_CONFIG = {
  window: DEFAULT_WINDOW_CONFIG, ui: DEFAULT_UI_CONFIG, scan: DEFAULT_SCAN_CONFIG,
  download: DEFAULT_DOWNLOAD_CONFIG, screenshot: DEFAULT_SCREENSHOT_CONFIG, ffmpeg: DEFAULT_FFMPEG_CONFIG,
  crawler: DEFAULT_CRAWLER_CONFIG, rename: DEFAULT_RENAME_CONFIG, theme: DEFAULT_THEME_CONFIG
};
export type AppConfigShape = typeof ALL_DEFAULT_CONFIG;
