// online-watch-window.ts：「在线片源 → 程序内观看」独立窗口（T2 闭环）——P1-2 自 services/ 归位 windows/
// ---------------------------------------------------------------
// 【2026-11-10 第二版：独立 BrowserWindow，取代 WebContentsView 浮层】
// 第一版把站点嵌进主窗口的 WebContentsView：原生合成层永远盖在 DOM 之上，
// 工具栏/关闭按钮的可见性依赖 bounds 同步与弹层检测一长串脆弱配合，
// 实测整条链一断用户就被网页「困住」——没有任何 UI 可返回（用户反馈）。
//
// 现在改为**独立观看窗口**：
//   · 系统标题栏自带关闭/最小化/拖动，「返回」天然成立，主窗口始终可用；
//   · 与主窗口完全解耦：无需 bounds IPC / 弹层检测 / attach-detect 生命周期；
//   · 单例窗口：重复点同一/另一站点 → 聚焦现有窗口并导航过去，不堆窗口。
//
// 站点内的「切换线路/备份播放」按钮多为 target=_blank：setWindowOpenHandler
// 拦下来在**同一窗口**里导航，闭环不弹系统浏览器。
import { BrowserWindow, session } from 'electron'
import { DESKTOP_UA, friendlyNetError } from '../services/javdb-view.service'
import { ONLINE_WATCH_PARTITION } from '../services/online-watch.const'
import { logService } from '../services/log-service'

const WATCH_ACTIONS = new Set(['back', 'forward', 'reload', 'stop'])

class OnlineWatchService {
  private win: BrowserWindow | null = null

  /** 当前窗口是否还活着 */
  private alive(): boolean {
    return !!this.win && !this.win.isDestroyed()
  }

  /**
   * 打开（或聚焦）观看窗口并加载目标地址。
   * 返回 ok:false 时渲染层应回退系统浏览器打开。
   */
  async open(url: string, name: string): Promise<{ ok: boolean; focused?: boolean; error?: string }> {
    const target = String(url || '').trim()
    if (!/^https?:\/\//i.test(target)) return { ok: false, error: '非法地址' }
    const title = `${name || '在线观看'} · 程序内观看`

    // 已有窗口：聚焦 + 导航（换站点/换线路是常态）
    if (this.alive()) {
      try {
        if (this.win!.isMinimized()) this.win!.restore()
        this.win!.show()
        this.win!.focus()
        this.win!.setTitle(title)
        if (this.win!.webContents.getURL() !== target) {
          await this.win!.webContents.loadURL(target)
        }
        return { ok: true, focused: true }
      } catch (e: any) {
        const msg = String(e?.message || e || '')
        if (/ERR_ABORTED|\(-3\)/i.test(msg)) return { ok: true, focused: true }
        logService.warn('OnlineWatch', `复用窗口导航失败：${msg}`)
        // 导航失败不换窗口，交给站点错误页/用户刷新
        return { ok: true, focused: true }
      }
    }

    // 独立 partition 有独立证书校验器：HttpClient 的 ignoreCert 只作用于 defaultSession，
    // 看片站/代理 MITM 证书在本会话会报 net_error -101（ERR_CERT_AUTHORITY_INVALID），
    // 表现就是控制台成片 handshake failed。与爬虫默认 IgnoreCertVal=true 保持一致。
    try {
      session.fromPartition(ONLINE_WATCH_PARTITION).setCertificateVerifyProc((_req: any, cb: (r: number) => void) => {
        try { cb(0) } catch { /* ignore */ }
      })
    } catch (e: any) {
      logService.warn('OnlineWatch', `设置证书校验忽略失败：${e?.message || e}`)
    }

    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 720,
      minHeight: 480,
      title,
      autoHideMenuBar: true,
      backgroundColor: '#141418',
      webPreferences: {
        // 独立持久化会话：记住站点年龄确认/播放器偏好，跨重启保留
        partition: ONLINE_WATCH_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        // 观看站的播放器脚本普遍跨域拉流，与 JavDB 视图一致放开
        webSecurity: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    })

    this.win = win
    try { win.webContents.setUserAgent(DESKTOP_UA) } catch { /* ignore */ }
    this.bindEvents(win, title)

    try {
      await win.loadURL(target)
      return { ok: true }
    } catch (e: any) {
      const msg = String(e?.message || e || '')
      // 【用户主动关闭窗口】loadURL 会以 "Object has been destroyed" / ERR_ABORTED
      // reject —— 窗口已被用户关掉就按成功返回，绝不触发渲染层的浏览器回退，
      // 否则用户关掉观看窗口后系统浏览器又把同一网址打开一遍
      if (win.isDestroyed() || /ERR_ABORTED|\(-3\)|has been destroyed/i.test(msg)) {
        if (this.win === win) this.win = null
        return { ok: true }
      }
      // 【选了「程序内」就只程序内】加载失败不销毁窗口 —— Chromium 会在窗口里
      // 显示自带的网络错误页（可重试），比闪一下就关 + 自动跳浏览器更符合预期。
      // 渲染层拿到 ok:true 后不再做任何浏览器回退。
      logService.warn('OnlineWatch', `首屏加载失败（窗口保留显示错误页）${target}：${msg}`)
      return { ok: true }
    }
  }

  /** 应用退出时由 main.ts 调用，避免残留观看窗口拖慢退出 */
  destroy(): void {
    const w = this.win
    this.win = null
    if (!w) return
    try { if (!w.isDestroyed()) w.close() } catch { /* ignore */ }
  }

  private bindEvents(win: BrowserWindow, defaultTitle: string): void {
    const wc = win.webContents
    // 页面标题跟随（站点播放页常有自己的标题，帮用户识别当前页面）
    wc.on('page-title-updated', (_e, title) => {
      try { win.setTitle(`${defaultTitle} — ${title}`.slice(0, 120)) } catch { /* ignore */ }
    })
    wc.on('did-fail-load', (_e, code: number, _desc: string, _url: string, isMainFrame: boolean) => {
      if (!isMainFrame || code === -3 || code === 0) return
      logService.warn('OnlineWatch', `页面加载失败：${friendlyNetError(code)}（code=${code}）`)
    })
    wc.on('render-process-gone', () => {
      logService.warn('OnlineWatch', '观看窗口渲染进程崩溃')
    })

    // 【悬浮返回按钮】观看窗口没有工具栏，站点广告/链跳把页面转走后用户无法返回
    //（用户实测反馈）。dom-ready 时注入一个固定左上角的小返回钮：history.back()。
    // executeJavaScript 不受站点 CSP 限制；窗口刷新后 dom-ready 重新触发会再次注入。
    wc.on('dom-ready', () => {
      wc.executeJavaScript(`(() => {
        try {
          if (window.__jvedioBackBtn) return;
          const b = document.createElement('div');
          b.style.cssText = 'position:fixed;left:10px;top:10px;z-index:2147483647;width:34px;height:34px;'
            + 'border-radius:50%;background:rgba(20,20,24,.72);color:#fff;display:flex;align-items:center;'
            + 'justify-content:center;font-size:18px;cursor:pointer;user-select:none;opacity:.3;transition:opacity .15s;';
          b.textContent = '\\u2190';
          b.title = '\\u8fd4\\u56de\\u4e0a\\u4e00\\u9875';
          b.addEventListener('mouseenter', () => { b.style.opacity = '1' });
          b.addEventListener('mouseleave', () => { b.style.opacity = '.3' });
          b.addEventListener('click', () => { if (history.length > 1) history.back() });
          (document.body || document.documentElement).appendChild(b);
          window.__jvedioBackBtn = true;
        } catch (e) { /* 注入失败不影响站点页面 */ }
      })()`).catch(() => { /* ignore */ })
    })

    // 【2026-11-12 修正】新开/弹窗一律拒绝，且**不再在当前窗口里导航**——
    // 之前「deny + loadURL」会把用户正在看的页面顶掉（点站内链接被转走回不来）。
    // 当前页保持不动；被站点 location.href 跳走时用上面注入的返回按钮回去。
    wc.setWindowOpenHandler(({ url }) => {
      logService.debug('OnlineWatch', `拦截新窗口（拒绝）：${url}`)
      return { action: 'deny' }
    })

    // 下载类链接（部分站点把资源挂成 download 属性）交给系统下载管理器
    wc.session.on('will-download', (_e, item) => {
      logService.info('OnlineWatch', `站点发起下载：${item.getFilename()}`)
    })

    win.on('closed', () => { this.win = null })
  }
}

export const onlineWatchService = new OnlineWatchService()
