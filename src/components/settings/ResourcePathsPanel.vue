<!--
  资源路径 ResourcePathsPanel.vue

  【解决什么】数据库 / 刮削图片 / 发现缓存 / 日志默认全在 C 盘 userData 下，
  图片与缓存动辄几个 GB，C 盘被吃满后连系统都会变卡，而此前没有任何办法挪走。

  【两种用法】
    1. 一键设定：选一个根目录，四项统一挂到它下面（最常用，也最不容易配错）
    2. 逐项设定：只想把图片挪到 D 盘、数据库留在原地 —— 单独改某一项

  【两种落盘方式】
    · 迁移（推荐）：把旧目录的内容**搬**过去，数据不丢
    · 直接切换：只改路径不搬文件，等于在新位置从零开始（旧数据留在原地占空间）

  【持久化】配置写在 <userData>/resource-paths.json —— 刻意不写在数据库里：
  「数据库在哪」这个问题必须先于打开数据库才能得到答案。
-->
<template>
  <div class="rp-root">
    <!-- ===== 头部：四条数字先给出现状 ===== -->
    <header class="rp-head">
      <p class="rp-statline">
        <template v-if="loaded">
          <span v-if="!statsReady">正在计算占用…</span>
          <span v-else>
            共占用
            <b class="ds-num" :title="truncated ? '文件数超过统计上限，实际占用可能更大' : ''">
              {{ truncated ? '≥ ' : '' }}{{ fmtSize(totalBytes) }}
            </b>
          </span>
          <span class="rp-sep" />
          <span>{{ customCount ? `${customCount} 项已自定义` : '全部位于默认目录' }}</span>
        </template>
        <template v-else>正在读取资源目录…</template>
      </p>
      <p class="rp-note">
        <el-icon><InfoFilled /></el-icon>
        <span>默认全部存放在 C 盘用户目录。图片与缓存会持续增长，建议迁到空间充裕的盘。</span>
      </p>
    </header>

    <!-- ===== 一键设定 ===== -->
    <section class="rp-block">
      <div class="rp-hd">
        <span class="rp-hd-t">一键设定根目录</span>
      </div>
      <div class="rp-root-row">
        <el-input v-model="rootPath" placeholder="例如 D:\JvedioData" size="default" clearable>
          <template #prefix><el-icon><Folder /></el-icon></template>
        </el-input>
        <el-button :icon="FolderOpened" @click="pickRoot">浏览…</el-button>
      </div>
      <p class="rp-sub">
        设定后四项分别落在：<code>{{ rootPath || '〈根目录〉' }}/data</code>、
        <code>pic</code>、<code>cache</code>、<code>log</code>
      </p>
      <div class="rp-acts">
        <el-button
          type="primary"
          :disabled="!rootPath.trim() || busy"
          :loading="busy"
          @click="doRootMigrate">
          迁移到该目录
        </el-button>
        <el-button
          :disabled="!rootPath.trim() || busy"
          @click="doRootSwitch">
          仅切换（不搬数据）
        </el-button>
      </div>
    </section>

    <!-- ===== 逐项设定 ===== -->
    <section class="rp-block">
      <div class="rp-hd"><span class="rp-hd-t">逐项设定</span></div>

      <div v-for="m in meta" :key="m.key" class="rp-item">
        <div class="rp-item-hd">
          <span class="rp-name">{{ m.label }}</span>
          <span v-if="isCustom(m.key)" class="rp-tag">已自定义</span>
          <span class="rp-size ds-num" :title="`${stats[m.key]?.files || 0} 个文件`">
            {{ statsReady ? fmtSize(stats[m.key]?.bytes || 0) : '…' }}
          </span>
          <button class="rp-open" title="在资源管理器中打开" @click="openDir(m.key)">
            <el-icon :size="13"><FolderOpened /></el-icon>
          </button>
        </div>
        <p class="rp-desc">{{ m.desc }}</p>
        <div class="rp-item-row">
          <el-input
            v-model="edit[m.key]"
            size="small"
            class="rp-path-in"
            :placeholder="defaults[m.key] || '默认位置'">
            <template #prefix><el-icon><Folder /></el-icon></template>
          </el-input>
          <el-button size="small" @click="pickOne(m.key)">浏览…</el-button>
          <el-button size="small" type="primary" plain :disabled="busy" @click="doOneMigrate(m.key)">
            迁移
          </el-button>
          <el-button
            v-if="isCustom(m.key)"
            size="small"
            link
            type="info"
            :disabled="busy"
            @click="restoreDefault(m.key)">
            恢复默认
          </el-button>
        </div>
      </div>
    </section>

    <!-- 迁移进度：大目录跨盘复制可能要几分钟，必须让用户看到在动 -->
    <div v-if="busy" class="rp-busy">
      <el-icon class="is-loading"><Loading /></el-icon>
      <span>正在搬运文件，请勿关闭窗口…</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Folder, FolderOpened, InfoFilled, Loading } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

const { api, hasApi } = useApi();

type Kind = 'DataDir' | 'PicDir' | 'CacheDir' | 'LogDir';

const loaded = ref(false);
const busy = ref(false);
const rootPath = ref('');
/** 当前生效路径（含默认值展开） */
const paths = reactive<Record<string, string>>({});
/** 默认路径（用于 placeholder 与「是否已自定义」判断） */
const defaults = reactive<Record<string, string>>({});
/** 各项体积 */
const stats = reactive<Record<string, { bytes: number; files: number; truncated?: boolean }>>({});
/** 后端算好的去重总量：默认布局下 pic/log 嵌在 data 内，前端直接相加会重复计数 */
const totalFromServer = ref(0);
/** 文件数超过统计上限时为真：此时数字是下限，不能当精确值看 */
const truncated = ref(false);
/** 体积是否已算出来（未就绪时显示占位，而不是假的 0 B） */
const statsReady = ref(false);
/** 编辑框里的值 */
const edit = reactive<Record<string, string>>({});
const meta = ref<{ key: string; label: string; desc: string }[]>([]);

const totalBytes = computed(() => {
  const t = Number(totalFromServer.value || 0);
  if (t > 0) return t;
  return Object.values(stats).reduce((s, x) => s + (x?.bytes || 0), 0);
});
const customCount = computed(() =>
  meta.value.filter(m => !!paths[m.key] && !!defaults[m.key] && paths[m.key] !== defaults[m.key]).length);
function isCustom(k: string): boolean {
  return !!paths[k] && !!defaults[k] && paths[k] !== defaults[k];
}

function fmtSize(b: number): string {
  const n = Number(b || 0);
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/**
 * 两段式加载：
 *   第一段只取路径（毫秒级），界面立刻可用；
 *   第二段补体积 —— 图片目录几万个文件，扫一遍要一两秒，
 *   不分段的话「打开设置页」会干等在那儿。
 */
async function load(withStats = true): Promise<void> {
  if (!hasApi || !api?.resource?.get) { ElMessage.info('当前环境不支持资源路径配置'); return; }
  const r: any = await api.resource.get({ stats: withStats });
  if (!r?.ok) { ElMessage.error('读取资源路径失败：' + (r?.error || '未知错误')); return; }
  const d = r.data || {};
  Object.assign(paths, d.paths || {});
  Object.assign(defaults, d.defaults || {});
  if (withStats) Object.assign(stats, d.stats || {});
  meta.value = d.meta || [];
  totalFromServer.value = Number(d.total || 0);
  truncated.value = !!d.truncated;
  statsReady.value = !!d.statsReady;
  for (const m of meta.value) edit[m.key] = paths[m.key] || '';
  loaded.value = true;
}

async function pickRoot(): Promise<void> {
  const p = await pickDir('选择资源根目录');
  if (p) rootPath.value = p;
}
async function pickOne(k: string): Promise<void> {
  const p = await pickDir('选择目录');
  if (p) edit[k] = p;
}
async function pickDir(title: string): Promise<string | null> {
  if (!hasApi || !api?.resource?.pickDir) return null;
  const r: any = await api.resource.pickDir({ title });
  return r?.ok ? (r.data || null) : null;
}

async function doRootMigrate(): Promise<void> {
  const root = rootPath.value.trim();
  if (!root) return;
  try {
    await ElMessageBox.confirm(
      `将把数据库、刮削图片、发现缓存、日志全部移到：\n${root}\n\n` +
      `原有文件会被搬走（不是复制），过程可能需要几分钟。\n` +
      `数据库迁移完成后需要重启应用。`,
      '确认迁移', { type: 'warning', confirmButtonText: '开始迁移', cancelButtonText: '取消' });
  } catch { return; }
  // 必须走 migrateRoot：它在一个接口内「先取旧路径 → 搬运 → 再写配置」。
  // 若这里先 setRoot，配置立刻变成新路径，后续 migrate 读到的源路径也是新的，
  // from === to 会让每一项都跳过 —— 提示成功但一件文件都没搬。
  await run(async () => {
    const r: any = await api.resource.migrateRoot(root);
    if (!r?.ok) throw new Error(r?.error || '迁移失败');
    return r;
  });
}

async function doRootSwitch(): Promise<void> {
  const root = rootPath.value.trim();
  if (!root) return;
  try {
    await ElMessageBox.confirm(
      `只把路径切换到 ${root}，不搬运已有文件。\n` +
      `原位置的数据会保留（仍占用空间），应用将从新位置重新开始。\n\n` +
      `数据库路径变化后需要重启应用。`,
      '确认切换', { type: 'warning', confirmButtonText: '仅切换', cancelButtonText: '取消' });
  } catch { return; }
  await run(async () => {
    const r: any = await api.resource.setRoot(root);
    if (!r?.ok) throw new Error(r?.error || '设定根目录失败');
    return r;
  });
}

async function doOneMigrate(k: string): Promise<void> {
  const to = String(edit[k] || '').trim();
  if (!to) { ElMessage.warning('请先选择目录'); return; }
  const from = paths[k] || '';
  const isSame = from && from.replace(/[\\/]+$/, '') === to.replace(/[\\/]+$/, '');
  if (isSame) { ElMessage.info('目标与当前位置相同'); return; }
  const label = meta.value.find(m => m.key === k)?.label || k;
  try {
    await ElMessageBox.confirm(
      `把「${label}」从\n${from || '（默认位置）'}\n移到\n${to}\n\n` +
      `原有文件会被搬走（不是复制）。`,
      '确认迁移', { type: 'warning', confirmButtonText: '开始迁移', cancelButtonText: '取消' });
  } catch { return; }
  await run(async () => {
    const r: any = await api.resource.migrate({ [k]: to });
    if (!r?.ok) throw new Error(r?.error || '迁移失败');
    return r;
  });
}

async function restoreDefault(k: string): Promise<void> {
  const label = meta.value.find(m => m.key === k)?.label || k;
  try {
    await ElMessageBox.confirm(
      `把「${label}」恢复到默认位置：\n${defaults[k] || ''}\n\n` +
      `只改路径，不搬运现有文件（当前目录里的文件不会被删除）。`,
      '恢复默认', { type: 'info', confirmButtonText: '恢复', cancelButtonText: '取消' });
  } catch { return; }
  await run(async () => {
    const r: any = await api.resource.set({ [k]: '' });
    if (!r?.ok) throw new Error(r?.error || '恢复失败');
    return r;
  });
}

async function openDir(k: string): Promise<void> {
  if (!hasApi || !api?.resource?.openDir) return;
  await api.resource.openDir(k);
}

/**
 * 统一的「执行 + 反馈」外壳：
 * 迁移是重操作，失败必须说清楚，成功也要告诉用户下一步（是否需要重启）。
 */
async function run(fn: () => Promise<any>): Promise<void> {
  busy.value = true;
  try {
    const r = await fn();
    ElMessage.success('已保存');
    await load();
    if (r?.needRestart) {
      ElMessageBox.alert(
        '数据库位置已变更，需要重启应用后生效。\n请关闭并重新启动 Jvedio。',
        '需要重启', { type: 'warning', confirmButtonText: '我知道了' }).catch(() => {});
    }
  } catch (e: any) {
    ElMessage.error('操作失败：' + (e?.message || e));
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  void load(false).then(() => void load(true));
});
</script>

<style scoped>
.rp-root { display: flex; flex-direction: column; gap: var(--sp-6); }

/* 头部：数字领衔 */
.rp-head { display: flex; flex-direction: column; gap: var(--sp-2); }
.rp-statline {
  margin: 0;
  display: flex; align-items: baseline; gap: var(--sp-2); flex-wrap: wrap;
  font-size: var(--fs-sm); color: var(--window-muted-fg);
}
.rp-statline b {
  font-size: var(--fs-2xl); font-weight: var(--fw-extrabold);
  letter-spacing: var(--ls-tight); color: var(--window-fg);
}
.rp-sep { width: 1px; height: 11px; align-self: center; background: var(--divider-color); margin: 0 var(--sp-1); }
.rp-note {
  margin: 0; display: flex; align-items: flex-start; gap: var(--sp-2);
  font-size: var(--fs-xs); line-height: var(--lh-normal); color: var(--window-muted-fg);
}
.rp-note .el-icon { margin-top: 2px; flex-shrink: 0; }

/* 分区标题：微型标签 + 渐隐细线 */
.rp-hd { display: flex; align-items: center; gap: var(--sp-3); margin-bottom: var(--sp-3); }
.rp-hd-t {
  flex-shrink: 0;
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  color: var(--window-sub-fg, var(--window-fg)); letter-spacing: var(--ls-wide);
}
.rp-hd::after {
  content: ''; flex: 1; height: 1px;
  background: linear-gradient(90deg, var(--divider-color), transparent);
}

.rp-block { display: flex; flex-direction: column; }
.rp-root-row { display: flex; gap: var(--sp-2); }
.rp-root-row .el-input { flex: 1; }
.rp-sub {
  margin: var(--sp-2) 0 0; font-size: var(--fs-xs); line-height: var(--lh-normal);
  color: var(--window-muted-fg);
}
.rp-sub code {
  padding: 1px 5px; border-radius: var(--r-xs);
  background: var(--chip-default-bg); color: var(--window-sub-fg);
  font-size: var(--fs-2xs);
}
.rp-acts { display: flex; gap: var(--sp-2); margin-top: var(--sp-3); flex-wrap: wrap; }

/* 逐项 */
.rp-item {
  padding: var(--sp-3) 0;
  border-top: 1px solid var(--divider-color);
}
.rp-item:first-of-type { border-top: none; padding-top: 0; }
.rp-item-hd { display: flex; align-items: center; gap: var(--sp-2); }
.rp-name {
  font-size: var(--fs-base); font-weight: var(--fw-medium);
  color: var(--window-fg); letter-spacing: var(--ls-snug);
}
.rp-tag {
  font-size: var(--fs-2xs); padding: 1px var(--sp-2); border-radius: var(--r-full);
  color: var(--el-color-primary); background: var(--chip-primary-bg);
  border: 1px solid var(--chip-primary-border);
}
.rp-size {
  margin-left: auto; font-size: var(--fs-xs); color: var(--window-muted-fg);
}
.rp-open {
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; border: none; border-radius: var(--r-sm);
  background: transparent; color: var(--window-muted-fg); cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.rp-open:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }
.rp-desc {
  margin: var(--sp-1) 0 var(--sp-2); font-size: var(--fs-xs);
  line-height: var(--lh-normal); color: var(--window-muted-fg);
}
.rp-item-row { display: flex; gap: var(--sp-2); flex-wrap: wrap; align-items: center; }
.rp-path-in { flex: 1 1 260px; min-width: 0; }

/* 忙碌态 */
.rp-busy {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-4);
  border-radius: var(--r-md);
  background: var(--chip-default-bg);
  border: 1px solid var(--divider-color);
  font-size: var(--fs-sm); color: var(--window-sub-fg);
}
</style>
