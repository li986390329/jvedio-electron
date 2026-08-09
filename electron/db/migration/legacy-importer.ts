// 旧版数据检测与导入（zero-copy 优先）
// 来源：Upgrade/Jvedio4ToJvedio5.cs + 01-数据层迁移.md §B4
// 旧版路径：{InstallBase}/data/{Environment.UserName}/app_datas.sqlite

import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import log from 'electron-log'

export interface LegacyDBInfo {
  datasPath: string     // app_datas.sqlite 绝对路径
  configPath: string    // app_configs.sqlite 绝对路径（可能为空字符串，旧版可能只有 app_datas）
  username?: string     // 检测到的旧 UserName（用于子目录）
}

export interface LegacyImportResult {
  success: boolean
  message: string
  dataPath?: string
  configPath?: string
  mode?: 'reference' | 'copy'
}

export class LegacyImporter {
  /**
   * 检测旧版安装。搜索各系统下 Jvedio 经典数据目录。
   * 🔍 旧版实际 {Base} 是程序安装目录下 data/{UserName}；
   *    也兼容 %AppData%/Jvedio 里的便携模式。
   */
  static detect(): LegacyDBInfo | null {
    for (const dir of this.getSearchDirs()) {
      if (!dir || !fs.existsSync(dir)) continue
      const datasPath = path.join(dir, 'app_datas.sqlite')
      if (fs.existsSync(datasPath)) {
        const configPath = path.join(dir, 'app_configs.sqlite')
        log.info(`[LegacyImporter] detected at: ${dir}`)
        return {
          datasPath,
          configPath: fs.existsSync(configPath) ? configPath : '',
        }
      }
    }
    return null
  }

  /** 候选搜索路径列表（按优先级） */
  private static getSearchDirs(): string[] {
    const home = app.getPath('home')
    const appData = app.getPath('appData')
    const dirs: string[] = []
    switch (process.platform) {
      case 'win32': {
        const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
        // 典型：Program Files/Jvedio/data/{UserName}；便携版：程序同级 data/{UserName}
        // 启发：扫描 Program Files / D:\\ / 常用盘 + AppData
        dirs.push(
          path.join(appData, 'Jvedio', 'data'),
          path.join(localAppData, 'Jvedio', 'data'),
          path.join(appData, 'Jvedio'),      // 兼容便携包结构
          path.join(localAppData, 'Jvedio'),
          // 常见安装位置启发（按盘符猜）
          'C:\\Program Files\\Jvedio\\data',
          'C:\\Program Files (x86)\\Jvedio\\data',
          'D:\\Jvedio\\data',
          'D:\\Program Files\\Jvedio\\data',
        )
        // 检测所有盘符根目录下 /Jvedio/data
        for (const drive of ['C:', 'D:', 'E:', 'F:', 'G:']) {
          dirs.push(`${drive}\\Jvedio\\data`)
          dirs.push(`${drive}\\Jvedio`)
        }
        break
      }
      case 'darwin':
        dirs.push(
          path.join(home, 'Library', 'Application Support', 'Jvedio', 'data'),
          path.join(home, 'Library', 'Application Support', 'Jvedio'),
          path.join('/Applications', 'Jvedio.app', 'Contents', 'Resources', 'data'),
        )
        break
      default:
        dirs.push(
          path.join(home, '.config', 'Jvedio', 'data'),
          path.join(home, '.config', 'Jvedio'),
          path.join('/opt', 'Jvedio', 'data'),
          path.join('/usr', 'share', 'Jvedio', 'data'),
        )
    }
    // 附加：用户 home 下直接 Jvedio/data
    dirs.push(path.join(home, 'Jvedio', 'data'))
    dirs.push(path.join(home, 'Jvedio'))
    return dirs
  }

  /**
   * 方案A（推荐）：直接引用旧库——零拷贝，旧版和新版共享同一数据文件。
   * 返回实际使用的路径列表（上层配置到 app_configs 或直接用此路径打开）
   */
  static importByReference(info: LegacyDBInfo): LegacyImportResult {
    try {
      if (!fs.existsSync(info.datasPath)) {
        return { success: false, message: `datas DB not found: ${info.datasPath}` }
      }
      // 只需要返回路径即可；better-sqlite3 直接打开旧路径
      log.info(`[LegacyImporter] importByReference: datas=${info.datasPath}, config=${info.configPath}`)
      return {
        success: true,
        message: 'imported by reference (zero-copy)',
        dataPath: info.datasPath,
        configPath: info.configPath || undefined,
        mode: 'reference',
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      log.error('[LegacyImporter] importByReference error:', msg)
      return { success: false, message: msg }
    }
  }

  /**
   * 方案B：复制到新版 userData/data/（适合旧数据在移动盘/只读盘）
   */
  static importByCopy(info: LegacyDBInfo, targetDir: string): LegacyImportResult {
    try {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true })
      }
      const targetData = path.join(targetDir, 'app_datas.sqlite')
      fs.copyFileSync(info.datasPath, targetData)
      let targetConfig = ''
      if (info.configPath && fs.existsSync(info.configPath)) {
        targetConfig = path.join(targetDir, 'app_configs.sqlite')
        fs.copyFileSync(info.configPath, targetConfig)
      }
      log.info(`[LegacyImporter] importByCopy OK -> ${targetDir}`)
      return {
        success: true,
        message: 'imported by copy',
        dataPath: targetData,
        configPath: targetConfig || undefined,
        mode: 'copy',
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      log.error('[LegacyImporter] importByCopy error:', msg)
      return { success: false, message: msg }
    }
  }

  /** 复制旧版图片资源（BigPic/SmallPic/Actresses 等）到新目录 🔍 路径规则待核对 */
  static copyLegacyAssets(srcBase: string, dstBase: string): boolean {
    try {
      if (!fs.existsSync(srcBase)) return false
      if (!fs.existsSync(dstBase)) fs.mkdirSync(dstBase, { recursive: true })
      const subs = ['BigPic', 'SmallPic', 'ExtraPic', 'ScreenShot', 'Gif', 'Actresses']
      for (const sub of subs) {
        const s = path.join(srcBase, sub)
        const d = path.join(dstBase, sub)
        if (fs.existsSync(s)) copyRecursive(s, d)
      }
      return true
    } catch (e) {
      log.error('[LegacyImporter] copyLegacyAssets error:', e)
      return false
    }
  }

  /**
   * 统一导入入口（实例方法，供 IPC 调用）
   * 支持 copy / reference 两种模式；默认 copy（安全、不影响原文件）
   */
  async import(opts: {
    datasPath: string
    configsPath?: string
    mode?: 'copy' | 'reference'
    targetDir?: string
  }): Promise<LegacyImportResult> {
    const info: LegacyDBInfo = {
      datasPath: opts.datasPath,
      configPath: opts.configsPath || ''
    }
    if (!fs.existsSync(info.datasPath)) {
      return { success: false, message: `数据库不存在: ${info.datasPath}` }
    }
    const mode = opts.mode || 'copy'
    if (mode === 'reference') {
      return LegacyImporter.importByReference(info)
    }
    const targetDir = opts.targetDir || path.join(app.getPath('userData'), 'legacy-import')
    const result = LegacyImporter.importByCopy(info, targetDir)
    // 复制模式额外尝试复制资源目录（与 datas 同目录下的图片子目录）
    if (result.success && result.dataPath) {
      const srcAssets = path.dirname(info.datasPath)
      const dstAssets = path.dirname(result.dataPath)
      LegacyImporter.copyLegacyAssets(srcAssets, dstAssets)
    }
    return result
  }
}

/** 递归拷贝目录（simple，Node 16+ 可用 fs.cp，但兼容起见手写） */
function copyRecursive(src: string, dst: string): void {
  if (!fs.existsSync(dst)) fs.mkdirSync(dst, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name)
    const d = path.join(dst, entry.name)
    if (entry.isDirectory()) {
      copyRecursive(s, d)
    } else if (entry.isFile()) {
      // 已存在且大小一致则跳过
      if (fs.existsSync(d)) {
        const st = fs.statSync(s), dt = fs.statSync(d)
        if (st.size === dt.size) continue
      }
      fs.copyFileSync(s, d)
    }
  }
}

export default LegacyImporter
