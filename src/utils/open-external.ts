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
