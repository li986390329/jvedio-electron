/**
 * 用系统默认浏览器打开外部地址（统一入口）
 *
 * 应用内一律走主进程 shell.openExternal（api.videoOps.openWeb），
 * 这样不会在应用里多开一个窗口、也能被系统代理/默认浏览器规则接管；
 * 只有在没有 IPC 的环境（纯浏览器预览 / 探针）才退回 window.open。
 *
 * 此前这个判断在发现栏目里散落了 8 处，改动要改 8 遍，统一到这里。
 */
import { useApi } from '@/composables/use-api';

export function openInBrowser(url?: string | null): void {
  const u = String(url ?? '').trim();
  if (!u) return;
  const { api, hasApi } = useApi();
  if (hasApi && (api as any)?.videoOps?.openWeb) {
    void (api as any).videoOps.openWeb(u);
    return;
  }
  window.open(u, '_blank', 'noopener');
}

/**
 * 用「应用内窗口」打开站点地址（对齐 other-func2.js v3.0.8 的 dialogOpenDetail：
 * 站点跳转不再离开应用，弹出独立窗口承载目标页，原生窗口自带拖拽/缩放）。
 * 复用 onlinewatch 的独立 BrowserWindow（打开/聚焦 + 导航）；
 * 非 http(s) 协议（magnet: 等）或无 IPC 环境返回 false，调用方退回 openInBrowser。
 * @returns true=已在应用内窗口打开；false=调用方应退回系统浏览器
 */
export async function openInSiteWindow(url?: string | null, name?: string): Promise<boolean> {
  const u = String(url ?? '').trim();
  if (!/^https?:\/\//i.test(u)) return false;
  const { api, hasApi } = useApi();
  if (!hasApi || !(api as any)?.onlinewatch?.open) return false;
  try {
    const r = await (api as any).onlinewatch.open({ url: u, name: name || '站点页面' });
    if (r?.ok && r.data?.ok) return true;
  } catch { /* 窗口创建失败 → 调用方兜底浏览器 */ }
  return false;
}
