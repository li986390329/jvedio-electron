// engine-zip.ts：只依赖 node 内置 zlib 的最小 zip 提取 + 从官方预编译包安装引擎
//
// 为什么不用第三方解压库：我们只需要「挑出 whisper-cli.exe 和几个 dll」，
// 引一整个 unzip 实现换来的只是多一份要跟版本维护的依赖。

import * as fs from 'fs'
import * as path from 'path'
import { inflateRawSync } from 'zlib'
import { app } from 'electron'
import { logService } from '../log-service'
import { ConfigService } from '../config-service'
import { asrRoot, locateEngine } from './engine-locate'

// ========== 最小 zip 提取 ==========

interface ZipEntry {
  name: string
  method: number
  csize: number
  usize: number
  offset: number
}

/** 从 EOCD 中心目录里遍历出条目 */
function readZipEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 文件')

  const count = buf.readUInt16LE(eocd + 10)
  let ptr = buf.readUInt32LE(eocd + 16)
  const out: ZipEntry[] = []
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break
    const method = buf.readUInt16LE(ptr + 10)
    const csize = buf.readUInt32LE(ptr + 20)
    const usize = buf.readUInt32LE(ptr + 24)
    const nameLen = buf.readUInt16LE(ptr + 28)
    const extraLen = buf.readUInt16LE(ptr + 30)
    const commentLen = buf.readUInt16LE(ptr + 32)
    const localOff = buf.readUInt32LE(ptr + 42)
    const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen)
    out.push({ name, method, csize, usize, offset: localOff })
    ptr += 46 + nameLen + extraLen + commentLen
  }
  return out
}

/**
 * 从 zip 里挑出需要的文件解到 destDir（扁平存放，丢掉 Release/ 前缀）。
 * want: 文件名白名单，命中即提取。
 */
export function extractZipEntries(zipPath: string, destDir: string, want: (name: string) => boolean): string[] {
  const buf = fs.readFileSync(zipPath)
  const entries = readZipEntries(buf)
  fs.mkdirSync(destDir, { recursive: true })
  const written: string[] = []

  for (const e of entries) {
    const flat = e.name.split('/').pop() || e.name
    if (!want(flat)) continue

    // 跳到本地文件头到数据区
    const nameLen = buf.readUInt16LE(e.offset + 26)
    const extraLen = buf.readUInt16LE(e.offset + 28)
    const dataStart = e.offset + 30 + nameLen + extraLen
    const comp = buf.subarray(dataStart, dataStart + e.csize)

    let raw: Buffer
    try {
      raw = e.method === 8 ? inflateRawSync(comp) : comp
    } catch {
      logService.warn('SubtitleEngine', `跳过损坏条目 ${e.name}`)
      continue
    }

    // 目录符号结尾的是纯目录，跳过
    if (e.name.endsWith('/')) continue

    const dest = path.join(destDir, flat)
    fs.writeFileSync(dest, raw)
    written.push(dest)
  }
  return written
}

// ========== 从 zip 安装引擎 ==========

/** whisper 预编译包里必须一起带的依赖（缺一个就起不来） */
function isEngineFile(name: string): boolean {
  return /^(whisper-cli\.exe|main\.exe|ggml\.dll|llama\.dll|SDL2\.dll|ggml-cpu-.*\.dll)$/i.test(name)
}

export interface InstallResult {
  ok: boolean
  exe: string
  dir: string
  extracted: string[]
  message: string
}

/** 最近一次落位的目录，供「在资源管理器中显示」用（scanned 场景拿不到） */
let lastEngineDir = ''

/**
 * 把 zip 里的 whisper-cli 及依赖解到 userData/asr，并写进配置。
 */
export function installEngineFromZip(zipPath: string): InstallResult {
  const dir = path.join(app.getPath('userData'), 'asr')
  lastEngineDir = dir
  try {
    const written = extractZipEntries(zipPath, dir, isEngineFile)
    const exe = path.join(dir, 'whisper-cli.exe')
    if (!fs.existsSync(exe)) {
      return {
        ok: false, exe: '', dir, extracted: written,
        message: '这个包里没有 whisper-cli.exe。请下载 whisper.cpp releases 里的 whisper-bin-x64.zip（Windows 预编译包）',
      }
    }
    const used = exe
    // 固化路径，避免以后扫描抖动
    try { ConfigService.set('SubtitleConfig.AsrExePath', used) } catch { /* ignore */ }
    logService.info('SubtitleEngine', `[install] 从 ${zipPath} 解出 ${written.length} 个文件 -> ${dir}`)
    return { ok: true, exe: used, dir, extracted: written, message: `已就绪：${written.length} 个文件` }
  } catch (e: any) {
    return { ok: false, exe: '', dir, extracted: [], message: String(e?.message || e) }
  }
}

/** 上次「从 zip 安装」落到的目录（体检里用它兜底展示引擎位置） */
export function lastInstalledEngineDir(): string {
  return lastEngineDir
}
