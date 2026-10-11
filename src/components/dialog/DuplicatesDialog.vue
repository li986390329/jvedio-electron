<!--
  重复影片 DuplicatesDialog.vue
  ------------------------------------------------------------
  - 按番号（VID）/ 文件 Hash 找出库内重复条目
  - 每组默认推荐保留「已刮削 + 体积最大」的那条，可手动改选
  - 处理动作：
      · 仅从库内移除（保留文件）  → videoOps.deleteInfo
      · 同时把文件移入回收站      → videoOps.deleteFile（内部已清空 Path）
  - 只做删除不改数据，避免误合并信息
-->
<template>
  <el-dialog
    v-model="innerVisible"
    title="重复影片"
    width="900px"
    top="6vh"
    append-to-body
    :close-on-click-modal="false">
    <div class="dup-wrap">
      <div class="dup-head">
        <el-radio-group v-model="mode" size="small" @change="reload">
          <el-radio-button value="both">番号 + Hash</el-radio-button>
          <el-radio-button value="vid">仅按番号</el-radio-button>
          <el-radio-button value="hash">仅按 Hash</el-radio-button>
        </el-radio-group>
        <span class="dup-gap" />
        <el-button size="small" :loading="loading" @click="reload">重新检测</el-button>
      </div>

      <div v-if="loading" class="dup-tip">正在检测…</div>
      <div v-else-if="!groups.length" class="dup-tip ok">未发现重复影片</div>
      <div v-else class="dup-sum">
        共 {{ groups.length }} 组重复，涉及 {{ totalItems }} 条记录，
        可释放约 {{ formatBytes(releasableBytes) }}
      </div>

      <el-scrollbar v-if="!loading && groups.length" class="dup-body">
        <!-- 错峰入场：一组一组地落下，比整片弹出更容易看清「共几组」 -->
        <div v-for="(g, gi) in groups" :key="g.key + gi" class="dup-group ds-enter" :style="{ '--i': gi % 12 }">
          <div class="dg-head">
            <el-tag size="small" :type="g.reason === 'vid' ? 'primary' : 'warning'">
              {{ g.reason === 'vid' ? '同番号' : '同文件' }}
            </el-tag>
            <span class="dg-key">{{ g.reason === 'vid' ? g.key : 'Hash ' + g.key.slice(0, 10) }}</span>
            <span class="dg-count ds-num">{{ g.items.length }} 条 · {{ formatBytes(g.totalSize) }}</span>
            <span class="dup-gap" />
            <el-button size="small" type="danger" plain @click="resolveGroup(g)">
              保留选中，移除其余
            </el-button>
          </div>

          <div
            v-for="it in g.items"
            :key="it.DataID"
            class="dg-item"
            :class="{ keep: keepMap[g.key] === it.DataID }"
            @click="keepMap[g.key] = it.DataID">
            <el-radio :model-value="keepMap[g.key]" :value="it.DataID" @click.stop>
              <span class="di-radio">保留</span>
            </el-radio>
            <div class="di-main">
              <div class="di-title">{{ it.Title || '(未刮削)' }}</div>
              <div class="di-path" :title="it.Path">{{ it.Path }}</div>
            </div>
            <span class="di-size">{{ formatBytes(it.Size) }}</span>
            <el-tag v-if="!it.Scraped" size="small" type="info">未刮削</el-tag>
          </div>
        </div>
      </el-scrollbar>

      <div class="dup-foot">
        <el-checkbox v-model="alsoDeleteFile" size="small">
          同时把被移除条目的文件移入回收站（默认只从库中移除，文件保留）
        </el-checkbox>
      </div>
    </div>

    <template #footer>
      <el-button size="small" @click="innerVisible = false">关闭</el-button>
      <el-button
        size="small" type="primary" :disabled="!groups.length" :loading="busy"
        @click="resolveAll">一键处理全部（{{ groups.length }} 组）</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useApi } from '@/composables/use-api';
import { useAppStore } from '@/stores/app.store';
import { useVideoStore } from '@/stores/video.store';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [v: boolean] }>();

/** 重复分组的结构（与 electron/services/duplicate-service.ts 对齐） */
interface DupItem {
  DataID: number; DBId: number; Title: string; Path: string;
  Size: number; Hash: string; VID: string; Scraped: boolean;
}
interface DupGroup { key: string; reason: 'vid' | 'hash'; items: DupItem[]; totalSize: number }

const { api, hasApi } = useApi();
const appStore = useAppStore();
const videoStore = useVideoStore();

const innerVisible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

const loading = ref(false);
const busy = ref(false);
const mode = ref<'vid' | 'hash' | 'both'>('both');
const groups = ref<DupGroup[]>([]);
/** 每组保留哪一条（默认取组内第一条：已刮削 + 体积最大优先） */
const keepMap = ref<Record<string, number>>({});
const alsoDeleteFile = ref(false);

const totalItems = computed(() => groups.value.reduce((n: number, g: DupGroup) => n + g.items.length, 0));
/** 可释放空间 = 各组（总体积 - 保留那条的体积） */
const releasableBytes = computed(() => groups.value.reduce((n: number, g: DupGroup) => {
  const keepId = keepMap.value[g.key];
  const keep = g.items.find(i => i.DataID === keepId);
  return n + (g.totalSize - (keep ? keep.Size : 0));
}, 0));

function formatBytes(n: number): string {
  if (!n || n < 0) return '0 B';
  const gb = n / 1024 / 1024 / 1024;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = n / 1024 / 1024;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${(n / 1024).toFixed(0)} KB`;
}

async function reload(): Promise<void> {
  const dbId = appStore.currentDbId;
  if (!dbId) { ElMessage.warning('请先选择一个数据库'); return; }
  if (!hasApi || !api?.video?.findDuplicates) { ElMessage.info('当前环境不支持查重'); return; }
  loading.value = true;
  try {
    const r: any = await api.video.findDuplicates({ dbId: Number(dbId), mode: mode.value });
    const list = (r?.data || []) as DupGroup[];
    groups.value = list;
    const km: Record<string, number> = {};
    for (const g of list) if (g.items.length) km[g.key] = g.items[0].DataID;
    keepMap.value = km;
  } catch (e: any) {
    ElMessage.error('查重失败：' + String(e?.message || e));
  } finally {
    loading.value = false;
  }
}

/** 处理一组：保留 keepId，其余按选项移除 */
async function applyGroup(g: DupGroup): Promise<number> {
  const keepId = keepMap.value[g.key];
  const others = g.items.filter((i: DupItem) => i.DataID !== keepId);
  if (!others.length) return 0;
  let done = 0;
  for (const it of others) {
    try {
      if (alsoDeleteFile.value && api?.videoOps?.deleteFile) {
        const r: any = await api.videoOps.deleteFile(it.Path, it.DataID);
        if (r?.ok === false && !r?.alreadyGone) {
          ElMessage.warning(`文件删除失败，仅移除库内记录：${it.Path}`);
          await api.videoOps?.deleteInfo?.(it.DataID);
        }
      } else {
        await api.videoOps?.deleteInfo?.(it.DataID);
      }
      done++;
    } catch (e: any) {
      ElMessage.error(`移除失败（${it.Path}）：${String(e?.message || e)}`);
    }
  }
  return done;
}

async function resolveGroup(g: DupGroup): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `将保留 1 条，移除其余 ${g.items.length - 1} 条。`
      + (alsoDeleteFile.value ? '被移除条目的文件会移入回收站。' : '文件本身保留。'),
      '处理重复组', { type: 'warning' },
    );
  } catch { return; }
  busy.value = true;
  const n = await applyGroup(g);
  busy.value = false;
  if (n) ElMessage.success(`已移除 ${n} 条重复记录`);
  await reload();
  void videoStore.loadList();
}

async function resolveAll(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `将按当前选择处理全部 ${groups.value.length} 组重复条目。`
      + (alsoDeleteFile.value ? '被移除条目的文件会移入回收站。' : '文件本身保留。'),
      '一键处理', { type: 'warning' },
    );
  } catch { return; }
  busy.value = true;
  let total = 0;
  for (const g of [...groups.value]) total += await applyGroup(g);
  busy.value = false;
  ElMessage.success(`已移除 ${total} 条重复记录`);
  await reload();
  void videoStore.loadList();
}

watch(() => props.modelValue, (v) => { if (v) void reload(); });
</script>

<style scoped>
.dup-wrap { display: flex; flex-direction: column; gap: var(--sp-3); min-height: 320px; }
.dup-head { display: flex; align-items: center; gap: var(--sp-2); }
.dup-gap { flex: 1 1 auto; }
.dup-tip { padding: 30px 0; text-align: center; color: var(--window-muted-fg, #999); font-size: var(--fs-base); }
.dup-tip.ok { color: var(--el-color-success); }
.dup-sum { font-size: var(--fs-sm); color: var(--window-muted-fg, #999); }

.dup-body { max-height: 46vh; }
.dup-group {
  border: 1px solid var(--divider-color, #3a3a40);
  border-radius: 8px;
  padding: var(--sp-2) var(--sp-3);
  margin-bottom: 10px;
}
.dg-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 6px; }
.dg-key { font-size: var(--fs-base); font-weight: var(--fw-semibold); }
.dg-count { font-size: var(--fs-sm); color: var(--window-muted-fg, #999); }

.dg-item {
  position: relative;
  display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-2); border-radius: var(--r-sm); cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard);
}
/* 悬停锚点：左侧 2px 细条，与侧栏/列表行/TabBar 用同一种语言 */
.dg-item::before {
  content: '';
  position: absolute;
  left: 0; top: 4px; bottom: 4px;
  width: 2px; border-radius: var(--r-full);
  background: var(--el-color-primary);
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-standard);
}
/* 同 AboutDialog：hover 反馈不能依赖 rgba(255,255,255,.05)（暗色专用提亮），
   亮色下会变成"点了没反应"。--el-fill-color-light 亮/暗各自有值。 */
.dg-item:hover { background: var(--hover-bg, var(--el-fill-color-light)); }
.dg-item:hover::before { opacity: .55; }
.dg-item.keep { background: var(--el-color-primary-light-9, rgba(64, 158, 255, .12)); }
.dg-item.keep::before { opacity: 1; }
.di-radio { font-size: var(--fs-sm); margin-left: 4px; }
.di-main { flex: 1 1 auto; min-width: 0; }
.di-title { font-size: var(--fs-base); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.di-path {
  font-size: var(--fs-xs); color: var(--window-muted-fg, #999);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.di-size { font-size: var(--fs-sm); flex: 0 0 auto; font-variant-numeric: tabular-nums; }

.dup-foot { font-size: var(--fs-sm); color: var(--window-muted-fg, #999); }
</style>
