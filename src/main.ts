import { createApp } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus, { ElMessage } from 'element-plus';
import 'element-plus/dist/index.css';
// 【关键】Element Plus 暗色主题 CSS 变量：不引入的话，即使给 <html> 加了 dark 类，
// 所有 Element Plus 组件（弹窗/复选框/输入框…）仍按亮色变量渲染，
// 表现为「弹窗里的复选框与背景同色、看不见」这类底层组件问题。
import 'element-plus/theme-chalk/dark/css-vars.css';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import * as ElementPlusIconsVue from '@element-plus/icons-vue';

import App from './App.vue';
import router, { injectAppStoreToRouter } from './router';
import './styles/main.css';
import { useAppStore } from './stores/app.store';
import { applyThemeToDom, readStoredTheme } from './utils/theme';

// 挂载前同步应用上次保存的主题（深浅模式 + 主题色），避免首屏闪一下默认深色
const storedTheme = readStoredTheme();
applyThemeToDom(storedTheme.dark, storedTheme.accent);

const app = createApp(App);
const pinia = createPinia();

for (const [key, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(key, component);
}

app.use(pinia);
app.use(router);
app.use(ElementPlus, { locale: zhCn });

/**
 * 全局前端异常兜底：
 *  1) 未捕获的渲染/更新异常以前会中断 Vue 的批量更新队列，
 *     导致「点了任务面板但标签栏不更新、整个内容区白屏」这类静默故障；
 *  2) 安装 errorHandler 后异常会被捕获并继续完成本轮更新，同时以
 *     弹窗 + 控制台两种方式暴露真实报错，便于第一时间定位。
 */
/** 相同报错去重：同一条消息 10s 内只提示一次，避免每帧弹窗刷屏 */
const recentErrors = new Map<string, number>();
function reportError(tag: string, err: unknown): void {
  console.error(`[${tag}]`, err);
  try {
    const msg = err instanceof Error ? err.message : String(err);
    const now = Date.now();
    const last = recentErrors.get(msg) || 0;
    if (now - last < 10_000) return;
    recentErrors.set(msg, now);
    ElMessage.error({ message: `前端异常：${msg}（${tag}）`, duration: 8000, showClose: true });
  } catch { /* 弹窗失败时不二次抛出 */ }
}

app.config.errorHandler = (err, _instance, info) => reportError(`Vue:${info}`, err);
// Vue 之外的异步异常（事件回调、未处理的 Promise 等）同样纳入上报
window.addEventListener('error', (e) => reportError('window.error', e.error || e.message));
window.addEventListener('unhandledrejection', (e) => reportError('unhandledrejection', e.reason));

// Pinia 初始化后，把 AppStore 注入 router（用于 requiresDb 守卫）
const appStore = useAppStore();
injectAppStoreToRouter(appStore);
// 同步主题状态到 store（DOM 已在挂载前应用过，这里只对齐 ref）
appStore.initTheme();

/**
 * 【关键】必须等 router 完成首次导航后再 mount。
 * 此前直接 app.mount('#app')：首帧 router.currentRoute 还是 START_LOCATION（query 为空），
 * 于是所有在 onMounted 里读 route.query 的页面都拿到空对象 ——
 * 详情窗口的「修改信息」靠 URL 上的 ?edit=1 决定要不要直接进编辑态，
 * 首帧读不到就永远停在只读态，表现为「右键修改信息还是得多点一次编辑」。
 */
router.isReady().then(() => {
  app.mount('#app');

  // 启动时同步一次标题栏叠加层配色：Electron 侧 titleBarOverlay 默认按暗色创建，
  // 若当前实际是亮色主题，需在此立刻纠正，否则要等到用户手动切换主题才会更新。
  try {
    window.api?.window?.setTitleBarOverlay?.(document.documentElement.classList.contains('dark'));
  } catch {}
});
