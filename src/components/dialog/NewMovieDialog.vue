<!--
  手动新增影片对话框 NewMovieDialog.vue
  03-核心业务功能.md §B2 对应 VieModel_Main.AddSingleMovie / AddNewMovie
--><template>
  <el-dialog
    v-model="visible"
    title="手动新增影片"
    width="560px"
    :close-on-click-modal="false"
    @closed="resetForm">
    <el-form :model="form" label-width="90px">
      <el-form-item label="VID 列表" required>
        <el-input v-model="form.vidText" type="textarea" :rows="6" placeholder="每行输入一个 VID，例如：&#10;SSNI-001&#10;ABP-123" />
        <div style="color:var(--window-muted-fg); font-size:12px; margin-top:4px;">支持批量，每行一个番号（VID）。系统会自动去重并检查是否已存在。</div>
      </el-form-item>
      <el-form-item label="前缀">
        <el-input v-model="form.prefix" placeholder="可留空，批量添加前缀（例如 S 系列）" />
      </el-form-item>
      <el-form-item label="视频类型">
        <el-radio-group v-model="form.videoType">
          <el-radio :value="0">Normal</el-radio>
          <el-radio :value="1">无码 (Uncensored)</el-radio>
          <el-radio :value="2">有码 (Censored)</el-radio>
          <el-radio :value="3">欧美 (Europe)</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="目标库">
        <el-select v-model="form.dbId" placeholder="选择影视库" style="width:100%">
          <el-option v-for="db in dbStore.visibleDatabases" :key="db.DBId"
            :label="`${db.Name} (${db.Count})`" :value="db.DBId" />
        </el-select>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="loading" :disabled="!canSubmit" @click="onConfirm">
        {{ loading ? '导入中...' : '确认新增' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { useDatabaseStore } from '@/stores/database.store';
import { useAppStore } from '@/stores/app.store';
import { useApi } from '@/composables/use-api';

const dbStore = useDatabaseStore();
const appStore = useAppStore();
const { api, hasApi } = useApi();

const visible = ref(false);
const loading = ref(false);
const form = reactive({ vidText: '', prefix: '', videoType: 0, dbId: 0 as number });

const canSubmit = computed(() => !!form.vidText.trim() && form.dbId > 0);

watch(visible, (v) => {
  if (v && dbStore.visibleDatabases.length && form.dbId === 0) {
    form.dbId = appStore.currentDbId || dbStore.visibleDatabases[0].DBId;
  }
});

/** 解析 VID 列表：拆行 → 去重 → 加前缀 */
function parseVIDList(): string[] {
  const lines = form.vidText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const prefix = form.prefix.trim();
  const out: string[] = [];
  for (const line of lines) {
    const v = prefix ? `${prefix}-${line}` : line;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

async function onConfirm() {
  const ids = parseVIDList();
  if (!ids.length) { ElMessage.warning('请至少输入一个 VID'); return; }
  loading.value = true;
  let added = 0, skipped = 0;
  try {
    for (const vid of ids) {
      if (hasApi) {
        const r: any = await api.video.insert({
          meta: { DBId: form.dbId, Code: vid, VideoType: form.videoType },
          video: { Code: vid, VideoType: form.videoType },
        });
        if (typeof r === 'object' && r && r.ok) added++; else skipped++;
      } else added++;
    }
    ElMessage.success(`新增完成：成功 ${added} 条${skipped ? `，跳过 ${skipped} 条` : ''}`);
    visible.value = false;
  } catch (e: any) {
    ElMessage.error(e?.message || '新增失败');
  } finally { loading.value = false; }
}

function resetForm() {
  form.vidText = ''; form.prefix = ''; form.videoType = 0;
}

defineExpose({ open: () => { visible.value = true; } });
</script>
