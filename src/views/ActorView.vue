<!--
  演员管理 ActorView.vue（对应 Window_EditActor / ActorInfoView）
  03-核心业务功能.md §B5
--><template>
  <div class="actor-root">
    <TitleBar title="演员管理" />
    <div class="actor-body">
      <div class="toolbar">
        <el-input v-model="keyword" placeholder="搜索演员名..." clearable style="width:260px">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button style="margin-left:12px" :icon="Refresh" @click="reload">刷新</el-button>
        <el-button type="primary" :icon="Plus">新增演员</el-button>
        <div style="flex:1" />
        <el-radio-group v-model="viewMode" size="small">
          <el-radio-button :value="'grid'">网格</el-radio-button>
          <el-radio-button :value="'list'">列表</el-radio-button>
        </el-radio-group>
      </div>

      <div class="actor-content">
        <!-- 左：列表/网格 -->
        <div class="actor-list-pane">
          <el-empty v-if="filteredList.length === 0" description="暂无演员" />
          <div v-else-if="viewMode === 'grid'" class="actor-grid">
            <div v-for="a in filteredList" :key="a.ActorID || a.name" class="actor-card"
                 :class="{ active: current?.ActorID === a.ActorID || current?.name === a.name }"
                 @click="selectActor(a)">
              <div class="avatar">
                <img v-if="a.ImageUrl || a.thumb" :src="a.ImageUrl || a.thumb" />
                <el-icon v-else :size="34"><User /></el-icon>
              </div>
              <div class="name text-ellipsis" :title="a.Name || a.name">{{ a.Name || a.name }}</div>
              <div class="sub">作品：{{ a.VideoCount || 0 }}</div>
            </div>
          </div>
          <el-table v-else :data="filteredList" stripe highlight-current-row @current-change="selectActor" height="100%">
            <el-table-column label="头像" width="72" align="center">
              <template #default="{ row }">
                <el-avatar :size="40">
                  <img v-if="row.ImageUrl || row.thumb" :src="row.ImageUrl||row.thumb" />
                  <el-icon v-else><User /></el-icon>
                </el-avatar>
              </template>
            </el-table-column>
            <el-table-column prop="Name" label="姓名" min-width="140" />
            <el-table-column prop="VideoCount" label="作品数" width="90" align="right" />
            <el-table-column prop="Birthday" label="生日" width="120" />
            <el-table-column prop="Height" label="身高" width="90" align="right" />
            <el-table-column prop="Cup" label="罩杯" width="80" align="center" />
          </el-table>
        </div>

        <!-- 右：详情 -->
        <div class="actor-detail-pane" v-loading="detailLoading">
          <div v-if="!current" class="empty-detail">
            <el-empty description="从左侧选择演员查看详情" />
          </div>
          <template v-else>
            <div class="detail-header">
              <div class="big-avatar">
                <img v-if="current.ImageUrl || current.thumb" :src="current.ImageUrl || current.thumb" />
                <el-icon v-else :size="72"><User /></el-icon>
              </div>
              <div class="detail-meta">
                <h2 class="name">{{ current.Name || current.name }}</h2>
                <el-tag style="margin-right:8px">{{ current.Gender === 1 ? '女' : (current.Gender === 2 ? '男' : '未知') }}</el-tag>
                <el-tag type="primary" effect="plain">作品：{{ current.VideoCount || 0 }} 部</el-tag>
              </div>
            </div>
            <el-divider style="margin: 14px 0;" />
            <div class="detail-info-grid">
              <InfoRow label="生日" :value="current.Birthday" />
              <InfoRow label="年龄" :value="current.Age" />
              <InfoRow label="身高" :value="current.Height ? current.Height + ' cm' : ''" />
              <InfoRow label="体重" :value="current.Weight ? current.Weight + ' kg' : ''" />
              <InfoRow label="罩杯" :value="current.Cup" />
              <InfoRow label="三围" :value="current.Measurements" />
              <InfoRow label="国家" :value="current.Country" />
              <InfoRow label="出道日" :value="current.DebutDate" />
              <InfoRow label="个人主页" :value="current.Website" copy />
            </div>
            <div style="margin-top:10px;">
              <el-button :icon="EditPen" type="primary" size="small">编辑信息</el-button>
              <el-button :icon="VideoPlay" size="small" @click="onShowSameActor">筛选同演员作品</el-button>
            </div>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { ElMessage } from 'element-plus';
import { Search, Refresh, Plus, User, EditPen, VideoPlay } from '@element-plus/icons-vue';
import TitleBar from '@/components/layout/TitleBar.vue';
import InfoRow from '@/components/common/InfoRow.vue';
import { useApi } from '@/composables/use-api';

const { hasApi } = useApi();

const keyword = ref('');
const viewMode = ref<'grid' | 'list'>('grid');
const current = ref<any>(null);
const detailLoading = ref(false);

const mockList: any[] = Array.from({ length: 24 }, (_, i) => ({
  ActorID: i + 1, Name: `演员 ${String.fromCharCode(65 + (i % 26))}${i+1}`,
  Gender: 1, VideoCount: 10 + (i * 7) % 100, Birthday: `199${i%9}-0${(i%9)+1}-${(i%27)+1}`,
  Height: 155 + (i % 18), Weight: 40 + (i % 20), Cup: ['A','B','C','D','E','F'][i%6],
  Measurements: `8${i%9}-5${i%9}-8${i%9}`, Country: i%3===0 ? 'Japan' : 'Unknown',
}));
const fullList = ref<any[]>(mockList);

const filteredList = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return kw ? fullList.value.filter(a => String(a.Name||a.name||'').toLowerCase().includes(kw)) : fullList.value;
});

async function reload() {
  if (!hasApi) { fullList.value = mockList; return; }
  ElMessage.success('已刷新（真实接口待接入 actorRepo.list）');
}
function selectActor(a: any) {
  detailLoading.value = true;
  setTimeout(() => { current.value = a; detailLoading.value = false; }, 120);
}
function onShowSameActor() {
  if (!current.value) return;
  ElMessage.info(`筛选同演员作品：ActorID=${current.value.ActorID || current.value.name}（打开 MainView GeoActor Tab，待路由联调）`);
}
onMounted(reload);
</script>

<style scoped>
.actor-root { width:100%; height:100%; flex:1; min-width:0; min-height:0; display:flex; flex-direction:column; background:var(--window-bg); color:var(--window-fg); overflow:hidden; }
.actor-body { flex:1; min-width:0; min-height:0; overflow:hidden; display:flex; flex-direction:column; padding: 12px 16px; }
.toolbar { display:flex; align-items:center; gap:8px; margin-bottom:10px; }
.actor-content { flex:1; min-height:0; display:grid; grid-template-columns: 1fr 380px; gap: 14px; overflow:hidden; }
.actor-list-pane { overflow:auto; min-height:0; padding-right: 4px; }
.actor-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(140px,1fr)); gap: 12px; padding: 4px; }
.actor-card {
  display:flex; flex-direction:column; align-items:center; gap:6px; padding:12px 6px;
  border-radius:12px; border:2px solid transparent; background: var(--sidebar-bg); cursor:pointer; transition: all .15s;
}
.actor-card:hover { background: var(--sidebar-hover-bg); }
.actor-card.active { border-color: var(--el-color-primary); background: var(--sidebar-active-bg); }
.actor-card .avatar {
  width:72px; height:72px; border-radius:50%; overflow:hidden; background:#fff;
  border:2px solid var(--divider-color); display:flex; align-items:center; justify-content:center;
  color: var(--window-muted-fg);
}
.actor-card .avatar img { width:100%; height:100%; object-fit:cover; }
.actor-card .name { font-size: 13px; font-weight:600; max-width:100%; }
.actor-card .sub { font-size:12px; color: var(--window-muted-fg); }
.actor-detail-pane {
  border-left:1px solid var(--divider-color); padding: 16px 18px; overflow:auto; min-height:0;
  background: var(--sidebar-bg); border-radius: 12px;
}
.empty-detail { height:100%; display:flex; align-items:center; justify-content:center; }
.detail-header { display:flex; gap:18px; align-items:center; }
.big-avatar {
  width:120px; height:120px; border-radius:16px; overflow:hidden; background:#fff; display:flex; align-items:center; justify-content:center;
  border:2px solid var(--divider-color); color:var(--window-muted-fg); flex-shrink:0;
}
.big-avatar img { width:100%; height:100%; object-fit:cover; }
.detail-meta .name { font-size:22px; margin: 0 0 8px; }
.detail-info-grid { display:flex; flex-direction:column; gap:2px; }
</style>
