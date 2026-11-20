<!--
  演员管理 ActorView.vue（对应 Window_EditActor / ActorInfoView）
  - 接入真实 actor:list（带作品数 _count）
  - 排序：与主页工具条同一套「字段下拉 + 方向箭头」语义，替代原先五档冗余文案
  - 工具栏「同步演员信息」按钮：按演员名抓取资料并写回库内，进度实时显示（actor:syncProgress）
-->
<template>
  <div class="actor-root">
    <div class="actor-body">
      <!-- ============ 工具条：三语义簇（查阅 / 视图 / 操作） ============ -->
      <div class="av-bar">
        <div class="av-search">
          <el-input v-model="keyword" placeholder="搜索演员名..." clearable size="small" @input="onSearch">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
        </div>

        <div class="av-spacer" />

        <!-- 视图 + 排序：属于「怎么看」 -->
        <div class="av-group">
          <el-radio-group v-model="viewMode" size="small" class="vm">
            <el-tooltip content="海报视图" placement="bottom">
              <el-radio-button value="grid"><el-icon :size="15"><Grid /></el-icon><span class="vm-lbl">网格</span></el-radio-button>
            </el-tooltip>
            <el-tooltip content="表格视图" placement="bottom">
              <el-radio-button value="list"><el-icon :size="15"><Tickets /></el-icon><span class="vm-lbl">列表</span></el-radio-button>
            </el-tooltip>
          </el-radio-group>

          <div class="av-sort">
            <span class="av-sort-lbl">排序</span>
            <el-select v-model="sortField" size="small" class="sort-sel">
              <el-option label="名称" value="name" />
              <el-option label="作品数" value="works" />
              <el-option label="年龄" value="age" />
            </el-select>
            <!-- 箭头即方向：向下 = 倒序（大→小 / Z→A），向上 = 正序 -->
            <el-tooltip :content="sortAsc ? '当前正序，点击切为倒序' : '当前倒序，点击切为正序'" placement="bottom">
              <button class="sort-dir" :class="{ 'is-asc': sortAsc }" :aria-label="sortAsc ? '正序' : '倒序'" @click="sortAsc = !sortAsc">
                <el-icon :size="14"><ArrowDown /></el-icon>
              </button>
            </el-tooltip>
          </div>
        </div>

        <!-- 操作：属于「做什么」 -->
        <div class="av-group">
          <el-button size="small" type="primary" :icon="Plus" @click="openCreate">新增</el-button>
          <el-tooltip content="重新读取" placement="bottom">
            <el-button size="small" :icon="Refresh" circle class="act-icon" @click="reload" />
          </el-tooltip>
          <el-button
            size="small"
            :type="editMode ? 'warning' : 'default'"
            :plain="editMode"
            :icon="editMode ? Check : EditPen"
            @click="editMode = !editMode">
            {{ editMode ? '完成' : '选择' }}
          </el-button>
          <el-button
            size="small"
            type="success"
            :icon="RefreshRight"
            :disabled="syncing"
            @click="openSyncDialog">同步</el-button>
        </div>
      </div>

      <!-- ============ 结果轨：以最小成本交代「有多少 / 怎么排」 ============ -->
      <div class="av-rail">
        <span class="rail-count"><b class="ds-num">{{ total || list.length }}</b> 位演员</span>
        <span class="rail-dot" />
        <span class="rail-sort">按 <b>{{ sortLabel }}</b> <em>{{ sortAsc ? '正序' : '倒序' }}</em></span>
        <span class="rail-spacer" />
        <span v-if="loading" class="rail-live"><el-icon class="spin"><Refresh /></el-icon> 载入中</span>
        <span v-else-if="list.length" class="rail-shown ds-num">显示 {{ visibleList.length }} / {{ list.length }}</span>
      </div>

      <!-- ============ 批量条：grid 行高折叠，不产生布局跳动 ============ -->
      <div class="batch-wrap" :class="{ 'is-open': editMode && selectedIds.size > 0 }">
        <div class="batch-inner">
          <div class="batch-bar">
            <span class="bb-count ds-num">{{ selectedIds.size }}</span>
            <span class="bb-text">已选中</span>
            <el-button size="small" type="success" plain :icon="RefreshRight" :disabled="syncing" @click="syncSelected">同步选中</el-button>
            <el-button size="small" type="danger" plain :icon="Delete" :disabled="syncing" @click="onDeleteSelected">删除选中</el-button>
            <el-button size="small" text @click="clearSelection">清空</el-button>
          </div>
        </div>
      </div>

      <div class="actor-content">
        <!-- 左：列表/网格 -->
        <div ref="listPaneRef" class="actor-list-pane" @scroll.capture="onListScroll">
          <!-- 首屏骨架：与真实卡片同列宽/同画幅，数据到达时零位移 -->
          <div v-if="loading && !list.length" class="actor-grid" aria-busy="true">
            <div v-for="n in 10" :key="'sk' + n" class="a-card sk-card">
              <div class="sk-shot ds-skeleton" />
            </div>
          </div>
          <div v-else-if="!list.length" class="a-empty">
            <div class="a-empty-art"><el-icon :size="28"><UserFilled /></el-icon></div>
            <p class="a-empty-t">{{ keyword ? '没有匹配的演员' : '演员库还是空的' }}</p>
            <p class="a-empty-d">{{ keyword ? '换个更短的关键词试试，或先完成刮削再回来' : '在主界面扫描视频并完成刮削后，演员会自动出现在这里' }}</p>
            <el-button v-if="keyword" size="small" text @click="keyword = ''; void reload()">清空关键词</el-button>
          </div>
          <div v-else-if="viewMode === 'grid'" class="actor-grid" :class="{ 'is-picking': editMode }">
            <article v-for="(a, i) in visibleList" :key="a.ActorID"
                 class="a-card ds-enter"
                 :class="{ active: current?.ActorID === a.ActorID, picked: selectedIds.has(a.ActorID) }"
                 :style="{ '--i': i % 12, '--h': hueOf(a) }"
                 :data-actor-id="a.ActorID"
                 tabindex="0"
                 :aria-label="`${a.Name}，作品 ${a.VideoCount || 0} 部。点海报看作品，点名字看档案`"
                 @keydown.enter.prevent="onCardClick(a)"
                 @click="onCardClick(a)"
                 @contextmenu.prevent="onCardCtx(a, $event)">
              <!-- 海报区 = 「看作品」。整张卡最大的可点面积留给最常用动作，
                   不必再「先开档案 → 再点看作品」两步走。 -->
              <div class="a-shot" @click.stop="onPosterClick(a)">
                <img v-if="avatarOf(a)" class="a-img" :src="avatarOf(a)" loading="lazy" @error="onAvatarError(a)" />
                <div v-else class="a-ph"><span>{{ initialOf(a) }}</span></div>
                <div class="a-scrim" />
                <span class="a-badge ds-num">{{ a.VideoCount || 0 }} 部</span>
                <button v-if="!editMode" class="a-sync" title="同步该演员" :disabled="syncing" @click.stop="syncOne(a)">
                  <el-icon :size="13"><RefreshRight /></el-icon>
                </button>
                <label v-if="editMode" class="a-pick" @click.stop>
                  <el-checkbox :model-value="selectedIds.has(a.ActorID)" @change="(v:any) => toggleSelect(a.ActorID, v)" />
                </label>
                <!-- 悬停提示：把「点这里会发生什么」写在当场，
                     否则双入口只是隐藏知识，用户永远只会点中间。 -->
                <span v-if="!editMode" class="a-hint a-hint-work">
                  <el-icon :size="12"><VideoPlay /></el-icon>看作品
                </span>
                <div class="a-foot" @click.stop="onNameClick(a)">
                  <div class="a-name text-ellipsis" :title="a.Name">{{ a.Name }}</div>
                  <div v-if="metaLine(a)" class="a-sub text-ellipsis">{{ metaLine(a) }}</div>
                  <span v-if="!editMode" class="a-hint a-hint-info">
                    <el-icon :size="12"><Postcard /></el-icon>档案
                  </span>
                </div>
              </div>
            </article>
          </div>
          <div v-else class="actor-table">
            <el-table :data="visibleList" stripe highlight-current-row height="100%"
                      @current-change="onRowChange"
                      @row-contextmenu="onRowCtx">
              <el-table-column label="选择" width="56" v-if="editMode">
                <template #default="{ row }">
                  <el-checkbox :model-value="selectedIds.has(row.ActorID)"
                               @change="(v:any) => toggleSelect(row.ActorID, v)" />
                </template>
              </el-table-column>
              <!-- 列表视图沿用同一套双入口：头像=看作品，姓名=看档案 -->
              <el-table-column label="头像" width="72" align="center">
                <template #default="{ row }">
                  <el-avatar :size="40" class="row-avatar" :title="`看 ${row.Name} 的作品`" @click.stop="onPosterClick(row)">
                    <img v-if="avatarOf(row)" :src="avatarOf(row)" loading="lazy" @error="onAvatarError(row)" />
                    <el-icon v-else><User /></el-icon>
                  </el-avatar>
                </template>
              </el-table-column>
              <el-table-column label="姓名" min-width="140">
                <template #default="{ row }">
                  <span class="link-name" :title="`查看 ${row.Name} 的档案`" @click.stop="onNameClick(row)">{{ row.Name }}</span>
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
          </div>

          <div v-if="visibleList.length < list.length" class="more-hint ds-num">
            已显示 {{ visibleList.length }} / {{ list.length }} 位，继续下滑加载更多
          </div>
          <div v-else-if="total > list.length" class="more-hint ds-num">仅显示前 {{ list.length }} 位（共 {{ total }}）</div>
        </div>

        <!-- 右：详情 -->
        <div class="actor-detail-pane" v-loading="detailLoading">
          <div v-if="!current" class="empty-detail">
            <div class="ed-art"><el-icon :size="28"><UserFilled /></el-icon></div>
            <p class="ed-t">未选择演员</p>
            <p class="ed-d">挑一张卡片，这里会展开她的完整档案与参演作品</p>
          </div>
          <template v-else>
            <div class="d-hero">
              <!-- 【修复】同步按钮必须放在裁切框之外：早先它嵌在被 overflow:hidden
                   的头像里，右下大半被裁掉、几乎点不到。现在 .d-poster 只负责定位，
                   .d-frame 才做裁切。 -->
              <div class="d-poster" :style="{ '--h': hueOf(current) }">
                <div class="d-frame">
                  <img v-if="avatarOf(current)" :src="avatarOf(current)" @error="onAvatarError(current)" />
                  <div v-else class="a-ph"><span>{{ initialOf(current) }}</span></div>
                </div>
                <button v-if="!editMode && !editing" class="a-sync big" title="同步该演员" :disabled="syncing" @click="syncOne(current)">
                  <el-icon :size="14"><RefreshRight /></el-icon>
                </button>
              </div>
              <div class="d-id">
                <el-input v-if="editing" v-model="draft.ActorName" class="d-name-edit" size="large" placeholder="演员姓名" maxlength="100" />
                <h2 v-else class="d-name">{{ current.Name }}</h2>
                <div class="d-tags">
                  <span class="d-chip" :class="genderClass(current)">{{ genderText(current) }}</span>
                  <span class="d-chip"><b class="ds-num">{{ current.VideoCount || 0 }}</b> 部作品</span>
                </div>
                <div class="d-actions">
                  <template v-if="editing">
                    <el-button size="small" type="primary" :icon="Check" :loading="saving" @click="saveInline">保存</el-button>
                    <el-button size="small" :icon="Close" @click="cancelInline">取消</el-button>
                  </template>
                  <template v-else>
                    <el-button size="small" type="primary" :icon="EditPen" @click="startInlineEdit">编辑</el-button>
                    <el-button size="small" :icon="RefreshRight" :disabled="syncing" @click="syncOne(current)">同步</el-button>
                    <el-button size="small" :icon="VideoPlay" @click="onShowSameActor">看作品</el-button>
                  </template>
                </div>
              </div>
            </div>

            <div class="d-sec">
              <span class="d-sec-t">档案</span>
              <button v-if="!editing" class="d-sec-act" type="button" @click="startInlineEdit">
                <el-icon :size="12"><EditPen /></el-icon>就地修改
              </button>
            </div>

            <!-- 只读：规格表 -->
            <div v-if="!editing" class="d-sheet">
              <InfoRow label="生日" :value="current.Birthday" />
              <InfoRow label="年龄" :value="current.Age" />
              <InfoRow label="身高" :value="current.Height ? current.Height + ' cm' : ''" />
              <InfoRow label="体重" :value="current.Weight ? current.Weight + ' kg' : ''" />
              <InfoRow label="罩杯" :value="current.Cup && current.Cup !== 'Z' ? current.Cup : ''" />
              <InfoRow label="三围" :value="measurements(current)" />
              <InfoRow label="血型" :value="current.BloodType" />
              <InfoRow label="国家" :value="current.Country" />
              <InfoRow label="民族" :value="current.Nation" />
              <InfoRow label="出生地" :value="current.BirthPlace" />
              <InfoRow label="爱好" :value="current.Hobby" />
              <InfoRow label="个人主页" :value="current.WebUrl" copy />
              <!-- 多源聚合新增：别名来自各站 name + aliases 并集 -->
              <InfoRow label="别名" :value="extraOf(current).aliases?.join(' / ')" />
              <InfoRow label="本地头像" :value="current.ImagePath" copy />
            </div>

            <!-- 就地编辑：信息本来就在眼前，再弹一层窗只是把同一份数据换个地方抄一遍 -->
            <div v-else class="d-form">
              <label v-for="f in EDIT_FIELDS" :key="f.key" class="f-cell" :class="{ 'is-wide': f.wide }">
                <span class="f-label">{{ f.label }}<em v-if="f.unit">（{{ f.unit }}）</em></span>
                <el-select
                  v-if="f.type === 'select'" v-model="draft[f.key]" size="small" class="f-ctl"
                  :placeholder="f.label">
                  <el-option v-for="o in (f.options || [])" :key="String(o.value)" :value="o.value" :label="o.label" />
                </el-select>
                <el-input-number
                  v-else-if="f.type === 'number'" v-model="draft[f.key]" size="small" class="f-ctl"
                  :min="0" :max="f.max ?? 999" :step="f.step ?? 1" controls-position="right" :value-on-clear="0" />
                <el-input
                  v-else v-model="draft[f.key]" size="small" class="f-ctl"
                  :placeholder="f.placeholder || f.label" :maxlength="f.maxlength || 200" />
              </label>
              <div class="f-foot">
                <el-button size="small" :icon="Close" @click="cancelInline">取消</el-button>
                <el-button size="small" type="primary" :icon="Check" :loading="saving" @click="saveInline">保存修改</el-button>
              </div>
            </div>

            <!-- 多源聚合新增：Wikidata/Wikipedia 简介 -->
            <template v-if="extraOf(current).overview || extraOf(current).tagline">
              <div class="d-sec"><span class="d-sec-t">简介</span></div>
              <p v-if="extraOf(current).tagline" class="actor-tagline">{{ extraOf(current).tagline }}</p>
              <p v-if="extraOf(current).overview" class="actor-overview">{{ extraOf(current).overview }}</p>
            </template>

            <div v-if="sourceTags.length" class="source-tags">
              <span class="source-label">数据来源</span>
              <el-tag v-for="s in sourceTags" :key="s" size="small" effect="plain" type="info">{{ s }}</el-tag>
            </div>

            <!-- 编辑时收起作品墙：它不参与编辑，留着只会把表单推到看不见的地方 -->
            <template v-if="!editing">
              <div class="d-sec"><span class="d-sec-t">参演作品 · <b class="ds-num">{{ videoTotal }}</b></span></div>
              <div v-if="videos.length" class="work-list">
                <div v-for="v in videos" :key="v.DataID" class="work-item" :title="v.Title || v.VID" @click="onOpenVideo(v)">
                  <img v-if="workCover(v)" :src="workCover(v)" loading="lazy" />
                  <div v-else class="no-cover"><el-icon><VideoCamera /></el-icon></div>
                  <div class="work-title text-ellipsis">{{ v.VID || v.Title }}</div>
                </div>
                <div v-if="videoTotal > videos.length" class="more-hint ds-num">
                  仅显示前 {{ videos.length }} 部（共 {{ videoTotal }}）
                </div>
              </div>
              <div v-else class="ed-d flat">暂无关联作品</div>
            </template>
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
    <div v-if="ctxState" class="ctx-overlay" @click="closeCtx" @contextmenu.prevent="closeCtx" />
    <div v-if="ctxState" ref="ctxMenuEl" class="ctx-menu" :style="ctxStyle">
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
import { useContextMenu } from '@/composables/use-context-menu'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Search, Refresh, Plus, User, UserFilled, EditPen, VideoPlay, RefreshRight, Check,
  Delete, VideoCamera, View, Grid, Tickets, ArrowDown, Close, Postcard,
} from '@element-plus/icons-vue'
import InfoRow from '@/components/common/InfoRow.vue'
import { useMarquee } from '@/composables/use-marquee'
import ActorSyncDialog from '@/components/dialog/ActorSyncDialog.vue'
import ActorSyncProgressDialog from '@/components/dialog/ActorSyncProgressDialog.vue'
import ActorEditDialog from '@/components/dialog/ActorEditDialog.vue'
import { useApi } from '@/composables/use-api'
import { runAction, runActionData } from '@/composables/use-async-action'
import { useImageFallbackGroup } from '@/composables/use-image-fallback'
import { useAppStore } from '@/stores/app.store'
import { useDatabaseStore } from '@/stores/database.store'
import { pickImage, parseImageUrls, coverUrl } from '@/utils/image.utils'
import { initials } from '@/utils/format'

interface ActorRow {
  ActorID: number
  Name: string
  VideoCount: number
  ImageUrl?: string
  /** 头像本地落盘路径（展示优先） */
  ImagePath?: string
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

/** 排序字段（与工具条下拉一一对应），方向由 sortAsc 单独表达 */
type SortField = 'name' | 'works' | 'age'

const props = defineProps<{
  /** 从别处（发现类目的影片详情）跳进来时要定位到的演员；0 = 不定位 */
  focusActorId?: number;
}>();

const { api, hasApi } = useApi()
const appStore = useAppStore()
const dbStore = useDatabaseStore()

const keyword = ref('')
const viewMode = ref<'grid' | 'list'>('grid')
/**
 * 【排序】与主页 VideoToolbar 同一套语义：字段 + 方向，两个控件各管一件事。
 * 旧实现把两者拼成 5 个选项（"作品数量（多→少）"…），既冗长又无法表达"名称倒序"。
 */
const sortField = ref<SortField>('works')
const sortAsc = ref(false)
const sortLabel = computed(() => (sortField.value === 'name' ? '名称' : sortField.value === 'age' ? '年龄' : '作品数'))

const list = ref<ActorRow[]>([])
const total = ref(0)
const loading = ref(false)
const listPaneRef = ref<HTMLElement | null>(null)

/**
 * 【性能】增量渲染：库里有 400+ 演员时，一次性把全部卡片挂到 DOM 上会卡住首屏 1~2s。
 * 改为首屏只渲染 PAGE_STEP 位，滚动接近底部时再追加一批；搜索/排序/刷新时重置。
 */
const PAGE_STEP = 60
const displayCount = ref(PAGE_STEP)
const visibleList = computed(() => list.value.slice(0, displayCount.value))
function nearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 200
}
function onListScroll(e: Event): void {
  const el = e.target as HTMLElement | null
  if (!el) return
  // scroll 事件不冒泡，模板里用 .capture 才能收到 el-table 内层的滚动
  if (!nearBottom(el) || displayCount.value >= list.value.length) return
  displayCount.value = Math.min(displayCount.value + PAGE_STEP, list.value.length)
  // 补一页后仍贴着底部（大屏一屏能装下好几页）就继续补，别让用户滚一下停一下
  void nextTick(fillViewport)
}
/**
 * 视口没被填满时主动补页。卡片缩小后一屏能容纳的数量变多，首批 60 张
 * 可能撑不满视口 —— 内容比视口短时根本没有滚动条，用户想滚也无从滚起，
 * 后续追加就永远等不到 scroll 事件。这里补到能滚为止（或全部展示完）。
 */
function fillViewport(): void {
  const el = listPaneRef.value
  if (!el || viewMode.value !== 'grid') return
  if (nearBottom(el) && displayCount.value < list.value.length) {
    displayCount.value = Math.min(displayCount.value + PAGE_STEP, list.value.length)
    void nextTick(fillViewport)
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
/* 新增走弹窗（没有"已展示的信息"可就地改）；编辑改为在档案上直接改。 */
const editDialogVisible = ref(false)
const editingActor = ref<Record<string, any> | null>(null)
const repairing = ref(false)

/* ============================================================
   就地编辑（Inline edit）
   ------------------------------------------------------------
   原先点「编辑」弹一个 620px 对话框，里面是同一份字段的另一种排布：
   用户要先把眼前的值记住、再在新窗口里找对应行改掉，最后关窗看结果。
   三步里没有一步产生新信息。现在直接在档案上改，改完就地落库。
   ============================================================ */
const editing = ref(false)
const saving = ref(false)
const draft = ref<Record<string, any>>({})

interface FieldDef {
  key: string
  label: string
  type: 'text' | 'number' | 'select'
  options?: { value: any; label: string }[]
  unit?: string
  placeholder?: string
  maxlength?: number
  max?: number
  step?: number
  /** 独占整行：URL / 地址这类长值不该被压进半栏 */
  wide?: boolean
}

const CUPS = ['Z', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K']
const BLOODS = ['A', 'B', 'O', 'AB']

const EDIT_FIELDS: FieldDef[] = [
  { key: 'ActorName', label: '姓名', type: 'text', wide: true, maxlength: 100 },
  { key: 'Gender', label: '性别', type: 'select', options: [{ value: 0, label: '未知' }, { value: 1, label: '女' }, { value: 2, label: '男' }] },
  { key: 'Birthday', label: '生日', type: 'text', placeholder: '1995-01-20', maxlength: 30 },
  { key: 'Age', label: '年龄', type: 'number', max: 120 },
  { key: 'Height', label: '身高', type: 'number', unit: 'cm', max: 250 },
  { key: 'Weight', label: '体重', type: 'number', unit: 'kg', max: 200 },
  { key: 'Cup', label: '罩杯', type: 'select', options: CUPS.map(c => ({ value: c, label: c === 'Z' ? '未知' : c })) },
  { key: 'BloodType', label: '血型', type: 'select', options: [{ value: '', label: '未知' }, ...BLOODS.map(b => ({ value: b, label: b }))] },
  { key: 'Chest', label: '胸围', type: 'number', max: 200 },
  { key: 'Waist', label: '腰围', type: 'number', max: 200 },
  { key: 'Hipline', label: '臀围', type: 'number', max: 200 },
  { key: 'Country', label: '国家', type: 'text' },
  { key: 'Nation', label: '民族', type: 'text' },
  { key: 'BirthPlace', label: '出生地', type: 'text', wide: true },
  { key: 'Hobby', label: '爱好', type: 'text', wide: true },
  { key: 'WebUrl', label: '个人主页', type: 'text', wide: true, placeholder: 'https://...', maxlength: 500 },
  { key: 'ImageUrl', label: '远程头像', type: 'text', wide: true, placeholder: 'https://...', maxlength: 500 },
]

/** 数值字段：表单空值会变成 ''，落库前统一转 number */
const NUM_FIELDS = ['Gender', 'Age', 'Height', 'Weight', 'Chest', 'Waist', 'Hipline']

function snapshotToDraft(a: ActorRow): Record<string, any> {
  return {
    ActorName: a.Name ?? '',
    Gender: Number(a.Gender ?? 0),
    Birthday: a.Birthday ?? '',
    Age: Number(a.Age ?? 0),
    Height: Number(a.Height ?? 0),
    Weight: Number(a.Weight ?? 0),
    Cup: a.Cup || 'Z',
    Chest: Number(a.Chest ?? 0),
    Waist: Number(a.Waist ?? 0),
    Hipline: Number(a.Hipline ?? 0),
    BloodType: a.BloodType ?? '',
    Country: a.Country ?? '',
    Nation: a.Nation ?? '',
    BirthPlace: a.BirthPlace ?? '',
    Hobby: a.Hobby ?? '',
    WebUrl: a.WebUrl ?? '',
    ImageUrl: a.ImageUrl ?? '',
  }
}

/** 进入编辑时那份草稿的初始快照：用来识别「用户动过哪些字段」 */
let draftBase: Record<string, any> = {}

async function startInlineEdit(): Promise<void> {
  if (!current.value?.ActorID) { ElMessage.warning('请先选择演员'); return }
  draft.value = snapshotToDraft(current.value)
  draftBase = { ...draft.value }
  editing.value = true

  // 列表接口只返回部分字段（三围 / 民族 / 备注要等 actor:get 才有）。
  // 详情到位后补齐草稿 —— 但只补用户还没动过的字段，否则会把刚敲进去的值冲掉。
  const id = current.value.ActorID
  await loadDetail(id)
  if (!editing.value || current.value?.ActorID !== id) return
  const fresh = snapshotToDraft(current.value as ActorRow)
  for (const k of Object.keys(fresh)) {
    if (draft.value[k] === draftBase[k]) draft.value[k] = fresh[k]
  }
  draftBase = { ...draft.value }
}

function cancelInline(): void {
  editing.value = false
  draft.value = {}
  draftBase = {}
}

async function saveInline(): Promise<void> {
  if (!current.value?.ActorID || !hasApi) { ElMessage.warning('当前环境不支持保存'); return }
  const name = String(draft.value.ActorName || '').trim()
  if (!name) { ElMessage.warning('请填写演员姓名'); return }
  if (typeof api.actor.update !== 'function') { ElMessage.warning('当前环境不支持保存演员'); return }

  const id = current.value.ActorID
  /* 只提交真正动过的字段（与 DetailsView 的 saveEdit 同一口径）。
   * ① 后端 actor:update 会顺手刷 UpdateDate —— 全量提交会让「改了个名字」
   *    看起来像整条记录被重写过，同步任务与差异比对会全部命中。
   * ② 列表接口与详情接口字段完整度不同（三围/民族/备注要等 actor:get），
   *    全量写会把详情里那份**更新的值**用列表的旧值盖回去。
   * ③ 多任务并发时，用户没碰的字段不该参与写入。 */
  const norm = (k: string, v: any): any =>
    NUM_FIELDS.includes(k) ? (Number(v) || 0) : (typeof v === 'string' ? v.trim() : v)
  const payload: Record<string, any> = {}
  for (const [k, v] of Object.entries(draft.value)) {
    if (norm(k, v) !== norm(k, draftBase[k])) payload[k] = norm(k, v)
  }
  // snapshotToDraft 已把空罩杯兜成 'Z'，这里能进来的只有「用户手动清空」，按约定回写 'Z'
  if (payload.Cup !== undefined && !payload.Cup) payload.Cup = 'Z'

  // 「没有改动」要在 saving 置位之前退出：否则会先闪一下保存中、再提示没改动
  if (!Object.keys(payload).length) {
    ElMessage.info('没有改动')
    editing.value = false
    draft.value = {}
    return
  }

  const r = await runAction(() => api.actor.update({ actorId: id, fields: payload }), {
    label: '保存', success: '已保存', loading: saving,
  })
  if (!r.ok) return
  editing.value = false
  // 局部回填：改一个字段不必整表重取（重取会把滚动位置和选中集一起冲掉）
  const merged: ActorRow = { ...current.value, ...payloadToRow(payload) }
  current.value = merged
  const i = list.value.findIndex(x => x.ActorID === id)
  if (i >= 0) {
    const next = list.value.slice()
    next[i] = { ...next[i], ...payloadToRow(payload) }
    list.value = next
  }
}

/** payload（后端字段名）→ ActorRow（本页字段名） */
function payloadToRow(p: Record<string, any>): Partial<ActorRow> {
  return {
    Name: p.ActorName,
    Gender: p.Gender,
    Birthday: p.Birthday,
    Age: p.Age,
    Height: p.Height,
    Weight: p.Weight,
    Cup: p.Cup,
    Chest: p.Chest,
    Waist: p.Waist,
    Hipline: p.Hipline,
    BloodType: p.BloodType,
    Country: p.Country,
    Nation: p.Nation,
    BirthPlace: p.BirthPlace,
    Hobby: p.Hobby,
    WebUrl: p.WebUrl,
    ImageUrl: p.ImageUrl,
  }
}

/* ---------------- 参演作品 ---------------- */
const videos = ref<any[]>([])
const videoTotal = ref(0)

const dbId = computed(() => dbStore.currentDbId || 0)

function norm(raw: any): ActorRow {
  return {
    ActorID: raw.ActorID,
    Name: raw.ActorName ?? raw.name ?? '',
    VideoCount: raw._count ?? raw.VideoCount ?? 0,
    ImageUrl: raw.ImageUrl || raw.thumb || '',
    ImagePath: raw.ImagePath || '',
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

/* ---------------- 展示层派生值（首字母头像 / 色相 / 副标题） ---------------- */

/**
 * 无照片时用「首字母 + 由 ID 派生的稳定色相」占位。
 * 一屏上百张灰底色人形图标会让整页失去可读性；每人的色块又必须稳定，
 * 否则每次刷新、滚动重排都换色会显得像 bug —— 所以直接用 ActorID 做散列。
 */
function hueOf(a: ActorRow | null): number {
  const id = Number(a?.ActorID || 0)
  return (id * 47 + String(a?.Name || '').length * 13) % 360
}
/** 首字母占位（同名工具已收口到 utils/format，走 Array.from 避免代理对被切半） */
function initialOf(a: ActorRow | null): string {
  return initials(a?.Name)
}
function genderText(a: ActorRow | null): string {
  return a?.Gender === 2 ? '男' : a?.Gender === 1 ? '女' : '未知'
}
function genderClass(a: ActorRow | null): string {
  return a?.Gender === 2 ? 'is-male' : a?.Gender === 1 ? 'is-female' : ''
}
/** 海报底部副行：有信息才渲染，避免一半卡片空出一行留白 */
function metaLine(a: ActorRow): string {
  const parts: string[] = []
  const g = genderText(a)
  if (g !== '未知') parts.push(g)
  if (Number(a.Age) > 0) parts.push(`${a.Age} 岁`)
  return parts.join(' · ')
}

/**
 * 头像降级：本地路径 → 远程 URL。
 * 以前用 `_localBroken` 标记挂在行对象上，改一次要重建整个 list 才能触发更新
 * （整表重渲染）。现在按行对象存降级层级，不再动列表本身。
 */
const avatars = useImageFallbackGroup<ActorRow>((a) => [
  a.ImagePath ? pickImage(a.ImagePath, '') : '',
  a.ImageUrl,
])

/** 头像地址：本地路径优先，本地缺失（或本地图加载失败）再回落远程 URL */
function avatarOf(a: ActorRow | null): string {
  return a ? avatars.srcOf(a) : ''
}

/** 本地头像 404/损坏时降级到远程地址 */
function onAvatarError(a: ActorRow): void {
  avatars.onError(a)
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

/** 字段或方向任一变化都重新取数；两者都是纯下拉/开关，不需要 debounce */
watch([sortField, sortAsc], () => void reload())

/** 进入批量选择模式就退出就地编辑：两种模式的操作对象不同，同时挂会互相干扰 */
watch(editMode, (v) => { if (v && editing.value) cancelInline() })

async function reload(): Promise<void> {
  if (!hasApi) { ElMessage.warning('当前环境不支持读取演员'); return }
  // 后端已改为 GROUP BY 聚合（444 位演员实测 651ms → 3ms），这里直接取满一页，
  // 首屏压力交给前端增量渲染处理，避免「仅显示前 200 位」的截断困惑。
  const d = await runActionData(() => api.actor.list({
    dbId: dbId.value,
    keyword: keyword.value.trim(),
    page: 1,
    pageSize: 500,
    sortField: sortField.value,
    sortAsc: sortAsc.value,
  }), { label: '演员列表加载', loading });
  if (!d) return;

  list.value = (d.list || []).map(norm)
  total.value = d.total || list.value.length
  displayCount.value = PAGE_STEP
  // 换了排序却停在第 3 屏的位置，等于让人看不见排序结果
  try { listPaneRef.value?.scrollTo({ top: 0 }) } catch { /* ignore */ }
  // 重置后若首批撑不满视口，主动补到能滚（与 fillViewport 的动机一致）
  void nextTick(fillViewport)
}

/**
 * 卡片默认动作 = 查看档案（键盘回车 / 点到边缘区域时走这里）。
 * 直接用鼠标点时会被 .a-shot / .a-foot 的 stop 拦下，落到下面两个更精确的入口。
 */
function onCardClick(a: ActorRow): void {
  if (editMode.value) { toggleSelect(a.ActorID, !selectedIds.value.has(a.ActorID)); return }
  selectActor(a)
}
/** 海报区 = 看作品。这是卡片上最大的可点面积，给最高频的动作。 */
function onPosterClick(a: ActorRow): void {
  if (editMode.value) { toggleSelect(a.ActorID, !selectedIds.value.has(a.ActorID)); return }
  filterByActor(a)
}
/** 名字区 = 查看档案 */
function onNameClick(a: ActorRow): void {
  if (editMode.value) { toggleSelect(a.ActorID, !selectedIds.value.has(a.ActorID)); return }
  selectActor(a)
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
  // 换人时若还在编辑，先退出：否则表单草稿会盖在新演员的档案上，一保存就串了数据
  if (editing.value) cancelInline()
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
    // 快速切换演员时，旧请求可能在切走后才 resolve；若当前已不是该演员则丢弃，避免覆盖（ACT-1）
    if (current.value?.ActorID !== actorId) return
    if (r?.ok && r.data) {
      const d = r.data
      current.value = { ...norm(d), Name: d.ActorName ?? current.value?.Name ?? '' }
    }
  } catch { /* 详情加载失败不阻塞主流程，沿用列表字段 */ }
}

async function loadVideos(actorId: number): Promise<void> {
  if (!hasApi || typeof api.actor.videos !== 'function') return
  try {
    const r: any = await api.actor.videos({ actorId, dbId: dbId.value, page: 1, pageSize: 60 })
    // 同上：过期响应直接丢弃，不回写 videos（ACT-1）
    if (current.value?.ActorID !== actorId) return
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

/* ============================================================
   框选：进入选择模式后，在卡片区按住拖一片即可批量勾选
   （Ctrl 追加 / Alt 排除 / Esc 取消本次框选）
   ============================================================ */
useMarquee({
  containerRef: listPaneRef,
  itemSelector: '.a-card',
  // 表格视图里行有天然的行选择语义，框选只对网格有意义
  enabled: () => editMode.value && viewMode.value === 'grid',
  getKey: (el) => Number(el.dataset.actorId || 0) || null,
  snapshot: () => Array.from(selectedIds.value),
  onSelect: (ids) => { selectedIds.value = new Set(ids.map(Number)) },
})

/* ---------------- 右键上下文菜单：查看 / 编辑 / 同步 / 删除 ---------------- */
const ctx = useContextMenu<ActorRow>()
const ctxState = ctx.state      // 解构到顶层：模板只会自动解包 setup 顶层的 ref
const ctxStyle = ctx.style
const ctxMenuEl = ctx.menuRef

function onCardCtx(a: ActorRow, e: MouseEvent): void { ctx.open(e, a) }
function onRowCtx(row: any, _col: any, e: MouseEvent): void { ctx.open(e, row as ActorRow) }
function closeCtx(): void { ctx.close() }
function ctxView(): void { const a = ctx.take(); if (a) selectActor(a) }
/** 右键「编辑信息」：与卡片上的「编辑」同一条路径 —— 就地修改，不再弹二级窗 */
function ctxEdit(): void {
  const a = ctx.take()
  if (!a) return
  selectActor(a)
  void startInlineEdit()
}
function ctxSync(): void { const a = ctx.take(); if (a) syncOne(a) }
async function ctxDelete(): Promise<void> {
  const a = ctx.take()
  if (!a) return
  if (typeof api.actor.remove !== 'function') { ElMessage.warning('当前环境不支持删除演员'); return }
  try {
    await ElMessageBox.confirm(`确认删除演员「${a.Name}」？删除后仅解除其与影片的关联，影片文件不受影响。`, '删除演员', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
  } catch {
    return // 用户取消
  }
  const r = await runAction(() => api.actor.remove({ actorIds: [a.ActorID] }), {
    label: '删除', success: `已删除「${a.Name}」`,
  })
  if (!r.ok) return
  if (current.value?.ActorID === a.ActorID) current.value = null
  await reload()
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
  const r = await runAction(() => (api as any).actor.sync(payload), { label: '同步启动' })
  // 进度框会在收到 done 事件后保持展示；稍后清理订阅（成功失败都要清）
  setTimeout(() => {
    syncing.value = false
    if (syncUnsub) { try { syncUnsub() } catch { /* ignore */ } syncUnsub = null }
  }, 1200)
  if (!r.ok) return

  const d: any = r.data
  if (d?.canceled) {
    ElMessage.warning(`同步已取消：成功 ${d.success}/${d.total}`)
  } else {
    ElMessage.success(`同步完成：成功 ${d.success}，失败 ${d.failed}，跳过 ${d.skipped}，下载头像 ${d.imageCount}`)
    void reload()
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

/* ---------------- 新增 / 删除 ----------------
   编辑已改为就地修改（见下方 startInlineEdit），不再走这个弹窗；
   新增没有"已展示的信息"可以就地改，保留弹窗是合理的。 */
function openCreate(): void {
  editingActor.value = null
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
  const r = await runAction(() => api.actor.remove({ actorIds: ids }), {
    label: '删除', success: `已删除 ${ids.length} 位演员`,
  })
  if (!r.ok) return
  if (current.value && ids.includes(current.value.ActorID)) current.value = null
  clearSelection()
  await reload()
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
  const d = await runActionData(() => api.actor.syncLocalPaths({ dbId: dbId.value, force: false }), {
    label: '修复', loading: repairing,
    success: (r: any) => {
      const v = r?.videos || {}
      const a = r?.actors || {}
      return `已修复：影片 ${v.updated || 0} 条（封面 ${v.big || 0} / 缩略图 ${v.small || 0}），` +
        `演员头像 ${a.updated || 0} 位（共 ${a.withImage || 0} 位有本地头像）`
    },
  })
  if (d) void reload()
}

/**
 * 【定位到某一位演员】从发现类目的详情页点「已收录演员」进来时带上 actorId。
 *
 * 三个难点：
 *  ① 列表一次只取 500 条，目标可能排在 500 名开外 —— 列表里找不到不等于库里没有，
 *     必须额外 `actor.get` 单拉一次，而不是丢一句「没找到」完事；
 *  ② 列表区是增量渲染（先渲染 60 张，滚到底再追加），落在第 300 位的演员此刻还没进 DOM，
 *     直接 querySelector 拿到 null 会静默失败；
 *  ③ 切 Tab 时组件会重建（MainView 用 tab.id 做 key），所以 mount 即可，不必 watch。
 */
async function focusActor(actorId: number): Promise<void> {
  if (!actorId) return
  if (keyword.value) keyword.value = ''          // 别让上一次的搜索关键字把目标挡在外面
  if (!list.value.length) await reload()

  const local = list.value.find(a => a.ActorID === actorId)
  if (local) {
    if (editMode.value) editMode.value = false
    revealCard(actorId, list.value.indexOf(local))
    selectActor(local)
    return
  }

  // 列表里没有 → 单独取（可能排在 500 名之后，或被服务端筛选条件排除）
  const row = await runActionData(
    () => api.actor.get({ actorId, dbId: dbId.value }), { silent: true },
  )
  if (!row) {
    ElMessage.warning('该演员已不在当前影片库的演员表中（可能已被删除）'); return
  }
  const target = { ...norm(row), Name: (row as any)?.ActorName ?? '' }
  list.value = [target, ...list.value]
  displayCount.value = Math.max(displayCount.value, 1)
  total.value = Math.max(total.value, list.value.length)
  if (editMode.value) editMode.value = false
  await nextTick()
  revealCard(actorId, 0)
  selectActor(target)
}

/** 把目标卡片滚到视野内（必要时先撑开增量渲染的显示条数） */
function revealCard(actorId: number, index: number): void {
  if (index >= 0 && displayCount.value < index + 1) {
    displayCount.value = Math.min(index + 1, list.value.length)
  }
  void nextTick(() => {
    try {
      const host = listPaneRef.value
      const el = host?.querySelector<HTMLElement>(`[data-actor-id="${actorId}"]`)
      if (!el || !host) return
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    } catch { /* 滚动不是主流程，失败就保持当前位置 */ }
  })
}

onMounted(() => {
  void reload()
  // 等列表第一次取回来再定位：否则 focusActor 里的 reload 会和 mount 的 reload 撞车
  if (props.focusActorId) void focusActor(props.focusActorId)
})
onBeforeUnmount(() => { if (syncUnsub) { try { syncUnsub() } catch { /* ignore */ } syncUnsub = null } })
</script>

<style scoped>
/* ============================================================
   演员页布局
   ------------------------------------------------------------
   本页是主页内容区里的一个 Tab，真实可用宽 = 窗口 − 侧栏(140~500 可拖) − 分隔条。
   用视口断点会出现「侧栏拖宽、右栏已被挤扁，断点却不触发」，因此自建容器查询：
     actorview → 整页（决定左右分栏 / 列宽）
     avdetail  → 详情面板（决定 hero 横排还是竖排）
   ============================================================ */
.actor-root {
  width:100%; height:100%; flex:1; min-width:0; min-height:0;
  display:flex; flex-direction:column; background:var(--window-bg); color:var(--window-fg); overflow:hidden;
  container: actorview / inline-size;
  /* 控件描边专用档位。
     --divider-color 在亮色下是 #EBEEF5（对白底对比度约 1.1）—— 它适合做分隔线，
     拿来当按钮/卡片边框就等于"没有边框"，这正是亮色主题下多个按钮看起来
     凭空消失的原因。这里单独给交互元素一档，两个主题各自取反方向。 */
  --edge: rgba(0, 0, 0, .28);
  /* 说明性文字：亮色的 --window-muted-fg(#909399) 对白底仅 2.85:1，
     本页有大量的 12px 计数/标签/提示，读不清等于没写。亮色换用次一级前景色。 */
  --muted: var(--window-sub-fg);
}
html.dark .actor-root {
  --edge: rgba(255, 255, 255, .16);
  --muted: var(--window-muted-fg);
}
.actor-body {
  flex:1; min-width:0; min-height:0; overflow:hidden;
  display:flex; flex-direction:column;
  padding: var(--sp-4) var(--sp-5) var(--sp-5);
}

/* ---------- 工具条 ---------- */
.av-bar { display:flex; align-items:center; gap: var(--sp-2); flex-wrap: wrap; }
.av-search { flex: 0 1 280px; min-width: 180px; }
.av-spacer { flex: 1 1 auto; min-width: 0; }

/* 分组托盘：把「看的方式」与「做的事」各自收进一个浅托盘，
   让工具条从「一串等距控件」变成两块语义区块。托盘底色用中性灰而非阴影：
   桌面工具条不该有 Web 卡片式的投影堆叠感（与主页 VideoToolbar 同一语言）。 */
.av-group {
  display:inline-flex; align-items:center; gap: var(--sp-2); flex-shrink:0;
  padding:3px; border-radius: var(--r-lg);
  background: rgba(127,127,127,.08);
  border:1px solid transparent;
  transition: border-color var(--dur-fast) var(--ease-standard);
}
.av-group:hover { border-color: var(--edge); }
/*
 * 【坑】这里原先写的是 `.av-group :deep(.el-button) { --el-button-bg-color: var(--window-bg) }`。
 * 该选择器的优先级（0,2,0）高于 EP 的 `.el-button--primary`（0,1,0），
 * 于是**所有**彩色按钮的底色都被改成了窗口底色：
 *   暗色 --window-bg=#1E1E1E 配白字 → 还能看见（所以这个 bug 只在亮色暴露）
 *   亮色 --window-bg=#FFFFFF 配白字 → 直接白底白字，按钮"消失"
 * 只给**默认按钮**换底色；primary / success / danger 必须保留 EP 自己的配色。
 */
.av-group :deep(.el-button.el-button--default) { --el-button-bg-color: var(--window-bg); }
.av-group :deep(.el-button) { font-weight: var(--fw-medium); }

.av-sort { display:inline-flex; align-items:center; gap: var(--sp-1); }
.av-sort-lbl { font-size: var(--fs-xs); color: var(--muted); letter-spacing: var(--ls-wide); }
.sort-sel { width: 96px; }

/* 方向箭头：单个图标旋转 180° 表示正序 —— 比起 Top/Bottom 两个图标，
   旋转是有方向的连续运动，切换时可以直观读出"顺序被翻转了"。 */
.sort-dir {
  width:26px; height:26px; flex:0 0 26px; padding:0;
  border-radius: var(--r-sm); border:1px solid var(--edge);
  /* 填充 + 描边两层：只用描边在亮色下对比度 1.16，按钮看着就是个裸图标 */
  background: var(--el-fill-color-light, rgba(127,127,127,.10));
  color: var(--window-sub-fg); cursor:pointer;
  display:inline-flex; align-items:center; justify-content:center;
  transition:
    color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    transform var(--dur-fast) var(--ease-spring);
}
.sort-dir:hover {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-5);
  background: var(--el-color-primary-light-9);
}
/* 亮色下 light-9 压白只有 1.054:1 —— 排序方向按钮在小尺寸下几乎看不出
   「已经悬停」。这里抬到全站统一的悬停托盘（1.23:1），暗色保持原样。 */
html:not(.dark) .sort-dir:hover { background: var(--sidebar-hover-bg); }
.sort-dir:active { transform: scale(.92); }
.sort-dir :deep(.el-icon) { transition: transform var(--dur-base) var(--ease-spring); }
.sort-dir.is-asc :deep(.el-icon) { transform: rotate(180deg); }

/* 视图切换按钮内部的居中由 design-system.css 全局统一处理（.el-radio-button__inner），
   这里只管「文字何时让位给图标」——见下方 @container 里的 .vm-lbl { display:none }。 */

/* ---------- 结果轨 ----------
   一行 ≤12px 的说明文字，负责交代「有多少 / 正在怎么排 / 看到第几条」。
   它替代了原先藏在下拉框里的排序语义，也是排序结果的自解释入口。 */
.av-rail {
  display:flex; align-items:center; gap: var(--sp-2);
  margin-top: var(--sp-3); padding: 0 2px;
  font-size: var(--fs-xs); color: var(--muted); letter-spacing: var(--ls-wide);
}
.av-rail b { color: var(--window-sub-fg); font-weight: var(--fw-semibold); }
.rail-dot { width:3px; height:3px; border-radius: var(--r-full); background: var(--divider-color); flex:0 0 3px; }
.rail-spacer { flex:1 1 auto; }
.rail-sort em { font-style: normal; color: var(--el-color-primary); font-weight: var(--fw-semibold); }
.rail-live { display:inline-flex; align-items:center; gap:4px; color: var(--el-color-primary); }
.spin { animation: ds-spin 900ms linear infinite; }

/* ---------- 批量条：grid-template-rows 0fr→1fr 折叠，高度不写死 ---------- */
.batch-wrap {
  display:grid; grid-template-rows: 0fr; opacity:0; margin-top: 0;
  transition:
    grid-template-rows var(--dur-base) var(--ease-smooth),
    opacity var(--dur-fast) var(--ease-standard),
    margin-top var(--dur-base) var(--ease-smooth);
}
.batch-wrap.is-open { grid-template-rows: 1fr; opacity:1; margin-top: var(--sp-3); }
.batch-inner { overflow:hidden; min-height:0; }
.batch-bar {
  display:flex; align-items:center; gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-lg);
  background: var(--chip-primary-bg); color: var(--chip-primary-fg);
  border: 1px solid var(--chip-primary-border);
  font-size: var(--fs-base);
}
/* 批量条里的 plain 按钮：EP 在亮色下用「主色淡底 + 主色字」，
   绿对淡绿只有 2.08:1，压在已经带底色的托盘上几乎读不出来。
   改用各主题的 dark-2 档做文字色（亮色更深、暗色更亮），两种主题都抬到可读区间。 */
.batch-bar :deep(.el-button--success.is-plain) { --el-button-text-color: var(--el-color-success-dark-2, #52932E); }
.batch-bar :deep(.el-button--danger.is-plain) { --el-button-text-color: var(--el-color-danger-dark-2, #C45656); }

.bb-count {
  display:inline-flex; align-items:center; justify-content:center;
  min-width:22px; height:22px; padding:0 6px; border-radius: var(--r-full);
  background: var(--el-color-primary); color:#fff;
  font-weight: var(--fw-bold); font-size: var(--fs-sm);
}
.bb-text { font-weight: var(--fw-medium); }

/* ---------- 主体分栏 ---------- */
.actor-content {
  flex:1; min-height:0; margin-top: var(--sp-2);
  display:grid; grid-template-columns: minmax(0,1fr) clamp(320px, 32%, 380px);
  gap: var(--sp-5); overflow:hidden;
}
/* 列表窗格的滚动条必须能读出「列表还剩多少」：全局滚动条 thumb 用
   --divider-color（亮色下 #EBEEF5），对白底几乎不可见，长列表滚到哪全靠猜。
   这里局部加粗加深 —— thumb 的高度就是 视口/总量 的真实比例，一眼可读。 */
.actor-list-pane {
  overflow:auto; min-height:0; padding-right: 4px;
  scrollbar-width: auto;
  scrollbar-color: var(--window-muted-fg) transparent;
}
.actor-list-pane::-webkit-scrollbar { width: 12px; height: 12px; }
.actor-list-pane::-webkit-scrollbar-thumb {
  background: var(--window-muted-fg);
  border: 3px solid transparent;
  background-clip: content-box;
}
.actor-list-pane::-webkit-scrollbar-thumb:hover {
  background: var(--window-sub-fg);
  background-clip: content-box;
}
/* 卡片收窄一档（126→104）：同屏能多排两三列，扫库时按图找人的密度更高 */
.actor-grid {
  display:grid; grid-template-columns: repeat(auto-fill, minmax(104px,1fr));
  gap: var(--sp-3) var(--sp-2); padding: 2px;
}
.actor-table { height:100%; min-height:0; }
.actor-table :deep(.el-table) { border-radius: var(--r-lg); overflow:hidden; }

/* ============================================================
   演员海报卡
   ------------------------------------------------------------
   3:4 竖幅 + 底部渐变压幕 + 命中 provenance：
   名字直接压在图上而不是图下方一张灰底标签，卡片从"头像+说明文字"
   变成"一张海报"， scrolling 时第一眼就能按图找人而不是逐行读字。
   ============================================================ */
.a-card {
  position:relative; display:block; border-radius: var(--r-lg); overflow:hidden;
  background: var(--sidebar-bg); border:1px solid var(--edge);
  cursor:pointer; box-shadow: var(--elev-1);
  /* 入场交给 .ds-enter（backwards 填充，不会吃掉 hover 的 transform） */
  transition:
    transform var(--dur-base) var(--ease-smooth),
    box-shadow var(--dur-base) var(--ease-smooth),
    border-color var(--dur-fast) var(--ease-standard),
    opacity var(--dur-base) var(--ease-standard);
}
.a-card:hover { transform: translateY(-4px); box-shadow: var(--elev-3); border-color: var(--el-color-primary-light-5); }
.a-card:active { transform: translateY(-1px) scale(.995); }
.a-card:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
.a-card.active { box-shadow: 0 0 0 2px var(--el-color-primary), var(--elev-2); border-color: transparent; }
.a-card.picked { box-shadow: 0 0 0 2px var(--el-color-primary), var(--elev-2); border-color: transparent; }
/* 选择模式下未被选中的压暗：把注意力逼到"我勾的那几个"，而不是让人反复比对 */
.actor-grid.is-picking .a-card:not(.picked) { opacity: .55; }
.actor-grid.is-picking .a-card:not(.picked):hover { opacity: .9; }

.a-shot { position:relative; aspect-ratio: 3 / 4; overflow:hidden; background: var(--window-bg); }
.a-img {
  width:100%; height:100%; object-fit:cover; display:block;
  transition: transform var(--dur-slower) var(--ease-smooth);
}
.a-card:hover .a-img { transform: scale(1.06); }

/* 首字母占位：由 ActorID 派生色相 —— 每个人固定一种色，
   既让上百个"无照片"不再是一片灰，也不会每次刷新都换色。 */
.a-ph {
  position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
  background:
    radial-gradient(120% 90% at 28% 12%, hsl(calc(var(--h, 210) + 22) 56% 58%) 0%, transparent 62%),
    linear-gradient(152deg, hsl(var(--h, 210) 40% 46%) 0%, hsl(calc(var(--h, 210) + 32) 44% 30%) 100%);
}
.a-ph span {
  font-size: 26px; font-weight: var(--fw-bold); color:#fff; line-height:1;
  letter-spacing: var(--ls-tight); opacity:.94;
  text-shadow: 0 2px 10px rgba(0,0,0,.3);
  transition: transform var(--dur-base) var(--ease-spring);
}
.a-card:hover .a-ph span { transform: scale(1.08); }

/* 压幕：只在下半程加深 —— 上半部分保留照片本身的信息，
   下半部分保证白字可读。悬停再深一档，顺势把标题"托"起来。 */
.a-scrim {
  position:absolute; inset:0; pointer-events:none; opacity:.9;
  background: linear-gradient(to top, rgba(10,14,22,.92) 0%, rgba(10,14,22,.52) 26%, rgba(10,14,22,0) 52%);
  transition: opacity var(--dur-base) var(--ease-standard);
}
.a-card:hover .a-scrim { opacity: 1; }

.a-badge {
  position:absolute; top: var(--sp-2); left: var(--sp-2); z-index:2;
  padding: 2px 7px; border-radius: var(--r-full);
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold); color:#fff;
  background: rgba(16,20,28,.52);
  border: 1px solid rgba(255,255,255,.16);
  -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
}

.a-foot {
  position:absolute; left:0; right:0; bottom:0; z-index:2;
  padding: var(--sp-1) var(--sp-2) 7px;
}
.a-name {
  color:#fff; font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  line-height: var(--lh-snug); letter-spacing: var(--ls-snug);
  text-shadow: 0 1px 6px rgba(0,0,0,.45);
  transition: color var(--dur-fast) var(--ease-standard);
}
.a-foot .a-name:hover { color: var(--el-color-primary-light-3); }
.a-sub {
  margin-top:2px; color: rgba(255,255,255,.72);
  font-size: var(--fs-2xs); letter-spacing: var(--ls-wide);
}

/* 双入口提示：把「点海报 / 点名字分别会发生什么」当场写出来。
   两个入口若全靠用户自己撞出来，等于只存在一个入口。
   常态完全透明（不干扰看图），悬停对应区域才浮现。 */
.a-hint {
  position:absolute; z-index:2; display:inline-flex; align-items:center; gap:3px;
  /* 悬浮提示必须单行：绝对定位 + left:50% 时可用宽度只剩容器的一半，
     CJK 在任意字间折行会把胶囊折成竖条（卡片缩窄后必现）。
     white-space 锁单行 + max-content 宽度，配合 translate(-50%) 依然居中。 */
  white-space: nowrap; width: max-content;
  padding: 3px 9px; border-radius: var(--r-full);
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wide); color:#fff;
  background: rgba(16,20,28,.62); border:1px solid rgba(255,255,255,.18);
  -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
  opacity:0; transform: translateY(3px); pointer-events:none;
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    transform var(--dur-base) var(--ease-spring);
}
.a-hint-work { left:50%; top:50%; transform: translate(-50%, calc(-50% + 5px)); }
/*
 * 「看作品」只在**没有**悬停名字区时显示。
 * 【坑】不能写成 `.a-foot:hover .a-hint-work { opacity: 0 }` 去覆盖 ——
 * .a-hint-work 是 .a-foot 的**兄弟**节点（两者同挂在 .a-shot 下），
 * 那条后代选择器永远匹配不到，于是悬停名字区时两条提示会一起冒出来。
 * 用 :has() 反向表达"父级正在被悬停的兄弟区域"，与 DOM 结构无关。
 */
.a-shot:hover:not(:has(.a-foot:hover)) .a-hint-work { opacity:1; transform: translate(-50%, -50%); }
.a-hint-info { right: var(--sp-2); bottom: calc(100% + 4px); }
.a-foot:hover .a-hint-info { opacity:1; transform: translateY(0); }
/* 悬停名字区时把名字点亮，暗示这条是可点的第二入口 */
.a-foot:hover .a-name { color: var(--el-color-primary-light-3); }

/* 同步按钮：卡片上悬停/聚焦才浮现；详情页海报上常驻。
   【坑】嵌套 hover 的优先级：`a-card:hover .a-sync`(0,3,0) 会压过 `.a-sync:hover`(0,2,0)，
   按钮自身的悬停态必须写成 `a-card:hover .a-sync:hover` 才生效。 */
.a-sync {
  position:absolute; top: var(--sp-2); right: var(--sp-2); z-index:3;
  width:24px; height:24px; border-radius: var(--r-full); border:none;
  display:flex; align-items:center; justify-content:center;
  color:#fff; background: var(--el-color-success); cursor:pointer;
  box-shadow: 0 2px 8px rgba(103,194,58,.38);
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    transform var(--dur-base) var(--ease-spring),
    filter var(--dur-fast) var(--ease-standard);
}
.a-card .a-sync { opacity:0; transform: scale(.86); }
.a-card:hover .a-sync,
.a-card:focus-visible .a-sync { opacity:1; transform:none; }
.a-card:hover .a-sync:hover { transform: scale(1.12); filter: brightness(1.08); }
.a-sync:disabled { opacity:.45 !important; cursor:default; }
.a-sync.big { top:auto; right:-8px; bottom:-8px; width:30px; height:30px; }

.a-pick {
  position:absolute; top: var(--sp-2); right: var(--sp-2); z-index:3;
  display:inline-flex; align-items:center; height:24px; padding:0 3px;
  border-radius: var(--r-full); background: rgba(255,255,255,.86);
  -webkit-backdrop-filter: blur(4px); backdrop-filter: blur(4px);
}
.a-pick :deep(.el-checkbox) { height:20px; margin-right:0; }
.a-pick :deep(.el-checkbox__label) { display:none; }

/* 骨架：必须和真实海报同一画幅，否则数据到达时整页会跳一次 */
.sk-card { pointer-events:none; cursor:default; }
.sk-shot { width:100%; aspect-ratio: 3 / 4; border-radius: 0; }

/* ---------- 空态 ---------- */
.a-empty {
  min-height: 240px; display:flex; flex-direction:column; align-items:center; justify-content:center;
  gap: var(--sp-1); padding: var(--sp-8) var(--sp-4); text-align:center;
}
.a-empty-art {
  width:56px; height:56px; margin-bottom: var(--sp-2);
  border-radius: var(--r-full); display:flex; align-items:center; justify-content:center;
  border:1.5px dashed var(--edge); background: var(--window-bg); color: var(--muted);
}
.a-empty-t { margin:0; font-size: var(--fs-md); font-weight: var(--fw-semibold); color: var(--window-sub-fg); }
.a-empty-d { margin:0 0 var(--sp-2); font-size: var(--fs-sm); color: var(--muted); line-height: var(--lh-normal); max-width: 300px; }

.more-hint { margin-top: var(--sp-4); font-size: var(--fs-sm); color: var(--muted); text-align:center; }

/* ============================================================
   右侧详情
   ============================================================ */
.actor-detail-pane {
  padding: var(--sp-5); min-height:0;
  /* 竖排信息面板：纵向滚动是预期内的，横向永远不是 ——
     任何一条超长值（URL / 本地路径）都该换行而不是把面板撑出横向滚动条。 */
  overflow-y: auto; overflow-x: hidden;
  background: var(--sidebar-bg); border:1px solid var(--divider-color); border-radius: var(--r-xl);
  box-shadow: var(--elev-1);
  container: avdetail / inline-size;
}
.empty-detail {
  height:100%; display:flex; flex-direction:column; align-items:center; justify-content:center;
  gap: 2px; padding: var(--sp-6) var(--sp-4); text-align:center;
}
.ed-art {
  width:64px; height:64px; margin-bottom: var(--sp-3);
  border-radius: var(--r-full); display:flex; align-items:center; justify-content:center;
  border:1.5px dashed var(--edge); background: var(--window-bg); color: var(--muted);
}
.ed-t { margin:0; font-size: var(--fs-md); font-weight: var(--fw-semibold); color: var(--window-sub-fg); }
.ed-d { margin:0; font-size: var(--fs-sm); color: var(--muted); line-height: var(--lh-normal); max-width: 240px; }
.ed-d.flat { max-width:none; text-align:center; padding: var(--sp-4) 0; }

/* hero：海报 + 身份块 */
.d-hero { display:flex; gap: var(--sp-4); align-items:flex-start; }
.d-poster { position:relative; flex:0 0 120px; width:120px; }
.d-frame {
  position:relative; width:100%; aspect-ratio: 3 / 4; border-radius: var(--r-lg);
  overflow:hidden; background: var(--window-bg);
  border:1px solid var(--edge); box-shadow: var(--elev-2);
}
.d-frame img { width:100%; height:100%; object-fit:cover; display:block; }
.d-frame .a-ph { border-radius:0; }
.d-frame .a-ph span { font-size: 38px; }

.d-id { min-width:0; flex:1; display:flex; flex-direction:column; gap: var(--sp-3); padding-top: 2px; }
.d-name {
  margin:0; font-size: var(--fs-2xl); font-weight: var(--fw-bold);
  line-height: var(--lh-tight); letter-spacing: var(--ls-tight); word-break: break-word;
}
.d-tags { display:flex; align-items:center; gap: var(--sp-2); flex-wrap: wrap; }
.d-chip {
  display:inline-flex; align-items:center; gap:3px;
  padding: 2px 9px; border-radius: var(--r-full);
  font-size: var(--fs-xs); font-weight: var(--fw-semibold); letter-spacing: var(--ls-wide);
  background: var(--el-color-primary-light-9); color: var(--el-color-primary);
  border: 1px solid var(--el-color-primary-light-8);
}
.d-chip.is-female {
  background: var(--el-color-danger-light-9, rgba(245,108,108,.12));
  color: var(--el-color-danger, #F56C6C);
  border-color: var(--el-color-danger-light-8, rgba(245,108,108,.24));
}
.d-chip.is-male {
  background: var(--el-color-info-light-9, rgba(144,147,153,.14));
  color: var(--el-color-info, #909399);
  border-color: var(--el-color-info-light-8, rgba(144,147,153,.26));
}
.d-actions { display:flex; gap: var(--sp-2); flex-wrap: wrap; }

/* 分区标题：微型标签 + 渐隐分隔线。
   用一条顺势淡出的细线代替 el-divider 的贯通灰线 —— 层级照样清楚，
   但不会在窄面板里划出一条把页面劈成两半的横线。 */
.d-sec {
  position: relative;
  display:flex; align-items:center; gap: var(--sp-3);
  margin: var(--sp-6) 0 var(--sp-2);
}
.d-sec-t {
  font-size: var(--fs-2xs); font-weight: var(--fw-bold);
  color: var(--muted); letter-spacing: var(--ls-wide); white-space: nowrap;
}
.d-sec::after {
  content:''; flex:1 1 auto; height:1px;
  background: linear-gradient(90deg, var(--divider-color), transparent);
}

/* 档案单：每行一条发丝线 + 悬停浅底，读起来像规格表而不是一堆散标签 */
.d-sheet { display:flex; flex-direction:column; }
.d-sheet > :deep(.info-row) {
  /* 【关键】必须是 minmax(0,1fr) 而不是 1fr。
     1fr 的最小值是 min-content —— 个人主页 / 本地头像那种长 URL 会把轨道顶宽，
     整个面板因此出现横向滚动条（信息明明可以换行，却被当成不能断的一整块）。 */
  grid-template-columns: 68px minmax(0, 1fr);
  padding: 7px var(--sp-2);
  border-radius: var(--r-sm);
  border-bottom: 1px solid var(--divider-color);
  transition: background var(--dur-fast) var(--ease-standard);
}
.d-sheet > :deep(.info-row):last-child { border-bottom: none; }
.d-sheet > :deep(.info-row):hover { background: var(--sidebar-hover-bg); }
.d-sheet > :deep(.info-label) { font-size: var(--fs-sm); letter-spacing: var(--ls-wide); }
/* 值区允许在任意位置断行：长 URL / 路径在窄面板里竖着排开，而不是把面板撑宽 */
.d-sheet > :deep(.info-value) { min-width: 0; }
.d-sheet > :deep(.val) { overflow-wrap: anywhere; word-break: break-word; }
/* el-button 默认 white-space:nowrap —— 「点击复制」那两行（个人主页 / 本地头像）
   就是被它撑出横向滚动条的元凶。这里显式放开。
   【坑】`:deep()` 一条选择器里只能用一次：写成 `:deep(A) :deep(B)` 时编译器
   只处理第一个，第二个会原样输出成 `:deep(.el-button)` 这种非法选择器，
   整条规则被浏览器丢弃 —— 之前就是这样"改了却没生效"。 */
.d-sheet :deep(.info-row .el-button) {
  white-space: normal; text-align: left; height: auto; line-height: var(--lh-normal);
  padding: 0; display: inline-flex; align-items: flex-start; gap: 4px; max-width: 100%;
}
.d-sheet :deep(.info-row .el-icon) { flex: 0 0 auto; margin-top: 3px; }

/* ---------------- 就地编辑表单 ----------------
   两栏自适应：短字段两列并排，长字段（URL / 出生地）独占一行。
   面板只有 320~380px 宽，靠列数自适应而不是写死两列，才不会把 URL 挤成 60px。 */
.d-form {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: var(--sp-3) var(--sp-3);
  padding: var(--sp-3);
  border-radius: var(--r-lg);
  background: var(--window-bg);
  border: 1px solid var(--divider-color);
}
.f-cell { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.f-cell.is-wide { grid-column: 1 / -1; }
.f-label {
  font-size: var(--fs-xs); color: var(--muted);
  letter-spacing: var(--ls-wide); font-weight: var(--fw-medium);
}
.f-label em { font-style: normal; opacity: .7; }
.f-ctl { width: 100%; min-width: 0; }
.f-foot {
  grid-column: 1 / -1;
  display: flex; justify-content: flex-end; gap: var(--sp-2);
  padding-top: var(--sp-1);
  border-top: 1px solid var(--divider-color);
  margin-top: var(--sp-1);
}
.d-name-edit { --el-input-text-color: var(--window-fg); font-weight: var(--fw-bold); }
.d-name-edit :deep(.el-input__wrapper) { box-shadow: 0 0 0 1px var(--divider-color) inset; }
.d-name-edit :deep(.el-input__inner) {
  font-size: var(--fs-xl); font-weight: var(--fw-bold); letter-spacing: var(--ls-tight);
}

/* 分区标题右侧的「就地修改」：只在悬停分区时浮现，
   不占用常态版面 —— 它是对已有内容的补充，不是一级动作 */
.d-sec-act {
  /* 绝对定位到行尾：让它不占据渐隐线的空间，
     否则「档案」这条线会因为多了一个不可见按钮而比别的分区短一截。 */
  position: absolute; right: 0; top: 50%;
  display: inline-flex; align-items: center; gap: 4px;
  padding: 2px 8px; border-radius: var(--r-full);
  font-size: var(--fs-2xs); letter-spacing: var(--ls-wide);
  color: var(--muted); background: var(--sidebar-bg);
  border: 1px solid transparent; cursor: pointer;
  opacity: 0; pointer-events: none;
  transform: translate(4px, -50%);
  transition:
    opacity var(--dur-fast) var(--ease-standard),
    transform var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard);
}
.d-sec:hover .d-sec-act {
  opacity: 1; pointer-events: auto; transform: translate(0, -50%);
}
.d-sec-act:hover {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-8);
}

.actor-tagline { margin:0 0 var(--sp-2); font-size: var(--fs-sm); color: var(--el-color-primary); font-weight: var(--fw-medium); line-height: var(--lh-normal); }
.actor-overview { margin:0; font-size: var(--fs-sm); color: var(--window-sub-fg); line-height: var(--lh-relaxed); }
.source-tags { display:flex; align-items:center; gap: var(--sp-2); flex-wrap: wrap; margin-top: var(--sp-4); }
.source-label { font-size: var(--fs-xs); color: var(--muted); letter-spacing: var(--ls-wide); }

/* 参演作品 */
.work-list { display:grid; grid-template-columns: repeat(auto-fill, minmax(88px,1fr)); gap: var(--sp-2); }
.work-item {
  cursor:pointer; border-radius: var(--r-md); overflow:hidden; background: var(--window-bg);
  border: 1px solid var(--edge);
  transition:
    transform var(--dur-base) var(--ease-smooth),
    box-shadow var(--dur-base) var(--ease-smooth),
    border-color var(--dur-fast) var(--ease-standard);
}
.work-item:hover { transform: translateY(-3px); box-shadow: var(--elev-2); border-color: var(--el-color-primary-light-5); }
/* 封面按比例取高而非写死像素：列宽随面板伸缩时高度跟着走 */
.work-item img {
  width:100%; aspect-ratio: 3 / 4; object-fit: cover; display:block; background: var(--window-bg);
  transition: transform var(--dur-slower) var(--ease-smooth);
}
.work-item:hover img { transform: scale(1.06); }
.work-item .no-cover {
  width:100%; aspect-ratio: 3 / 4; display:flex; align-items:center; justify-content:center;
  color: var(--muted); background: var(--window-bg);
}
.work-title { font-size: var(--fs-2xs); padding: 4px 5px; color: var(--window-sub-fg); }

/* 列表视图：与网格同一套双入口（头像=看作品 / 姓名=看档案），
   可点区域必须给出光标与悬停反馈，否则"能点"这件事只能靠猜。 */
.row-avatar {
  cursor: pointer;
  transition: transform var(--dur-base) var(--ease-spring), box-shadow var(--dur-fast) var(--ease-standard);
}
.row-avatar:hover { transform: scale(1.08); box-shadow: 0 0 0 2px var(--el-color-primary); }
.link-name { color: var(--el-color-primary); cursor: pointer; }
.link-name:hover { text-decoration: underline; }

/* ---------- 右键上下文菜单 ---------- */
.ctx-overlay { position: fixed; inset: 0; z-index: 2000; }
.ctx-menu {
  position: fixed; z-index: 2001; min-width: 160px;
  background: var(--window-bg); border: 1px solid var(--divider-color);
  border-radius: var(--r-lg); box-shadow: var(--elev-3); padding: var(--sp-1);
  color: var(--window-fg); user-select: none; overflow: hidden;
  animation: ds-scale-in var(--dur-fast) var(--ease-decelerate);
}
.ctx-item {
  display:flex; align-items:center; gap:var(--sp-2); padding:7px var(--sp-3);
  border-radius: var(--r-sm); cursor:pointer; font-size: var(--fs-base);
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.ctx-item:hover { background: var(--sidebar-hover-bg); color: var(--el-color-primary); }
.ctx-item.danger { color: var(--fg-danger); }
.ctx-item.danger:hover { background: var(--el-color-danger-light-9, rgba(245,108,108,.12)); color: var(--fg-danger); }
.ctx-sep { height:1px; background: var(--divider-color); margin: var(--sp-1); }

/* ---------- 暗色微调：中性色液面在本页承担"卡面"角色，需要压住高光 ---------- */
html.dark .a-ph span { opacity: .88; }
html.dark .a-pick { background: rgba(20,20,22,.72); }
html.dark .av-group { background: rgba(255,255,255,.05); }

/* ============================================================
   响应式（按容器真实宽度，而非窗口宽度）
   ============================================================ */
/* ① 内容区开始变挤：工具条让搜索独占一行，两组托盘落到第二行 ——
      刻意做成"可预测的两行"，而不是让 flex-wrap 随机折出三行四行 */
@container actorview (max-width: 900px) {
  .av-search { flex: 1 1 100%; }
  .av-spacer { display: none; }
  .av-bar { row-gap: var(--sp-2); }
}
/* ② 只剩图标：视图切换去掉文字、操作按钮收缩——解释性文案先给控件让位 */
@container actorview (max-width: 720px) {
  .vm-lbl { display: none; }
  .av-sort-lbl { display: none; }
  .actor-content { grid-template-columns: minmax(0,1fr) clamp(280px, 36%, 340px); gap: var(--sp-4); }
}
/* ③ 详情面板落到下方：固定宽度的右栏会被挤到不可读 */
@container actorview (max-width: 840px) {
  .actor-content {
    grid-template-columns: minmax(0,1fr);
    grid-template-rows: minmax(200px, 1fr) minmax(0, auto);
    overflow: auto;
  }
  .actor-detail-pane { max-height: 52%; }
}
/* ④ 更窄：海报列收一档，避免每张卡被压成一条 */
@container actorview (max-width: 560px) {
  .actor-grid { grid-template-columns: repeat(auto-fill, minmax(92px,1fr)); gap: var(--sp-2) var(--sp-2); }
  .a-ph span { font-size: 22px; }
  .actor-body { padding: var(--sp-3) var(--sp-3) var(--sp-4); }
}
/* 详情面板自身偏窄时 hero 改竖排：120px 海报 + 文字并排在 280px 里必挤 */
@container avdetail (max-width: 320px) {
  .d-hero { flex-direction: column; align-items: stretch; }
  .d-poster { flex: 0 0 auto; width: 108px; align-self: center; }
}
</style>
