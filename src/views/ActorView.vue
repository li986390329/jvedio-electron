<!--
  演员管理 ActorView.vue（对应 Window_EditActor / ActorInfoView）
  - 接入真实 actor:list（带作品数 _count）
  - 工具栏「同步演员信息」按钮：参照 Jvedio-master ActorInfo 字段模型，
    按演员名抓取资料并写回库内，进度实时显示（actor:syncProgress）
-->
<template>
  <div class="actor-root">
    <!-- <TitleBar title="演员管理" /> -->
    <div class="actor-body">
      <div class="toolbar">
        <el-input v-model="keyword" placeholder="搜索演员名..." clearable class="tb-search" @input="onSearch">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" :icon="Plus" @click="openCreate">新增</el-button>
        <el-button class="tb-gap" :icon="Refresh" @click="reload">刷新</el-button>
        <el-button
          :type="editMode ? 'warning' : 'default'"
          :plain="editMode"
          :icon="editMode ? Check : EditPen"
          @click="editMode = !editMode">
          {{ editMode ? '完成选择' : '选择' }}
        </el-button>
        <el-button
          type="success"
          :icon="RefreshRight"
          :disabled="syncing"
          @click="openSyncDialog">同步演员信息</el-button>
        <!-- <el-button :icon="PictureFilled" :loading="repairing" title="把磁盘上已存在、但库里没记录的图片路径补写进库" @click="onRepairLocalPaths">
          修复本地图片
        </el-button> -->
        <div class="tb-spacer" />
        <el-select v-model="sortBy" size="small" class="tb-sort" title="排序方式">
          <el-option label="作品数量（多→少）" value="works_desc" />
          <el-option label="作品数量（少→多）" value="works_asc" />
          <el-option label="按名称" value="name" />
          <el-option label="年龄（大→小）" value="age_desc" />
          <el-option label="年龄（小→大）" value="age_asc" />
        </el-select>
        <el-radio-group v-model="viewMode" size="small">
          <el-radio-button value="grid">网格</el-radio-button>
          <el-radio-button value="list">列表</el-radio-button>
        </el-radio-group>
      </div>

      <div v-if="editMode && selectedIds.size" class="batch-bar">
        <span>已选 <b>{{ selectedIds.size }}</b> 位</span>
        <el-button size="small" type="success" plain :icon="RefreshRight" :disabled="syncing" @click="syncSelected">同步选中</el-button>
        <el-button size="small" type="danger" plain :icon="Delete" :disabled="syncing" @click="onDeleteSelected">删除选中</el-button>
        <el-button size="small" text @click="clearSelection">清空</el-button>
      </div>

      <div class="actor-content">
        <!-- 左：列表/网格 -->
        <div class="actor-list-pane" @scroll.capture="onListScroll">
          <!-- 首屏骨架：与真实卡片同列宽/同头像尺寸，数据到达时零位移 -->
          <div v-if="loading && !list.length" class="actor-grid" aria-busy="true">
            <div v-for="n in 12" :key="'sk' + n" class="actor-card sk-actor">
              <div class="sk-avatar ds-skeleton" />
              <div class="sk-line ds-skeleton" style="width:64%" />
              <div class="sk-line ds-skeleton sm" />
            </div>
          </div>
          <el-empty v-else-if="list.length === 0" :description="keyword ? '未找到该演员' : '暂无演员'" />
          <div v-else-if="viewMode === 'grid'" class="actor-grid">
            <div v-for="(a, i) in visibleList" :key="a.ActorID"
                 class="actor-card ds-enter"
                 :class="{ active: current?.ActorID === a.ActorID }"
                 :style="{ '--i': i % 12 }"
                 tabindex="0"
                 :aria-label="`${a.Name}，作品 ${a.VideoCount || 0} 部，回车查看详情`"
                 @keydown.enter.prevent="onCardClick(a)"
                 @click="onCardClick(a)"
                 @contextmenu.prevent="onCardCtx(a, $event)">
              <label v-if="editMode" class="pick" @click.stop>
                <el-checkbox :model-value="selectedIds.has(a.ActorID)" @change="(v:any) => toggleSelect(a.ActorID, v)" />
              </label>
              <div class="avatar" @click.stop="onAvatarClick(a)">
                <img v-if="avatarOf(a)" :src="avatarOf(a)" loading="lazy" @error="onAvatarError(a)" />
                <el-icon v-else :size="34"><User /></el-icon>
              </div>
              <!-- 【修复】同步按钮原先放在 .avatar 内部右下角，被头像的 overflow:hidden 圆形裁掉大半，
                   几乎无法点击。现移到头像之外的卡片右上角，与左上角的选择框互不重叠。 -->
              <button v-if="!editMode" class="sync-btn" title="同步该演员" :disabled="syncing"
                      @click.stop="syncOne(a)">
                <el-icon><RefreshRight /></el-icon>
              </button>
              <div class="name text-ellipsis" :title="a.Name" @click.stop="onNameClick(a)">{{ a.Name }}</div>
              <div class="sub ds-num" @click.stop="onNameClick(a)">作品：{{ a.VideoCount || 0 }}</div>
            </div>
          </div>
          <el-table v-else :data="visibleList" stripe highlight-current-row height="100%"
                    @current-change="onRowChange"
                    @row-contextmenu="onRowCtx">
            <el-table-column label="选择" width="56" v-if="editMode">
              <template #default="{ row }">
                <el-checkbox :model-value="selectedIds.has(row.ActorID)"
                             @change="(v:any) => toggleSelect(row.ActorID, v)" />
              </template>
            </el-table-column>
            <el-table-column label="头像" width="72" align="center">
              <template #default="{ row }">
                <el-avatar :size="40">
                  <img v-if="avatarOf(row)" :src="avatarOf(row)" loading="lazy" @error="onAvatarError(row)" />
                  <el-icon v-else><User /></el-icon>
                </el-avatar>
              </template>
            </el-table-column>
            <el-table-column label="姓名" min-width="140">
              <template #default="{ row }">
                <span class="link-name" :title="`点击按「${row.Name}」筛选作品`" @click.stop="onNameClick(row)">{{ row.Name }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="VideoCount" label="作品数" width="90" align="right" />
            <el-table-column prop="Birthday" label="生日" width="120" />
            <el-table-column prop="Height" label="身高" width="90" align="right" />
            <el-table-column prop="Cup" label="罩杯" width="80" align="center" />
            <el-table-column label="操作" width="90" v-if="!editMode">
              <template #default="{ row }">
                <el-button size="small" type="success" link :icon="RefreshRight" :disabled="syncing"
                           @click.stop="syncOne(row)">同步</el-button>
              </template>
            </el-table-column>
          </el-table>

          <div v-if="visibleList.length < list.length" class="more-hint ds-num">
            已显示 {{ visibleList.length }} / {{ list.length }} 位，继续下滑加载更多
          </div>
          <div v-else-if="total > list.length" class="more-hint ds-num">仅显示前 {{ list.length }} 位（共 {{ total }}），同步「全部/未同步」将覆盖库内所有匹配演员</div>
        </div>

        <!-- 右：详情 -->
        <div class="actor-detail-pane" v-loading="detailLoading">
          <div v-if="!current" class="empty-detail">
            <el-empty description="从左侧选择演员查看详情" />
          </div>
          <template v-else>
            <div class="detail-header">
              <!-- 【修复】同步按钮移出 .big-avatar（原先被 overflow:hidden 裁剪），
                   改由外层 .big-avatar-wrap 定位到右下角外侧，保证可点击。 -->
              <div class="big-avatar-wrap">
                <div class="big-avatar">
                  <img v-if="avatarOf(current)" :src="avatarOf(current)" loading="lazy" @error="onAvatarError(current)" />
                  <el-icon v-else :size="72"><User /></el-icon>
                </div>
                <button v-if="!editMode" class="sync-btn big" title="同步该演员" :disabled="syncing" @click="syncOne(current)">
                  <el-icon><RefreshRight /></el-icon>
                </button>
              </div>
              <div class="detail-meta">
                <h2 class="name">{{ current.Name }}</h2>
                <div class="meta-tags">
                  <el-tag :type="current.Gender === 1 ? 'danger' : (current.Gender === 2 ? 'primary' : 'info')" effect="light">
                    {{ current.Gender === 2 ? '男' : (current.Gender === 1 ? '女' : '未知') }}
                  </el-tag>
                  <el-tag type="primary" effect="plain"><span class="ds-num">{{ current.VideoCount || 0 }}</span> 部作品</el-tag>
                </div>
              </div>
            </div>
            <el-divider class="sec-divider" />
            <div class="detail-info-grid">
              <InfoRow label="生日" :value="current.Birthday" />
              <InfoRow label="年龄" :value="current.Age" />
              <InfoRow label="身高" :value="current.Height ? current.Height + ' cm' : ''" />
              <InfoRow label="体重" :value="current.Weight ? current.Weight + ' kg' : ''" />
              <InfoRow label="罩杯" :value="current.Cup && current.Cup !== 'Z' ? current.Cup : ''" />
              <InfoRow label="三围" :value="measurements(current)" />
              <InfoRow label="血型" :value="current.BloodType" />
              <InfoRow label="国家" :value="current.Country" />
              <InfoRow label="出生地" :value="current.BirthPlace" />
              <InfoRow label="爱好" :value="current.Hobby" />
              <InfoRow label="个人主页" :value="current.WebUrl" copy />
              <!-- 多源聚合新增：别名来自各站 name + aliases 并集 -->
              <InfoRow label="别名" :value="extraOf(current).aliases?.join(' / ')" />
              <InfoRow label="本地头像" :value="current.ImagePath" copy />
            </div>
            <!-- 多源聚合新增：Wikidata/Wikipedia 简介 -->
            <template v-if="extraOf(current).overview || extraOf(current).tagline">
              <el-divider content-position="left" class="sec-divider">
                <span class="sec-title">简介</span>
              </el-divider>
              <p v-if="extraOf(current).tagline" class="actor-tagline">{{ extraOf(current).tagline }}</p>
              <p v-if="extraOf(current).overview" class="actor-overview">{{ extraOf(current).overview }}</p>
            </template>
            <div v-if="sourceTags.length" class="source-tags">
              <span class="source-label">数据来源</span>
              <el-tag v-for="s in sourceTags" :key="s" size="small" effect="plain" type="info">{{ s }}</el-tag>
            </div>
            <div class="detail-actions">
              <el-button :icon="EditPen" type="primary" size="small" @click="openEdit(current)">编辑信息</el-button>
              <el-button :icon="RefreshRight" size="small" :disabled="syncing" @click="syncOne(current)">同步资料</el-button>
              <el-button :icon="VideoPlay" size="small" @click="onShowSameActor">筛选同演员作品</el-button>
            </div>

            <el-divider content-position="left" class="sec-divider">
              <span class="sec-title">参演作品（<span class="ds-num">{{ videoTotal }}</span>）</span>
            </el-divider>
            <div v-if="videos.length" class="work-list">
              <div v-for="v in videos" :key="v.DataID" class="work-item" :title="v.Title || v.VID" @click="onOpenVideo(v)">
                <img v-if="workCover(v)" :src="workCover(v)" loading="lazy" />
                <div v-else class="no-cover"><el-icon><VideoCamera /></el-icon></div>
                <div class="work-title text-ellipsis">{{ v.VID || v.Title }}</div>
              </div>
              <div v-if="videoTotal > videos.length" class="more-hint">
                仅显示前 {{ videos.length }} 部（共 {{ videoTotal }}）
              </div>
            </div>
            <el-empty v-else description="暂无关联作品" :image-size="60" />
          </template>
        </div>
      </div>
    </div>

    <!-- 同步配置 + 进度 -->
    <ActorSyncDialog v-model="syncDialogVisible" :selected-count="selectedIds.size" @confirm="onSyncConfirm" />
    <ActorSyncProgressDialog ref="progressRef" v-model="progressVisible" @cancel="cancelSync" />
    <!-- 编辑 / 新增演员 -->
    <ActorEditDialog v-model="editDialogVisible" :actor="editingActor" @saved="onActorSaved" />

    <!-- 右键上下文菜单：查看 / 编辑 / 同步 / 删除 -->
    <div v-if="ctxMenu" class="ctx-overlay" @click="closeCtx" @contextmenu.prevent="closeCtx" />
    <div v-if="ctxMenu" class="ctx-menu" :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }">
      <div class="ctx-item" @click="ctxView"><el-icon><View /></el-icon> 查看详情</div>
      <div class="ctx-item" @click="ctxEdit"><el-icon><EditPen /></el-icon> 编辑信息</div>
      <div class="ctx-item" @click="ctxSync"><el-icon><RefreshRight /></el-icon> 同步资料</div>
      <div class="ctx-sep" />
      <div class="ctx-item danger" @click="ctxDelete"><el-icon><Delete /></el-icon> 删除演员</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Search, Refresh, Plus, User, EditPen, VideoPlay, RefreshRight, Check,
  Delete, PictureFilled, VideoCamera, View,
} from '@element-plus/icons-vue'
import TitleBar from '@/components/layout/TitleBar.vue'
import InfoRow from '@/components/common/InfoRow.vue'
import ActorSyncDialog from '@/components/dialog/ActorSyncDialog.vue'
import ActorSyncProgressDialog from '@/components/dialog/ActorSyncProgressDialog.vue'
import ActorEditDialog from '@/components/dialog/ActorEditDialog.vue'
import { useApi } from '@/composables/use-api'
import { useAppStore } from '@/stores/app.store'
import { useDatabaseStore } from '@/stores/database.store'
import { pickImage, parseImageUrls, coverUrl } from '@/utils/image.utils'

interface ActorRow {
  ActorID: number
  Name: string
  VideoCount: number
  ImageUrl?: string
  /** 头像本地落盘路径（展示优先） */
  ImagePath?: string
  /** 本地图加载失败次数，用于降级到远程 */
  _localBroken?: boolean
  Gender?: number
  Birthday?: string
  Age?: number
  Height?: number
  Weight?: number
  Cup?: string
  Chest?: number
  Waist?: number
  Hipline?: number
  BloodType?: string
  Country?: string
  Nation?: string
  BirthPlace?: string
  Hobby?: string
  WebUrl?: string
  WebType?: string
  Grade?: number
  ExtraInfo?: string
}

const { api, hasApi } = useApi()
const appStore = useAppStore()
const dbStore = useDatabaseStore()

const keyword = ref('')
const viewMode = ref<'grid' | 'list'>('grid')
/** 排序方式：name=名称；works_desc/works_asc=按作品数；age_desc/age_asc=按年龄 */
const sortBy = ref<'name' | 'works_desc' | 'works_asc' | 'age_desc' | 'age_asc'>('works_desc')
const list = ref<ActorRow[]>([])
const total = ref(0)
const loading = ref(false)

/**
 * 【性能】增量渲染：库里有 400+ 演员时，一次性把全部卡片挂到 DOM 上会卡住首屏 1~2s。
 * 改为首屏只渲染 PAGE_STEP 位，滚动接近底部时再追加一批；搜索/排序/刷新时重置。
 */
const PAGE_STEP = 60
const displayCount = ref(PAGE_STEP)
const visibleList = computed(() => list.value.slice(0, displayCount.value))
function onListScroll(e: Event): void {
  const el = e.target as HTMLElement | null
  if (!el) return
  // scroll 事件不冒泡，模板里用 .capture 才能收到 el-table 内层的滚动
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 200 && displayCount.value < list.value.length) {
    displayCount.value = Math.min(displayCount.value + PAGE_STEP, list.value.length)
  }
}
const current = ref<ActorRow | null>(null)
const detailLoading = ref(false)
const editMode = ref(false)
const selectedIds = ref<Set<number>>(new Set())

const syncing = ref(false)
const syncDialogVisible = ref(false)
const progressVisible = ref(false)
const progressRef = ref<InstanceType<typeof ActorSyncProgressDialog> | null>(null)
let syncUnsub: (() => void) | null = null

/* ---------------- 编辑 / 新增 / 删除 ---------------- */
const editDialogVisible = ref(false)
const editingActor = ref<Record<string, any> | null>(null)
const repairing = ref(false)

/* ---------------- 参演作品 ---------------- */
const videos = ref<any[]>([])
const videoTotal = ref(0)

const dbId = computed(() => appStore.currentDbId || dbStore.currentDbId || 0)

function norm(raw: any): ActorRow {
  return {
    ActorID: raw.ActorID,
    Name: raw.ActorName ?? raw.name ?? '',
    VideoCount: raw._count ?? raw.VideoCount ?? 0,
    ImageUrl: raw.ImageUrl || raw.thumb || '',
    ImagePath: raw.ImagePath || '',
    _localBroken: false,
    Gender: raw.Gender,
    Birthday: raw.Birthday,
    Age: raw.Age,
    Height: raw.Height,
    Weight: raw.Weight,
    Cup: raw.Cup,
    Chest: raw.Chest,
    Waist: raw.Waist,
    Hipline: raw.Hipline,
    BloodType: raw.BloodType,
    Country: raw.Country,
    Nation: raw.Nation,
    BirthPlace: raw.BirthPlace,
    Hobby: raw.Hobby,
    WebUrl: raw.WebUrl,
    WebType: raw.WebType,
    Grade: raw.Grade,
    ExtraInfo: raw.ExtraInfo,
  }
}

/** 头像地址：本地路径优先，本地缺失（或本地图加载失败）再回落远程 URL */
function avatarOf(a: ActorRow | null): string {
  if (!a) return ''
  if (a._localBroken) return pickImage('', a.ImageUrl)
  return pickImage(a.ImagePath, a.ImageUrl)
}

/** 本地头像 404/损坏时降级到远程地址 */
function onAvatarError(a: ActorRow): void {
  if (a.ImagePath && !a._localBroken) {
    a._localBroken = true
    // 触发响应式更新
    list.value = [...list.value]
    if (current.value?.ActorID === a.ActorID) current.value = { ...current.value, _localBroken: true }
  }
}

/** 参演作品封面：同样本地优先 */
function workCover(v: any): string {
  return coverUrl(parseImageUrls(v?.ImageUrls))
}

function measurements(a: ActorRow | null): string {
  if (!a) return ''
  const parts = [a.Chest, a.Waist, a.Hipline].filter(v => typeof v === 'number' && v > 0)
  return parts.length ? parts.join('-') : ''
}

/** 解析演员的 ExtraInfo（别名/简介/外链/字段来源 JSON 容器），非法 JSON 视为空对象 */
function extraOf(actor: ActorRow | null): Record<string, any> {
  if (!actor) return {}
  try {
    const raw = (actor as any).ExtraInfo
    if (!raw) return {}
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {}
  } catch {
    return {}
  }
}

/** 当前演员的「数据来源」标签：来自 ExtraInfo 的 fieldSources / sourceUrls / providerIds，或 WebType（+ 连接） */
const sourceTags = computed<string[]>(() => {
  if (!current.value) return []
  const extra = extraOf(current.value)
  const set = new Set<string>()
  for (const key of ['fieldSources', 'sourceUrls', 'providerIds'] as const) {
    const obj = extra[key]
    if (obj && typeof obj === 'object') Object.keys(obj).forEach(k => k && set.add(k))
  }
  const wt = (current.value as any).WebType
  if (wt && typeof wt === 'string') wt.split('+').forEach(k => k && set.add(k))
  return Array.from(set).filter(Boolean)
})

let searchTimer: ReturnType<typeof setTimeout> | null = null
function onSearch(): void {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => void reload(), 350)
}

/** 切换排序方式后立即刷新列表 */
watch(sortBy, () => void reload())

async function reload(): Promise<void> {
  if (!hasApi) { ElMessage.warning('当前环境不支持读取演员'); return }
  loading.value = true
  try {
    // 后端已改为 GROUP BY 聚合（444 位演员实测 651ms → 3ms），这里直接取满一页，
    // 首屏压力交给前端增量渲染处理，避免「仅显示前 200 位」的截断困惑。
    const r: any = await api.actor.list({ dbId: dbId.value, keyword: keyword.value.trim(), page: 1, pageSize: 500, sort: sortBy.value })
    if (r?.ok && r.data) {
      list.value = (r.data.list || []).map(norm)
      total.value = r.data.total || list.value.length
      displayCount.value = PAGE_STEP
    } else {
      ElMessage.error('演员列表加载失败：' + (r?.error || '未知错误'))
    }
  } catch (e: any) {
    ElMessage.error('演员列表异常：' + (e?.message || String(e)))
  } finally {
    loading.value = false
  }
}

function onCardClick(a: ActorRow): void {
  if (editMode.value) { toggleSelect(a.ActorID, !selectedIds.value.has(a.ActorID)); return }
  selectActor(a)
}
/** 点击头像：右侧查看演员详情 */
function onAvatarClick(a: ActorRow): void {
  if (editMode.value) { toggleSelect(a.ActorID, !selectedIds.value.has(a.ActorID)); return }
  selectActor(a)
}
/** 点击名称/作品数：进入该演员的作品筛选 */
function onNameClick(a: ActorRow): void {
  if (editMode.value) { toggleSelect(a.ActorID, !selectedIds.value.has(a.ActorID)); return }
  filterByActor(a)
}
/** 按演员名跳转到主界面「作品筛选」Tab（经主进程解析 ActorID 后由 MainView 接收） */
function filterByActor(a: ActorRow): void {
  if (!a?.Name) return
  if (!hasApi || !(api as any).window?.showActorFromDetail) {
    ElMessage.info('请在主界面搜索：' + a.Name)
    return
  }
  try { (api as any).window.showActorFromDetail(a.Name) } catch { /* ignore */ }
}
function onRowChange(a: ActorRow | null): void {
  if (a) selectActor(a)
}
function selectActor(a: ActorRow): void {
  detailLoading.value = true
  current.value = { ...a }
  videos.value = []
  videoTotal.value = 0
  void loadDetail(a.ActorID)
  void loadVideos(a.ActorID)
  setTimeout(() => { detailLoading.value = false }, 120)
}

/** 拉取完整演员信息（列表接口只返回部分字段，这里补全三围/民族/备注等） */
async function loadDetail(actorId: number): Promise<void> {
  if (!hasApi || typeof api.actor.get !== 'function') return
  try {
    const r: any = await api.actor.get({ actorId, dbId: dbId.value })
    if (r?.ok && r.data) {
      const d = r.data
      // 保留用户交互态（本地图是否加载失败）
      const broken = current.value?._localBroken
      current.value = { ...norm(d), Name: d.ActorName ?? current.value?.Name ?? '', _localBroken: broken }
    }
  } catch { /* 详情加载失败不阻塞主流程，沿用列表字段 */ }
}

async function loadVideos(actorId: number): Promise<void> {
  if (!hasApi || typeof api.actor.videos !== 'function') return
  try {
    const r: any = await api.actor.videos({ actorId, dbId: dbId.value, page: 1, pageSize: 60 })
    if (r?.ok && r.data) {
      videos.value = r.data.list || []
      videoTotal.value = Number(r.data.total || videos.value.length)
    }
  } catch { /* ignore */ }
}

function onOpenVideo(v: any): void {
  if (!v) return
  // 打开该影片的独立详情窗口（与主页 VideoGrid 双击行为一致）
  if (hasApi && (api as any).window?.openDetails) {
    try { void (api as any).window.openDetails(Number(v.DataID ?? v.dataID)); return } catch { /* ignore */ }
  }
  ElMessage.info(`请在主界面查看：${v?.VID || v?.Title || ''}`)
}
function onShowSameActor(): void {
  if (!current.value) return
  // 跳转到主界面「按演员筛选」标签页
  filterByActor(current.value)
}

function toggleSelect(id: number, val: boolean): void {
  if (val) selectedIds.value.add(id); else selectedIds.value.delete(id)
  // 触发响应式更新
  selectedIds.value = new Set(selectedIds.value)
}
function clearSelection(): void { selectedIds.value = new Set() }

/* ---------------- 右键上下文菜单：查看 / 编辑 / 同步 / 删除 ---------------- */
const ctxMenu = ref<{ actor: ActorRow; x: number; y: number } | null>(null)

function onCardCtx(a: ActorRow, e: MouseEvent): void {
  ctxMenu.value = { actor: a, ...clamp(e.clientX, e.clientY) }
}
function onRowCtx(row: any, _col: any, e: MouseEvent): void {
  ctxMenu.value = { actor: row as ActorRow, ...clamp(e.clientX, e.clientY) }
}
function clamp(x: number, y: number): { x: number; y: number } {
  const w = typeof window !== 'undefined' ? window.innerWidth : 1280
  const h = typeof window !== 'undefined' ? window.innerHeight : 720
  return { x: Math.max(8, Math.min(x, w - 176)), y: Math.max(8, Math.min(y, h - 190)) }
}
function closeCtx(): void { ctxMenu.value = null }
function ctxView(): void { if (ctxMenu.value) selectActor(ctxMenu.value.actor); closeCtx() }
function ctxEdit(): void { if (ctxMenu.value) openEdit(ctxMenu.value.actor); closeCtx() }
function ctxSync(): void { if (ctxMenu.value) syncOne(ctxMenu.value.actor); closeCtx() }
async function ctxDelete(): Promise<void> {
  const a = ctxMenu.value?.actor
  closeCtx()
  if (!a) return
  if (typeof api.actor.remove !== 'function') { ElMessage.warning('当前环境不支持删除演员'); return }
  try {
    await ElMessageBox.confirm(`确认删除演员「${a.Name}」？删除后仅解除其与影片的关联，影片文件不受影响。`, '删除演员', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
  } catch {
    return // 用户取消
  }
  try {
    const r: any = await api.actor.remove({ actorIds: [a.ActorID] })
    if (r?.ok) { ElMessage.success(`已删除「${a.Name}」`); if (current.value?.ActorID === a.ActorID) current.value = null; await reload() }
    else { ElMessage.error('删除失败：' + (r?.error || '未知错误')) }
  } catch (e: any) {
    ElMessage.error('删除异常：' + (e?.message || String(e)))
  }
}

function openSyncDialog(): void { syncDialogVisible.value = true }

/* ---------------- 同步演员信息 ---------------- */
function ensureSub(): void {
  if (syncUnsub) return
  if (typeof (api as any).actor?.onSyncProgress === 'function') {
    syncUnsub = (api as any).actor.onSyncProgress((p: any) => progressRef.value?.push(p))
  }
}

async function runSync(payload: any): Promise<void> {
  if (!hasApi || !(api as any).actor?.sync) {
    ElMessage.warning('当前环境不支持同步演员信息')
    return
  }
  if (!dbId.value) { ElMessage.warning('请先选择一个数据库'); return }
  ensureSub()
  syncing.value = true
  progressVisible.value = true
  // 等待进度对话框挂载完成，确保 ref 就绪、首帧 start 事件不丢失
  await nextTick()
  try {
    const r: any = await (api as any).actor.sync(payload)
    if (!r?.ok) ElMessage.error('同步启动失败：' + (r?.error || '未知错误'))
    else {
      const d = r.data
      if (d?.canceled) {
        ElMessage.warning(`同步已取消：成功 ${d.success}/${d.total}`)
      } else {
        ElMessage.success(`同步完成：成功 ${d.success}，失败 ${d.failed}，跳过 ${d.skipped}，下载头像 ${d.imageCount}`)
        void reload()
      }
    }
  } catch (e: any) {
    ElMessage.error('同步异常：' + (e?.message || String(e)))
  } finally {
    // 进度框会在收到 done 事件后保持展示；稍后清理订阅
    setTimeout(() => {
      syncing.value = false
      if (syncUnsub) { try { syncUnsub() } catch { /* ignore */ } syncUnsub = null }
    }, 1200)
  }
}

function onSyncConfirm(opt: { scope: 'selected' | 'missing' | 'all'; site: string; downloadImage: boolean; overrideInfo: boolean }): void {
  const options = { site: opt.site, downloadImage: opt.downloadImage, overrideInfo: opt.overrideInfo }
  if (opt.scope === 'selected') {
    const ids = Array.from(selectedIds.value)
    if (!ids.length) { ElMessage.warning('请先勾选演员'); return }
    void runSync({ dbId: dbId.value, actorIds: ids, options })
  } else if (opt.scope === 'missing') {
    void runSync({ dbId: dbId.value, onlyMissing: true, options })
  } else {
    void runSync({ dbId: dbId.value, options })
  }
}

function syncSelected(): void {
  const ids = Array.from(selectedIds.value)
  if (!ids.length) { ElMessage.warning('请先勾选演员'); return }
  void runSync({ dbId: dbId.value, actorIds: ids, options: { site: 'auto', downloadImage: true, overrideInfo: false } })
}

function syncOne(a: ActorRow): void {
  void runSync({ dbId: dbId.value, actorIds: [a.ActorID], options: { site: 'auto', downloadImage: true, overrideInfo: false } })
}

function cancelSync(): void {
  ;(api as any).actor?.cancel?.()
  ElMessage.info('已发送取消请求，后台将停止后续同步')
}

/* ---------------- 编辑 / 新增 / 删除 ---------------- */
function openCreate(): void {
  editingActor.value = null
  editDialogVisible.value = true
}

function openEdit(a: ActorRow | null): void {
  if (!a?.ActorID) { ElMessage.warning('请先选择演员'); return }
  // 展开成后端期望的扁平字段（ActorName / ImagePath / ...）
  editingActor.value = {
    ActorID: a.ActorID,
    ActorName: a.Name,
    Gender: a.Gender ?? 0,
    Birthday: a.Birthday ?? '',
    Age: a.Age ?? 0,
    Height: a.Height ?? 0,
    Weight: a.Weight ?? 0,
    Cup: a.Cup ?? 'Z',
    Chest: a.Chest ?? 0,
    Waist: a.Waist ?? 0,
    Hipline: a.Hipline ?? 0,
    BloodType: a.BloodType ?? '',
    Country: a.Country ?? '',
    Nation: a.Nation ?? '',
    BirthPlace: a.BirthPlace ?? '',
    Hobby: a.Hobby ?? '',
    WebUrl: a.WebUrl ?? '',
    WebType: a.WebType ?? '',
    Grade: a.Grade ?? 0,
    ExtraInfo: a.ExtraInfo ?? '',
    ImageUrl: a.ImageUrl ?? '',
    ImagePath: a.ImagePath ?? '',
  }
  editDialogVisible.value = true
}

async function onActorSaved(actor: any): Promise<void> {
  const id = Number(actor?.ActorID || 0)
  await reload()
  if (id) {
    const hit = list.value.find(x => x.ActorID === id)
    if (hit) selectActor(hit)
  }
}

async function onDeleteSelected(): Promise<void> {
  const ids = Array.from(selectedIds.value)
  if (!ids.length) { ElMessage.warning('请先勾选演员'); return }
  if (typeof api.actor.remove !== 'function') { ElMessage.warning('当前环境不支持删除演员'); return }
  try {
    await ElMessageBox.confirm(
      `将删除 ${ids.length} 位演员，并解除其与影片的关联（影片文件不受影响）。`,
      '删除演员',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch {
    return // 用户取消
  }
  try {
    const r: any = await api.actor.remove({ actorIds: ids })
    if (r?.ok) {
      ElMessage.success(`已删除 ${ids.length} 位演员`)
      if (current.value && ids.includes(current.value.ActorID)) current.value = null
      clearSelection()
      await reload()
    } else {
      ElMessage.error('删除失败：' + (r?.error || '未知错误'))
    }
  } catch (e: any) {
    ElMessage.error('删除异常：' + (e?.message || String(e)))
  }
}

/**
 * 修复本地图片路径：把磁盘上已存在、但库里没记录的封面/缩略图/演员头像路径补写进库。
 * 典型场景：升级前就下载过图片、手动往图片目录拷过图、刮削中途取消。
 */
async function onRepairLocalPaths(): Promise<void> {
  if (!hasApi || typeof api.actor.syncLocalPaths !== 'function') {
    ElMessage.warning('当前环境不支持修复本地图片路径')
    return
  }
  repairing.value = true
  try {
    const r: any = await api.actor.syncLocalPaths({ dbId: dbId.value, force: false })
    if (!r?.ok) { ElMessage.error('修复失败：' + (r?.error || '未知错误')); return }
    const v = r.data?.videos || {}
    const a = r.data?.actors || {}
    ElMessage.success(
      `已修复：影片 ${v.updated || 0} 条（封面 ${v.big || 0} / 缩略图 ${v.small || 0}），` +
      `演员头像 ${a.updated || 0} 位（共 ${a.withImage || 0} 位有本地头像）`,
    )
    void reload()
  } catch (e: any) {
    ElMessage.error('修复异常：' + (e?.message || String(e)))
  } finally {
    repairing.value = false
  }
}

onMounted(reload)
onBeforeUnmount(() => { if (syncUnsub) { try { syncUnsub() } catch { /* ignore */ } syncUnsub = null } })
</script>

<style scoped>
.actor-root {
  width:100%; height:100%; flex:1; min-width:0; min-height:0;
  display:flex; flex-direction:column; background:var(--window-bg); color:var(--window-fg); overflow:hidden;
  /* 演员页是主页内容区里的一个 Tab，真实可用宽 = 窗口 − 侧栏(140~500 可拖) − 分隔条。
     用视口断点会出现「侧栏拖宽、右栏已被挤扁，断点却不触发」，因此这里自建容器查询。 */
  container: actorview / inline-size;
}
.actor-body { flex:1; min-width:0; min-height:0; overflow:hidden; display:flex; flex-direction:column; padding: var(--sp-4); }
.toolbar { display:flex; align-items:center; gap:var(--sp-2); margin-bottom: var(--sp-3); flex-wrap: wrap; }
.tb-search { width: 240px; }
.tb-gap { margin-left: var(--sp-3); }
.tb-spacer { flex: 1 1 auto; }
.tb-sort { width: 150px; }
.batch-bar {
  display:flex; align-items:center; gap:var(--sp-3); margin-bottom: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  background: var(--chip-primary-bg); color: var(--chip-primary-fg);
  border: 1px solid var(--chip-primary-border);
  border-radius: var(--r-lg); font-size: var(--fs-base);
}
.actor-content { flex:1; min-height:0; display:grid; grid-template-columns: 1fr 380px; gap: var(--sp-4); overflow:hidden; }
.actor-list-pane { overflow:auto; min-height:0; padding-right: 4px; }
.actor-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(140px,1fr)); gap: var(--sp-3); padding: 4px; }

.actor-card {
  position: relative; display:flex; flex-direction:column; align-items:center; gap:6px;
  padding: var(--sp-3) var(--sp-2);
  border-radius: var(--r-xl); border:1px solid var(--divider-color); background: var(--sidebar-bg);
  cursor:pointer; box-shadow: var(--elev-1);
  /* 入场交给 .ds-enter（按 --i 错峰，backwards 填充不锁 transform，
     不会吃掉下面的 hover 抬升）；这里不再单独声明 animation。 */
  transition:
    transform var(--dur-base) var(--ease-smooth),
    box-shadow var(--dur-base) var(--ease-smooth),
    border-color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard);
}
.actor-card:hover {
  transform: translateY(-3px);
  box-shadow: var(--elev-3);
  border-color: var(--el-color-primary);
  background: var(--sidebar-hover-bg);
}
.actor-card:focus-visible {
  outline: none;
  border-color: var(--el-color-primary);
  box-shadow: 0 0 0 2px var(--el-color-primary-light-5, #a0cfff), var(--elev-2);
}
.actor-card.active {
  border-color: var(--el-color-primary); background: var(--sidebar-active-bg);
  box-shadow: 0 0 0 1px var(--el-color-primary), var(--elev-2);
}
/* 选中态再补一道顶部细条：与主页侧栏/TabBar 用同一种「当前项」语言 */
.actor-card.active::after {
  content: '';
  position: absolute;
  left: 50%; transform: translateX(-50%);
  top: -1px; width: 28px; height: 2px;
  border-radius: var(--r-full);
  background: var(--el-color-primary);
}
/* 首屏骨架 */
.sk-actor { pointer-events: none; cursor: default; }
.sk-avatar { width: 72px; height: 72px; border-radius: 50%; flex-shrink: 0; }
.sk-line { height: 11px; width: 64%; border-radius: var(--r-xs); }
.sk-line.sm { height: 9px; width: 40%; }
.actor-card .avatar {
  width:72px; height:72px; border-radius:50%; overflow:hidden; background: var(--window-bg);
  border:2px solid var(--divider-color); display:flex; align-items:center; justify-content:center;
  color:var(--window-muted-fg); position:relative; flex-shrink:0;
  transition: transform var(--dur-base) var(--ease-spring), border-color var(--dur-fast) var(--ease-standard);
}
.actor-card:hover .avatar { transform: scale(1.06); border-color: var(--el-color-primary-light-5); }
.actor-card .avatar img { width:100%; height:100%; object-fit:cover; }
.actor-card .name { font-size: var(--fs-base); font-weight: var(--fw-semibold); max-width:100%; cursor:pointer; letter-spacing: var(--ls-snug); }
.actor-card .name:hover { color: var(--el-color-primary); }
.actor-card .sub { font-size: var(--fs-sm); color: var(--window-muted-fg); cursor:pointer; }
.actor-card .sub:hover { color: var(--el-color-primary); }
/* 列表视图「姓名」列：可点击跳转作品筛选 */
.link-name { color: var(--el-color-primary); cursor: pointer; }
.link-name:hover { text-decoration: underline; }
.pick { position:absolute; top:6px; left:6px; z-index:2; background: rgba(255,255,255,.85); border-radius: var(--r-sm); padding:1px 3px; }

/* 同步按钮：卡片上悬停才浮现；详情页大头像上常驻。
   注意嵌套 hover 的优先级：`.actor-card:hover .sync-btn`(0,3,0) 会压过 `.sync-btn:hover`(0,2,0)，
   所以按钮自身的悬停态必须写成 `.actor-card:hover .sync-btn:hover` 才生效。 */
.sync-btn {
  position:absolute; top:6px; right:6px; width:26px; height:26px; border-radius: var(--r-full);
  border:none; background: var(--el-color-success); color:#fff; cursor:pointer;
  display:flex; align-items:center; justify-content:center;
  box-shadow: 0 2px 8px rgba(103,194,58,.35);
  opacity: 0; transform: scale(.85);
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    transform var(--dur-base) var(--ease-spring),
    filter var(--dur-fast) var(--ease-standard);
}
.actor-card:hover .sync-btn { opacity: 1; transform: none; }
.actor-card:hover .sync-btn:hover { transform: scale(1.1); filter: brightness(1.08); }
.actor-detail-pane .sync-btn { opacity: 1; transform: none; }
.actor-detail-pane .sync-btn:hover { transform: scale(1.1); filter: brightness(1.08); }
.sync-btn:disabled { opacity:.45; cursor:default; }
/* 详情大头像：按钮定位到头像容器右下角之外，确保不被头像 overflow:hidden 裁切、便于点击 */
.big-avatar-wrap { position: relative; flex-shrink: 0; }
.sync-btn.big { top: auto; right:-10px; bottom:-10px; width:32px; height:32px; }

.more-hint { margin-top: var(--sp-3); font-size: var(--fs-sm); color: var(--window-muted-fg); text-align:center; }

.actor-detail-pane {
  padding: var(--sp-4) var(--sp-5); overflow:auto; min-height:0;
  background: var(--sidebar-bg); border: 1px solid var(--divider-color); border-radius: var(--r-xl);
  box-shadow: var(--elev-1);
}
.empty-detail { height:100%; display:flex; align-items:center; justify-content:center; }
.detail-header { display:flex; gap: var(--sp-4); align-items:center; }
.big-avatar {
  width:120px; height:120px; border-radius: var(--r-xl); overflow:hidden; background: var(--window-bg);
  display:flex; align-items:center; justify-content:center;
  border:2px solid var(--divider-color); color:var(--window-muted-fg); flex-shrink:0; position:relative;
  box-shadow: var(--elev-2);
}
.big-avatar img { width:100%; height:100%; object-fit:cover; }
.detail-meta .name {
  font-size: var(--fs-2xl); margin: 0 0 var(--sp-2);
  font-weight: var(--fw-bold); letter-spacing: var(--ls-tight); line-height: var(--lh-tight);
}
/* 性别/作品数徽标：与姓名之间留出比姓名行高更大的呼吸，避免挤成一团 */
.meta-tags { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
/* 分区标题：小字号 + 弱化色，靠位置而不是加粗建立层级 */
.sec-divider { margin: var(--sp-4) 0 var(--sp-2); }
.sec-title { font-size: var(--fs-sm); color: var(--window-muted-fg); letter-spacing: var(--ls-wide); }
.detail-actions { margin-top: var(--sp-3); display: flex; gap: var(--sp-2); flex-wrap: wrap; }
.detail-info-grid { display:flex; flex-direction:column; gap:2px; }

.work-list { display:grid; grid-template-columns: repeat(auto-fill, minmax(96px,1fr)); gap: var(--sp-3); }
.work-item {
  cursor:pointer; border-radius: var(--r-md); overflow:hidden; background: var(--window-bg);
  border: 1px solid var(--divider-color);
  transition: transform var(--dur-base) var(--ease-smooth), box-shadow var(--dur-base) var(--ease-smooth);
}
.work-item:hover { transform: translateY(-3px); box-shadow: var(--elev-2); }
/* 作品封面按比例取高，不再写死 116px：列宽随面板伸缩时高度跟着走，
   也不会出现「图比框扁 → 上下露出纯黑底」。cover 裁切对 96px 的小图格是可接受的，
   但底色必须跟随卡片，不能用写死的 #000。 */
.work-item img {
  width:100%; aspect-ratio: 3 / 4; object-fit: cover; object-position: center top;
  display:block; background: var(--window-bg);
  transition: transform var(--dur-slower) var(--ease-smooth);
}
.work-item:hover img { transform: scale(1.05); }
.work-item .no-cover {
  width:100%; aspect-ratio: 3 / 4; display:flex; align-items:center; justify-content:center;
  color: var(--window-muted-fg); background: var(--window-bg);
}
.work-title { font-size: var(--fs-sm); padding: 4px 6px; color: var(--window-fg); }

/* 右键上下文菜单 */
.ctx-overlay { position: fixed; inset: 0; z-index: 2000; }
.ctx-menu {
  position: fixed; z-index: 2001; min-width: 160px;
  background: var(--window-bg); border: 1px solid var(--divider-color);
  border-radius: var(--r-lg); box-shadow: var(--elev-3); padding: var(--sp-1);
  color: var(--window-fg); user-select: none; overflow: hidden;
}
.ctx-item {
  display:flex; align-items:center; gap:var(--sp-2); padding:7px var(--sp-3);
  border-radius: var(--r-sm); cursor:pointer; font-size: var(--fs-base);
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.ctx-item:hover { background: var(--sidebar-hover-bg); color: var(--el-color-primary); }
.ctx-item.danger { color: var(--el-color-danger); }
.ctx-item.danger:hover { background: var(--chip-danger-bg); color: var(--chip-danger-fg); }
.ctx-sep { height:1px; background: var(--divider-color); margin: var(--sp-1); }

/* 响应式：内容区（不是窗口）偏窄时详情面板落到下方 —— 固定 380px 的右栏会被挤到不可读。
   阈值按「左栏至少三列（3×140）+ 右栏 380 + 间距」反推，约 860px。 */
@container actorview (max-width: 860px) {
  .actor-content { grid-template-columns: 1fr; grid-template-rows: minmax(200px, 1fr) minmax(0, auto); overflow: auto; }
  .actor-detail-pane { max-height: 46%; }
}
/* 更窄：头像列收一列，避免每张卡片被压成一条 */
@container actorview (max-width: 620px) {
  .actor-grid { grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); }
  .actor-card .avatar { width: 60px; height: 60px; }
}
</style>
