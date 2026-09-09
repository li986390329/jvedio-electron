// 爬虫插件统一出口（index）—— 供 CrawlerService 注册
import { busPlugin } from './bus.plugin'
import { dbPlugin } from './db.plugin'
import { libraryPlugin } from './library.plugin'
import { fc2Plugin } from './fc2.plugin'
import { r18Plugin } from './r18.plugin'
import type { CrawlerPlugin } from '../services/crawler-service'

export const builtinPlugins: CrawlerPlugin[] = [busPlugin, dbPlugin, libraryPlugin, fc2Plugin, r18Plugin]

export { busPlugin, dbPlugin, libraryPlugin, fc2Plugin, r18Plugin }
