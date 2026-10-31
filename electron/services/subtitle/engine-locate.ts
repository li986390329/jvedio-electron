// engine-locate.ts：whisper-cli / ggml 模型「在哪些目录里找、找没找到」
//
// 只回答位置问题，不负责下载与安装（那是 engine-zip / 字幕服务的事）。

import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { ConfigService } from '../config-service'
import { logService } from '../log-service'

// ========== 引擎查找 ==========

/**
 * ASR 根目录：用户在设置里指定的那一层，引擎与模型都从它派生。
 * 例：填 D:\...\whisper  ->  引擎找 <root>/whisper-cli.exe（或 <root>/Release/）
 *                          模型找 <root>/models/
 * 留空才回落到内置默认目录。
 */
export function asrRoot(): string {
  try {
    const c = ConfigService.read('SubtitleConfig') as any
    const root = String(c?.AsrRoot || '').trim()
    return root && fs.existsSync(root) ? root : ''
  } catch { return '' }
}

/** 模型目录（用户指定 > AsrRoot/models > userData/models） */
export function asrModelDir(): string {
  try {
    const c = ConfigService.read('SubtitleConfig') as any
    const md = String(c?.AsrModelDir || '').trim()
    if (md) return md
    const root = asrRoot()
    if (root) return path.join(root, 'models')
  } catch { /* ignore */ }
  return path.join(app.getPath('userData'), 'models')
}

/** whisper-cli 引擎目录：自定义根目录优先，其次打包资源 / 开发目录 */
export function engineDirs(): string[] {
  const dirs: string[] = []
  const root = asrRoot()
  if (root) {
    dirs.push(root)
    dirs.push(path.join(root, 'Release'))
    dirs.push(path.join(root, 'bin'))
  }
  try {
    if (app.isPackaged) dirs.push(path.join(process.resourcesPath, 'asr'))
    else {
      dirs.push(path.join(process.cwd(), 'tools', 'asr'))
      dirs.push(path.join(process.cwd(), 'resources', 'asr'))
    }
    dirs.push(path.join(app.getPath('userData'), 'asr'))
  } catch { /* ignore */ }
  return Array.from(new Set(dirs.filter(Boolean)))
}

/** 模型搜索目录（用户指定 > AsrRoot 下一层 > 内置默认目录） */
export function modelSearchDirs(): string[] {
  const dirs: string[] = []
  try {
    const c = ConfigService.read('SubtitleConfig') as any
    const md = String(c?.AsrModelDir || '').trim()
    if (md) dirs.push(md)
    const root = asrRoot()
    if (root) {
      dirs.push(path.join(root, 'models'))
      dirs.push(root)
    }
  } catch { /* ignore */ }
  dirs.push(asrModelDir())
  dirs.push(path.join(app.getPath('userData'), 'models'))
  return Array.from(new Set(dirs.filter(Boolean)))
}

/**
 * 在目录（含一层子目录）里找 ggml 模型。
 * 用户常把模型直接丢进根目录，也可能放在 <root>/models/ 下，两种情况都要认。
 */
export function scanModelIn(root: string): string {
  const lookIn = (dir: string): string => {
    try {
      if (!fs.existsSync(dir)) return ''
      for (const f of fs.readdirSync(dir)) {
        if (/^ggml-.*\.bin$/i.test(f)) return path.join(dir, f)
      }
    } catch { /* ignore */ }
    return ''
  }
  const hit = lookIn(root)
  if (hit) return hit
  try {
    for (const d of fs.readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory()) continue
      const hit2 = lookIn(path.join(root, d.name))
      if (hit2) return hit2
    }
  } catch { /* ignore */ }
  return ''
}

// 注意：main.exe 是 whisper.cpp 的老版 CLI，命令行参数与新版不兼容（-wav 而非 -f），
// 这里只认 whisper-cli.exe，避免选中了旧版却报「参数错误」。
export const ASR_EXE_NAMES = ['whisper-cli.exe', 'whisper-cli']

/** 在既定目录里找 whisper-cli，返回 { exe, dir } */
export function locateEngine(): { exe: string; dir: string } {
  for (const dir of engineDirs()) {
    for (const name of ASR_EXE_NAMES) {
      const p = path.join(dir, name)
      if (fs.existsSync(p)) return { exe: p, dir }
    }
  }
  return { exe: '', dir: '' }
}
