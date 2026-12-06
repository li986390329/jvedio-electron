<!--
  设置页 · 地址配置（影片刮削站点地址）
  管理影片信息抓取站点的入口地址：增删改查 + 启用/禁用 + Cookie。
  持久化到 config 键 `Servers`（CrawlerServerConfig[]）。
-->
<template>
  <div class="set-panel">
    <div class="set-ops">
      <el-button :icon="Refresh" :loading="loading" @click="load">重新载入</el-button>
      <el-button :icon="Connection" :loading="testingIndex === -1" @click="testAll">测试全部</el-button>
      <el-button :icon="Plus" type="primary" @click="openCreate">新增地址</el-button>
    </div>

    <!-- 【2026-12-05】加速推荐值不再横幅长句展示：并入表格行（跟随加速标签 + 地址悬停提示） -->
    <div v-if="hasAccelRecommend" class="accel-hint">
      <el-icon class="accel-hint-icon"><Connection /></el-icon>
      bus / db / library 跟随站点加速自动更新，手动编辑地址后锁定
    </div>

    <el-alert
      v-if="!rows.length"
      class="set-alert" type="info" show-icon :closable="false"
      title="还没有配置任何站点地址" />
    <el-alert
      v-else-if="!hasBusOrLibrary"
      class="set-alert" type="warning" show-icon :closable="false"
      title="当前没有启用任何可用站点，自动选站会失败。请至少启用一个地址。" />

    <el-table :data="rows" size="small" border stripe empty-text="暂无地址配置">
      <el-table-column label="站点标识" width="150">
        <template #default="{ row }">
          <span class="mono">{{ row.pluginID || '-' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="站点地址" min-width="340">
        <template #default="{ row }">
          <div class="url-cell">
            <span class="mono path-text" :title="urlTitle(row)">{{ row.url || '-' }}</span>
            <el-tooltip
              v-if="isAccelPlugin(row)"
              :content="tagTip(row)"
              placement="top"
              :show-after="300">
              <el-tag :type="row.baseSource === 'manual' ? 'info' : 'success'" size="small" effect="plain">
                {{ row.baseSource === 'manual' ? '手动锁定' : '跟随加速' }}
              </el-tag>
            </el-tooltip>
          </div>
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
          <span class="hint">JavBus 会自动补 dv=1 绕过年龄验证，无需手动填写</span>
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
import { computed, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Refresh, Plus, EditPen, Delete, Check, Download, Connection } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import type { CrawlerServerConfig } from '../../../electron/services/config-service';

const { api, hasApi } = useApi();

const rows = ref<CrawlerServerConfig[]>([]);
const loading = ref(false);
const saving = ref(false);
const dirty = ref(false);
const builtinSites = ref<{ site: string; name: string; baseUrl: string }[]>([]);
/** 站点加速推荐的最快地址（只读展示，实际值在打开设置页时已同步进 Servers） */
const accelPreferred = ref<Record<string, string>>({});
const hasAccelRecommend = computed(() =>
  !!(accelPreferred.value.bus || accelPreferred.value.db || accelPreferred.value.library));

/** 【2026-12-05】加速推荐值并入表格行：地址悬停显示「当前 + 加速选出」（手动锁定的旧镜像最有价值） */
function accelRecOf(row: CrawlerServerConfig): string {
  return accelPreferred.value[String(row.pluginID || '').trim().toLowerCase()] || '';
}
function urlTitle(row: CrawlerServerConfig): string {
  const cur = String(row.url || '');
  if (!isAccelPlugin(row)) return cur;
  const rec = accelRecOf(row);
  return rec && rec !== cur ? `${cur}\n加速选出：${rec}` : cur;
}
function tagTip(row: CrawlerServerConfig): string {
  const rec = accelRecOf(row);
  return row.baseSource === 'manual'
    ? (rec ? `手动锁定，加速推荐值 ${rec}（不会被覆盖）` : '手动锁定，站点加速不会覆盖此地址')
    : (rec ? `站点加速已选出最快地址 ${rec}，自动更新` : '跟随站点加速自动更新（探测中）');
}
/** 正在测试的行的索引；-1 表示「测试全部」进行中 */
const testingIndex = ref<number>(-2);

const dialogVisible = ref(false);
const editingIndex = ref<number | null>(null);
const form = ref<{ pluginID: string; url: string; cookies: string; enabled: boolean; isDefault: boolean; available: number }>({
  pluginID: '', url: '', cookies: '', enabled: true, isDefault: false, available: 0,
});

const hasBusOrLibrary = computed(() => rows.value.some(r => r.enabled && r.url));

/** 参与「跟随站点加速」的三个站点标识 */
const ACCEL_PLUGINS = ['bus', 'db', 'library'];
function isAccelPlugin(row: CrawlerServerConfig): boolean {
  return ACCEL_PLUGINS.includes(String(row.pluginID || '').trim().toLowerCase());
}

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
  if (!hasApi || typeof api.crawler?.testServer !== 'function') {
    ElMessage.warning('当前环境不支持连通性检测');
    r.available = 0;
    markDirty();
    return;
  }
  const d: any = await runActionData(() => api.crawler.testServer({ url: r.url, cookies: r.cookies }), {
    // 保留原来的两级语义：主进程回「不健康」→ warning 说清原因；整条调用挂了 → error
    silent: true,
    onError: (msg, kind) => {
      r.available = -1;
      if (kind === 'throw') ElMessage.error('连通性检测异常：' + msg);
    },
  }) || {};
  // ok=主机可达（含 4xx/5xx）；healthy=2xx/3xx 健康；非 http 的 postgres:// 源（如 r18）已在 testServer 内走 PG 检测
  r.available = d.ok ? (d.healthy ? 1 : 3) : -1;
  if (d.ok && !d.healthy && d.status) {
    ElMessage.warning(`「${r.pluginID}」主机可达，但接口返回 ${d.status}，请检查地址路径/鉴权`);
  } else if (!d.ok && d.error) {
    ElMessage.warning(`「${r.pluginID}」连通性检测失败：${d.error}`);
  }
  r.lastRefreshDate = new Date().toISOString().slice(0, 19).replace('T', ' ');
  markDirty();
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
    baseSource: s?.baseSource === 'manual' ? 'manual' : 'accel',
    autoSyncedAt: s?.autoSyncedAt || '',
  }))
    // 非 http(s) 的地址（如 r18 的 postgres:// 占位）不属于「地址配置」范畴，
    // 其连通性由 R18Panel 单独检测，这里直接剔除避免无意义探测/误报不可用。
    .filter((s: CrawlerServerConfig) => s.pluginID && /^https?:\/\//i.test(s.url));
}

async function load(): Promise<void> {
  if (!hasApi) return;
  const r = await runAction(() => api.config.get('Servers'), {
    loading, label: '读取地址配置',
  });
  if (!r.ok) return;   // 失败保留原有行，不要把界面清成空
  rows.value = normalize(r.data);
  dirty.value = false;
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

/** JavBus 必须使用 dv=1 过年龄验证：新增行选中 bus 时默认带上，用户仍可自行修改 */
const JAVBUS_DEFAULT_COOKIE = 'dv=1; over18=18';
watch(() => form.value.pluginID, (id) => {
  if (editingIndex.value === null && String(id || '').trim().toLowerCase() === 'bus'
    && !form.value.cookies.trim()) {
    form.value.cookies = JAVBUS_DEFAULT_COOKIE;
  }
});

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
  // 参与加速的站点：地址被用户改动 → 锁定为 manual，后续预热不再覆盖；
  // 其它站点（fc2/r18 等）不涉及加速，直接沿用既有字段。
  const existing = editingIndex.value === null ? null : rows.value[editingIndex.value];
  const urlChanged = !existing || existing.url !== url;
  const locked = isAccelPlugin(form.value as CrawlerServerConfig) && urlChanged
    ? 'manual' as const
    : (existing?.baseSource === 'manual' ? 'manual' as const : 'accel' as const);
  const payload: CrawlerServerConfig = {
    pluginID,
    url,
    cookies: form.value.cookies.trim(),
    enabled: form.value.enabled,
    headers: {},
    available: typeof form.value.available === 'number' ? form.value.available : 0,
    isDefault: form.value.enabled && form.value.isDefault === true,
    lastRefreshDate: existing?.lastRefreshDate || '',
    baseSource: locked,
    autoSyncedAt: locked === 'accel' ? (existing?.autoSyncedAt || '') : '',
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
      pluginID: s.site, url: s.baseUrl,
      cookies: s.site === 'bus' ? JAVBUS_DEFAULT_COOKIE : '',
      enabled: true, headers: {}, available: 0,
      baseSource: 'accel',
    });
    added++;
  }
  if (added) { dirty.value = true; ElMessage.success(`已补充 ${added} 个内置站点地址`); }
  else ElMessage.info('内置站点地址已全部存在，无需补充');
}

async function save(): Promise<void> {
  if (!hasApi) { ElMessage.warning('当前环境不支持保存'); return; }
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
      baseSource: r.baseSource === 'manual' ? 'manual' : 'accel',
      autoSyncedAt: r.autoSyncedAt || '',
    }));
  const r = await runAction(() => api.config.set('Servers', plain), {
    loading: saving, label: '保存', success: '地址配置已保存',
  });
  if (r.ok) dirty.value = false;
}

/**
 * 打开地址配置页时先触发一次同步：把站点加速已选出的最快地址写回 Servers，
 * 再读取配置展示。预热若尚未完成（fastOrder 为空）则同步服务跳过，不会用 fallback 覆盖手配地址。
 */
async function syncAccelBases(): Promise<void> {
  if (!hasApi || !api?.discovery?.serverBaseSync) return;
  await runAction(() => api.discovery.serverBaseSync(), { silent: true, label: '同步最快地址' });
  if (api?.discovery?.serverBaseRecommend) {
    accelPreferred.value = (await runActionData<Record<string, string>>(
      () => api.discovery.serverBaseRecommend(), { silent: true },
    )) || {};
  }
}

onMounted(async () => {
  await syncAccelBases();
  await loadBuiltin();
  await load();
});
</script>

<style scoped>
.mono { font-family: Consolas, Menlo, monospace; font-size: var(--fs-sm); }
.path-text { word-break: break-all; }
.accel-hint { display: flex; align-items: center; gap: 6px; margin: 0 0 10px; font-size: 12px; color: var(--fg-muted); }
.accel-hint-icon { font-size: 13px; color: var(--fg-success); }
.url-cell { display: flex; align-items: center; gap: var(--sp-2); }
.url-cell .el-tag { flex: 0 0 auto; }
.muted { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.conn-cell { display: flex; align-items: center; gap: var(--sp-2); }
.hint { margin-left: 8px; font-size: var(--fs-sm); color: var(--window-muted-fg); }
.foot { display: flex; align-items: center; gap: var(--sp-2); margin-top: 14px; }
.spacer { flex: 1; }
</style>
