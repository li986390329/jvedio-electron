// subtitle-translate.ts：翻译后端（外部命令 + 三个在线接口）
//
// 对外三个入口：
//   translateSegments()  带时间轴的分段翻译（转写完的 SRT 走这条，保留时间轴）
//   translateOnline()    在线接口，按行翻译（已有外挂字幕 → 中文走这条）
//   translateByCommand() 调用外部命令（如 argos-translate 包装脚本），按行翻译
//
// 为什么分出来：这 290 行与「转写」无关，放在一起时
// 「改一个在线接口的重试次数」要在 ASR 那 130 行里翻。

import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { HttpClient } from '../../utils/http-client'
import { runShell } from '../../utils/process-runner'
import { logService } from '../log-service'
import { cfg } from './subtitle-config'
import type { SubSegment } from './subtitle-format'

// ========== 翻译后端 ==========

/**
 * 用外部命令批量翻译。
 * 约定：待译文本按行写入 {in}，程序把译文按行写入 {out}，行数需一致。
 */
export async function translateByCommand(
  lines: string[],
  onProgress?: (done: number, total: number) => void,
): Promise<string[]> {
  const c = cfg() as any
  const tpl = String(c?.TranslateCommand || '').trim()
  if (!tpl) throw new Error('未配置翻译命令')
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jvsub-'))
  const inFile = path.join(tmpDir, 'in.txt')
  const outFile = path.join(tmpDir, 'out.txt')
  fs.writeFileSync(inFile, lines.join('\n'), 'utf8')
  const cmd = tpl.replace(/\{in\}/g, `"${inFile}"`).replace(/\{out\}/g, `"${outFile}"`)
  try {
    // 为什么必须用 shell  exec（连副本一起见 utils/process-runner.runShell 的注释）：
    // cmd 在 `/c` 之后若以双引号开头会剥掉第一对引号，
    // 于是 `"C:\...\python.exe" "tr.py" --in ...` 会被解析错，报「不是内部或外部命令」。
    // exec 内部按 `cmd /d /s /c "<整串引号包住>"` 调用才安全；实测 spawn 两种写法都失败。
    // 代价是 stderr 拿不到流式进度，只能等结束后再回放 tr.py 打出的 [jvedio-progress]。
    let res: { stderr: string }
    try {
      res = await runShell(cmd, { timeoutMs: 40 * 60 * 1000 })
    } catch (e: any) {
      // 失败时优先把子进程自己打的原因透出去（原实现就是这个口径）
      throw new Error(String(e?.stderr || '').trim() || String(e?.message || e))
    }
    const stderrLog = res.stderr
    // 回放 tr.py 打出的进度，让任务面板能显示翻译走到哪了
    for (const line of stderrLog.split(/\r?\n/)) {
      const m = /\[jvedio-progress\]\s*(\d+)\s*\/\s*(\d+)/.exec(line.trim())
      if (m) onProgress?.(parseInt(m[1], 10), parseInt(m[2], 10) || lines.length)
    }
    if (!fs.existsSync(outFile)) throw new Error('翻译命令未产出输出文件')
    const out = fs.readFileSync(outFile, 'utf8').split('\n')
    // 行数对不上时用原文兜底，保证字幕不缺行
    return lines.map((src, i) => (out[i] !== undefined && String(out[i]).trim() ? String(out[i]).trim() : src))
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

// ========== 在线翻译后端 ==========

/**
 * 在线翻译的请求出口。
 * 统一走 HttpClient：它同样基于 Electron 网络栈（跟随系统/会话代理、浏览器级 TLS
 * 指纹），另外还带重试、超时、重定向与统一日志。以前这里有一份自写的 net.request
 * 封装，把这几样又实现了一遍，且缺重试 —— 翻译端点偶发 5xx 就直接失败。
 */
function httpsText(opts: {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}): Promise<{ status: number; text: string }> {
  return HttpClient.post(opts.url, opts.body || '', {
    headers: opts.headers,
    timeout: Math.ceil((opts.timeoutMs || 20_000) / 1000),
    // 翻译端点是免费公开接口，重试 1 次即可；失败要尽快反馈给用户而不是堆积重试
    retries: 1,
  }).then(r => ({ status: r.status, text: r.data }))
}

/**
 * MyMemory 免费端点：单条上限 500 字符（GET 超长还会直接 414）。
 * 额度按字符算：匿名每天 5000 字符，填了 'de' 邮箱（见 TranslateOnlineEmail）
 * 每天 5 万字符 —— 一部几千行的片子匿名必然撞额度，所以那个输入框值得填。
 * 实测本机并发 8 约 14 条/秒、并发 16 约 28 条/秒，质量明显好于离线小模型，
 * 而且**不用装任何东西、不占 CPU/GPU**。
 */
async function translateMyMemory(text: string, email?: string): Promise<string> {
  const params = new URLSearchParams()
  params.set('q', text)
  params.set('langpair', 'ja|zh-CN')
  if (email) params.set('de', email)
  const r = await httpsText({
    url: 'https://api.mymemory.translated.net/get',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    timeoutMs: 20_000,
  })
  if (r.status !== 200) throw new Error(`MyMemory 返回 HTTP ${r.status}`)
  let j: any
  try { j = JSON.parse(r.text) } catch { throw new Error(`MyMemory 返回了非 JSON：${r.text.slice(0, 120)}`) }

  // 关键：额度用尽/被拒时 MyMemory 的 HTTP 仍然是 200，真正的结论在 responseStatus
  // 与 quotaFinished 里。以前只取 translatedText，于是拿到「原样退回的日文」或
  // 警告文案，最后写出一份名为中文、实为日文的假文件。这里必须逐个判掉。
  const status = Number(j?.responseStatus)
  if (status && status !== 200) {
    const why = String(j?.responseDetails || j?.responseData?.translatedText || '')
    throw new Error(`MyMemory 拒绝翻译（responseStatus=${status}）${why ? '：' + why.slice(0, 120) : ''}`)
  }
  if (j?.quotaFinished === true) throw new Error('MyMemory 今日额度已用尽')

  const t = String(j?.responseData?.translatedText || '')
  if (!t) throw new Error(String(j?.responseDetails || 'MyMemory 未返回结果'))
  if (/QUERY LENGTH LIMIT|MYMEMORY WARNING|ALL AVAILABLE FREE TRANSLATIONS/i.test(t)) {
    throw new Error(t.slice(0, 120))
  }
  // 日→中 译文不该和原文一模一样；原样返回基本等于"没翻"，按失败处理
  if (t.trim() === text.trim()) throw new Error('MyMemory 原样返回了日文（多半是额度用尽）')
  return t.trim()
}

/**
 * Google 免费端点（client=gtx）。质量公认最好，但国内直连基本不通，
 * 需要系统代理。一次能吃下多行（用 \n 分隔）以减少请求数。
 */
async function translateGoogle(texts: string[]): Promise<string> {
  const q = encodeURIComponent(texts.join('\n'))
  const r = await httpsText({
    url: `https://translate.googleapis.com/translate_a/single?client=gtx&sl=ja&tl=zh-CN&dt=t&q=${q}`,
    timeoutMs: 20_000,
  })
  if (r.status !== 200) throw new Error(`Google 翻译返回 HTTP ${r.status}（多半是无代理直连不通）`)
  let j: any
  try { j = JSON.parse(r.text) } catch { throw new Error(`Google 翻译返回了非 JSON：${r.text.slice(0, 120)}`) }
  const segs: any[] = Array.isArray(j?.[0]) ? j[0] : []
  const merged = segs.map(s => String(s?.[0] ?? '')).filter(Boolean).join('\n')
  if (!merged) throw new Error('Google 翻译未返回内容')
  return merged
}

/** LibreTranslate 兼容实例（自建或第三方），需要 apiKey */
async function translateLibre(text: string, endpoint: string, apiKey?: string): Promise<string> {
  const r = await httpsText({
    url: endpoint || 'https://libretranslate.com/translate',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: text, source: 'ja', target: 'zh', api_key: apiKey || '' }),
    timeoutMs: 30_000,
  })
  if (r.status !== 200) throw new Error(`LibreTranslate 返回 HTTP ${r.status}`)
  let j: any
  try { j = JSON.parse(r.text) } catch { throw new Error(`LibreTranslate 返回了非 JSON：${r.text.slice(0, 120)}`) }
  const t = String(j?.translatedText || '')
  if (!t) throw new Error('LibreTranslate 未返回结果')
  return t
}

/** 按 n 路并发跑 tasks，保持返回顺序与输入一致 */
async function poolMap<T>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const i = idx++
      if (i >= items.length) return
      try { await task(items[i]) } catch { /* 具体处理交给调用方 */ }
    }
  })
  await Promise.all(workers)
}

/**
 * 在线翻译主入口。
 * 与离线后端的差别：不占 CPU/GPU，靠并发取胜，但受网络与免费额度限制，
 * 而且翻译质量通常好于离线小模型（尤其是 MyMemory 的机器翻译）。
 */
export async function translateOnline(
  lines: string[],
  onProgress?: (done: number, total: number) => void,
): Promise<string[]> {
  const c = cfg() as any
  const provider = String(c?.TranslateOnlineProvider || 'mymemory').toLowerCase()
  const email = String(c?.TranslateOnlineEmail || '').trim() || undefined
  const endpoint = String(c?.TranslateOnlineEndpoint || '').trim()
  const apiKey = String(c?.TranslateOnlineKey || '').trim() || undefined
  const concurrency = Math.max(1, Math.min(16, Number(c?.TranslateOnlineConcurrency || 8) || 8))

  const out: string[] = new Array(lines.length).fill('')
  // 一次请求能带多少字。MyMemory 上限 500；Google 可以整段多行一起送。
  const CHUNK = provider === 'google' ? 2000 : 450
  const units: { i: number; text: string }[] = []
  lines.forEach((ln, i) => {
    if (!ln.trim()) { out[i] = ln; return }
    // 超长行切成多段分别请求，避免服务端直接拒掉整行
    for (let off = 0; off < ln.length; off += CHUNK) {
      units.push({ i, text: ln.slice(off, off + CHUNK) })
    }
  })
  const total = units.length
  let done = 0
  let failed = 0
  let firstErr = ''
  onProgress?.(0, total)

  // 额度预检：MyMemory 按字符计费，整部片子（几千行）必撞额度。
  // 与其烧掉几千个请求、最后写出一份全是日文的假文件，不如一开始就讲清楚。
  if (provider === 'mymemory') {
    const chars = units.reduce((n, u) => n + u.text.length, 0)
    const limit = email ? 50_000 : 5_000
    if (chars > limit) {
      throw new Error(
        `MyMemory 免费额度不够：这次要翻约 ${chars} 字符，` +
        `${email ? '填了邮箱每天上限也只有 5 万字符' : '匿名每天只有 5000 字符'}。` +
        `在线免费接口只够翻短字幕；整部片子请改用「离线（本机翻译）」后端。`,
      )
    }
  }

  await poolMap(units, concurrency, async (u) => {
    let value = ''
    let err = ''
    // 免费接口偶发抽风，重试一次比整批失败强
    for (let attempt = 0; attempt < 2 && !value; attempt++) {
      try {
        if (provider === 'google') {
          value = await translateGoogle([u.text])
        } else if (provider === 'libretranslate' || provider === 'libre') {
          value = await translateLibre(u.text, endpoint, apiKey)
        } else {
          value = await translateMyMemory(u.text, email)
        }
      } catch (e: any) {
        err = String(e?.message || e)
      }
    }
    if (value) {
      out[u.i] = value
    } else {
      // 失败的段落保留日文原文以免缺行，但要记账：
      // 大面积失败必须整体报错，否则会写出「看似成功、实则全是日文」的文件。
      failed++
      if (!firstErr) firstErr = err
      out[u.i] = u.text
    }
    done++
    onProgress?.(done, total)
  })

  if (total > 0 && failed / total >= 0.5) {
    throw new Error(
      `在线翻译失败 ${failed}/${total} 条，已中止（没有生成中文文件）。首个错误：${firstErr || '未知'}。` +
      `常见原因是当日额度用尽或网络不通；整部片子建议改用「离线（本机翻译）」。`,
    )
  }
  if (failed > 0) {
    logService.warn('Subtitle', `在线翻译有 ${failed}/${total} 条失败，这些行保留日文原文`)
  }

  return out
}

export async function translateSegments(
  segs: SubSegment[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ segs: SubSegment[]; translated: boolean }> {
  const c = cfg() as any
  const backend = String(c?.TranslateBackend || 'none')
  if (backend === 'none' || !segs.length) return { segs, translated: false }
  if (backend === 'online') {
    const lines = segs.map(s => s.text.replace(/\n/g, ' '))
    try {
      const out = await translateOnline(lines, onProgress)
      return { segs: segs.map((s, i) => ({ ...s, text: out[i] ?? s.text })), translated: true }
    } catch (e: any) {
      logService.warn('Subtitle', `在线翻译失败，保留原文：${e?.message || e}`)
      return { segs, translated: false }
    }
  }
  if (backend === 'command' || backend === 'nllb') {
    const lines = segs.map(s => s.text.replace(/\n/g, ' '))
    let out: string[]
    try {
      out = await translateByCommand(lines, onProgress)
    } catch (e: any) {
      // 翻译失败不致命：保留日语原文，让字幕仍可用。
      // 但要把「命令本身没跑通」和「只是没装依赖」分开说，否则用户只能看到一句保留原文。
      const detail = String(e?.message || e)
      logService.warn('Subtitle', `翻译失败，保留原文：${detail}`)
      if (/argos|argostranslate|ModuleNotFoundError|No module named/i.test(detail)) {
        throw new Error(`翻译后端未就绪（argos 缺失）。请先执行：\n  pip install argostranslate\n  argospm install translate-ja_zh\n\n${detail}`)
      }
      if (/超时|timeout|ETIMEDOUT/i.test(detail)) {
        throw new Error(`翻译超时（${lines.length} 条）。离线翻译很慢，可先只跑 ASR 出日语字幕，或把翻译拆成小批次。\n${detail}`)
      }
      return { segs, translated: false }
    }
    return { segs: segs.map((s, i) => ({ ...s, text: out[i] ?? s.text })), translated: true }
  }
  return { segs, translated: false }
}

