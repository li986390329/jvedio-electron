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
import { Refresh, Plus, EditPen, Delete, Check, Download } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { CrawlerServerConfig } from '../../../electron/services/config-service';

const { api, hasApi } = useApi();

const rows = ref<CrawlerServerConfig[]>([]);
const loading = ref(false);
const saving = ref(false);
const dirty = ref(false);
const builtinSites = ref<{ site: string; name: string; baseUrl: string }[]>([]);

const dialogVisible = ref(false);
const editingIndex = ref<number | null>(null);
const form = ref<{ pluginID: string; url: string; cookies: string; enabled: boolean }>({
  pluginID: '', url: '', cookies: '', enabled: true,
});

const hasBusOrLibrary = computed(() => rows.value.some(r => r.enabled && r.url));

function markDirty(): void { dirty.value = true; }

function normalize(list: any): CrawlerServerConfig[] {
  const arr = Array.isArray(list) ? list : (Array.isArray(list?.data) ? list.data : []);
  return arr.map((s: any) => ({
    pluginID: String(s?.pluginID ?? s?.site ?? '').trim(),
    url: String(s?.url ?? s?.baseUrl ?? '').trim(),
    cookies: String(s?.cookies ?? ''),
    enabled: s?.enabled !== false,
    headers: s?.headers || {},
    available: Number(s?.available ?? 1),
    lastRefreshDate: s?.lastRefreshDate || '',
  })).filter((s: CrawlerServerConfig) => s.pluginID);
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
  form.value = { pluginID: '', url: '', cookies: '', enabled: true };
  dialogVisible.value = true;
}

function openEdit(i: number): void {
  const r = rows.value[i];
  if (!r) return;
  editingIndex.value = i;
  form.value = { pluginID: r.pluginID, url: r.url, cookies: r.cookies || '', enabled: r.enabled !== false };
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
    available: 1,
  };
  const i = editingIndex.value;
  if (i === null) {
    if (rows.value.some(r => r.pluginID === pluginID)) {
      ElMessage.warning(`站点标识「${pluginID}」已存在，请直接编辑`);
      return;
    }
    rows.value.push(payload);
  } else {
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
    if (!s.baseUrl) continue;
    const hit = rows.value.find(r => r.pluginID === s.site);
    if (hit) {
      if (!hit.url) { hit.url = s.baseUrl; added++; }
      continue;
    }
    rows.value.push({
      pluginID: s.site, url: s.baseUrl, cookies: '',
      enabled: true, headers: {}, available: 1,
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
    const plain = rows.value.map(r => ({
      pluginID: r.pluginID,
      url: r.url,
      cookies: r.cookies || '',
      enabled: r.enabled !== false,
      headers: r.headers || {},
      available: Number(r.available ?? 1),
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
