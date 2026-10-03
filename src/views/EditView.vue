<!--
  视频编辑页 EditView.vue（对应 Window_Edit.xaml + VieModel_Edit.cs）
  03-核心业务功能.md §B4
  窗口规格：1000（最小 800）
--><template>
  <div class="edit-root">
    <TitleBar :title="`编辑 · ${form.Code || currentId || '新影片'}`" />
    <div class="edit-body" v-loading="loading">
      <el-form :model="form" label-width="90px" class="edit-form">
        <!-- 基本信息 -->
        <div class="form-grid">
          <el-form-item label="番号 (VID)"><el-input v-model="form.Code" placeholder="例如 SSNI-001" /></el-form-item>
          <el-form-item label="标题"><el-input v-model="form.Title" placeholder="主标题" maxlength="200" show-word-limit /></el-form-item>
          <el-form-item label="副标题"><el-input v-model="form.Title2" placeholder="外文/原始标题" /></el-form-item>
          <el-form-item label="视频类型">
            <el-radio-group v-model="form.VideoType">
              <el-radio :value="0">Normal</el-radio>
              <el-radio :value="1">Uncensored (无码)</el-radio>
              <el-radio :value="2">Censored (有码)</el-radio>
              <el-radio :value="3">Europe (欧美)</el-radio>
            </el-radio-group>
          </el-form-item>
          <el-form-item label="用户评分">
            <el-rate v-model="form.Grade" :max="5" allow-half show-score text-color="#ff9900" />
            <span class="rate-label">刮削评分：</span>
            <el-rate v-model="form.Rating" :max="5" allow-half />
          </el-form-item>
          <el-form-item label="发行日期">
            <el-date-picker v-model="form.ReleaseDate" type="date" value-format="YYYY-MM-DD" placeholder="选择发行日期" style="width:100%" />
          </el-form-item>
          <el-form-item label="时长 (分钟)"><el-input-number v-model="form.Duration" :min="0" style="width:100%" /></el-form-item>
          <el-form-item label="文件路径">
            <el-input v-model="form.Path" placeholder="文件或目录绝对路径">
              <template #append>
                <el-button :icon="FolderOpened" @click="onPickFile">选择</el-button>
              </template>
            </el-input>
          </el-form-item>
          <el-form-item label="文件大小">
            <el-input :model-value="formatSize(form.Size)" readonly />
          </el-form-item>
        </div>

        <!-- 演员（新增+Tag删除+搜索 Popup） -->
        <el-form-item label="演员">
          <div class="tag-panel">
            <el-tag
              v-for="(a, i) in form.ActorList"
              :key="a.name + i"
              closable
              class="tag-item"
              @close="form.ActorList.splice(i,1)">
              <el-avatar :size="18" class="tag-avatar">
                <el-icon v-if="!a.thumb"><User /></el-icon>
                <img v-else :src="a.thumb" />
              </el-avatar>
              {{ a.name }}
            </el-tag>
            <el-button :icon="User" type="primary" plain size="small" @click="showActorSearch = true">添加演员</el-button>
          </div>
        </el-form-item>

        <!-- 分类 / 标签戳 / 系列 / 导演 / 厂商 -->
        <el-form-item label="分类 Genre">
          <div class="tag-panel">
            <el-tag v-for="(g,i) in form.GenreList" :key="g+i" closable class="tag-item"
              @close="form.GenreList.splice(i,1)">{{ g }}</el-tag>
            <el-input v-if="addingGenre" v-model="newGenre" size="small" style="width:140px"
              @keyup.enter="addGenre" @blur="cancelAddGenre" ref="genreInputRef" />
            <el-button v-else :icon="Plus" size="small" text @click="startAddGenre">添加</el-button>
          </div>
        </el-form-item>
        <el-form-item label="系列">
          <el-input v-model="form.Series" placeholder="系列名称" clearable />
        </el-form-item>
        <el-form-item label="导演">
          <el-input v-model="form.Director" placeholder="导演名" clearable />
        </el-form-item>
        <el-form-item label="制作组 (Studio)">
          <el-input v-model="form.Studio" placeholder="制作公司" clearable />
        </el-form-item>
        <el-form-item label="发行商">
          <el-input v-model="form.Publisher" placeholder="Publisher" clearable />
        </el-form-item>
        <el-form-item label="国家/地区">
          <el-input v-model="form.Country" placeholder="Japan / USA ..." clearable />
        </el-form-item>

        <!-- 展开 "其他" -->
        <el-collapse v-model="collapseMore" class="more-collapse">
          <el-collapse-item title="更多信息" name="more">
            <div class="form-grid">
              <el-form-item label="录入时间"><el-input :model-value="form.CreateDate" readonly /></el-form-item>
              <el-form-item label="更新时间"><el-input :model-value="form.UpdateDate" readonly /></el-form-item>
              <el-form-item label="导入日期"><el-input :model-value="form.FirstScanDate" readonly /></el-form-item>
              <el-form-item label="最近扫描"><el-input :model-value="form.LastScanDate" readonly /></el-form-item>
              <el-form-item label="分段视频">
                <div class="tag-panel">
                  <el-tag v-for="(p,i) in subsection" :key="p+i" closable class="tag-item"
                    @close="subsection.splice(i,1)">{{ p }}</el-tag>
                  <el-button size="small" :icon="Plus" text>添加分段</el-button>
                </div>
              </el-form-item>
              <el-form-item label="标签戳" span="2">
                <div class="tag-panel">
                  <el-tag v-for="(l,i) in (form.LabelList||[])" :key="l+i" closable class="tag-item"
                    @close="(form.LabelList as string[]).splice(i,1)">{{ l }}</el-tag>
                  <el-button size="small" :icon="Plus" text @click="onAddCustomLabel">添加标签</el-button>
                </div>
              </el-form-item>
              <el-form-item label="剧情简介" span="2">
                <el-input v-model="form.Plot" type="textarea" :rows="4" resize="none" placeholder="Plot" />
              </el-form-item>
              <el-form-item label="短描述" span="2">
                <el-input v-model="form.Outline" type="textarea" :rows="2" resize="none" placeholder="Outline" />
              </el-form-item>
            </div>
          </el-collapse-item>
        </el-collapse>
      </el-form>
    </div>

    <!-- 底部保存栏 -->
    <div class="edit-footer">
      <el-button :icon="Close" @click="onCancel">取消</el-button>
      <div style="flex:1" />
      <el-button :icon="RefreshLeft" @click="onReset">重置</el-button>
      <el-button type="primary" size="large" :icon="Check" :loading="saving" :disabled="!form.Code && !form.Title" @click="onSave">
        {{ saving ? '保存中...' : '保存修改' }}
      </el-button>
    </div>

    <!-- 演员搜索 Popup（简化对话框） -->
    <el-dialog v-model="showActorSearch" title="选择演员" width="520px" append-to-body>
      <div class="actor-search">
        <el-input v-model="actorKeyword" placeholder="按演员名搜索" clearable size="default" style="margin-bottom:10px">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-empty v-if="actorCandidates.length === 0" description="暂无匹配演员，可输入姓名后回车新增" />
        <div v-else class="actor-candidate-grid">
          <div v-for="a in actorCandidates" :key="a.name" class="candidate-card"
               :class="{ checked: (form.ActorList||[]).some((x: any)=>x.name===a.name) }"
               @click="toggleActor(a)">
            <div class="cand-avatar">
              <img v-if="a.thumb" :src="a.thumb" />
              <el-icon v-else :size="26"><User /></el-icon>
            </div>
            <div class="cand-name">{{ a.name }}</div>
          </div>
        </div>
      </div>
      <template #footer>
        <el-button @click="showActorSearch = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted, watch, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  FolderOpened, User, Plus, Close, RefreshLeft, Check, Search
} from '@element-plus/icons-vue';
import TitleBar from '@/components/layout/TitleBar.vue';
import { useApi } from '@/composables/use-api';

const route = useRoute();
const router = useRouter();
const { api, hasApi } = useApi();
const props = defineProps<{ id?: string | number }>();

const currentId = ref<number>(0);
const loading = ref(false);
const saving = ref(false);

/** 表单（Video + MetaData 合并字段） */
const form = reactive<any>({
  Code: '', Title: '', Title2: '', VideoType: 0,
  Grade: 0, Rating: 0, ReleaseDate: '', Duration: 0,
  Path: '', Size: 0, ActorList: [] as { name: string; thumb?: string }[],
  GenreList: [] as string[], LabelList: [] as string[],
  Series: '', Director: '', Studio: '', Publisher: '', Country: '',
  Plot: '', Outline: '', CreateDate: '', UpdateDate: '', FirstScanDate: '', LastScanDate: '',
});
const subsection = ref<string[]>([]);
const collapseMore = ref<string[]>(['more']);

// 添加分类
const addingGenre = ref(false);
const newGenre = ref('');
const genreInputRef = ref<any>(null);
function startAddGenre() { addingGenre.value = true; nextTick(() => genreInputRef.value?.focus?.()); }
function addGenre() {
  const v = newGenre.value.trim();
  if (v && !form.GenreList.includes(v)) form.GenreList.push(v);
  cancelAddGenre();
}
function cancelAddGenre() { addingGenre.value = false; newGenre.value = ''; }
function onAddCustomLabel() {
  (form.LabelList = form.LabelList || []).push('新标签');
}

// 演员搜索
const showActorSearch = ref(false);
const actorKeyword = ref('');
const actorCandidates = ref<{ name: string; thumb?: string }[]>([]);
watch(actorKeyword, (v) => {
  const vv = v.trim();
  if (!vv) { actorCandidates.value = []; return; }
  // mock：输入词直接作为候选（真实场景调 actorRepo.search）
  actorCandidates.value = [{ name: vv }];
});
function toggleActor(a: { name: string }) {
  const i = (form.ActorList||[]).findIndex((x: any) => x.name === a.name);
  if (i >= 0) form.ActorList.splice(i, 1);
  else (form.ActorList = form.ActorList || []).push({ ...a });
}

function formatSize(bytes: any) {
  if (!bytes) return '—';
  const gb = bytes / 1024 / 1024 / 1024;
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(bytes/1024/1024).toFixed(1)} MB`;
}
/** 选择本地视频文件：回填「文件路径」（dialog:openFile 已由主进程提供） */
async function onPickFile(): Promise<void> {
  if (!hasApi || !api?.dialog?.openFile) { ElMessage.info('当前环境不支持选择文件'); return; }
  try {
    const r: any = await api.dialog.openFile({
      title: '选择视频文件',
      filters: [
        {
          name: '视频文件',
          extensions: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'rmvb', 'ts', 'm2ts', 'webm', 'mpg', 'mpeg', 'iso'],
        },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (r?.ok && r.data) {
      form.Path = String(r.data);
      ElMessage.success('已更新文件路径');
    }
  } catch (e: any) {
    ElMessage.error(String(e?.message || e));
  }
}

async function loadById(id: number) {
  loading.value = true;
  try {
    if (hasApi) {
      const r: any = await api.video.get(String(id));
      if (typeof r === 'object' && r && r.ok && r.data) {
        Object.assign(form, r.data);
        // 评分兼容：读取时若为 10 分制数据（>5）自动缩放到 5 分制，保持 UI 统一
        const rawR = Number(form.Rating);
        if (!isNaN(rawR) && rawR > 5) form.Rating = rawR / 2;
      }
    }
  } finally { loading.value = false; }
}

async function onSave() {
  saving.value = true;
  try {
    if (hasApi && currentId.value > 0) {
      const r = await api.video.update(String(currentId.value), { ...form });
      if (typeof r === 'object' && r && !r.ok) throw new Error((r as any)?.error || '保存失败');
    } else if (hasApi) {
      const r = await api.video.insert({ meta: { ...form, DBId: 1 }, video: { ...form } });
      if (typeof r === 'object' && r && (r as any).ok) {
        currentId.value = (r as any).data?.DataID || currentId.value;
      }
    }
    ElMessage.success('已保存');
  } catch (e: any) {
    ElMessage.error(e?.message || '保存失败');
  } finally { saving.value = false; }
}
function onReset() { ElMessage.info('重置为初始值'); }
function onCancel() { router.back(); }

onMounted(async () => {
  const raw = props.id ?? route.params.id;
  currentId.value = typeof raw === 'string' ? parseInt(raw, 10) : (raw as number) || 0;
  if (currentId.value > 0) await loadById(currentId.value);
  if (hasApi) try { await api.window.resizeMain(); } catch {}
});
</script>

<style scoped>
.edit-root {
  width: 100%; height: 100%; flex: 1; min-width: 0; min-height: 0;
  display: flex; flex-direction: column;
  background: var(--window-bg); color: var(--window-fg);
  overflow: hidden;
}
.edit-body {
  flex: 1; min-width: 0; min-height: 0; overflow: auto;
  padding: var(--sp-6) var(--sp-7) 0;
}
.edit-form { max-width: 1200px; margin: 0 auto; }

.form-grid {
  display: grid; grid-template-columns: 1fr 1fr;
  gap: var(--sp-1) var(--sp-6);
}
/* 奇数个时最后一项占满整行，避免右侧留半行空白 */
.form-grid > :nth-last-child(1):nth-child(odd) { grid-column: 1 / -1; }

.rate-label {
  margin-left: var(--sp-3);
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  letter-spacing: var(--ls-snug);
}

.tag-panel {
  display: flex; flex-wrap: wrap; align-items: center;
  gap: var(--sp-2);
}
.tag-item { display: inline-flex; align-items: center; }
.tag-avatar { margin-right: var(--sp-1); }

.more-collapse {
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  padding: 0 var(--sp-3);
  margin-top: var(--sp-2);
  background: var(--sidebar-bg);
}

/* 底部操作栏：上抬一层，明确它是「动作」而不是内容 */
.edit-footer {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-7);
  border-top: 1px solid var(--divider-color);
  background: var(--window-bg);
  box-shadow: 0 -6px 18px rgba(16, 24, 40, .05);
  flex-shrink: 0;
}
html.dark .edit-footer { box-shadow: 0 -6px 18px rgba(0, 0, 0, .34); }

.actor-search { min-height: 260px; }
.actor-candidate-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: var(--sp-3); max-height: 360px; overflow: auto;
}
.candidate-card {
  display: flex; flex-direction: column; align-items: center; gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-2);
  border-radius: var(--r-lg);
  border: 2px solid transparent;
  cursor: pointer; background: var(--sidebar-bg);
  transition: background var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
.candidate-card:hover {
  background: var(--sidebar-hover-bg);
  transform: translateY(-2px);
}
.candidate-card.checked {
  border-color: var(--el-color-primary);
  background: var(--sidebar-active-bg);
}
.cand-avatar {
  width: 64px; height: 64px; border-radius: var(--r-full); overflow: hidden;
  background: var(--window-bg);
  display: flex; align-items: center; justify-content: center;
  border: 1px solid var(--divider-color); color: var(--window-muted-fg);
}
.cand-avatar img { width: 100%; height: 100%; object-fit: cover; }
.cand-name {
  font-size: var(--fs-sm); color: var(--window-sub-fg);
  letter-spacing: var(--ls-snug);
}

/* 响应式：窄屏表单单列 */
@media (max-width: 900px) {
  .edit-body { padding: var(--sp-4) var(--sp-4) 0; }
  .form-grid { grid-template-columns: 1fr; }
  .edit-footer { padding: var(--sp-3) var(--sp-4); }
}
</style>
