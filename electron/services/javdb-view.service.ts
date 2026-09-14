/* ============================================================
   JavDbViewService - 发现栏目「JavDB」内嵌网页（webview 版）
   页面本身用渲染进程的 <webview partition="persist:javdb"> 嵌入
   （DOM 内合成，避开 WebContentsView 在部分环境下不合成=黑屏的问题）。

   本服务只负责**会话准备**（幂等）：
   1. persist:javdb 独立会话 —— 与主应用 defaultSession 隔离，
      登录态/滚动位置跨重启保留；
   2. 按 ProxyConfig 设置代理（system / 自定义 / direct）；
   3. 桌面 Chrome UA（避免被站点识别为 Electron）；
   4. 注入配置的 Cookie + 成人确认 over18。
   ============================================================ */
import { session } from 'electron';
import { configService } from './config-service';
import { logService } from './log-service';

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
  if (!/^https?:\/\//i.test(url)) url = DEFAULT_JAVDB_URL;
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
    for (const it of items) {
      try {
        await ses.cookies.set({
          url: cfg.url, name: it.name, value: it.value, path: '/',
        });
      } catch (e: any) {
        logService.warn('JavDbView', `Cookie 注入失败 ${it.name}：${e?.message || e}`);
      }
    }
    logService.info('JavDbView', `已注入 ${items.length} 个 Cookie → ${cfg.url}`);
  }

  /** 配置变化后（改域名/Cookie）调用，强制下次重新准备会话 */
  invalidate(): void {
    this.ready = null;
  }
}

export const javDbSessionService = new JavDbSessionService();
