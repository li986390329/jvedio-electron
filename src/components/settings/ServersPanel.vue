<!--
  设置页 · 地址配置（影片刮削站点地址）
  管理影片信息抓取站点的入口地址：增删改查 + 启用/禁用 + Cookie。
  持久化到 config 键 `Servers`（CrawlerServerConfig[]）。
-->
<template>
  <div class="panel">
    <div class="panel-head">
      <div>
        <h3>地址配置</h3>
        <p class="desc">
          影片刮削站点的入口地址。站点搬迁 / 换域名时改这里即可，无需改代码；
          <code>enabled</code> 关闭的站点不会被自动选站使用。
        </p>
      </div>
      <div class="head-ops">
        <el-button :icon="Refresh" :loading="loading" @click="load">重新载入</el-button>
        <el-button :icon="Connection" :loading="testingIndex === -1" @click="testAll">测试全部</el-button>
        <el-button :icon="Plus" type="primary" @click="openCreate">新增地址</el-button>
      </div>
    </div>

    <el-alert
      v-if="!rows.length"
      type="info" show-icon :closable="false" style="margin:12px 0"
      title="还没有配置任何站点地址" />
    <el-alert
      v-else-if="!hasBusOrLibrary"
      type="warning" show-icon :closable="false" style="margin:12px 0"
      title="当前没有启用任何可用站点，自动选站会失败。请至少启用一个地址。" />

    <el-table :data="rows" size="small" border stripe empty-text="暂无地址配置">
      <el-table-column label="站点标识" width="150">
        <template #default="{ row }">
          <span class="mono">{{ row.pluginID || '-' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="站点地址" min-width="320">
        <template #default="{ row }">
          <span class="mono path-text" :title="row.url">{{ row.url || '-' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="Cookie / 鉴权" min-width="180">
        <template #default="{ row }">
          <span v-if="row.cookies" class="muted">已配置（{{ row.cookies.length }} 字符）</span>
          <span v-else class="muted">未配置</span>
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
      <el-table-column label="操作" width="140" align="center">
        <template #default="{ $index }">
          <el-button size="small" type="primary" link :icon="EditPen" @click="openEdit($index)">编辑</el-button>
          <el-button size="small" type="danger" link :icon="Delete" @click="removeAt($index)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="foot">
      <el-button :icon="Download" :disabled="!hasApi" @click="fillBuiltin">从内置站点填充</el-button>
      <div class="spacer" />
      <el-button v-if="dirty" @click="load">放弃修改</el-button>
      <el-button type="success" :icon="Check" :disabled="!dirty" :loading="saving" @click="save">
        {{ dirty ? '保存地址配置' : '已保存' }}
      </el-button>
    </div>

    <!-- 新增 / 编辑 -->
    <el-dialog v-model="dialogVisible" :title="editingIndex === null ? '新增站点地址' : '编辑站点地址'" width="560px">
      <el-form :model="form" label-width="110px">
        <el-form-item label="站点标识" required>
          <el-select v-if="editingIndex === null" v-model="form.pluginID" filterable allow-create default-first-option
            placeholder="选择或输入，如 bus / db / library / fc2" style="width:100%">
            <el-option v-for="s in builtinSites" :key="s.site" :label="`${s.name}（${s.site}）`" :value="s.site" />
          </el-select>
          <el-input v-else v-model="form.pluginID" disabled />
        </el-form-item>
        <el-form-item label="站点地址" required>
          <el-input v-model="form.url" placeholder="https://www.javbus.com" />
        </el-form-item>
        <el-form-item label="Cookie">
          <el-input v-model="form.cookies" type="textarea" :rows="3"
            placeholder="需要登录的站点可粘贴 Cookie，留空则不携带" />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
        </el-form-item>
        <el-form-item label="设为默认">
          <el-switch v-model="form.isDefault" :disabled="!form.enabled" />
          <span class="hint">自动选站时优先使用此源</span>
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
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { Refresh, Plus, EditPen, Delete, Check, Download, Connection } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { CrawlerServerConfig } from '../../../electron/services/config-service';

const { api, hasApi } = useApi();

const rows = ref<CrawlerServerConfig[]>([]);
const loading = ref(false);
const saving = ref(false);
const dirty = ref(false);
const builtinSites = ref<{ site: string; name: string; baseUrl: string }[]>([]);
/** 正在测试的行的索引；-1 表示「测试全部」进行中 */
const testingIndex = ref<number>(-2);

const dialogVisible = ref(false);
const editingIndex = ref<number | null>(null);
const form = ref<{ pluginID: string; url: string; cookies: string; enabled: boolean; isDefault: boolean; available: number }>({
  pluginID: '', url: '', cookies: '', enabled: true, isDefault: false, available: 0,
});

const hasBusOrLibrary = computed(() => rows.value.some(r => r.enabled && r.url));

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
  if (!r || !r.url) return;
  r.available = 2;
  try {
    if (!hasApi || typeof api.crawler?.testServer !== 'function') {
      ElMessage.warning('当前环境不支持连通性检测');
      r.available = 0;
      return;
    }
    const res: any = await api.crawler.testServer({ url: r.url, cookies: r.cookies });
    const d = res?.data || res;
    // ok=主机可达（含 4xx/5xx）；healthy=2xx/3xx 健康；非 http 的 postgres:// 源（如 r18）已在 testServer 内走 PG 检测
    r.available = d?.ok ? (d?.healthy ? 1 : 3) : -1;
    if (d?.ok && !d?.healthy && d?.status) {
      ElMessage.warning(`「${r.pluginID}」主机可达，但接口返回 ${d.status}，请检查地址路径/鉴权`);
    } else if (!d?.ok && d?.error) {
      ElMessage.warning(`「${r.pluginID}」连通性检测失败：${d.error}`);
    }
    r.lastRefreshDate = new Date().toISOString().slice(0, 19).replace('T', ' ');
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
    .filter(({ r }) => r.enabled && r.url);
  if (!targets.length) { ElMessage.info('没有可测试的已启用地址'); return; }
  testingIndex.value = -1;
  try {
    for (const { i } of targets) await testOne(i);
    const okCount = rows.value.filter(r => r.available === 1 || r.available === 3).length;
    ElMessage.success(`连通性检测完成：可达 ${okCount}/${rows.value.length}`);
  } finally { testingIndex.value = -2; }
}

function normalize(list: any): CrawlerServerConfig[] {
  const arr = Array.isArray(list) ? list : (Array.isArray(list?.data) ? list.data : []);
  return arr.map((s: any) => ({
    pluginID: String(s?.pluginID ?? s?.site ?? '').trim(),
    url: String(s?.url ?? s?.baseUrl ?? '').trim(),
    cookies: String(s?.cookies ?? ''),
    enabled: s?.enabled !== false,
    headers: s?.headers || {},
    available: typeof s?.available === 'number' ? s.available : (s?.available ? 1 : 0),
    isDefault: s?.isDefault === true,
    lastRefreshDate: s?.lastRefreshDate || '',
  }))
    // 非 http(s) 的地址（如 r18 的 postgres:// 占位）不属于「地址配置」范畴，
    // 其连通性由 R18Panel 单独检测，这里直接剔除避免无意义探测/误报不可用。
    .filter((s: CrawlerServerConfig) => s.pluginID && /^https?:\/\//i.test(s.url));
}

async function load(): Promise<void> {
  if (!hasApi) return;
  loading.value = true;
  try {
    const v: any = await api.config.get('Servers');
    rows.value = normalize(v);
    dirty.value = false;
  } catch (e: any) {
    ElMessage.error('读取地址配置失败：' + (e?.message || e));
  } finally {
    loading.value = false;
  }
}

async function loadBuiltin(): Promise<void> {
  if (!hasApi || !api.crawler?.sites) return;
  try {
    const r: any = await api.crawler.sites();
    const arr = Array.isArray(r) ? r : (r?.data || []);
    builtinSites.value = arr.map((s: any) => ({
      site: String(s?.site ?? s?.pluginID ?? ''),
      name: String(s?.name ?? s?.site ?? ''),
      baseUrl: String(s?.baseUrl ?? s?.url ?? ''),
    })).filter((s: any) => s.site);
  } catch { /* 内置站点列表不可用不影响主流程 */ }
}

function openCreate(): void {
  editingIndex.value = null;
  form.value = { pluginID: '', url: '', cookies: '', enabled: true, isDefault: false, available: 0 };
  dialogVisible.value = true;
}

function openEdit(i: number): void {
  const r = rows.value[i];
  if (!r) return;
  editingIndex.value = i;
  form.value = {
    pluginID: r.pluginID, url: r.url, cookies: r.cookies || '',
    enabled: r.enabled !== false, isDefault: r.isDefault === true,
    available: typeof r.available === 'number' ? r.available : 0,
  };
  dialogVisible.value = true;
}

function confirmDialog(): void {
  const pluginID = form.value.pluginID.trim();
  const url = form.value.url.trim();
  if (!pluginID) { ElMessage.warning('请填写站点标识'); return; }
  if (!url) { ElMessage.warning('请填写站点地址'); return; }
  const payload: CrawlerServerConfig = {
    pluginID,
    url,
    cookies: form.value.cookies.trim(),
    enabled: form.value.enabled,
    headers: {},
    available: typeof form.value.available === 'number' ? form.value.available : 0,
    isDefault: form.value.enabled && form.value.isDefault === true,
    lastRefreshDate: '',
  };
  const i = editingIndex.value;
  if (i === null) {
    if (rows.value.some(r => r.pluginID === pluginID)) {
      ElMessage.warning(`站点标识「${pluginID}」已存在，请直接编辑`);
      return;
    }
    if (payload.isDefault) rows.value.forEach(r => { r.isDefault = false; });
    rows.value.push(payload);
  } else {
    if (payload.isDefault) rows.value.forEach((r, idx) => { r.isDefault = idx === i; });
    rows.value[i] = { ...rows.value[i], ...payload };
  }
  dialogVisible.value = false;
  dirty.value = true;
}

function removeAt(i: number): void {
  rows.value.splice(i, 1);
  dirty.value = true;
}

/** 把主进程注册的内置站点补进来（已存在的按标识跳过） */
function fillBuiltin(): void {
  let added = 0;
  for (const s of builtinSites.value) {
    if (!s.baseUrl || !/^https?:\/\//i.test(s.baseUrl)) continue;
    const hit = rows.value.find(r => r.pluginID === s.site);
    if (hit) {
      if (!hit.url) { hit.url = s.baseUrl; added++; }
      continue;
    }
    rows.value.push({
      pluginID: s.site, url: s.baseUrl, cookies: '',
      enabled: true, headers: {}, available: 0,
    });
    added++;
  }
  if (added) { dirty.value = true; ElMessage.success(`已补充 ${added} 个内置站点地址`); }
  else ElMessage.info('内置站点地址已全部存在，无需补充');
}

async function save(): Promise<void> {
  if (!hasApi) { ElMessage.warning('当前环境不支持保存'); return; }
  saving.value = true;
  try {
    const plain = rows.value
      .filter(r => /^https?:\/\//i.test(r.url)) // 兜底：剔除非 http(s) 占位条目（如 r18 的 postgres://）
      .map(r => ({
        pluginID: r.pluginID,
        url: r.url,
        cookies: r.cookies || '',
        enabled: r.enabled !== false,
        headers: r.headers || {},
        available: typeof r.available === 'number' ? r.available : 0,
        isDefault: r.isDefault === true,
        lastRefreshDate: r.lastRefreshDate || '',
      }));
    await api.config.set('Servers', plain);
    dirty.value = false;
    ElMessage.success('地址配置已保存');
  } catch (e: any) {
    ElMessage.error('保存失败：' + (e?.message || e));
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  await loadBuiltin();
  await load();
});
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
