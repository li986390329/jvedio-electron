/* 临时探针入口：在真实浏览器里挂载页面组件，数据来自注入的 window.__FIX__ / __FIXV__。
   ?v=grid    → VideoGrid（主页框选）
   ?v=details → DetailsView（就地编辑）
   ?v=actor   → ActorView（默认）
   ?v=main    → MainView（主页整椸：TitleBar + SideBar + TabBar + Toolbar + Grid + StatusBar）
   亮/暗主题由外部 documentElement.classList 切换后 probe 再截图/扫描。 */
import { createApp, h, ref } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus, {
  ElDialog, ElButton, ElSelect, ElOption, ElTooltip, ElDropdown,
  ElDropdownMenu, ElDropdownItem, ElMessage, ElMessageBox,
} from 'element-plus'
import { createRouter, createWebHashHistory, RouterView } from 'vue-router'
import '@/styles/main.css'
/* 【必须与 main.ts 保持一致】真实应用还引入了 EP 的暗色变量表，
   探针此前漏了它 —— 结果是「切到 html.dark 后 EP 组件（按钮/下拉/分页…）
   的 --el-* 变量仍停在亮色值」，暗色轮次测到的其实是混合态：
   例如任务面板筛选胶囊 hover 出 #F0F2F5（亮色 fill 值）。
   亮色测量不受影响（EP 默认就是亮色），但暗色数据与真实观感不一致。 */
import 'element-plus/theme-chalk/dark/css-vars.css'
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
      ;(window as any).__setTheme = (dark: boolean) => {
        document.documentElement.classList.toggle('dark', !!dark)
      }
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
      /* tab 由 URL 指定：video(默认) / label / classify / discover / actor / star / recent / task。
         这几个 Tab 共用 MainView 外壳（侧栏 + TabBar + 工作区），
         亮色排查必须逐个开，否则只能测到「全部影片」一页。 */
      const q = new URLSearchParams(location.search)
      const tab = q.get('tab') || 'video'
      const TABS: Record<string, any> = {
        video: { type: 'GeoVideo', name: '全部影片', payload: { scope: 'AllVideos' } },
        star: { type: 'GeoStar', name: '我的收藏', payload: { scope: 'Favorite', favoriteOnly: true } },
        recent: { type: 'GeoRecentPlay', name: '最近观看', payload: { scope: 'RecentPlay' } },
        actor: { type: 'GeoActor', name: '演员列表', payload: {} },
        label: { type: 'GeoLabel', name: '我的标签', payload: { classify: 'Label' } },
        classify: { type: 'GeoLabel', name: '类型', payload: { classify: 'Genre' } },
        discover: { type: 'GeoDiscover', name: '演员排行榜', payload: { kind: q.get('kind') || 'actorRanking' } },
        task: { type: 'GeoTask', name: '任务中心', payload: { filterKind: '' } },
      }
      const t = TABS[tab] || TABS.video
      appStore.currentDbId = 1
      appStore.tabItems = [{ id: 't1', type: t.type, name: t.name, selected: true, payload: t.payload }] as any
      /* TabBar 要多个页签才测得到（激活态 / 未激活态 / 关闭按钮 / 溢出滚动），
         单页签那一条不足以暴露亮色下的问题。 */
      ;(window as any).__setTabs = (keys: string[]) => {
        appStore.tabItems = keys.map((k, i) => {
          const x = TABS[k] || TABS.video
          return { id: 't' + i, type: x.type, name: x.name, selected: i === 0, payload: x.payload }
        }) as any
      }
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
} else if (mode === 'overlay') {
  /* 浮层统一层的实测挂点：把 dialog / message-box / message / tooltip /
     dropdown / select 下拉放在同一屏，便于逐个量圆角、内边距、层级与响应式。
     用 window.__ov 暴露开关，CDP 侧按需打开。 */
  Root = {
    setup() {
      const show = ref(false)
      const sel = ref('grid')
      const api = {
        openDialog: (v: boolean) => { show.value = v },
        msg: () => ElMessage.success('已保存 12 条修改'),
        box: () => ElMessageBox.confirm('确定要删除这 12 个影片吗？此操作不可撤销。', '确认删除'),
      }
      ;(window as any).__ov = api
      ;(window as any).__setTheme = (dark: boolean) => {
        document.documentElement.classList.toggle('dark', !!dark)
      }
      return () => h('div', { class: 'ov-host', style: 'padding:24px;display:flex;gap:12px;align-items:flex-start' }, [
        h(ElButton, { id: 'ov-dialog', onClick: () => { show.value = true } }, () => '打开对话框'),
        h(ElButton, { id: 'ov-msg', onClick: () => ElMessage.success('已保存 12 条修改') }, () => '轻提示'),
        h(ElButton, { id: 'ov-box', onClick: () => ElMessageBox.confirm('确定要删除这 12 个影片吗？', '确认删除') }, () => '确认框'),
        h(ElTooltip, { content: '这是一条较长的提示，用来检查换行与最大宽度', placement: 'bottom' },
          { default: () => h(ElButton, { id: 'ov-tip' }, () => 'Tooltip') }),
        h(ElSelect, { id: 'ov-sel', modelValue: sel.value, 'onUpdate:modelValue': (v: any) => { sel.value = v }, style: 'width:140px' },
          { default: () => [h(ElOption, { label: '网格视图', value: 'grid' }), h(ElOption, { label: '列表视图', value: 'list' }), h(ElOption, { label: '合集视图', value: 'set' })] }),
        h(ElDropdown, { id: 'ov-dd' }, {
          default: () => h(ElButton, { class: 'ov-dd-btn' }, () => '下拉菜单'),
          dropdown: () => h(ElDropdownMenu, {}, {
            default: () => [
              h(ElDropdownItem, {}, { default: () => '重命名' }),
              h(ElDropdownItem, { divided: true }, { default: () => '删除' }),
            ],
          }),
        }),
        h(ElDialog, {
          modelValue: show.value, title: '批量同步演员信息', width: '520px',
          'onUpdate:modelValue': (v: boolean) => { show.value = v },
        }, {
          default: () => h('div', { style: 'font-size:13px;line-height:1.6' },
            '把选中的 12 部影片按演员库重新同步头像与简介。'),
          footer: () => h('div', {}, [
            h(ElButton, { onClick: () => { show.value = false } }, () => '取消'),
            h(ElButton, { type: 'primary', onClick: () => { show.value = false } }, () => '开始同步'),
          ]),
        }),
      ])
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
