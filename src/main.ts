import { createApp } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
// 【关键】Element Plus 暗色主题 CSS 变量：不引入的话，即使给 <html> 加了 dark 类，
// 所有 Element Plus 组件（弹窗/复选框/输入框…）仍按亮色变量渲染，
// 表现为「弹窗里的复选框与背景同色、看不见」这类底层组件问题。
import 'element-plus/theme-chalk/dark/css-vars.css';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import * as ElementPlusIconsVue from '@element-plus/icons-vue';

import App from './App.vue';
import router, { injectAppStoreToRouter } from './router';
import i18n from './locales';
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
app.use(i18n);
app.use(ElementPlus, { locale: zhCn });

// Pinia 初始化后，把 AppStore 注入 router（用于 requiresDb 守卫）
const appStore = useAppStore();
injectAppStoreToRouter(appStore);
// 同步主题状态到 store（DOM 已在挂载前应用过，这里只对齐 ref）
appStore.initTheme();

app.mount('#app');

// 启动时同步一次标题栏叠加层配色：Electron 侧 titleBarOverlay 默认按暗色创建，
// 若当前实际是亮色主题，需在此立刻纠正，否则要等到用户手动切换主题才会更新。
try {
  window.api?.window?.setTitleBarOverlay?.(document.documentElement.classList.contains('dark'));
} catch {}
