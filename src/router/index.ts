import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router';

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
    path: '/edit/:id?',
    name: 'Edit',
    component: () => import('@/views/EditView.vue'),
    props: true,
    meta: { title: '视频编辑' },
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

/** 进入主界面前：确保有选中数据库，否则跳启动页 */
router.beforeEach((to) => {
  if (to.meta?.requiresDb) {
    try {
      const appStore = (router as any).__appStore;
      if (appStore && !appStore.currentDbId) return { path: '/startup', replace: true };
    } catch (_) { /* 松耦合：store 未注入时放过，MainView 内部再检查 */ }
  }
  return true;
});

export function injectAppStoreToRouter(store: any): void {
  (router as any).__appStore = store;
}

export default router;
