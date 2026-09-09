/**
 * r18.dev 离线镜像 —— 连接配置。
 *
 * 独立成文件、零依赖，供 `config-service`（持久化）与 `database`（连接）双向引用，
 * 不引入循环依赖，也不把 `pg` 拖进配置服务。
 */
export interface R18Config {
  /** 是否启用该数据源；关闭则刮削完全不走 r18 */
  Enabled: boolean
  Host: string
  Port: number
  User: string
  /** 明文密码（与 ProxyConfig.Password 不同，本地 PG 不做加密，配置文件同机存放） */
  Password: string
  Database: string
  /** 标题/简介语言偏好：ja 日文优先、en 仅英文 */
  Language: 'ja' | 'en'
  /**
   * autoFetch 时是否优先尝试 r18。
   * 离线库单次查询 ~4ms 且覆盖 190 万部，优先能极大降低对境外站点的依赖；
   * 若更看重 JavLibrary 的中文标题，可关掉让它退为兜底源。
   */
  PreferFirst: boolean
  /** 连接超时（毫秒） */
  ConnectTimeoutMs: number
  /** 单条 SQL 超时（毫秒），防止异常查询拖死刮削任务 */
  StatementTimeoutMs: number
}

export const R18_CONFIG_DEFAULT: R18Config = {
  Enabled: false,
  Host: 'localhost',
  Port: 5432,
  User: 'postgres',
  Password: '',
  Database: 'r18_db',
  Language: 'ja',
  PreferFirst: true,
  ConnectTimeoutMs: 5000,
  StatementTimeoutMs: 10000,
}
