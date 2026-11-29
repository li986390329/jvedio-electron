import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router';
import { useDatabaseStore } from '@/stores/database.store';
import { useAppStore } from '@/stores/app.store';
import { useApi } from '@/composables/use-api';

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    redirect: '/startup',
  },
  {
    path: '/startup',
    name: 'StartUp',
    component: () => import('@/views/StartUpView.vue'),
    meta: { title: '启动页' },
  },
  {
    path: '/main',
    name: 'Main',
    component: () => import('@/views/MainView.vue'),
    meta: { title: '主界面', requiresDb: true },
  },
  {
    path: '/details/:id',
    name: 'Details',
    component: () => import('@/views/DetailsView.vue'),
    props: true,
    meta: { title: '视频详情' },
  },
  {
    path: '/actor',
    name: 'Actor',
    component: () => import('@/views/ActorView.vue'),
    meta: { title: '演员管理' },
  },
  {
    path: '/database',
    name: 'Database',
    component: () => import('@/views/DataBaseView.vue'),
    meta: { title: '数据库管理' },
  },
  {
    path: '/image-viewer',
    name: 'ImageViewer',
    component: () => import('@/views/ImageViewerView.vue'),
    meta: { title: '图片查看器' },
  },
  {
    // 内置播放器窗口：#/player?path=...&dataId=...
    path: '/player',
    name: 'Player',
    component: () => import('@/views/PlayerView.vue'),
    meta: { title: '播放器' },
  },
  {
    // 预告片独立窗口：#/trailer?code=…&url=…&source=…&type=…
    // 脚本 3.1.2 的 standalone trailer player 对应物
    path: '/trailer',
    name: 'Trailer',
    component: () => import('@/views/TrailerView.vue'),
    meta: { title: '预告片' },
  },
  {
    path: '/settings',
    name: 'Settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { title: '设置' },
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/startup',
  },
];

const router = createRouter({
  history: createWebHashHistory(),
  routes,
});

/**
 * 【需求：默认进入最近库】
 * 应用启动后只跑一次：加载库列表 → 读取上次使用的库（WindowConfig.Main.CurrentDBId）。
 * 若该库仍存在，则自动选中并直接进入 /main（主动进入主页）；否则回退到启动页。
 * 用 Promise 缓存保证并发导航只执行一次。
 */
let bootstrapPromise: Promise<boolean> | null = null;
function bootstrapLastDb(): Promise<boolean> {
  if (!bootstrapPromise) {
    bootstrapPromise = (async () => {
      const dbStore = useDatabaseStore();
      const appStore = useAppStore();
      const { api, hasApi } = useApi();
      try {
        await dbStore.loadDatabases();
      } catch {
        return false; // 库列表加载失败 → 回退启动页
      }
      if (!hasApi || !api?.config) return false;
      try {
        // api.config.get 返回 { ok, data } 信封，需取 data
        const resp: any = await api.config.get('WindowConfig.Main.CurrentDBId');
        const last = Number(resp?.data ?? 0) || 0;
        if (last > 0 && dbStore.databases.some((d) => d.DBId === last)) {
          dbStore.selectDatabase(last);
          appStore.currentDbId = last;
          return true;
        }
      } catch { /* 读取失败则回退启动页 */ }
      return false;
    })();
  }
  return bootstrapPromise;
}

/**
 * 【修复】自动进入最近库的「一次性引导」只应在应用入口（/ 或 /startup）触发。
 * 旧逻辑对「所有非 Main 路由」（/details/:id、/actor、/settings…）都强转 /main，
 * 导致：① 详情窗口加载 #/details/:id 后被误重定向到主页；② 主窗口内点演员/设置等页也跳不出去。
 * 现改为：`bootstrapped` 仅执行一次，且仅当当前目标是入口页时才自动进主页。
 */
let bootstrapped = false;
router.beforeEach(async (to) => {
  if (to.meta?.requiresDb) {
    try {
      const appStore = (router as any).__appStore;
      if (appStore && !appStore.currentDbId) return { path: '/startup', replace: true };
    } catch (_) { /* 松耦合：store 未注入时放过，MainView 内部再检查 */ }
  }
  if (!bootstrapped) {
    bootstrapped = true;
    const autoMain = await bootstrapLastDb();
    if (autoMain && (to.name === 'StartUp' || to.path === '/')) {
      // 主动进入主页并调整窗口到主界面尺寸（启动页未挂载，不会触发其 resizeMain）
      try {
        const { api, hasApi } = useApi();
        if (hasApi) void api.window.resizeMain().catch(() => {});
      } catch {}
      return { path: '/main', replace: true };
    }
  }
  return true;
});

export function injectAppStoreToRouter(store: any): void {
  (router as any).__appStore = store;
}

export default router;
