<!--
  设置页 · 演员信息数据源
  管理演员档案 / 头像站：增删改查 + 启用禁用 + 换镜像地址 + Token。
  持久化到 config 键 `ActorSources`，保存后立即影响下一次「同步演员信息」。
-->
<template>
  <div class="panel">
    <div class="panel-head">
      <div>
        <h3>演员信息数据源</h3>
        <p class="desc">
          配置从哪些站点抓取演员档案与头像。可换镜像地址、按需开关；
          <code>capabilities</code> 决定该源提供档案字段还是仅头像。
        </p>
      </div>
      <div class="head-ops">
        <el-button :icon="Refresh" :loading="loading" @click="load">重新载入</el-button>
        <el-button :icon="Plus" type="primary" @click="openCreate">新增数据源</el-button>
      </div>
    </div>

    <el-alert
      v-if="!rows.filter(r => r.enabled).length"
      type="warning" show-icon :closable="false" style="margin:12px 0"
      title="当前没有启用任何数据源，同步演员信息不会抓到任何内容。请至少启用一个。" />

    <el-table :data="rows" size="small" border stripe empty-text="暂无演员数据源">
      <el-table-column label="站点标识" width="120">
        <template #default="{ row }"><span class="mono">{{ row.name }}</span></template>
      </el-table-column>
      <el-table-column label="地址（可换镜像）" min-width="300">
        <template #default="{ row }">
          <span class="mono path-text" :title="row.baseUrl">{{ row.baseUrl || '-' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="能力" width="130">
        <template #default="{ row }">
          <el-tag v-for="c in row.capabilities" :key="c" size="small" effect="plain"
            :type="c === 'image' ? 'warning' : 'success'" style="margin-right:4px">
            {{ c === 'image' ? '头像' : '档案' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="启用" width="80" align="center">
        <template #default="{ row }">
          <el-switch v-model="row.enabled" size="small" @change="() => markDirty()" />
        </template>
      </el-table-column>
      <el-table-column label="备注" min-width="180">
        <template #default="{ row }">
          <span class="muted">{{ row.note || '-' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="140" align="center">
        <template #default="{ $index }">
          <el-button size="small" type="primary" link :icon="EditPen" @click="openEdit($index)">编辑</el-button>
          <el-button size="small" type="danger" link :icon="Delete" @click="removeAt($index)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="foot">
      <span class="muted">提示：仅启用态与地址会在下次同步时生效；已下载的头像不会因关闭源而删除。</span>
      <div class="spacer" />
      <el-button v-if="dirty" @click="load">放弃修改</el-button>
      <el-button type="success" :icon="Check" :disabled="!dirty" :loading="saving" @click="save">
        {{ dirty ? '保存数据源' : '已保存' }}
      </el-button>
    </div>

    <!-- 新增 / 编辑 -->
    <el-dialog v-model="dialogVisible" :title="editingIndex === null ? '新增演员数据源' : '编辑演员数据源'" width="560px">
      <el-form :model="form" label-width="110px">
        <el-form-item label="站点标识" required>
          <el-input v-model="form.name" :disabled="editingIndex !== null" placeholder="如 minnano / gfriends" />
        </el-form-item>
        <el-form-item label="地址" required>
          <el-input v-model="form.baseUrl" placeholder="https://www.minnano-av.com" />
        </el-form-item>
        <el-form-item label="能力">
          <el-checkbox-group v-model="form.capabilities">
            <el-checkbox value="profile">档案字段</el-checkbox>
            <el-checkbox value="image">头像</el-checkbox>
          </el-checkbox-group>
        </el-form-item>
        <el-form-item label="Token">
          <el-input v-model="form.apiToken" placeholder="需要鉴权的站点（如 theporndb）填写" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.note" placeholder="选填，便于日后识别该源用途" />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" @click="confirmDialog">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { Refresh, Plus, EditPen, Delete, Check } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { ActorSourceSetting } from '@/vite-env';

const { api, hasApi } = useApi();

const rows = ref<ActorSourceSetting[]>([]);
const loading = ref(false);
const saving = ref(false);
const dirty = ref(false);

const dialogVisible = ref(false);
const editingIndex = ref<number | null>(null);
const form = ref<{
  name: string; baseUrl: string; enabled: boolean;
  capabilities: ('profile' | 'image')[]; apiToken: string; note: string;
}>({ name: '', baseUrl: '', enabled: true, capabilities: ['profile'], apiToken: '', note: '' });

function markDirty(): void { dirty.value = true; }

function normalize(list: any): ActorSourceSetting[] {
  const arr = Array.isArray(list) ? list : (Array.isArray(list?.data) ? list.data : []);
  return arr
    .map((s: any) => ({
      name: String(s?.name ?? '').trim(),
      baseUrl: String(s?.baseUrl ?? '').trim(),
      enabled: s?.enabled !== false,
      capabilities: (Array.isArray(s?.capabilities) && s.capabilities.length
        ? s.capabilities : ['profile']) as ('profile' | 'image')[],
      apiToken: String(s?.apiToken ?? ''),
      note: String(s?.note ?? ''),
    }))
    .filter((s: ActorSourceSetting) => s.name);
}

async function load(): Promise<void> {
  if (!hasApi || typeof api.actor.sources !== 'function') return;
  loading.value = true;
  try {
    const r: any = await api.actor.sources();
    rows.value = normalize(r?.ok ? r.data : r);
    dirty.value = false;
  } catch (e: any) {
    ElMessage.error('读取演员数据源失败：' + (e?.message || e));
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  editingIndex.value = null;
  form.value = { name: '', baseUrl: '', enabled: true, capabilities: ['profile'], apiToken: '', note: '' };
  dialogVisible.value = true;
}

function openEdit(i: number): void {
  const r = rows.value[i];
  if (!r) return;
  editingIndex.value = i;
  form.value = {
    name: r.name,
    baseUrl: r.baseUrl,
    enabled: r.enabled !== false,
    capabilities: [...(r.capabilities || ['profile'])],
    apiToken: r.apiToken || '',
    note: r.note || '',
  };
  dialogVisible.value = true;
}

function confirmDialog(): void {
  const name = form.value.name.trim();
  if (!name) { ElMessage.warning('请填写站点标识'); return; }
  if (!form.value.baseUrl.trim()) { ElMessage.warning('请填写站点地址'); return; }
  const payload: ActorSourceSetting = {
    name,
    baseUrl: form.value.baseUrl.trim(),
    enabled: form.value.enabled,
    capabilities: form.value.capabilities.length ? [...form.value.capabilities] : ['profile'],
    apiToken: form.value.apiToken.trim(),
    note: form.value.note.trim(),
  };
  const i = editingIndex.value;
  if (i === null) {
    if (rows.value.some(r => r.name === name)) {
      ElMessage.warning(`站点标识「${name}」已存在，请直接编辑`);
      return;
    }
    rows.value.push(payload);
  } else {
    rows.value[i] = payload;
  }
  dialogVisible.value = false;
  dirty.value = true;
}

function removeAt(i: number): void {
  rows.value.splice(i, 1);
  dirty.value = true;
}

async function save(): Promise<void> {
  if (!hasApi || typeof api.actor.setSources !== 'function') {
    ElMessage.warning('当前环境不支持保存演员数据源');
    return;
  }
  saving.value = true;
  try {
    const plain = rows.value.map(r => ({
      name: r.name,
      baseUrl: r.baseUrl,
      enabled: r.enabled !== false,
      capabilities: r.capabilities?.length ? r.capabilities : ['profile'],
      apiToken: r.apiToken || '',
      note: r.note || '',
    }));
    const r: any = await api.actor.setSources(plain);
    if (!r?.ok) { ElMessage.error('保存失败：' + (r?.error || '未知错误')); return; }
    rows.value = normalize(r.data);
    dirty.value = false;
    ElMessage.success('演员数据源已保存，下次同步即生效');
  } catch (e: any) {
    ElMessage.error('保存异常：' + (e?.message || e));
  } finally {
    saving.value = false;
  }
}

onMounted(() => void load());
</script>

<style scoped>
.panel { display: flex; flex-direction: column; }
.panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.panel-head h3 { margin: 0 0 4px; font-size: 17px; font-weight: 600; }
.panel-head .desc { margin: 0; font-size: 12px; color: var(--window-muted-fg); line-height: 1.6; }
.panel-head code { background: var(--el-fill-color-light); padding: 1px 5px; border-radius: 4px; }
.head-ops { display: flex; gap: 8px; flex-shrink: 0; }
.mono { font-family: Consolas, Menlo, monospace; font-size: 12px; }
.path-text { word-break: break-all; }
.muted { font-size: 12px; color: var(--window-muted-fg); }
.foot { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
.spacer { flex: 1; }
</style>
