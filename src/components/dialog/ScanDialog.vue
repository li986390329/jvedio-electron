<!--
  扫描新增对话框 ScanDialog.vue
  点击工具栏「扫描新增」后弹出：只配置「同步项的参数」，无需选择目录。
  确认后把参数 emit('start') 给 MainView，由 MainView 调 scan:new
  （仅查询库内未同步影片 → 自动同步内容），并拉起进度对话框。
-->
<template>
  <el-dialog
    v-model="visible"
    title="扫描新增"
    width="600px"
    :close-on-click-modal="false"
    append-to-body>
    <div class="scan-dialog">

      <!-- 同步项配置（弹窗内可配置的当前扫描项参数） -->
      <div class="blk">
        <div class="blk-hd"><span class="blk-title">同步配置</span></div>
        <div class="opt-grid">
          <div class="opt-inline">
            <span class="opt-lbl">数据源</span>
            <el-select v-model="site" size="small" class="site-sel" :loading="sitesLoading">
              <el-option label="自动选站" value="" />
              <el-option
                v-for="s in sites"
                :key="s.site"
                :label="s.name + (s.isDefault ? '（默认）' : '') + (s.available === -1 ? ' · 不可用' : '')"
                :value="s.site"
                :disabled="!s.enabled || s.available === -1" />
            </el-select>
            <el-tag v-if="defaultSiteName" size="small" type="success" effect="plain" style="margin-left:8px">
              {{ defaultSiteName }}
            </el-tag>
          </div>
          <el-checkbox v-model="overrideInfo">覆盖已有信息</el-checkbox>
          <el-checkbox v-model="downloadPreview">同时下载预览图</el-checkbox>
          <el-checkbox v-model="retryAbandoned" title="把之前连续失败而被跳过的影片重新纳入本次同步">
            重试已放弃的影片
          </el-checkbox>
          <div class="opt-inline">
            <span class="opt-lbl">上限</span>
            <el-input-number v-model="limit" :min="0" :max="5000" :step="50" size="small" controls-position="right" />
            <span class="opt-unit">条（0 = 全部未同步）</span>
          </div>
        </div>
        <div class="sync-tip">
          <el-icon :size="13"><InfoFilled /></el-icon>
          <span>同步会抓取标题 / 封面 / 演员等信息并落库，任务进入队列后可在任务面板实时查看进度与操作。</span>
        </div>
        <div class="sync-tip">
          <el-icon :size="13"><InfoFilled /></el-icon>
          <span>信息残缺即会重新入队：无标题、标题仍是番号、没有发行日期、缺封面地址。<br />番号连续 3 次查不到会被自动跳过；勾选「重试已放弃的影片」可让这部分影片再试一轮。</span>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" @click="onConfirm">开始扫描并同步</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import { FolderOpened, InfoFilled } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

const { api, hasApi } = useApi();

const emit = defineEmits<{
  start: [payload: {
    site: string;
    overrideInfo: boolean;
    downloadPreview: boolean;
    retryAbandoned: boolean;
    limit: number;
  }];
}>();

const visible = ref(false);
const dbName = ref('');

// 数据源：从 crawler:sites 动态加载（与设置页注册的爬虫站点保持一致，含 r18 离线源），
// 并叠加设置页「地址配置」的连通性(available)/默认(isDefault)/启用状态，使主页面尊重该配置。
const sites = ref<{ site: string; name: string; baseUrl: string; available: number; isDefault: boolean; enabled: boolean }[]>([]);
const sitesLoading = ref(false);

// 同步项配置
const site = ref('');
const overrideInfo = ref(false);
const downloadPreview = ref(false);
const retryAbandoned = ref(false);
const limit = ref(50);

// 设置页「地址配置」中标记为默认的站点名（用于提示）
const defaultSiteName = computed(() => {
  const d = sites.value.find(s => s.isDefault && s.enabled);
  return d ? d.name : '';
});

async function loadSites(): Promise<void> {
  if (!hasApi || typeof api.crawler?.sites !== 'function') return;
  sitesLoading.value = true;
  try {
    const r: any = await api.crawler.sites();
    const list = (r?.ok && Array.isArray(r.data) ? r.data : []) as any[];
    // 叠加设置页「地址配置」：按 pluginID==site 匹配，取连通性/默认/启用状态
    let serverMap: Record<string, any> = {};
    try {
      const raw: any = await api.config.get('Servers');
      // 【修复】config:get 返回 { ok, data } 信封（见 settings.ipc.ts），需取 .data；
      // 之前直接把信封当数组判断 → Array.isArray 恒为 false → serverMap 永远为空 →
      // 默认源（isDefault）永远匹配不到 → 扫描新增弹窗的数据源下拉不预选默认项。
      const servers: any = Array.isArray(raw) ? raw : (Array.isArray(raw?.data) ? raw.data : []);
      if (Array.isArray(servers)) {
        for (const s of servers) if (s?.pluginID) serverMap[String(s.pluginID)] = s;
      }
    } catch { /* 读不到则用站点默认状态 */ }
    const built = list
      .filter((s: any) => s && s.site)
      .map((s: any) => {
        const server = serverMap[String(s.site)];
        return {
          site: String(s.site),
          name: String(s.name || s.site),
          baseUrl: String(s.baseUrl || ''),
          available: server ? Number(server.available ?? 0) : 0,
          isDefault: server ? server.isDefault === true : false,
          enabled: server ? server.enabled !== false : true,
        };
      });
    sites.value = built;
    // 预选默认源（尊重设置页「设为默认」）；没有则回退「自动选站」
    const def = built.find(s => s.isDefault && s.enabled);
    site.value = def ? def.site : '';
  } catch {
    /* 加载失败则用空列表 + 「自动选站」兜底 */
  } finally {
    sitesLoading.value = false;
  }
}

function open(opts: { dbName?: string } = {}): void {
  dbName.value = opts.dbName || '';
  visible.value = true;
  void loadSites();
}

function onConfirm(): void {
  emit('start', {
    site: site.value,
    overrideInfo: overrideInfo.value,
    downloadPreview: downloadPreview.value,
    retryAbandoned: retryAbandoned.value,
    limit: Math.max(0, Number(limit.value) || 0),
  });
  visible.value = false;
}

defineExpose({ open });
</script>

<style scoped>
.scan-dialog { display: flex; flex-direction: column; gap: var(--sp-4); }
.lib-tip {
  display: flex; align-items: center; gap: var(--sp-2);
  font-size: var(--fs-sm); color: var(--window-muted-fg);
  background: var(--sidebar-bg); border-radius: 8px; padding: var(--sp-2) var(--sp-3);
}
.lib-tip b { color: var(--window-fg); }
.intro :deep(.el-alert__title) { font-weight: var(--fw-semibold); }
.intro { border-radius: 10px; }
.blk { border: 1px solid var(--divider-color); border-radius: 10px; padding: var(--sp-3) var(--sp-3); }
.blk-hd { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.blk-title { font-size: var(--fs-base); font-weight: var(--fw-semibold); color: var(--window-fg); }
.opt-grid { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 18px; }
.opt-inline { display: flex; align-items: center; gap: var(--sp-2); }
.opt-lbl { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.opt-unit { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.site-sel { width: 140px; }
.sync-tip {
  display: flex; align-items: flex-start; gap: var(--sp-2);
  margin-top: 10px; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.5;
}
</style>
