// r18.dev 离线 PostgreSQL 镜像数据源爬虫插件
//
// 数据来自用户自备的 PG 实例（已导入 r18 dotdev dump，本地 5432 已就绪）。
// 本插件只做 SQL 查询，不抓网页 —— 对应 amane crawlers/r18dev 的 repository + mapper，
// 但 electron 版用 SQL 直接命中，而非 HTTP 爬 r18.dev。
//
// 优雅降级：数据源未启用 / 未配置 / 查询失败都返回 success:false，不抛错打断多源聚合。
import type { CrawlerPlugin, CrawlerResult, CrawlerHeader, WebType } from '../services/crawler-service'
import { getR18Database, getR18Config, toCrawlerResult } from '../services/r18'
import { logService } from '../services/log-service'

export class R18Plugin implements CrawlerPlugin {
  webType: WebType = 'r18'
  pluginID: string = 'r18'
  /** 非 HTTP 源，baseUrl 仅作展示占位（实际连接信息来自 R18Config） */
  baseUrl: string = 'postgres://r18_db'
  name: string = 'R18 (PostgreSQL 镜像)'
  version: string = '1.0.0'

  isAvailable(dataInfo: { vid: string }): string | null {
    if (!dataInfo.vid) return 'VID is empty'
    // r18 是 DMM 离线镜像，覆盖标准番号；FC2 不在 DMM 体系，跳过
    if (/^FC2/i.test(dataInfo.vid)) return 'FC2 not in r18 mirror'
    return null
  }

  async getInfo(header: CrawlerHeader, dataInfo: { vid: string }): Promise<CrawlerResult> {
    const logs: string[] = []
    const vid = (dataInfo.vid || '').trim()
    const t0 = Date.now()
    const push = (m: string): void => { logs.push(m); logService.info('CrawlerR18', m) }
    push(`[开始] 刮削 VID=${vid}（r18 PostgreSQL 镜像）`)

    try {
      const db = getR18Database()
      if (!db) {
        push(`[跳过] R18 数据源未启用或未配置`)
        return { success: false, error: 'R18 data source disabled or not configured', logs, WebType: 'r18', DataCode: vid }
      }
      const repo = db.repository()
      const detail = await repo.getDetail(vid)
      if (!detail) {
        push(`[失败] r18 镜像中未找到 VID=${vid}`)
        return { success: false, error: `r18: 未找到 ${vid}`, logs, WebType: 'r18', DataCode: vid }
      }
      const cfg = getR18Config()
      const result = toCrawlerResult(detail, vid, cfg.Language)
      result.logs = logs
      result.StatusCode = 200
      push(`[成功] Title=${result.Title || '-'} 演员=${result.ActorNames?.length || 0} 耗时=${Date.now() - t0}ms`)
      return result
    } catch (e: any) {
      const dur = Date.now() - t0
      push(`[异常] ${dur}ms：${e?.message || String(e)}`)
      return { success: false, error: e?.message || String(e), logs, WebType: 'r18', DataCode: vid }
    }
  }
}

export const r18Plugin = new R18Plugin()
