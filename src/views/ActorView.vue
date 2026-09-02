<!--
  演员管理 ActorView.vue（对应 Window_EditActor / ActorInfoView）
  - 接入真实 actor:list（带作品数 _count）
  - 工具栏「同步演员信息」按钮：参照 Jvedio-master ActorInfo 字段模型，
    按演员名抓取资料并写回库内，进度实时显示（actor:syncProgress）
-->
<template>
  <div class="actor-root">
    <TitleBar title="演员管理" />
    <div class="actor-body">
      <div class="toolbar">
        <el-input v-model="keyword" placeholder="搜索演员名..." clearable style="width:260px" @input="onSearch">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button style="margin-left:12px" :icon="Refresh" @click="reload">刷新</el-button>
        <el-button type="primary" :icon="Plus">新增演员</el-button>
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
        <div style="flex:1" />
        <el-radio-group v-model="viewMode" size="small">
          <el-radio-button value="grid">网格</el-radio-button>
          <el-radio-button value="list">列表</el-radio-button>
        </el-radio-group>
      </div>

      <div v-if="editMode && selectedIds.size" class="batch-bar">
        <span>已选 <b>{{ selectedIds.size }}</b> 位</span>
        <el-button size="small" type="success" plain :icon="RefreshRight" :disabled="syncing" @click="syncSelected">同步选中</el-button>
        <el-button size="small" text @click="clearSelection">清空</el-button>
      </div>

      <div class="actor-content">
        <!-- 左：列表/网格 -->
        <div class="actor-list-pane">
          <el-empty v-if="loading" description="加载中..." />
          <el-empty v-else-if="list.length === 0" :description="keyword ? '未找到该演员' : '暂无演员'" />
          <div v-else-if="viewMode === 'grid'" class="actor-grid">
            <div v-for="a in list" :key="a.ActorID"
                 class="actor-card"
                 :class="{ active: current?.ActorID === a.ActorID }"
                 @click="onCardClick(a)">
              <label v-if="editMode" class="pick" @click.stop>
                <el-checkbox :model-value="selectedIds.has(a.ActorID)" @change="(v:any) => toggleSelect(a.ActorID, v)" />
              </label>
              <div class="avatar">
                <img v-if="a.ImageUrl" :src="a.ImageUrl" loading="lazy" />
                <el-icon v-else :size="34"><User /></el-icon>
                <button v-if="!editMode" class="sync-btn" :title="'同步该演员'" :disabled="syncing"
                        @click.stop="syncOne(a)">
                  <el-icon><RefreshRight /></el-icon>
                </button>
              </div>
              <div class="name text-ellipsis" :title="a.Name">{{ a.Name }}</div>
              <div class="sub">作品：{{ a.VideoCount || 0 }}</div>
            </div>
          </div>
          <el-table v-else :data="list" stripe highlight-current-row height="100%"
                    @current-change="onRowChange">
            <el-table-column label="选择" width="56" v-if="editMode">
              <template #default="{ row }">
                <el-checkbox :model-value="selectedIds.has(row.ActorID)"
                             @change="(v:any) => toggleSelect(row.ActorID, v)" />
              </template>
            </el-table-column>
            <el-table-column label="头像" width="72" align="center">
              <template #default="{ row }">
                <el-avatar :size="40">
                  <img v-if="row.ImageUrl" :src="row.ImageUrl" loading="lazy" />
                  <el-icon v-else><User /></el-icon>
                </el-avatar>
              </template>
            </el-table-column>
            <el-table-column prop="Name" label="姓名" min-width="140" />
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

          <div v-if="total > list.length" class="more-hint">仅显示前 {{ list.length }} 位（共 {{ total }}），同步「全部/未同步」将覆盖库内所有匹配演员</div>
        </div>

        <!-- 右：详情 -->
        <div class="actor-detail-pane" v-loading="detailLoading">
          <div v-if="!current" class="empty-detail">
            <el-empty description="从左侧选择演员查看详情" />
          </div>
          <template v-else>
            <div class="detail-header">
              <div class="big-avatar">
                <img v-if="current.ImageUrl" :src="current.ImageUrl" loading="lazy" />
                <el-icon v-else :size="72"><User /></el-icon>
                <button v-if="!editMode" class="sync-btn big" title="同步该演员" :disabled="syncing" @click="syncOne(current)">
                  <el-icon><RefreshRight /></el-icon>
                </button>
              </div>
              <div class="detail-meta">
                <h2 class="name">{{ current.Name }}</h2>
                <el-tag style="margin-right:8px">{{ current.Gender === 2 ? '男' : (current.Gender === 1 ? '女' : '未知') }}</el-tag>
                <el-tag type="primary" effect="plain">作品：{{ current.VideoCount || 0 }} 部</el-tag>
              </div>
            </div>
            <el-divider style="margin: 14px 0;" />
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
            </div>
            <div style="margin-top:10px;">
              <el-button :icon="EditPen" type="primary" size="small">编辑信息</el-button>
              <el-button :icon="RefreshRight" size="small" :disabled="syncing" @click="syncOne(current)">同步资料</el-button>
              <el-button :icon="VideoPlay" size="small" @click="onShowSameActor">筛选同演员作品</el-button>
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- 同步配置 + 进度 -->
    <ActorSyncDialog v-model="syncDialogVisible" :selected-count="selectedIds.size" @confirm="onSyncConfirm" />
    <ActorSyncProgressDialog ref="progressRef" v-model="progressVisible" @cancel="cancelSync" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import { Search, Refresh, Plus, User, EditPen, VideoPlay, RefreshRight, Check } from '@element-plus/icons-vue'
import TitleBar from '@/components/layout/TitleBar.vue'
import InfoRow from '@/components/common/InfoRow.vue'
import ActorSyncDialog from '@/components/dialog/ActorSyncDialog.vue'
import ActorSyncProgressDialog from '@/components/dialog/ActorSyncProgressDialog.vue'
import { useApi } from '@/composables/use-api'
import { useAppStore } from '@/stores/app.store'
import { useDatabaseStore } from '@/stores/database.store'

interface ActorRow {
  ActorID: number
  Name: string
  VideoCount: number
  ImageUrl?: string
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
  BirthPlace?: string
  Hobby?: string
  WebUrl?: string
}

const { api, hasApi } = useApi()
const appStore = useAppStore()
const dbStore = useDatabaseStore()

const keyword = ref('')
const viewMode = ref<'grid' | 'list'>('grid')
const list = ref<ActorRow[]>([])
const total = ref(0)
const loading = ref(false)
const current = ref<ActorRow | null>(null)
const detailLoading = ref(false)
const editMode = ref(false)
const selectedIds = ref<Set<number>>(new Set())

const syncing = ref(false)
const syncDialogVisible = ref(false)
const progressVisible = ref(false)
const progressRef = ref<InstanceType<typeof ActorSyncProgressDialog> | null>(null)
let syncUnsub: (() => void) | null = null

const dbId = computed(() => appStore.currentDbId || dbStore.currentDbId || 0)

function norm(raw: any): ActorRow {
  return {
    ActorID: raw.ActorID,
    Name: raw.ActorName ?? raw.name ?? '',
    VideoCount: raw._count ?? raw.VideoCount ?? 0,
    ImageUrl: raw.ImageUrl || raw.thumb || '',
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
    BirthPlace: raw.BirthPlace,
    Hobby: raw.Hobby,
    WebUrl: raw.WebUrl,
  }
}

function measurements(a: ActorRow | null): string {
  if (!a) return ''
  const parts = [a.Chest, a.Waist, a.Hipline].filter(v => typeof v === 'number' && v > 0)
  return parts.length ? parts.join('-') : ''
}

let searchTimer: ReturnType<typeof setTimeout> | null = null
function onSearch(): void {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => void reload(), 350)
}

async function reload(): Promise<void> {
  if (!hasApi) { ElMessage.warning('当前环境不支持读取演员'); return }
  loading.value = true
  try {
    const r: any = await api.actor.list({ dbId: dbId.value, keyword: keyword.value.trim(), page: 1, pageSize: 200 })
    if (r?.ok && r.data) {
      list.value = (r.data.list || []).map(norm)
      total.value = r.data.total || list.value.length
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
function onRowChange(a: ActorRow | null): void {
  if (a) selectActor(a)
}
function selectActor(a: ActorRow): void {
  detailLoading.value = true
  current.value = a
  setTimeout(() => { detailLoading.value = false }, 120)
}
function onShowSameActor(): void {
  if (!current.value) return
  // 跳转到主界面「按演员筛选」标签页
  try { (api as any).showActorFromDetail?.(current.value.Name) } catch { /* ignore */ }
}

function toggleSelect(id: number, val: boolean): void {
  if (val) selectedIds.value.add(id); else selectedIds.value.delete(id)
  // 触发响应式更新
  selectedIds.value = new Set(selectedIds.value)
}
function clearSelection(): void { selectedIds.value = new Set() }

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

onMounted(reload)
onBeforeUnmount(() => { if (syncUnsub) { try { syncUnsub() } catch { /* ignore */ } syncUnsub = null } })
</script>

<style scoped>
.actor-root { width:100%; height:100%; flex:1; min-width:0; min-height:0; display:flex; flex-direction:column; background:var(--window-bg); color:var(--window-fg); overflow:hidden; }
.actor-body { flex:1; min-width:0; min-height:0; overflow:hidden; display:flex; flex-direction:column; padding: 12px 16px; }
.toolbar { display:flex; align-items:center; gap:8px; margin-bottom:10px; }
.batch-bar { display:flex; align-items:center; gap:12px; margin-bottom:8px; padding:6px 12px; background: var(--el-color-primary-light-8); border-radius:8px; font-size:13px; }
.actor-content { flex:1; min-height:0; display:grid; grid-template-columns: 1fr 380px; gap: 14px; overflow:hidden; }
.actor-list-pane { overflow:auto; min-height:0; padding-right: 4px; }
.actor-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(140px,1fr)); gap: 12px; padding: 4px; }
.actor-card {
  position: relative; display:flex; flex-direction:column; align-items:center; gap:6px; padding:12px 6px;
  border-radius:12px; border:2px solid transparent; background: var(--sidebar-bg); cursor:pointer; transition: all .15s;
}
.actor-card:hover { background: var(--sidebar-hover-bg); }
.actor-card.active { border-color: var(--el-color-primary); background: var(--sidebar-active-bg); }
.actor-card .avatar {
  width:72px; height:72px; border-radius:50%; overflow:hidden; background:#fff;
  border:2px solid var(--divider-color); display:flex; align-items:center; justify-content:center;
  color:var(--window-muted-fg); position:relative;
}
.actor-card .avatar img { width:100%; height:100%; object-fit:cover; }
.actor-card .name { font-size: 13px; font-weight:600; max-width:100%; }
.actor-card .sub { font-size:12px; color: var(--window-muted-fg); }
.pick { position:absolute; top:4px; left:4px; z-index:2; background: rgba(255,255,255,.85); border-radius:6px; padding:1px 3px; }
.sync-btn {
  position:absolute; right:-2px; bottom:-2px; width:26px; height:26px; border-radius:50%;
  border:none; background: var(--el-color-success); color:#fff; cursor:pointer; display:flex; align-items:center; justify-content:center;
  box-shadow: 0 1px 4px rgba(0,0,0,.3);
}
.sync-btn:disabled { opacity:.5; cursor:default; }
.sync-btn.big { right:6px; bottom:6px; width:32px; height:32px; }
.more-hint { margin-top:10px; font-size:12px; color:var(--window-muted-fg); text-align:center; }
.actor-detail-pane {
  border-left:1px solid var(--divider-color); padding: 16px 18px; overflow:auto; min-height:0;
  background: var(--sidebar-bg); border-radius: 12px;
}
.empty-detail { height:100%; display:flex; align-items:center; justify-content:center; }
.detail-header { display:flex; gap:18px; align-items:center; }
.big-avatar {
  width:120px; height:120px; border-radius:16px; overflow:hidden; background:#fff; display:flex; align-items:center; justify-content:center;
  border:2px solid var(--divider-color); color:var(--window-muted-fg); flex-shrink:0; position:relative;
}
.big-avatar img { width:100%; height:100%; object-fit:cover; }
.detail-meta .name { font-size:22px; margin: 0 0 8px; }
.detail-info-grid { display:flex; flex-direction:column; gap:2px; }
</style>
