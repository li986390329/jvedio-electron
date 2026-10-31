// subtitle-config.ts：ASR 与字幕相关的配置读取
//
// 分出来的直接原因：`cfg()` 同时被流水线（whisper 要 exe / 模型）和翻译后端（在线翻译要 API key）使用。
// 原先它是服务文件的私有函数，翻译那一搬走就会变成「配置在 A、用配置在 B」的反向依赖 ——
// 所以把配置读取收成一处，两边各自 import。

import * as fs from 'fs'
import { ConfigService } from '../config-service'
import {
  locateEngine, modelSearchDirs, scanModelIn, asrModelDir,
} from './engine-locate'
import { scanLooseEngine } from './engine-gpu'

// ========== 配置读取 ==========

export function cfg() {
  return ConfigService.read('SubtitleConfig')
}

/** 解析 whisper-cli 路径：优先配置，其次随包 resources/asr，最后兜底扫描用户实际位置 */
export function resolveAsrExe(): string {
  const c = cfg() as any
  if (c?.AsrExePath && fs.existsSync(c.AsrExePath)) return c.AsrExePath
  try {
    // 既定 places：resources/asr、tools/asr、userData/asr
    const eng = locateEngine()
    if (eng.exe) return eng.exe
    // 兜底：项目里 / Release 目录 / Downloads 下已下好的包
    const loose = scanLooseEngine()
    if (loose.exe) return loose.exe
  } catch { /* ignore */ }
  return ''
}

/** 解析模型路径：优先精确路径，其次设置里配的目录 / ASR 根目录，最后内置默认目录 */
export function resolveAsrModel(): string {
  const c = cfg() as any
  if (c?.AsrModelPath && fs.existsSync(c.AsrModelPath)) return c.AsrModelPath
  try {
    for (const d of modelSearchDirs()) {
      const hit = scanModelIn(d)
      if (hit) return hit
    }
  } catch { /* ignore */ }
  return ''
}

/** 模型目录（供「把模型放到这里」提示用；用户配过就以用户为准） */
export function modelDir(): string {
  return asrModelDir()
}
