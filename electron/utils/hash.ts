// 文件 Hash 算法，来源：
// - calcFileHash（FasterMd5）：single_db_video.sql:7-8 注释公式 MD5(Size + 前64字节 + 中段64字节 + 后64字节)
// - calcFullFileHash（TryGetFileMD5）：完整 MD5，游戏用（GameScan.cs:41）
// 🔍 待真实文件与旧版 metadata.Hash 比对验证

import fs from 'fs'
import crypto from 'crypto'

/**
 * 快速文件 Hash（视频去重主键）
 * 公式：MD5(Size.toString() + 前64字节 + 中段64字节(size/2附近) + 后64字节)
 * 🔍 拼接编码/字节偏移待用真实旧库验证
 */
export function calcFileHash(filePath: string): string {
  const stat = fs.statSync(filePath)
  const size = stat.size
  const fd = fs.openSync(filePath, 'r')
  try {
    // 64 * 3 = 192 字节 buffer
    const buf = Buffer.alloc(192)
    // 前 64
    fs.readSync(fd, buf, 0, 64, 0)
    // 中段 64（size/2 为中心，取 -32 偏移）
    const midOffset = Math.max(0, Math.floor(size / 2) - 32)
    fs.readSync(fd, buf, 64, 64, midOffset)
    // 后 64（末尾前 64）
    const tailOffset = Math.max(0, size - 64)
    fs.readSync(fd, buf, 128, 64, tailOffset)
    return crypto.createHash('md5').update(size.toString() + buf.toString('binary'), 'binary').digest('hex')
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * 完整文件 MD5（游戏文件用）
 * 🔍 大文件可能内存不够，生产环境改用流式分块
 */
export function calcFullFileHash(filePath: string): string {
  return crypto.createHash('md5').update(fs.readFileSync(filePath)).digest('hex')
}

/** Buffer MD5 */
export function md5Buffer(buf: Buffer): string {
  return crypto.createHash('md5').update(buf).digest('hex')
}

/** String MD5 */
export function md5String(str: string): string {
  return crypto.createHash('md5').update(str, 'utf8').digest('hex')
}
