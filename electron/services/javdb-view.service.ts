/* ============================================================
   JavDbViewService - 发现栏目「JavDB」内嵌网页（WebContentsView 版）
   ============================================================

   【为什么废弃 <webview>】
   <webview> 的所有方法调用都走 Electron 内建的 GUEST_VIEW_MANAGER_CALL 通道，
   该 handler 内部返回的 Promise 在导航被 stop()/新导航顶替时以 ERR_ABORTED(-3)
   reject，Electron 会**在主进程**打印：
     Error occurred in handler for 'GUEST_VIEW_MANAGER_CALL': ERR_ABORTED (-3)
   渲染层再怎么 catch 都拦不住（日志不在渲染层产生），于是一直有噪音报错。
   而且 <webview> 是 DOM 元素，guest 无响应时会拖住整个页面，逼得之前不得不
   自研「30s 看门狗 + 自动重载 + 恢复计数」来兜。

   【现在】视图由**主进程**持有（Electron 官方的 WebContentsView）：
   - 渲染层只发指令（attach / bounds / visible / load / command），
     GUEST_VIEW_MANAGER_CALL 这条通道整体消失；
   - bounds 由渲染层按宿主元素矩形同步，视图是独立合成层，
     页面卡死也不会拖住主渲染线程，看门狗/自动恢复整套可以删掉。

   本文件两块：
   1. JavDbSessionService —— 会话准备（幂等）：独立 partition 会话、代理、UA、Cookie；
   2. JavDbViewService    —— 视图生命周期：attach/detach、bounds、导航与历史、事件推送。
   ============================================================ */
import { session, WebContentsView } from 'electron';
import type { BrowserWindow, Rectangle } from 'electron';
import { configService } from './config-service';
import { logService } from './log-service';
import { javdbPreferredBase } from './javdb-address.service';

/** 配置里没配时的兜底域名 */
export const DEFAULT_JAVDB_URL = 'https://javdb580.com';

/** webview 的独立会话（persist 前缀让 Cookie/登录态落盘，重启保留） */
export const JAVDB_PARTITION = 'persist:javdb';

/** 站点常见伪装成爬虫/脚本环境会拦截，统一用桌面 Chrome UA */
export const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface JavDbConfig {
  url: string;
  cookies: string;
}

/** 从 Servers 配置里取 JavDB（pluginID='db'）的域名与 Cookie */
export function readJavDbConfig(): JavDbConfig {
  let url = '';
  let cookies = '';
  try {
    const servers = configService.read('Servers') as any[] | undefined;
    if (Array.isArray(servers)) {
      const hit = servers.find(s =>
        s && s.enabled !== false &&
        (s.pluginID === 'db' || /javdb/i.test(String(s.url || ''))));
      url = String(hit?.url || '').trim();
      cookies = String(hit?.cookies || '').trim();
    }
  } catch { /* 配置不可用时走默认值 */ }
  // 用户没配地址时跟随独立发现模块的最新域名（未预热完成前等于 DEFAULT_JAVDB_URL）。
  if (!/^https?:\/\//i.test(url)) url = javdbPreferredBase();
  return { url: url.replace(/\/+$/, ''), cookies };
}

/** "a=1; b=2; Path=/; Domain=x" → [{name:'a',value:'1'},{name:'b',value:'2'}] */
function parseCookieString(raw: string): { name: string; value: string }[] {
  if (!raw) return [];
  const skip = /^(path|domain|expires|max-age|secure|httponly|samesite|priority)$/i;
  const out: { name: string; value: string }[] = [];
  for (const part of raw.split(';')) {
    const pair = part.trim();
    if (!pair) continue;
    const i = pair.indexOf('=');
    if (i <= 0) continue;
    const name = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    if (!name || skip.test(name)) continue;
    out.push({ name, value });
  }
  return out;
}

/** 常见网络错误码 → 中文 */
export function friendlyNetError(code: number): string {
  const map: Record<number, string> = {
    [-7]: '连接超时（ERR_CONNECTION_TIMED_OUT）——网络不通或需要代理',
    [-21]: '网络已断开（ERR_INTERNET_DISCONNECTED）',
    [-100]: '连接被关闭（ERR_CONNECTION_CLOSED）',
    [-101]: '连接被重置（ERR_CONNECTION_RESET）——直连被墙时常见，请检查代理',
    [-102]: '服务器拒绝（ERR_CONNECTION_REFUSED）——域名可能已失效',
    [-105]: '域名无法解析（ERR_NAME_NOT_RESOLVED）——DNS 失败或域名已失效',
    [-106]: '无法连接到网络（ERR_INTERNET_DISCONNECTED）',
    [-109]: '地址不可达（ERR_ADDRESS_UNREACHABLE）',
    [-118]: '连接超时（ERR_CONNECTION_TIMED_OUT）',
    [-200]: '证书错误（ERR_CERT_…）——系统时间不对或被劫持',
    [-501]: '被安全策略拦截（ERR_INSECURE_RESPONSE）——证书无效',
  };
  return map[code] || `网络错误（code=${code}）`;
}

class JavDbSessionService {
  private ready: Promise<void> | null = null;

  /** 幂等准备会话：代理 / UA / Cookie。重复调用只会真正执行一次 */
  ensure(): Promise<void> {
    if (!this.ready) this.ready = this.doPrepare().catch(e => {
      this.ready = null; // 失败允许重试
      throw e;
    });
    return this.ready;
  }

  private async doPrepare(): Promise<void> {
    const ses = session.fromPartition(JAVDB_PARTITION);

    // 1. 代理：按 ProxyConfig 显式设置（0=direct 1=system 2=自定义）
    try {
      const cfg = configService.read('ProxyConfig') as any;
      const mode = cfg?.ProxyMode ?? 1;
      if (mode === 2 && cfg?.Server) {
        const type = cfg.ProxyType === 1 ? 'socks' : 'http';
        const port = cfg.Port || (type === 'socks' ? 1080 : 8080);
        await ses.setProxy({
          proxyRules: `${type}=${cfg.Server}:${port}`,
          proxyBypassRules: 'localhost,127.0.0.1',
        });
        logService.info('JavDbView', `[net] 代理已应用(自定义)：${type}=${cfg.Server}:${port}`);
      } else if (mode === 0) {
        await ses.setProxy({ mode: 'direct' });
        logService.info('JavDbView', '[net] 代理已应用：direct（ProxyMode=0）');
      } else {
        await ses.setProxy({ mode: 'system' });
        logService.info('JavDbView', '[net] 代理已应用：system');
      }
    } catch (e: any) {
      logService.warn('JavDbView', `[net] 代理配置失败：${e?.message || e}`);
    }

    // 2. UA：伪装桌面 Chrome
    try { ses.setUserAgent(DESKTOP_UA); } catch { /* ignore */ }

    // 3. Cookie：配置里的 + 成人确认 over18
    const cfg = readJavDbConfig();
    const items = parseCookieString(cfg.cookies);
    if (!items.some(i => /^over18$/i.test(i.name))) items.push({ name: 'over18', value: '1' });
    let okCount = 0;
    let skipCount = 0;
    for (const it of items) {
      const r = await this.putCookie(ses, cfg.url, it.name, it.value);
      if (r.ok) okCount++;
      else {
        skipCount++;
        logService.warn('JavDbView', `Cookie 注入失败 ${it.name}：${r.error}`);
      }
    }
    logService.info(
      'JavDbView',
      `Cookie 注入完成 ${okCount}/${items.length}${skipCount ? `（失败 ${skipCount}）` : ''} → ${cfg.url}`,
    );
  }

  /**
   * 写入单个 Cookie：先删后写。
   * 【坑】站点下发的会话 Cookie（_jdb_session / remember_me_token）是 HttpOnly 的，
   * Chromium 不允许「非 HTTP 来源」（cookies.set API）直接覆盖 HttpOnly cookie，
   * 会报 EXCLUDE_OVERWRITE_HTTP_ONLY —— 配置里的 Cookie 于是根本没生效，
   * 表现就是「注入了 4 个」但实际登录态还是旧的。先 remove 再 set 才能替换掉。
   */
  private async putCookie(
    ses: Electron.Session, url: string, name: string, value: string,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await ses.cookies.remove(url, name);
    } catch (e: any) {
      // 删不掉（原本就不存在 / 权限）不阻断：下面仍尝试写入
      logService.debug('JavDbView', `Cookie 清理跳过 ${name}：${e?.message || e}`);
    }
    try {
      await ses.cookies.set({ url, name, value, path: '/' });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  }

  /** 配置变化后（改域名/Cookie）调用，强制下次重新准备会话 */
  invalidate(): void {
    this.ready = null;
  }
}

export const javDbSessionService = new JavDbSessionService();

/* ============================================================
   视图服务：主进程持有 WebContentsView
   ============================================================ */

/** 允许的工具栏动作 */
export type JavDbViewAction = 'back' | 'forward' | 'reload' | 'stop';
const JAVDB_VIEW_ACTIONS: JavDbViewAction[] = ['back', 'forward', 'reload', 'stop'];

/** 是否已有协议头（javascript: / file: / magnet: …） */
function hasScheme(s: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(s);
}

/**
 * 导航用地址规范化。
 * - 裸域名（用户地址栏习惯直接粘 javdb580.com/v/xxx）→ 补 https
 * - 已有协议：只放行 http/https，其它（javascript:/file:/data:）一律返回空串拒绝
 *   【坑】早期版本是「不认识就补 https」，于是 javascript:alert(1) 会被拼成
 *   https://javascript:alert(1) 照样导航出去 —— 现在只认 http(s)。
 */
export function normalizeUrl(input: unknown): string {
  let u = String(input ?? '').trim();
  if (!u) return '';
  if (hasScheme(u)) return /^https?:\/\//i.test(u) ? u : '';
  return 'https://' + u.replace(/^\/+/, '');
}

/** 外部打开发用：任意已有协议原样放行（magnet:/mailto:），裸域名补 https */
export function toExternalUrl(input: unknown): string {
  let u = String(input ?? '').trim();
  if (!u) return '';
  return hasScheme(u) ? u : 'https://' + u.replace(/^\/+/, '');
}

/** 推给渲染层的视图事件类型 */
export type JavDbViewEventType =
  | 'loading'      // 开始加载
  | 'dom-ready'    // DOM 就绪（可交互，不等子资源）
  | 'loaded'       // 加载结束
  | 'navigate'     // 地址变化
  | 'fail'         // 加载失败
  | 'crash'        // 渲染进程崩溃
  | 'unresponsive' // 页面无响应
  | 'responsive';  // 页面恢复响应

export interface JavDbViewEvent {
  type: JavDbViewEventType;
  /** 当前地址（navigate / dom-ready 等） */
  url?: string;
  /** 已本地化的错误文案（fail / crash） */
  text?: string;
  /** 网络错误码（fail） */
  code?: number;
  canGoBack?: boolean;
  canGoForward?: boolean;
}

export interface JavDbNavState {
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
}

/**
 * 持有 JavDB 的 WebContentsView。
 *
 * 生命周期：attach（进 JavDB 标签页）→ bounds 跟随 → detach（切走标签页，视图保留）
 * → 再 attach（秒回，不重载）。整个过程中 GUEST_VIEW_MANAGER_CALL 不再被使用。
 */
class JavDbViewService {
  private view: WebContentsView | null = null;
  private win: BrowserWindow | null = null;
  private attached = false;
  private visible = false;
  private bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
  /** 已经加载过地址（避免每次 attach 都重载首页） */
  private loaded = false;

  // ==================== 生命周期 ====================

  /**
   * 挂到主窗口：幂等。首次会等会话准备（代理/UA/Cookie）完成后再加载首页，
   * 否则 Cookie 还没注入就导航，登录态会丢失。
   */
  async attach(win: BrowserWindow, bounds: Rectangle, homeUrl?: string): Promise<void> {
    if (this.win && this.win !== win) this.destroy();
    this.win = win;

    await javDbSessionService.ensure().catch(e => {
      logService.warn('JavDbView', `会话准备失败（继续加载）：${e?.message || e}`);
    });

    const view = this.ensureView(win);
    this.setBounds(bounds);
    if (!this.attached) {
      try { win.contentView.addChildView(view); this.attached = true; } catch (e: any) {
        logService.warn('JavDbView', `挂载视图失败：${e?.message || e}`);
      }
    }
    this.setVisible(true);

    const target = String(homeUrl || '').trim();
    if (target && !this.loaded) {
      await this.load(target);
    }
  }

  /** 切走标签页：从合成树摘下（视图实例保留，切回来不会重新加载） */
  detach(): void {
    this.setVisible(false);
    if (this.attached && this.win && !this.win.isDestroyed()) {
      try { this.win.contentView.removeChildView(this.view!); } catch { /* ignore */ }
    }
    this.attached = false;
  }

  /** 彻底销毁（窗口关闭 / 退出时调用） */
  destroy(): void {
    const v = this.view;
    this.view = null;
    this.attached = false;
    this.visible = false;
    this.loaded = false;
    this.win = null;
    if (!v) return;
    try {
      if (!v.webContents.isDestroyed()) v.webContents.close();
    } catch { /* ignore */ }
  }

  // ==================== 位置与可见性 ====================

  /**
   * 同步视图矩形（窗口内容区坐标，DIP）。
   * 负值与超出窗口的部分会被裁掉，防止视图盖到标题栏/侧栏上。
   */
  setBounds(b: Rectangle): void {
    const r = this.clamp(b);
    this.bounds = r;
    if (!this.view) return;
    try { this.view.setBounds(r); } catch { /* ignore */ }
  }

  /** 被弹层（对话框/消息）遮挡时隐藏，避免原生视图盖住 DOM 浮层 */
  setVisible(v: boolean): void {
    this.visible = v;
    if (!this.view) return;
    try { this.view.setVisible(v); } catch { /* ignore */ }
  }

  private clamp(b: Rectangle): Rectangle {
    const w = Math.max(0, Math.round(Number(b?.width) || 0));
    const h = Math.max(0, Math.round(Number(b?.height) || 0));
    let x = Math.max(0, Math.round(Number(b?.x) || 0));
    let y = Math.max(0, Math.round(Number(b?.y) || 0));
    // 越界保护：整体推回窗口内（窗口尺寸取不到时只做非负处理）
    if (this.win && !this.win.isDestroyed()) {
      try {
        const [ww, wh] = this.win.getSize();
        if (ww > 0) x = Math.min(x, Math.max(0, ww - 1));
        if (wh > 0) y = Math.min(y, Math.max(0, wh - 1));
      } catch { /* ignore */ }
    }
    return { x, y, width: w, height: h };
  }

  // ==================== 导航 ====================

  /**
   * 加载地址（缺协议自动补 https —— 地址栏里用户习惯直接粘域名）。
   * 【关键】loadURL 的 Promise 在「被 stop()/新导航顶替」时以 ERR_ABORTED(-3) reject，
   * 这里统一接住：中断只是记一条 debug，不冒泡成主进程报错。
   */
  async load(input: unknown): Promise<{ ok: boolean; aborted?: boolean; error?: string }> {
    const raw = String(input ?? '').trim();
    if (!raw) return { ok: false, error: '地址为空' };
    const target = normalizeUrl(raw);
    if (!target) return { ok: false, error: '地址格式不正确' };
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return { ok: false, error: '视图尚未挂载' };

    try {
      await wc.loadURL(target);
      this.loaded = true;
      return { ok: true };
    } catch (e: any) {
      const msg = String(e?.message || e || '');
      const aborted = /ERR_ABORTED|\(-3\)/i.test(msg);
      if (aborted) logService.debug('JavDbView', `导航中断（已忽略）：${target}`);
      else logService.warn('JavDbView', `导航失败 ${target}：${msg}`);
      return { ok: false, aborted, error: msg };
    }
  }

  /** 工具栏动作：后退/前进/刷新/停止（动作名校验也在这里，IPC 只做转发） */
  command(action: string): { ok: boolean; error?: string } {
    if (!JAVDB_VIEW_ACTIONS.includes(action as JavDbViewAction)) {
      return { ok: false, error: `未知动作：${action}` };
    }
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return { ok: false, error: '视图尚未挂载' };
    try {
      if (action === 'back') { if (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack?.()) wc.goBack(); }
      else if (action === 'forward') { if (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward?.()) wc.goForward(); }
      else if (action === 'reload') wc.reload();
      else if (action === 'stop') wc.stop();
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  }

  /** 当前导航状态（渲染层刷新按钮可用性/地址栏回显） */
  state(): JavDbNavState {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return { url: '', canGoBack: false, canGoForward: false };
    const canGoBack = wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack?.() ?? false;
    const canGoForward = wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward?.() ?? false;
    return { url: wc.getURL() || '', canGoBack: !!canGoBack, canGoForward: !!canGoForward };
  }

  // ==================== 内部 ====================

  private ensureView(win: BrowserWindow): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view;

    const view = new WebContentsView({
      webPreferences: {
        // 独立会话：与主应用 defaultSession 隔离，登录态跨重启保留
        partition: JAVDB_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: false,
        // 站点大量 CDN 子资源在墙内会被 hang；关掉后台节流，切走再切回不会卡住
        backgroundThrottling: false,
        // 外链新窗口一律拦下来交给 openExternal，避免弹出裸窗口
        // （allowpopups 只在 <webview> 上有；WebContentsView 侧用 setWindowOpenHandler）
        spellcheck: false,
      },
    });
    // 与主窗口同底色，避免加载期闪白
    try { view.setBackgroundColor('#1f1f23'); } catch { /* ignore */ }

    this.view = view;
    this.bindEvents(view);
    return view;
  }

  private bindEvents(view: WebContentsView): void {
    const wc = view.webContents;
    const nav = () => ({
      url: wc.getURL() || '',
      canGoBack: !!(wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack?.() ?? false),
      canGoForward: !!(wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward?.() ?? false),
    });

    wc.on('did-start-loading', () => this.push({ type: 'loading', ...nav() }));
    wc.on('dom-ready', () => this.push({ type: 'dom-ready', ...nav() }));
    wc.on('did-stop-loading', () => this.push({ type: 'loaded', ...nav() }));
    // 地址统一由 nav() 从 webContents 现取（事件里的 url 与之一致，避免重复字段）
    wc.on('did-navigate', () => this.push({ type: 'navigate', ...nav() }));
    wc.on('did-navigate-in-page', () => this.push({ type: 'navigate', ...nav() }));

    wc.on('did-fail-load', (
      _e, code: number, desc: string, _url: string, isMainFrame: boolean,
    ) => {
      // -3=用户中断 / 0=同页内取消，只有主框架的真正失败才弹错误层
      if (code === -3 || code === 0) {
        this.push({ type: 'loaded', ...nav() });
        return;
      }
      if (!isMainFrame) return;
      this.push({ type: 'fail', code, text: friendlyNetError(code), ...nav() });
    });

    wc.on('render-process-gone', () => {
      this.loaded = false;
      this.push({ type: 'crash', text: '页面渲染进程崩溃，可点「刷新」重新加载' });
    });
    wc.on('unresponsive', () => this.push({ type: 'unresponsive' }));
    wc.on('responsive', () => this.push({ type: 'responsive' }));

    // 站点多为外链广告/磁力弹窗：一律拦下，不弹无边框裸窗口
    wc.setWindowOpenHandler(({ url }) => {
      logService.debug('JavDbView', `拦截新窗口：${url}`);
      return { action: 'deny' };
    });
  }

  /** 推给主窗口渲染层（视图属于主窗口，事件只发给它） */
  private push(ev: JavDbViewEvent): void {
    const w = this.win;
    if (!w || w.isDestroyed()) return;
    try { w.webContents.send('javdb:viewEvent', ev); } catch { /* ignore */ }
  }
}

export const javDbViewService = new JavDbViewService();
