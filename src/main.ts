import { createApp } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import * as ElementPlusIconsVue from '@element-plus/icons-vue';

import App from './App.vue';
import router, { injectAppStoreToRouter } from './router';
import i18n from './locales';
import './styles/main.css';
import { useAppStore } from './stores/app.store';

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
injectAppStoreToRouter(useAppStore());

app.mount('#app');
