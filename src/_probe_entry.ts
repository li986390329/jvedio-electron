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
import { createRouter, createWebHashHistory } from 'vue-router'
import '@/styles/main.css'
/* 【必须与 main.ts 保持一致】真实应用还引入了 EP 的暗色变量表，
   探针此前漏了它 —— 结果是「切到 html.dark 后 EP 组件（按钮/下拉/分页…）
   的 --el-* 变量仍停在亮色值」，暗色轮次测到的其实是混合态：
   例如任务面板筛选胶囊 hover 出 #F0F2F5（亮色 fill 值）。
   亮色测量不受影响（EP 默认就是亮色），但暗色数据与真实观感不一致。 */
import 'element-plus/theme-chalk/dark/css-vars.css'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'
import ActorView from '@/views/ActorView.vue'
import VideoGrid from '@/components/video/VideoGrid.vue'
import DetailsView from '@/views/DetailsView.vue'
import MainView from '@/views/MainView.vue'
import SettingsView from '@/views/SettingsView.vue'
import VideoDetailPanel from '@/components/discover/VideoDetailPanel.vue'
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
  /* 【P1-1 回测】ffmpeg 生成块 stub：check 通过 → screenshotTask 发任务 ID →
     task.list 按 1s 步进回 40% → 完成；点击「重新生成」验证 composable 全链。 */
  ;(() => {
    const CALLS: any[] = []
    ;(window as any).__CALLS = CALLS
    const okd = (data?: any) => Promise.resolve({ ok: true, data })
    const FIX_VIDEO = {
      Id: 1, DataID: 1, Code: 'TEST-009', Title: '夹具影片：ffmpeg 回测',
      Path: 'D:/video/test.mp4', Size: 12345, Grade: 4, IsFavorite: 0,
      Plot: '夹具剧情', Studio: '', Director: '', ReleaseDate: '2026-01-02',
      BigPicUrl: '', SmallPicUrl: '', ActorNames: '演员A',
    }
    const SHOT = 'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%233a6ea5%22%2F%3E%3C%2Fsvg%3E'
    let pollStep = 0
    ;(window as any).api = {
      video: {
        get: (id: any) => { CALLS.push(['video.get', id]); return okd(FIX_VIDEO) },
        images: () => okd({ extra: [], screenshot: [SHOT], gif: '' }),
        neighbors: () => okd({ prev: null, next: null }),
        atIndex: () => okd(null),
        update: () => okd(true),
        toggleFavorite: () => okd(true),
        setLabels: () => okd(true),
      },
      ffmpeg: {
        check: () => { CALLS.push(['ffmpeg.check']); return okd({ ok: true }) },
        info: () => okd({ duration: 96, size: 12345, resolution: '1920x1080', codec: 'h264' }),
        screenshotTask: (req: any) => { pollStep = 0; CALLS.push(['screenshotTask', req]); return okd({ taskId: 'task-1' }) },
        gifTask: (req: any) => { CALLS.push(['gifTask', req]); return okd({ taskId: 'task-2' }) },
      },
      task: {
        list: () => {
          pollStep += 1
          const done = pollStep >= 2
          return okd([{ id: 'task-1', status: done ? 2 : 1, progress: done ? 100 : 40, message: done ? '完成' : '截图中…' }])
        },
      },
      config: { get: () => okd(null) },
      window: { onDetailsNavigate: () => () => {}, showFilterFromDetail: () => okd(true), showActorFromDetail: () => okd(true) },
    }
    Root = {
      setup() {
        const id = ref(Number(new URLSearchParams(location.search).get('id') || 1))
        ;(window as any).__setTheme = (dark: boolean) => {
          document.documentElement.classList.toggle('dark', !!dark)
        }
        return () => h(DetailsView, { id: id.value })
      },
    }
  })()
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
      /* 【P1-1 回测】把 store 与 loadList 暴露给 CDP 驱动：
         工具栏直连 store 后，断言「DOM 操作 → store 字段更新 + loadList 触发」。 */
      ;(window as any).__store = videoStore
      ;(window as any).__loadCount = 0
      const __origLoad = videoStore.loadList
      ;(videoStore as any).loadList = async (...a: any[]) => {
        ;(window as any).__loadCount++
        return (__origLoad as any).apply(videoStore, a)
      }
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
} else if (mode === 'vdpanel') {
  /* VideoDetailPanel 三岛回测（P0-2）：stub window.api + 夹具数据，挂真实组件。
     断言面：window.__CALLS 记录每个 stub 调用（改前/改后对照）；
     window.__vd 暴露开关（openTrailer / openSettings / 重探）供 CDP 驱动。 */
    ;(() => {
    const CALLS: any[] = []
    ;(window as any).__CALLS = CALLS
    const ok = (data?: any) => Promise.resolve({ ok: true, data })
    const FIX_ITEM = {
      rank: 0,
      videoId: 'v1', vid: 'TEST-001', title: '夹具影片：三岛回测', coverUrl: '',
      coverFallbackUrl: '', detailUrl: 'https://example.com/x', inLibrary: false,
      dataId: undefined, localCoverPath: '', wished: false,
    }
    const FIX_DETAIL = {
      videoId: 'v1', vid: 'TEST-001', title: '夹具影片：三岛回测',
      coverUrl: '', coverFallbackUrl: '', releaseDate: '2026-01-02', duration: 96,
      director: '夹具导演', maker: '夹具厂牌', label: '夹具发行', rating: 7.8,
      genres: ['类别A', '类别B', '类别C'],
      cast: [
        { name: '夹具演员一', actorId: 11 },
        { name: '夹具演员二', hasLocalImage: true },
        { name: '夹具演员三' },
      ],
      thumbs: [
        { thumb: 'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%233a6ea5%22%2F%3E%3C%2Fsvg%3E', full: 'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%233a6ea5%22%2F%3E%3C%2Fsvg%3E' },
        { thumb: 'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%23a53a6e%22%2F%3E%3C%2Fsvg%3E', full: 'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%23a53a6e%22%2F%3E%3C%2Fsvg%3E' },
      ],
      links: [
        { url: 'https://example.com/file1.zip', title: '夹具下载一', host: 'example.com', kind: 'download', from: '夹具评论者', date: '2026-01-03' },
        { url: 'https://example.com/play', title: '夹具在线播放', host: 'example.com', kind: 'preview', from: '夹具评论者' },
        { url: 'magnet:?xt=urn:btih:AAAA111', rawUrl: 'magnet:?xt=urn:btih:AAAA111', title: '夹具磁力 4K字幕 1.2GB', host: 'example.com', kind: 'magnet', from: '夹具评论者', date: '2026-01-04' },
      ],
      comments: [
        { id: 'c1', user: '夹具用户', rating: '8', date: '2026-01-05', text: '好片', segments: [{ type: 'text', text: '好评，链接：' }, { type: 'link', text: '点击下载', url: 'https://example.com/file1.zip' }] },
      ],
      wanted: 120, watched: 340, owned: 0,
      sourceUrl: 'https://example.com/x', inLibrary: false, dataId: undefined,
      localCoverPath: '', wished: false,
    }
    const FIX_STREAMING = [
      { name: 'SiteA', url: 'https://a.example.com/s?q=TEST-001', found: true, status: 'ok', resultLink: 'https://a.example.com/v/1', tags: '字幕' },
      { name: 'SiteB', url: 'https://b.example.com/s?q=TEST-001', found: true, status: 'ok', resultLink: 'https://b.example.com/v/2', tags: '无码' },
      { name: 'SiteC', url: 'https://c.example.com/s?q=TEST-001', found: false, status: 'miss', error: '未匹配' },
      { name: 'SiteD', url: 'https://d.example.com/s?q=TEST-001', found: false, status: 'error', error: '连接失败' },
    ]
    const FIX_SITES = [
      { name: 'SiteA', disabledByDefault: false, ok: 2, fail: 0, timeout: 0 },
      { name: 'SiteB', disabledByDefault: false, ok: 1, fail: 1, timeout: 0 },
      { name: 'SiteC', disabledByDefault: false, ok: 0, fail: 2, timeout: 1 },
      { name: 'SiteD', disabledByDefault: true, ok: 0, fail: 3, timeout: 2 },
    ]
    const FIX_MAGNET = {
      engines: [
        { name: 'BTSearch', status: 'ok', count: 3 },
        { name: 'U3C3', status: 'ok', count: 2 },
        { name: 'ØMagnet', status: 'loading', count: 0 },
      ],
      rows: [
        { title: '夹具磁力 A 4K 2.1GB', maglink: 'magnet:?xt=urn:btih:HASH1', size: '2.1GB', date: '2026-01-01', src: 'https://s.example.com/1', engine: 'BTSearch', hash: 'HASH1', updatedAt: 1 },
        { title: 'magnet:?xt=urn:btih:HASH1', maglink: 'magnet:?xt=urn:btih:HASH1', size: '', date: '', src: '', engine: 'U3C3', hash: 'HASH1', updatedAt: 2 },
        { title: '夹具磁力 B 字幕 800MB', maglink: 'magnet:?xt=urn:btih:HASH2', size: '800MB', date: '2025-12-20', src: 'https://s.example.com/2', engine: 'U3C3', hash: 'HASH2', updatedAt: 3 },
      ],
      fromLocal: true, searchedAt: Date.now() - 3600_000,
    }
    ;(window as any).api = {
      discovery: {
        videoDetail: (req: any) => { CALLS.push(['videoDetail', req]); return ok({ detail: FIX_DETAIL, fetchedAtText: '12:00', fromCache: false }) },
        blacklistActors: () => { CALLS.push(['blacklistActors']); return ok({ names: ['黑名单演员'] }) },
        toggleActorBlacklist: (req: any) => { CALLS.push(['toggleActorBlacklist', req]); return ok({ list: ['黑名单演员'], blacklisted: true }) },
        wishlistHas: () => { CALLS.push(['wishlistHas']); return ok({ has: false }) },
        wishlistAdd: () => ok({ added: true }),
        wishlistRemove: () => ok({ removed: true }),
        probeStreaming: (req: any) => { CALLS.push(['probeStreaming', req]); return ok(FIX_STREAMING) },
        streamingSites: () => { CALLS.push(['streamingSites']); return ok(FIX_SITES) },
        onStreamingProgress: () => { CALLS.push(['onStreamingProgress']); return () => {} },
        magnetSearch: (req: any) => { CALLS.push(['magnetSearch', req]); return ok(FIX_MAGNET) },
        onMagnetProgress: () => { CALLS.push(['onMagnetProgress']); return () => {} },
        trailerSources: (req: any) => { CALLS.push(['trailerSources', req]); return ok({ diagnostics: ['diag-1：夹具诊断'], result: { url: 'https://cdn.example.com/t.mp4', source: 'JavTrailers', javxySource: 'JavTrailers', type: 'video', qualities: { '720p': 'https://cdn.example.com/t-720.mp4' }, quality: '720p', urls: ['https://cdn.example.com/t.mp4'], directUrl: '', proxied: false, requiresJP: false, fallbackSources: [], requestID: 'r1', endpoint: 'JP-1' }, fromSuccess: false, trustedSource: 'JavTrailers' }) },
        trailerFetch: () => ok({ ok: false, error: 'probe' }),
        trailerSuccess: (req: any) => { CALLS.push(['trailerSuccess', req]); return ok({}) },
        prepareTrailer: () => ok({ ok: false, reason: 'probe 不下载' }),
        previewImage: () => ok({ url: 'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%236ea53a%22%2F%3E%3C%2Fsvg%3E', source: 'cache' }),
        fullVideoResolve: (req: any) => { CALLS.push(['fullVideoResolve', req]); return ok({ url: 'https://cdn.example.com/full.mp4', headers: { Referer: 'https://missav.ws/' }, error: '' }) },
      },
      onlinewatch: { open: (req: any) => { CALLS.push(['onlinewatch.open', req]); return ok({ ok: true }) } },
      videoOps: { openWeb: (u: any) => { CALLS.push(['openWeb', u]); return ok(true) } },
      download: { image: () => ok(true), file: () => ok('/tmp/probe-file') },
      mpv: { load: (req: any) => { CALLS.push(['mpv.load', req]); return ok(true) } },
    }
    Root = {
      setup() {
        const visible = ref(false)
        ;(window as any).__vd = {
          open: () => { visible.value = true },
          close: () => { visible.value = false },
        }
        return () => h(VideoDetailPanel, {
          visible: visible.value,
          item: FIX_ITEM,
          onClose: () => { visible.value = false },
          onGotoActor: () => {},
        })
      },
    }
  })()
} else {
  Root = { render: () => h(ActorView) }
}

const router = createRouter({
  history: createWebHashHistory(),
  routes: [{ path: '/', component: { render: () => h('div') } }],
})

const app = createApp(Root)
app.use(createPinia())
/* 与 main.ts 对齐：全局注册全部图标（VideoDetailPanel 等组件靠全局注册用 <Minus/> 等） */
for (const [key, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(key, component as any)
}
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
