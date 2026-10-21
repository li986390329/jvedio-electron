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
        <el-button :icon="Connection" :loading="testingIndex === -1" @click="testAll">测试全部</el-button>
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
      <el-table-column label="连通性" width="150">
        <template #default="{ row, $index }">
          <div class="conn-cell">
            <el-tag :type="connTag(row.available).type" size="small" effect="light">
              {{ connTag(row.available).text }}
            </el-tag>
            <el-button
              size="small" link type="primary"
              :loading="testingIndex === $index"
              @click="testRow($index)">
              测试
            </el-button>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="默认" width="70" align="center">
        <template #default="{ row, $index }">
          <el-radio
            :value="1"
            :model-value="row.isDefault ? 1 : undefined"
            :disabled="!row.enabled"
            @click.prevent="setDefault($index)" />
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
        <el-form-item label="设为默认">
          <el-switch v-model="form.isDefault" :disabled="!form.enabled" />
          <span class="hint">同步演员信息时优先使用此源</span>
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
import { Refresh, Plus, EditPen, Delete, Check, Connection } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { ActorSourceSetting } from '@/vite-env';

const { api, hasApi } = useApi();

const rows = ref<ActorSourceSetting[]>([]);
const loading = ref(false);
const saving = ref(false);
const dirty = ref(false);
/** 正在测试的行的索引；-1 表示「测试全部」进行中 */
const testingIndex = ref<number>(-2);

const dialogVisible = ref(false);
const editingIndex = ref<number | null>(null);
const form = ref<{
  name: string; baseUrl: string; enabled: boolean;
  capabilities: ('profile' | 'image')[]; apiToken: string; note: string;
  isDefault: boolean; available: number;
}>({ name: '', baseUrl: '', enabled: true, capabilities: ['profile'], apiToken: '', note: '', isDefault: false, available: 0 });

function markDirty(): void { dirty.value = true; }

/** available 枚举 → 标签样式（对齐 C#：1 可用 / -1 不可用 / 2 测试中 / 3 可达但接口异常 / 0 未检测） */
function connTag(available: number): { type: '' | 'success' | 'danger' | 'info' | 'warning'; text: string } {
  switch (Number(available)) {
    case 1:  return { type: 'success', text: '可用' };
    case -1: return { type: 'danger', text: '不可用' };
    case 2:  return { type: 'warning', text: '测试中' };
    case 3:  return { type: 'warning', text: '可达(接口异常)' };
    default: return { type: 'info', text: '未检测' };
  }
}

/** 设为默认：仅一个源可为默认 */
function setDefault(i: number): void {
  const r = rows.value[i];
  if (!r || !r.enabled) return;
  rows.value.forEach((s, idx) => { (s as any).isDefault = idx === i; });
  markDirty();
}

async function testOne(i: number): Promise<void> {
  const r = rows.value[i];
  if (!r || !r.baseUrl) return;
  r.available = 2;
  try {
    if (!hasApi || typeof api.actor?.testSource !== 'function') {
      ElMessage.warning('当前环境不支持连通性检测');
      r.available = 0;
      return;
    }
    const res: any = await api.actor.testSource({ name: r.name, baseUrl: r.baseUrl });
    const d = res?.data || res;
    // ok=主机可达（含 4xx/5xx）；healthy=2xx/3xx 健康；r18 走 PG 检测已在主进程分流
    r.available = d?.ok ? (d?.healthy ? 1 : 3) : -1;
    if (d?.ok && !d?.healthy && d?.status) {
      ElMessage.warning(`「${r.name}」主机可达，但接口返回 ${d.status}，请检查地址路径/鉴权`);
    } else if (!d?.ok && d?.error) {
      ElMessage.warning(`「${r.name}」连通性检测失败：${d.error}`);
    }
  } catch (e: any) {
    r.available = -1;
    ElMessage.error('连通性检测异常：' + (e?.message || e));
  } finally {
    markDirty();
  }
}

async function testRow(i: number): Promise<void> {
  testingIndex.value = i;
  try { await testOne(i); }
  finally { testingIndex.value = -2; }
}

/** 测试全部（仅已启用且有地址的） */
async function testAll(): Promise<void> {
  const targets = rows.value
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.enabled && r.baseUrl);
  if (!targets.length) { ElMessage.info('没有可测试的已启用数据源'); return; }
  testingIndex.value = -1;
  try {
    for (const { i } of targets) await testOne(i);
    const okCount = rows.value.filter(r => r.available === 1 || r.available === 3).length;
    ElMessage.success(`连通性检测完成：可达 ${okCount}/${rows.value.length}`);
  } finally { testingIndex.value = -2; }
}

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
      available: typeof s?.available === 'number' ? s.available : 0,
      isDefault: s?.isDefault === true,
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
  form.value = { name: '', baseUrl: '', enabled: true, capabilities: ['profile'], apiToken: '', note: '', isDefault: false, available: 0 };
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
    isDefault: r.isDefault === true,
    available: typeof r.available === 'number' ? r.available : 0,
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
    available: typeof form.value.available === 'number' ? form.value.available : 0,
    isDefault: form.value.enabled && form.value.isDefault === true,
  };
  const i = editingIndex.value;
  if (i === null) {
    if (rows.value.some(r => r.name === name)) {
      ElMessage.warning(`站点标识「${name}」已存在，请直接编辑`);
      return;
    }
    if (payload.isDefault) rows.value.forEach(r => { r.isDefault = false; });
    rows.value.push(payload);
  } else {
    if (payload.isDefault) rows.value.forEach((r, idx) => { r.isDefault = idx === i; });
    rows.value[i] = payload;
  }
  dialogVisible.value = false;
  dirty.value = true;
}

function removeAt(i: number): void {
  rows.value.splice(i, 1);
  dirty.value = true;
}

/** 保留合法能力标记；一个都不剩时按「只能同步档案字段」兜底 */
function filterCapabilities(list?: string[]): ('profile' | 'image')[] {
  const kept = (list || []).filter((c): c is 'profile' | 'image' => c === 'profile' || c === 'image');
  return kept.length ? kept : ['profile'];
}

async function save(): Promise<void> {
  if (!hasApi || typeof api.actor.setSources !== 'function') {
    ElMessage.warning('当前环境不支持保存演员数据源');
    return;
  }
  saving.value = true;
  try {
    // capabilities 只认 'profile' / 'image'：主进程按这两个标记决定这个源能不能同步头像，
    // 多传一个别的值就会让「有没有能力」的判断失真 —— 所以在渲染层先过滤干净
    const plain: ActorSourceSetting[] = rows.value.map(r => ({
      name: r.name,
      baseUrl: r.baseUrl,
      enabled: r.enabled !== false,
      capabilities: filterCapabilities(r.capabilities),
      apiToken: r.apiToken || '',
      note: r.note || '',
      available: typeof r.available === 'number' ? r.available : 0,
      isDefault: r.isDefault === true,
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
.panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--sp-4); }
.panel-head h3 { margin: 0 0 4px; font-size: var(--fs-lg); font-weight: var(--fw-semibold); }
.panel-head .desc { margin: 0; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }
.panel-head code { background: var(--el-fill-color-light); padding: 1px 5px; border-radius: 4px; }
.head-ops { display: flex; gap: var(--sp-2); flex-shrink: 0; }
.mono { font-family: Consolas, Menlo, monospace; font-size: var(--fs-sm); }
.path-text { word-break: break-all; }
.muted { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.conn-cell { display: flex; align-items: center; gap: var(--sp-2); }
.hint { margin-left: 8px; font-size: var(--fs-sm); color: var(--window-muted-fg); }
.foot { display: flex; align-items: center; gap: var(--sp-2); margin-top: 14px; }
.spacer { flex: 1; }
</style>
