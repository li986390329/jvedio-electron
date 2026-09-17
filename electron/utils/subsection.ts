// 分段视频识别与合并
// 来源：Jvedio-master/Jvedio/Core/Scan/ScanHelper.cs:234-345 HandleSubSection
//       Jvedio-master/Jvedio/Core/Scan/ScanHelper.cs:400-465 一个 VID 对应多个路径的处理
//
// 规则（与 C# 原版一致）：
//   一个番号(VID) 对应多个文件时：
//   1) 判定为「分段视频」（-1/-2、cd1/cd2、_1/_2、fhd1/fhd2、A/B/C…）
//      → 合并成【一条】记录：Path 取排序后的第一个分段，Size 取所有分段之和，
//        SubSection 字段保存所有分段路径（用 SUBSECTION_SEP 连接）
//   2) 判定为「重复视频」（文件名不符合分段特征）
//      → 只导入体积最大的那个，其余记为 RepetitiveVID 跳过

import * as path from 'node:path'

/** 分段特征前缀（C# ScanHelper.SubSectionFeature，可在设置里配置，此处用默认值） */
export const SUBSECTION_FEATURE = '-,_,cd,-cd,hd,whole'

/** 分段路径在 SubSection 字段里的连接符（C# ConstValues.SeparatorString） */
export const SUBSECTION_SEP = '|'

/** C# ScanHelper.CHARACTERS：字母分段 A~N */
const CHARACTERS = 'abcdefghijklmn'

export interface SubSectionResult {
  isSubSection: boolean
  /** 分段视频路径（已按文件名排序），仅在 isSubSection 时有效 */
  subSectionList: string[]
  /** 非分段时的候选路径（已按文件名排序），调用方取体积最大的一个导入 */
  notSubSection: string[]
}

/** 解析配置里的分段特征串："-,_,cd,-cd,hd,whole" → ['-','_','cd','-cd','hd','whole'] */
export function getSubSectionFeature(feature: string = SUBSECTION_FEATURE): string[] {
  const result: string[] = []
  for (const item of String(feature || '').replace(/，/g, ',').split(',')) {
    const s = item.trim()
    if (s && !result.includes(s)) result.push(s)
  }
  return result.length ? result : ['-', '_', 'cd', '-cd', 'hd', 'whole']
}

/**
 * 给出一组同 VID 的视频路径，判定是否分段视频
 * 对应 C# ScanHelper.HandleSubSection
 */
export function handleSubSection(
  filePathList: string[],
  feature: string = SUBSECTION_FEATURE,
): SubSectionResult {
  const empty = { isSubSection: false, subSectionList: [], notSubSection: [] as string[] }
  if (!filePathList || filePathList.length === 0) return empty

  let list = filePathList.slice()
  let isSubSection = true

  const features = getSubSectionFeature(feature)
  const dirOf = (p: string) => { try { return path.dirname(p) } catch { return '' } }

  // 父目录不一致时：只保留文件数最多的那个目录（与 C# 一致，其余目录的文件不参与导入）
  const fatherPath = dirOf(list[0])
  const sameFatherPath = list.every(p => dirOf(p).toLowerCase() === fatherPath.toLowerCase())
  if (!sameFatherPath) {
    const counter = new Map<string, number>()
    for (const p of list) {
      const d = dirOf(p)
      counter.set(d, (counter.get(d) || 0) + 1)
    }
    let maxKey = '', maxValue = -1
    for (const [k, v] of counter) if (v > maxValue) { maxValue = v; maxKey = k }
    if (maxKey) list = list.filter(p => dirOf(p) === maxKey)
    if (!list.length) return empty
  }

  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const featureAlt = features.map(esc).join('|')

  // 第一形态：特征 + 数字，如 -1 -2 / cd1 cd2 / _1 _2 / whole1 whole2
  let regexFeature = `(${featureAlt})[0-9]{1,2}`
  const originPaths = list.slice().sort()
  const names = originPaths
    .map(p => path.basename(p, path.extname(p)).toLowerCase())
    .sort()

  let matchesName = ''
  for (const n of names) {
    for (const m of n.match(new RegExp(regexFeature, 'g')) || []) matchesName += m
  }
  for (let i = 1; i <= names.length; i++) {
    isSubSection = isSubSection && matchesName.indexOf(String(i)) >= 0
  }

  // 第二形态：数字/特征 + 字母 A~N，如 ABC-123-A / ABC-123-B
  if (!isSubSection) {
    isSubSection = true
    regexFeature = `((${featureAlt})|[0-9]{1,})[a-n]{1}`
    matchesName = ''
    for (const n of names) {
      for (const m of n.match(new RegExp(regexFeature, 'gi')) || []) matchesName += m
    }
    matchesName = matchesName.toLowerCase()
    const limit = Math.min(names.length, CHARACTERS.length)
    for (let i = 0; i < limit; i++) {
      isSubSection = isSubSection && matchesName.indexOf(CHARACTERS[i]) >= 0
    }
  }

  if (!isSubSection) {
    // 重复视频：全部作为候选，由调用方挑体积最大的
    return { isSubSection: false, subSectionList: [], notSubSection: originPaths }
  }

  // 【比 C# 多一道校验】去掉分段标记后各组文件名必须完全一致才认作分段。
  // C# 原版只看「1..N 数字是否都出现过」，会把 ABC-126.mp4 与 ABC-126-leak.mp4
  // 这类同番号的不同视频误判成分段并合并（合并后只留一条 = 丢文件）。
  const basesNum = new Set(names.map(n => n.replace(new RegExp(`(${featureAlt})[0-9]{1,2}`, 'g'), '')))
  const basesChar = new Set(names.map(n => n.replace(new RegExp(`((${featureAlt})|[0-9]{1,})[a-n]{1}`, 'g'), '')))
  if (basesNum.size > 1 && basesChar.size > 1) {
    return { isSubSection: false, subSectionList: [], notSubSection: originPaths }
  }

  return { isSubSection: true, subSectionList: originPaths, notSubSection: [] }
}

/** 把 SubSection 字段还原成路径数组（兼容多种分隔符的历史数据） */
export function splitSubSectionPaths(subSection: string): string[] {
  const s = String(subSection || '').trim()
  if (!s) return []
  return s.split(/[|;,\u0007]/).map(x => x.trim()).filter(Boolean)
}
