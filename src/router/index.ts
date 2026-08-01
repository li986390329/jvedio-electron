import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router';

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/startup' },
  { path: '/startup', name: 'StartUp', component: () => import('@/views/StartUpView.vue'), meta: { title: '启动页' } },
  { path: '/main', name: 'Main', component: () => import('@/views/MainView.vue'), meta: { title: '主界面' } },
  { path: '/settings', name: 'Settings', component: () => import('@/views/SettingsView.vue'), meta: { title: '设置' } },
  { path: '/details/:id', name: 'Details', component: () => import('@/views/DetailsView.vue'), meta: { title: '详情' } },
  { path: '/edit/:id?', name: 'Edit', component: () => import('@/views/EditView.vue'), meta: { title: '编辑' } }
];

const router = createRouter({ history: createWebHashHistory(), routes });
export default router;
