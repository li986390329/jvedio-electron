// 演员信息同步的共享逻辑
// 抽取自 actor.ipc.ts 的「抓取结果 → 写库字段」映射，供两处复用：
//   1) 演员页批量同步（actor.ipc.ts）
//   2) 影片刮削后自动补齐演员资料（scrape-task.ts）
// 目的：避免两处各写一遍映射导致行为不一致（例如一处补三围、另一处不补）。
import { ageFromBirthday } from './actor'
import type { ActorCrawlResult } from './crawler-service'

/** 演员可编辑字段白名单（防止前端误传列名导致 SQL 注入/脏字段） */
export const ACTOR_EDITABLE_FIELDS = [
  'ActorName', 'Country', 'Nation', 'BirthPlace', 'Birthday', 'Age', 'BloodType',
  'Height', 'Weight', 'Gender', 'Hobby', 'Cup', 'Chest', 'Waist', 'Hipline',
  'WebType', 'WebUrl', 'Grade', 'ExtraInfo', 'ImageUrl', 'ImagePath',
] as const

/** 解析 ExtraInfo（别名/简介/外链/字段来源的 JSON 容器），非法 JSON 视为空 */
export function extraOf(actor: any): Record<string, any> {
  try {
    const raw = actor?.ExtraInfo
    if (!raw) return {}
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {}
  } catch {
    return {}
  }
}

/** 字段是否为「空/默认值」：字符串空、Cup='Z'、数值 0 */
export function isDefaultField(k: string, v: unknown): boolean {
  if (typeof v === 'string') {
    const s = v.trim()
    return s === '' || (k === 'Cup' && s.toUpperCase() === 'Z')
  }
  if (typeof v === 'number') return v === 0
  return false
}

/** 数值字段（0 视为缺失） */
function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/** 是否有任何头像（本地或远程） */
function hasActorImage(actor: any): boolean {
  return !!(actor?.ImagePath || actor?.ImageUrl)
}

/**
 * 演员资料是否「不完整」（任一关键字段缺失）。
 * 口径与演员页「仅同步资料缺失的演员」(onlyMissing) 保持一致，用于显式同步过滤。
 */
export function actorInfoIncomplete(actor: any): boolean {
  if (!actor) return false
  return (
    !hasActorImage(actor) ||
    !actor.WebUrl ||
    num(actor.Height) === 0 ||
    !actor.Birthday ||
    String(actor.Cup || '').toUpperCase() === 'Z' ||
    num(actor.Chest) === 0 ||
    num(actor.Waist) === 0 ||
    num(actor.Hipline) === 0
  )
}

/**
 * 演员「档案资料」是否为空：生日/身高/体重/三围/罩杯/血型/出生地/爱好/主页全都没有。
 *
 * 用于「影片刮削时自动补齐演员资料」。刻意不把头像计入判定：
 * 刮削影片时会从影片页顺手存一张演员头像，若把头像算作「已同步」，
 * 则演员永远不会被判定为需要同步，生日/三围等档案字段就再也补不上了。
 *
 * 与 actorInfoIncomplete 的区别：
 * - incomplete 是「任一字段缺失」，多数演员都满足；若用于刮削时自动同步，
 *   会导致每刮一部片就对每位演员跑一轮多源抓取（5 个站 × N 位演员），严重拖慢刮削；
 * - profileEmpty 只在演员档案完全空白时为真，此时才值得自动补一次。
 * 已部分同步的演员交给用户走「演员页 → 同步演员信息」显式补齐。
 */
export function actorProfileEmpty(actor: any): boolean {
  if (!actor) return false
  const hasProfile =
    !!actor.Birthday ||
    num(actor.Height) > 0 ||
    num(actor.Weight) > 0 ||
    num(actor.Chest) > 0 ||
    num(actor.Waist) > 0 ||
    num(actor.Hipline) > 0 ||
    !!actor.BloodType ||
    !!actor.BirthPlace ||
    !!actor.Nation ||
    !!actor.Hobby ||
    !!actor.WebUrl ||
    (!!actor.Cup && String(actor.Cup).toUpperCase() !== 'Z')
  return !hasProfile
}

/** 查找名：DB 已存别名（amane.get_actor_lookup_names），多源抓取时逐个尝试 */
export function lookupNamesOf(actor: any): string[] {
  const extra = extraOf(actor)
  const aliases = Array.isArray(extra.aliases) ? extra.aliases.map(String) : []
  return aliases.map(a => a.trim()).filter(Boolean).slice(0, 8)
}

/**
 * 依据抓取结果组装要写库的字段（不含头像下载，头像由调用方按需处理）。
 * @param actor   库中现有记录（用于「不覆盖已有有效值」判定）
 * @param r       抓取结果
 * @param override 是否覆盖已有字段（true=覆盖，false=仅填补空缺）
 * @returns fields 可直接交给 ActorRepo.update
 */
export function buildActorFields(
  actor: any,
  r: ActorCrawlResult,
  override: boolean,
): Record<string, any> {
  const fields: Record<string, any> = {}

  const consider = (k: string, v: any): void => {
    if (v === undefined || v === null || v === '') return
    if (!override && !isDefaultField(k, (actor as any)?.[k])) return // 已有有效值且不覆盖 → 跳过
    if (override && isDefaultField(k, v)) return                     // 覆盖模式下，抓到默认值也不写
    fields[k] = v
  }

  consider('Birthday', r.birthday)
  consider('Age', r.age ?? (r.birthday ? ageFromBirthday(r.birthday) : undefined))
  consider('Height', r.height)
  consider('Weight', r.weight)
  consider('BloodType', r.bloodType)
  consider('Cup', r.cup)
  consider('Country', r.country)
  consider('Nation', r.nation)
  consider('BirthPlace', r.birthplace)
  consider('Hobby', r.hobby)
  consider('Gender', r.gender)
  consider('WebUrl', r.webUrl)
  consider('WebType', r.webType)
  // 多源聚合：三围填 Chest/Waist/Hipline
  consider('Chest', r.bust)
  consider('Waist', r.waist)
  consider('Hipline', r.hip)

  // ExtraInfo：JSON 容器，按「合并而非覆盖」处理（别名/外链/简介/字段来源）
  const extra = { ...extraOf(actor) }
  let extraChanged = false
  const putExtra = (k: string, v: any): void => {
    if (v === undefined || v === null || v === '') return
    if (Array.isArray(v)) {
      if (!v.length) return
      const cur = Array.isArray(extra[k]) ? extra[k] as string[] : []
      const uniq = Array.from(new Set([...cur, ...v.map(String).filter(Boolean)]))
      if (uniq.length !== cur.length) { extra[k] = uniq; extraChanged = true }
      return
    }
    if (typeof v === 'object') {
      const cur = extra[k] && typeof extra[k] === 'object' ? extra[k] : {}
      const merged = { ...(override ? v : {}), ...cur, ...(override ? {} : v) }
      if (JSON.stringify(merged) !== JSON.stringify(cur)) { extra[k] = merged; extraChanged = true }
      return
    }
    if (override || extra[k] === undefined || extra[k] === '') {
      if (extra[k] !== v) { extra[k] = v; extraChanged = true }
    }
  }
  putExtra('aliases', r.aliases)
  putExtra('providerIds', r.providerIds)
  putExtra('sourceUrls', r.sourceUrls)
  putExtra('fieldSources', r.fieldSources)
  putExtra('overview', r.overview)
  putExtra('tagline', r.tagline)
  if (extraChanged) fields.ExtraInfo = JSON.stringify(extra)

  return fields
}
