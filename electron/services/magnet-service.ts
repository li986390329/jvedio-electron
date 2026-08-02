// MagnetService：仅复制磁力链到剪贴板（无下载器，关键修正）
// 来源：Window_Details.xaml.cs:1035-1059
import { clipboard } from 'electron'

export interface ParsedMagnet {
  hash: string
  name?: string
  trackers: string[]
  size?: number
  raw: string
}

export class MagnetService {
  copyToClipboard(magnetLink: string): boolean {
    if (!magnetLink || !/^magnet:\?/i.test(magnetLink.trim())) return false
    try {
      clipboard.writeText(magnetLink.trim())
      return true
    } catch {
      return false
    }
  }

  parseMagnet(link: string): ParsedMagnet {
    const result: ParsedMagnet = {
      hash: '', name: undefined, trackers: [], size: undefined, raw: link
    }
    try {
      const u = new URL(link)
      const params = u.searchParams
      const xt = params.get('xt') || ''
      const m = xt.match(/btih:([A-Fa-f0-9]{32,64})/)
      if (m) result.hash = m[1].toLowerCase()
      const dn = params.get('dn')
      if (dn) result.name = decodeURIComponent(dn)
      const xl = params.get('xl')
      if (xl && /^\d+$/.test(xl)) result.size = parseInt(xl, 10)
      result.trackers = params.getAll('tr').map(t => decodeURIComponent(t))
    } catch {}
    return result
  }

  openInDefaultClient(_link: string): boolean {
    // 旧版未实现打开下载器，只返回 false 保留接口
    return false
  }
}

export const magnetService = new MagnetService()
