/* 临时探针入口：在真实浏览器里挂载页面组件，数据来自注入的 window.__FIX__ / __FIXV__。
   ?v=grid    → VideoGrid（主页框选）
   ?v=details → DetailsView（就地编辑）
   ?v=actor   → ActorView（默认）
   ?v=main    → MainView（主页整椸：TitleBar + SideBar + TabBar + Toolbar + Grid + StatusBar）
   亮/暗主题由外部 documentElement.classList 切换后 probe 再截图/扫描。 */
import { createApp, h, ref } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import { createRouter, createWebHashHistory, RouterView } from 'vue-router'
import '@/styles/main.css'
import ActorView from '@/views/ActorView.vue'
import VideoGrid from '@/components/video/VideoGrid.vue'
import DetailsView from '@/views/DetailsView.vue'
import MainView from '@/views/MainView.vue'
import SettingsView from '@/views/SettingsView.vue'
import { useAppStore } from '@/stores/app.store'
import { useDatabaseStore } from '@/stores/database.store'
import { useVideoStore } from '@/stores/video.store'

const mode = new URLSearchParams(location.search).get('v') || 'actor'

let Root: any
if (mode === 'grid') {
  Root = {
    setup() {
      const list = ref<any[]>((window as any).__FIXV__.list)
      const isEdit = ref(false)
      ;(window as any).__setEdit = (v: boolean) => { isEdit.value = v }
      // 探针没有 MainView 这一层，卡片上抛的事件没人接 —— 这里显式记下来供断言
      ;(window as any).__EMITS = []
      return () => h('div', { style: 'width:100%;height:100%;display:flex' },
        [h(VideoGrid, {
          list: list.value, viewMode: 'grid', isEdit: isEdit.value,
          onCtxEditInfo: (v: any) => (window as any).__EMITS.push(['ctx-edit-info', v?.DataID]),
        })])
    },
  }
} else if (mode === 'details') {
  Root = {
    setup() {
      const id = ref(Number(new URLSearchParams(location.search).get('id') || 1))
      return () => h(DetailsView, { id: id.value })
    },
  }
} else if (mode === 'settings') {
  /* 设置页：控件最密集（EP 表单 + 自绘开关/滑块/分区），
     token 层的修复在这里最容易漏，专门开一个入口验。 */
  Root = {
    setup() {
      const appStore = useAppStore()
      appStore.setting = Object.assign(appStore.setting || {}, {})
      ;(window as any).__setTheme = (dark: boolean) => {
        appStore.themeDark = !!dark
        document.documentElement.classList.toggle('dark', !!dark)
      }
      return () => h(SettingsView)
    },
  }
} else if (mode === 'main') {
  /* MainView 本椸挂载：样式（scoped + 容器查询）才完整，
     自组装骨架会丢掉 .root-horiz / .content 的布局，测出来的宽度是假的。
     数据不靠 load 流程，而是先把最小可用状态直接写进 pinia：
     MainView 的渲染分支只看 currentDbId / Count / tabItems。 */
  Root = {
    setup() {
      const appStore = useAppStore()
      const dbStore = useDatabaseStore()
      const videoStore = useVideoStore()
      const list: any[] = (window as any).__FIXV__?.list || []
      appStore.currentDbId = 1
      appStore.tabItems = [{ id: 't1', type: 'GeoVideo', name: '全部影片', selected: true }] as any
      dbStore.databases = [{ DBId: 1, Name: 'probe-db', Count: list.length }] as any
      dbStore.currentDbId = 1
      videoStore.totalCount = list.length
      // list 是 computed，只能整体绕过；这里直接塞是为了让卡片真实渲染出来
      ;(videoStore as any).list = list
      /* 真实应用里 appStore.themeDark 与 <html class="dark"> 是同步的，
         MainView 根上还有自己的 :class="{ dark: themeDark }" —— 只切 html 会测不到实际效果。 */
      ;(window as any).__setTheme = (dark: boolean) => {
        appStore.themeDark = !!dark
        document.documentElement.classList.toggle('dark', !!dark)
      }
      return () => h(MainView)
    },
  }
} else {
  Root = { render: () => h(ActorView) }
}

const router = createRouter({
  history: createWebHashHistory(),
  routes: [{ path: '/', component: { render: () => h('div') } }],
})

const app = createApp(Root)
app.use(createPinia())
app.use(ElementPlus)
app.use(router)
/**
 * 【坑】必须先 await router.isReady() 再 mount：
 * 否则首帧 router.currentRoute 还是 START_LOCATION（query 为空），
 * DetailsView 在 onMounted 里读 route.query.edit 会读到 undefined ——
 * 表现为「URL 明明带了 edit=1 却没进编辑态」。
 */
router.isReady().then(() => {
  app.mount('#app')
  ;(window as any).__ready = true
})
