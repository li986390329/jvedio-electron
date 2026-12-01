// VID 番号提取与分类（best-effort）
// 来源：Utils/Extern/JvedioLib.cs:60-146 反射调用 JvedioLib.Security.Identify（混淆 DLL）
// 🔍 此处为 best-effort 正则实现，扫描期需用真实文件名验证

export interface VIDParseResult {
  vid: string
  videoType: number  // VideoType 枚举
  isCHS: boolean
  isHDV: boolean
  confidence: number  // 0~1，正则命中度
}

/**
 * 番号提取
 * 支持：日系 ABC-123 / HEYZO-1234 / 100日幣-123 / FC2-PPV-1234567 / 欧美
 * 🔍 真实算法在 JvedioLib.dll，异常去重时再反编译保底
 */
export function parseVID(fileName: string): VIDParseResult {
  // 去扩展名；全角连字符统一成半角（中文文件名里很常见，如 MIAB－142）
  const name = fileName.replace(/\.[^.]+$/, '').replace(/－/g, '-')
  let confidence = 0
  let vid = ''
  let videoType = 0

  // 分隔符统一用 [-_\s]*：真实文件名常出现「- 」「_ 」「-  -」等组合，
  // 旧写法 [-_ ]? 只容忍**一个**分隔符，`MIAB- 142- C.mp4` 连字符+空格直接解析失败。
  // 1) FC2-PPV 优先（无码）
  let m = name.match(/fc2[-_\s]*(ppv)?[-_\s]*(\d{4,8})/i)
  if (m) {
    vid = `FC2-PPV-${m[2]}`
    videoType = 1  // UnCensored
    confidence = 0.95
  }

  // 2) 日系标准：ABC-123（2~5字母 + 分隔符 + 3~6数字）
  if (!vid) {
    m = name.match(/([A-Za-z]{2,6})[-_\s]*(\d{3,6})/)
    if (m && m[2].length >= 3) {
      vid = `${m[1].toUpperCase()}-${m[2]}`
      videoType = 0  // Normal，由 getVideoType 进一步细化
      confidence = 0.85
    }
  }

  // 3) HEYZO / 1000giri / muramura 等无码站
  if (!vid) {
    m = name.match(/(HEYZO|1000giri|muramura|carib|1pondo)[-_\s]*(\d{3,6})/i)
    if (m) {
      vid = `${m[1].toUpperCase()}-${m[2]}`
      videoType = 1
      confidence = 0.9
    }
  }

  // 4) 数字番号 123456-789 等启发式
  if (!vid) {
    m = name.match(/(\d{5,8})[-_\s]+(\d{2,4})/)
    if (m) {
      vid = `${m[1]}-${m[2]}`
      confidence = 0.6
    }
  }

  const chs = isCHS(name)
  const hdv = isHDTitle(name) || (/\d{3,4}p/i.test(name))

  if (videoType === 0 && vid) {
    videoType = getVideoType(vid)
  }

  return { vid, videoType, isCHS: chs, isHDV: hdv, confidence }
}

/** 由 VID / 名推断 VideoType（0-Normal 1-UnCensored 2-Censored 3-Europe）🔍 */
export function getVideoType(vid: string): number {
  if (!vid) return 0
  const v = vid.toUpperCase()
  // 无码特征
  if (/^(FC2|HEYZO|1000GIRI|MURAMURA|CARIB|1PONDO|N\d{3,})/.test(v)) return 1
  // 🔍 其余规则需用真实旧库统计，默认返回 0 正常
  return 0
}

/** 中文字幕关键词检测（JvedioLib.IsCHS 对应）🔍 */
export function isCHS(_title: string): boolean {
  const t = _title.toLowerCase()
  return /(中字|中文|字幕|chs|chinese|翻译|翻訳)/.test(t)
}

/** HD 关键词检测（JvedioLib.IsHDV 对应）🔍 */
export function isHDTitle(_title: string): boolean {
  const t = _title.toLowerCase()
  return /(hd|fhd|uhd|4k|8k|1080|2160|4320|bluray|bdrip|h\.264|h\.265|hevc)/.test(t)
}

/** 由完整路径检测 HD（综合文件名 + 文件大小）🔍 */
export function isHDV(_filePath: string, fileSize?: number): boolean {
  if (isHDTitle(_filePath)) return true
  // > 4GB 基本是 HD
  if (typeof fileSize === 'number' && fileSize > 4 * 1024 * 1024 * 1024) return true
  return false
}

/** 标准化 VID（去分隔符、大写） */
export function normalizeVID(vid: string): string {
  return vid.replace(/[-_\s]/g, '').toUpperCase()
}

/** 分段视频后缀识别（-cd1 / _hd2 等，ScanHelper.cs:254-345） */
export const SUBSECTION_RE = /(-|_|cd|-cd|hd|whole)[0-9]{1,2}$/i
