// disk-archive/plan-core.ts —— 归档计划的纯函数核心
// ----------------------------------------------------------------------------
// 全部函数只做「输入 → 输出」的确定性计算，不碰 fs（存在性等探测由调用方注入），
// 这样 vitest 可以用临时目录或纯内存断言锁住命名/分段/关联文件/冲突语义。
// fs 探测与移动执行在 disk-archive-service.ts。
import path from 'path'
import { SUBSECTION_RE } from '../../utils/vid-parser'
import { sanitizeFileName } from '../../utils/path-resolver'
import { applyRenameTemplate, type RenameVars } from '../rename-service'
import type { ArchiveFileMove, ArchiveOptions } from '../../../src/types/disk'

/** 与 subtitle-service 一致的外挂字幕扩展名（含生成的 .zh 产物） */
const SUBTITLE_EXT_RE = /\.(srt|ass|ssa|vtt)$/i
/** RelativeToData 图片模式落在视频旁的约定目录（path-resolver IMAGE_TYPE_REL_DATA_DIRS 的值） */
export const FILM_IMAGE_DIRS = ['./fanart', './poster', './.preview', './.screenshot', './Gif', './.actor']

/** 归档结构模板变量（目录分段可用；{VID}/{Title} 等沿用 rename 模板） */
export interface ArchiveDirVars {
  Title?: string
  Actor?: string
  Series?: string
  Genre?: string
  Year?: string | number
  Studio?: string
  Director?: string
  Rating?: string | number
  ReleaseDate?: string
}

/** 归档方案预设：一键回答「按什么体系归类」，选中即写入 dirTemplate */
export const ARCHIVE_PRESETS: Array<{ key: string; label: string; desc: string; template: string }> = [
  { key: 'actor',  label: '按女优',   desc: '主女优（第一位）分文件夹：女优/番号/', template: '{Actor}/{VID}' },
  { key: 'series', label: '按系列',   desc: '系列分文件夹：系列/番号/', template: '{Series}/{VID}' },
  { key: 'genre',  label: '按类型',   desc: '首个类型分文件夹：类型/番号/',       template: '{Genre}/{VID}' },
  { key: 'year',   label: '按年份',   desc: '发行年份分文件夹：年份/番号/',       template: '{Year}/{VID}' },
  { key: 'letter', label: '按首字母', desc: '番号首字母分文件夹（数字归 #）：A/番号/', template: '{FirstLetter}/{VID}' },
  { key: 'film',   label: '每片一夹', desc: '不分大类，每部影片一个番号文件夹：番号/', template: '{VID}' },
  { key: 'flat',   label: '全部平铺', desc: '不建子文件夹，全部堆在目标根目录（靠番号文件名区分）', template: '' },
]

/**
 * 归档结构模板渲染：按 '/' 切段、逐段过 rename 模板引擎（非法字符自动清理）。
 * - {FirstLetter}：番号首字符，数字归 '#' 组（预替换，rename 模板没有这个变量）
 * - 渲染为空的变量段（无女优/无类型）→ 「未分类」兜底，绝不产生空路径段
 * - 返回相对 targetDir 的子路径（'' = 平铺）
 */
export function renderArchiveDir(template: string, vars: ArchiveDirVars, vid: string): string {
  const tpl = String(template || '').trim()
  if (!tpl) return ''
  const first = String(vid || '').trim().charAt(0).toUpperCase()
  const firstLetter = /[0-9]/.test(first) ? '#' : (first || '#')
  const segments = tpl.split('/')
    .map(seg => {
      let s = seg.replace(/\{FirstLetter\}/g, firstLetter)
      s = applyRenameTemplate({ FormatString: s, AddRenameTag: false }, { VID: vid, ...vars } as any)
      s = s.trim()
      return s || '未分类'
    })
    .filter(seg => seg.length > 0)
  return segments.join('/')
}

/**
 * 归档基名：模板渲染 → 非法字符清理。番号为空时回退原文件名（去扩展名）。
 * 默认模板 '{VID}'；模板变量沿 rename-service（{Title}/{ReleaseDate} 等）。
 */
export function buildFilmBaseName(opts: {
  template?: string
  vid: string
  originalName: string
  vars?: RenameVars
}): string {
  const template = String(opts.template || '').trim() || '{VID}'
  const fallback = sanitizeFileName(opts.originalName.replace(/\.[^.]+$/, '')) || 'UNKNOWN'
  const vars: RenameVars = { VID: opts.vid || fallback, ...(opts.vars || {}) }
  let out = template
  // 未知变量按空串替换（applyRenameTemplate 对未提供变量返回 ''），
  // 但整串渲染为空时必须兜底，绝不允许产生空文件名。
  out = applyRenameTemplate({ FormatString: out, AddRenameTag: false }, vars)
  out = sanitizeFileName(out)
  return out || fallback
}

/**
 * 分段后缀规范化：从原文件名识别 CD/HD/whole 序号，统一成 `-CD{n}`。
 * 归档后重扫时 scan-service 用同一套 SUBSECTION_RE 识别，规范命名不破坏分段合并。
 * 无分段返回空串。
 * 【注意】SUBSECTION_RE 只有一个捕获组（分隔符），序号在 m[0] 尾部 —— 直接取尾部数字，
 * 不能读 m[2]（undefined → -CDNaN，单测已锁）。
 */
export function canonicalSegmentSuffix(fileName: string): string {
  const noExt = fileName.replace(/\.[^.]+$/, '')
  const m = noExt.match(SUBSECTION_RE)
  if (!m) return ''
  const digits = /[0-9]{1,2}$/.exec(m[0])
  return digits ? `-CD${Number(digits[0])}` : ''
}

/** 字幕/单文件随迁目标：保持与视频基名一致的规范命名。
 *  matchedBase 是该附属文件实际匹配到的视频基名（含变体尾巴段）：
 *  尾巴 = 名称去掉 matchedBase 后的剩余部分（".zh.srt" / ".srt"），拼到新基名后。
 *  【关键】分段片的字幕常按影片基名命名（DEF-456.zh.srt 对 DEF-456-cd1.mp4），
 *  此时 matchedBase=影片基名，尾巴 .zh.srt 原样保留 —— 不能拿段基名硬套。 */
export function sidecarTargetPath(
  sidecarPath: string, filmDir: string, baseName: string, matchedBase: string,
): string {
  const name = path.basename(sidecarPath)
  const lower = name.toLowerCase()
  const mb = matchedBase.toLowerCase()
  const tail = mb && lower.startsWith(mb) ? name.slice(mb.length) : ''
  const ext = path.extname(sidecarPath)
  return path.join(filmDir, `${baseName}${tail || ext}`)
}

/** 影片级基名：各段先剥分段后缀（-cd1/-2/hd1…），再取公共前缀，最后剥尾部连接符。
 *  分段片（DEF-456-cd1/cd2）→ 'def-456'；单文件 → 自身基名。
 *  【先剥后求公共前缀】直接求公共前缀会切在 token 中间（'def-456-cd'），单测已锁。 */
export function filmBaseOf(videoPaths: string[]): string {
  const bases = videoPaths.map(v => {
    const b = path.basename(v, path.extname(v)).toLowerCase()
    return b.replace(SUBSECTION_RE, '').replace(/[-_.\s]+$/, '')
  })
  if (!bases.length) return ''
  let prefix = bases[0]
  for (const b of bases.slice(1)) {
    let i = 0
    while (i < prefix.length && i < b.length && prefix[i] === b[i]) i++
    prefix = prefix.slice(0, i)
  }
  return prefix.replace(/[-_.\s]+$/, '')
}

/**
 * 从一个目录清单里挑出「与视频相关、应随迁」的文件。
 * dirFiles 是 readdirSync 的完整清单（含子目录名）；videoPaths 是本片全部分段绝对路径。
 * 规则：
 *   - 字幕：基名前缀 + 字幕扩展名（覆盖 base.srt / base.zh.srt / base.ja.ass）。
 *     候选基名 = 各段基名 + 影片级基名（分段公共前缀），取最长命中（段级优先）。
 *   - nfo：基名与候选完全相同的 .nfo（刮削元数据）。
 * 返回 matchedBase 供 sidecarTargetPath 计算变体尾巴。
 */
export function pickRelatedFiles(dirFiles: string[], videoPaths: string[], opts: {
  includeSubtitles: boolean
  includeNfo: boolean
}): { subtitles: Array<{ path: string; matchedBase: string }>; nfos: Array<{ path: string; matchedBase: string }> } {
  const subtitles: Array<{ path: string; matchedBase: string }> = []
  const nfos: Array<{ path: string; matchedBase: string }> = []
  if (!opts.includeSubtitles && !opts.includeNfo) return { subtitles, nfos }
  const videoBases = videoPaths.map(v => path.basename(v, path.extname(v)).toLowerCase())
  const filmBase = filmBaseOf(videoPaths)
  // 候选基名去重，段级在前（最长优先匹配）
  const candidates = [...new Set([...videoBases, filmBase].filter(Boolean))]
  const taken = new Set(dirFiles)
  for (const f of dirFiles) {
    if (!taken.has(f)) continue
    const lower = f.toLowerCase()
    const stem = lower.replace(SUBTITLE_EXT_RE, '')
    if (opts.includeSubtitles && stem !== lower) {
      const hit = candidates.filter(c => lower.startsWith(c + '.'))
        .sort((a, b) => b.length - a.length)[0]
      if (hit && !videoPaths.some(v => v.toLowerCase().endsWith(lower))) {
        subtitles.push({ path: path.join(path.dirname(videoPaths[0]), f), matchedBase: hit })
        taken.delete(f)
        continue
      }
    }
    if (opts.includeNfo && lower.endsWith('.nfo')) {
      const stemNfo = lower.slice(0, -4)
      const hit = candidates.filter(c => stemNfo === c).sort((a, b) => b.length - a.length)[0]
      if (hit) {
        nfos.push({ path: path.join(path.dirname(videoPaths[0]), f), matchedBase: hit })
        taken.delete(f)
      }
    }
  }
  return { subtitles, nfos }
}

/**
 * 视频源文件 → 目标路径：基名 + 规范化分段后缀 + 原扩展名。
 * 分段片每段各自带自己的 -CD{n}；无分段只有一个主文件。
 */
export function videoTargetPath(videoPath: string, filmDir: string, baseName: string): string {
  const ext = path.extname(videoPath)
  const suffix = canonicalSegmentSuffix(path.basename(videoPath))
  return path.join(filmDir, `${baseName}${suffix}${ext}`)
}

/**
 * 冲突消解：目标已存在时按 moveFiles 惯例加 `_1` 序号后缀（_1/_2…）。
 * existsFn 由调用方注入（service 用 fs.existsSync，测试用内存 Map）。
 * 返回消解后的文件清单与仍然冲突的路径清单（目录类冲突只警告不改名）。
 */
export function resolveConflicts(
  files: ArchiveFileMove[],
  existsFn: (p: string) => boolean,
): { files: ArchiveFileMove[]; conflicts: string[] } {
  const out: ArchiveFileMove[] = []
  const conflicts: string[] = []
  const occupied = new Set<string>()
  for (const f of files) {
    let to = f.to
    // 已在目标位置（换方案重组/重复执行同一计划）：不算冲突，执行时也会跳过
    if (f.from.toLowerCase() === to.toLowerCase()) {
      out.push(f)
      occupied.add(to.toLowerCase())
      continue
    }
    if (f.kind === 'imagedir') {
      // 图片目录整目录搬迁：重名只能警告（并入会混淆别的影片的图）
      if (existsFn(to)) conflicts.push(to)
      out.push(f)
      occupied.add(to.toLowerCase())
      continue
    }
    let n = 0
    const ext = path.extname(to)
    const stem = to.slice(0, to.length - ext.length)
    while (existsFn(to) || occupied.has(to.toLowerCase())) {
      n++
      to = `${stem}_${n}${ext}`
    }
    if (n > 0) conflicts.push(f.to)
    occupied.add(to.toLowerCase())
    out.push({ ...f, to })
  }
  return { files: out, conflicts }
}

/** 跨盘判定：盘符/挂载根不同 → copy+unlink（慢路径） */
export function isCrossDrive(from: string, to: string): boolean {
  return path.parse(from).root.replace(/[\\/]/g, '').toLowerCase()
    !== path.parse(to).root.replace(/[\\/]/g, '').toLowerCase()
}

/**
 * 组装单部影片的目标文件夹与全部移动清单（不含冲突消解，消解在最后统一做）。
 * videoPaths 必须是「实际存在」的分段全集（缺失段由 service 先剔除并给警告）。
 * filmDir = targetDir + renderArchiveDir(dirTemplate)：dirTemplate='' 时平铺，
 * 旧 subFolderPerFilm 语义由 service 预先解析成 dirTemplate 后传入。
 */
export function buildFilmMoves(input: {
  options: ArchiveOptions
  baseName: string
  dirTemplate: string
  vars: ArchiveDirVars
  vid: string
  primaryPath: string
  videoPaths: string[]
  dirFiles: string[]
}): { filmDir: string; files: ArchiveFileMove[] } {
  const { options, baseName, dirTemplate, vars, vid, primaryPath, videoPaths, dirFiles } = input
  const relDir = renderArchiveDir(dirTemplate, vars, vid)
  const filmDir = relDir ? path.join(options.targetDir, relDir) : options.targetDir
  const files: ArchiveFileMove[] = []
  for (const vp of videoPaths) {
    files.push({
      from: vp,
      to: videoTargetPath(vp, filmDir, baseName),
      kind: 'video',
      primary: path.resolve(vp) === path.resolve(primaryPath),
    })
  }
  if (options.includeSubtitles || options.includeNfo) {
    const { subtitles, nfos } = pickRelatedFiles(dirFiles, videoPaths, {
      includeSubtitles: options.includeSubtitles,
      includeNfo: options.includeNfo,
    })
    for (const sub of subtitles) {
      files.push({
        from: sub.path,
        to: sidecarTargetPath(sub.path, filmDir, baseName, sub.matchedBase),
        kind: 'subtitle',
      })
    }
    for (const nfo of nfos) {
      files.push({
        from: nfo.path,
        to: sidecarTargetPath(nfo.path, filmDir, baseName, nfo.matchedBase),
        kind: 'nfo',
      })
    }
  }
  if (options.includeImageDirs) {
    const srcDir = path.dirname(primaryPath)
    for (const rel of FILM_IMAGE_DIRS) {
      const dirName = rel.replace(/^\.\//, '')
      const abs = path.join(srcDir, dirName)
      if (!dirFiles.includes(dirName)) continue
      files.push({ from: abs, to: path.join(filmDir, dirName), kind: 'imagedir' })
    }
  }
  return { filmDir, files }
}
