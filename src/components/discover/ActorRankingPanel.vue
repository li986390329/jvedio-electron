<!--
  发现栏目 · 演员排行榜
  数据源：JavLibrary /cn/star_mostfav.php（主进程 discovery-service 抓取+解析+缓存）
  - 顶部展示榜单标题、本次内容获取时间、缓存/实时标记
  - 「刷新」强制重新抓取（忽略 30 分钟缓存）
  - 头像策略：本地优先（本地库 ImagePath / 已缓存文件）→ 远程兜底；
             本地缺失时后台自动从「演员信息数据源」抓取并落盘（进度实时更新卡片）
  - 点击卡片 → 在本地库中按演员名搜索其作品
  - 卡片上的「全部作品」→ 抓取站点作品页（/cn/vl_star.php?s=<starId>），
    在应用内展示该演员的全部作品；点作品再走影片详情面板，与高评价一致
-->
<template>
  <div class="rank-panel">
    <!-- 头部：标题 + 状态 + 获取时间 + 操作 -->
    <div class="panel-head">
      <div class="head-left">
        <span class="panel-title">{{ payload?.title || '演员排行榜' }}</span>

        <el-tag v-if="loading" size="small" type="info" effect="plain">获取中…</el-tag>
        <el-tag v-else-if="payload?.stale" size="small" type="warning" effect="plain">旧缓存</el-tag>
        <el-tag v-else-if="payload?.fromCache" size="small" effect="plain">缓存</el-tag>
        <el-tag v-else-if="payload" size="small" type="success" effect="plain">实时</el-tag>

        <span v-if="payload?.fetchedAtText" class="fetch-time">
          本次内容获取时间：{{ payload.fetchedAtText }}
        </span>
        <span v-if="avatarRunning" class="fetch-time">
          · 正在补全头像 {{ avatarDone }}/{{ avatarTotal }}
        </span>
      </div>

      <div class="head-right">
        <el-button size="small" :icon="Refresh" :loading="loading" @click="load(true)">
          刷新
        </el-button>
        <el-button
          v-if="avatarRunning"
          size="small"
          :icon="Close"
          @click="cancelAvatars">
          停止补全
        </el-button>
        <el-button
          v-else
          size="small"
          :icon="Picture"
          :disabled="!missingAvatars.length"
          :title="missingAvatars.length ? `从演员数据源补全 ${missingAvatars.length} 位缺失头像` : '头像已全部就绪'"
          @click="fillAvatars">
          补全头像{{ missingAvatars.length ? `(${missingAvatars.length})` : '' }}
        </el-button>
        <el-button
          v-if="payload?.sourceUrl"
          size="small"
          :icon="Link"
          title="在浏览器中打开来源页"
          @click="openSource">
          来源
        </el-button>
      </div>
    </div>

    <!-- 提示条 -->
    <div v-if="errorText" class="alert-line err">
      <el-icon><WarningFilled /></el-icon>
      <span>{{ errorText }}</span>
    </div>
    <div v-else-if="!loading && payload" class="alert-line">
      <el-icon><InfoFilled /></el-icon>
      <span>
        共 {{ payload.list.length }} 位演员 ·
        本地头像 {{ localCount }} / {{ payload.list.length }} ·
        点击卡片在本地库中搜索该演员的作品，点「全部作品」查看站点上的全部作品
      </span>
    </div>

    <!-- 骨架屏：与全应用一致的 shimmer 语言 -->
    <div v-if="loading && !payload" class="rank-grid">
      <div v-for="n in 12" :key="n" class="rank-card skeleton">
        <div class="ph-img ds-skeleton"></div>
        <div class="ph-line ds-skeleton"></div>
      </div>
    </div>

    <!-- 榜单主体 -->
    <el-scrollbar v-else-if="payload && payload.list.length" class="rank-body">
      <div class="rank-grid">
        <div
          v-for="(item, i) in payload.list"
          :key="item.starId || item.name"
          class="rank-card ds-enter"
          :style="{ '--i': i }"
          :title="`${item.name}（#${item.rank}）— 点击查看本地作品`"
          @click="onPick(item)">
          <div class="rank-badge" :class="rankClass(item.rank)">{{ item.rank }}</div>

          <div class="avatar-box" :class="{ loading: avatarStates[item.name] === 'loading' }">
            <img
              v-if="avatarSrc(item)"
              :src="avatarSrc(item)"
              :alt="item.name"
              loading="lazy"
              referrerpolicy="no-referrer"
              @error="onImgError(item)" />
            <div v-else class="avatar-fallback">{{ initial(item.name) }}</div>

            <!-- 头像状态角标 -->
            <span v-if="avatarStates[item.name] === 'loading'" class="ava-spin">
              <el-icon class="is-loading"><Loading /></el-icon>
            </span>
            <span v-else-if="item.localAvatarPath" class="ava-flag local" title="本地头像">本地</span>
            <span v-else-if="item.inLibrary" class="ava-flag" title="本地库已有该演员">在库</span>
          </div>

          <div class="name text-ellipsis">{{ item.name }}</div>

          <div class="trend" :class="item.trend">
            <span v-if="item.trend === 'up'">▲ 上升</span>
            <span v-else-if="item.trend === 'down'">▼ 下降</span>
            <span v-else>— 持平</span>
          </div>

          <!-- 站点作品页：本地库没有的片子也能看到（此前只能搜本地） -->
          <button
            class="works-btn"
            title="在应用内查看该演员的全部作品（站点作品页）"
            @click.stop="onOpenWorks(item)">
            <el-icon><Film /></el-icon>
            <span>全部作品</span>
          </button>
        </div>
      </div>
    </el-scrollbar>

    <!-- 空态 -->
    <div v-else-if="!loading" class="empty">
      <el-icon :size="36"><User /></el-icon>
      <p>暂无榜单数据，点击「刷新」重新获取</p>
    </div>

    <!-- 演员作品页（应用内查看，点作品再进影片详情） -->
    <ActorWorksPanel
      :visible="worksVisible"
      :actor="worksActor"
      @close="worksVisible = false"
      @search-actor="name => emit('searchActor', name)"
      @search-vid="vid => emit('searchVid', vid)" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Refresh, Link, User, InfoFilled, WarningFilled, Picture, Loading, Close, Film,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { pickImage } from '@/utils/image.utils';
import ActorWorksPanel from './ActorWorksPanel.vue';
import type { ActorRankItem, DiscoveryPayload } from '@/types';

const emit = defineEmits<{ searchActor: [name: string]; searchVid: [vid: string] }>();

const { api, hasApi } = useApi();

const loading = ref(false);
const payload = ref<DiscoveryPayload<ActorRankItem> | null>(null);
const errorText = ref('');

/** 头像加载失败的条目：local=本地图坏了，remote=远程图也坏了 */
const brokenImgs = reactive<Record<string, 'local' | 'remote'>>({});
/** 头像补全状态：loading / done / failed */
const avatarStates = reactive<Record<string, 'loading' | 'done' | 'failed'>>({});
const avatarRunning = ref(false);
const avatarDone = ref(0);
const avatarTotal = ref(0);
/** 进度事件解绑函数 */
let offProgress: (() => void) | null = null;

/** 本地头像数量 */
const localCount = computed(() =>
  (payload.value?.list || []).filter(x => !!x.localAvatarPath).length);

/** 缺本地头像的条目（补全按钮用） */
const missingAvatars = computed(() =>
  (payload.value?.list || []).filter(x => !x.localAvatarPath));

/** 自动补全的目标：排除本轮已失败的，避免每次刷新都重复打网络 */
const autoTargets = computed(() =>
  missingAvatars.value.filter(x => avatarStates[x.name] !== 'failed'));

/** 头像地址：本地优先 → 远程兜底 */
function avatarSrc(item: ActorRankItem): string {
  const key = item.starId || item.name;
  const broken = brokenImgs[key];
  if (item.localAvatarPath && broken !== 'local') {
    return pickImage(item.localAvatarPath, '');
  }
  if (item.avatarUrl && broken !== 'remote') return item.avatarUrl;
  return '';
}

/** 图片加载失败：本地坏了试远程；远程也坏了则加入补全队列 */
function onImgError(item: ActorRankItem): void {
  const key = item.starId || item.name;
  if (item.localAvatarPath && brokenImgs[key] !== 'local') {
    brokenImgs[key] = 'local';
    return;
  }
  if (item.avatarUrl && brokenImgs[key] !== 'remote') {
    brokenImgs[key] = 'remote';
  }
  // 远程也不通 → 单个主动抓取（有节流，不会重复打）
  if (avatarStates[item.name] !== 'loading' && avatarStates[item.name] !== 'failed') {
    void fillAvatars([item]);
  }
}

async function load(force = false): Promise<void> {
  if (!hasApi || !api?.discovery?.actorRanking) {
    errorText.value = '当前环境不支持在线榜单（缺少 discovery IPC）';
    return;
  }
  loading.value = true;
  errorText.value = '';
  try {
    const r = await api.discovery.actorRanking({ force });
    if (r?.ok && r.data) {
      payload.value = r.data;
      if (r.data.stale) {
        errorText.value = `重新获取失败，当前展示上次缓存内容：${r.data.error || '网络错误'}`;
      } else if (force) {
        ElMessage.success(`已重新获取（${r.data.fetchedAtText}）`);
      }
      // 本地缺失的头像：主动从演员数据源补全（后台进行，不阻塞列表展示）
      void autoFillAvatars();
    } else {
      errorText.value = r?.error || '获取演员排行榜失败';
    }
  } catch (e: any) {
    errorText.value = e?.message || String(e);
  } finally {
    loading.value = false;
  }
}

/** 榜单加载后自动补全缺失头像（跳过本轮已失败的） */
async function autoFillAvatars(): Promise<void> {
  const list = autoTargets.value;
  if (!list.length) return;
  await fillAvatars(list);
}

/** 批量补全头像（主进程串行抓取，进度通过事件回推） */
async function fillAvatars(items?: ActorRankItem[]): Promise<void> {
  if (!hasApi || !api?.discovery?.actorAvatars) return;
  const targets = items || missingAvatars.value;
  if (!targets.length || avatarRunning.value) return;

  avatarRunning.value = true;
  avatarDone.value = 0;
  avatarTotal.value = targets.length;
  for (const t of targets) avatarStates[t.name] = 'loading';

  try {
    const r = await api.discovery.actorAvatars({
      names: targets.map(t => ({ name: t.name, remoteUrl: t.avatarUrl })),
    });
    const results = r?.data?.results || [];
    for (const res of results) {
      applyAvatarResult(res.name || '', (res.ok && res.localAvatarPath) ? res.localAvatarPath : '', !!res.ok);
    }
    if (r?.data?.failed) {
      ElMessage.warning(`头像补全完成：成功 ${r.data.success}，失败 ${r.data.failed}`);
    }
  } catch (e: any) {
    ElMessage.error('头像补全失败：' + (e?.message || String(e)));
    for (const t of targets) avatarStates[t.name] = 'failed';
  } finally {
    avatarRunning.value = false;
  }
}

/** 把补全结果写回列表（同时清掉「已损坏」标记，让新图生效） */
function applyAvatarResult(name: string, path: string, ok: boolean): void {
  if (!name) return;
  avatarStates[name] = ok ? 'done' : 'failed';
  if (!ok || !path) return;
  const list = payload.value?.list || [];
  for (const it of list) {
    if (it.name === name) {
      it.localAvatarPath = path;
      delete brokenImgs[it.starId || it.name];
    }
  }
}

/** 监听主进程推送的补全进度 */
function bindProgress(): void {
  if (!hasApi || !api?.discovery?.onAvatarProgress) return;
  offProgress = api.discovery.onAvatarProgress((p: any) => {
    if (!p) return;
    if (typeof p.current === 'number') avatarDone.value = p.current;
    if (typeof p.total === 'number' && p.total) avatarTotal.value = p.total;
    if (p.phase === 'done' || p.phase === 'canceled') {
      avatarRunning.value = false;
      return;
    }
    if (p.phase === 'item' && p.name) {
      applyAvatarResult(p.name || '', p.localAvatarPath || '', !!p.ok);
    }
  });
}

function cancelAvatars(): void {
  void api?.discovery?.cancelAvatars?.();
  avatarRunning.value = false;
}

function onPick(item: ActorRankItem): void {
  if (!item?.name) return;
  emit('searchActor', item.name);
}

/* ---------- 站点作品页（应用内查看） ---------- */
const worksVisible = ref(false);
const worksActor = ref<ActorRankItem | null>(null);

function onOpenWorks(item: ActorRankItem): void {
  if (!item?.name && !item?.starId) return;
  worksActor.value = item;
  worksVisible.value = true;
}

function openSource(): void {
  const url = payload.value?.sourceUrl;
  if (!url) return;
  if (hasApi && api?.videoOps?.openWeb) {
    void api.videoOps.openWeb(url);
    return;
  }
  window.open(url, '_blank');
}

function initial(name: string): string {
  return (name || '?').trim().charAt(0) || '?';
}

/** TOP3 名次徽章高亮 */
function rankClass(rank: number): string {
  if (rank === 1) return 'r1';
  if (rank === 2) return 'r2';
  if (rank === 3) return 'r3';
  return '';
}

onMounted(() => {
  bindProgress();
  void load(false);
});

onBeforeUnmount(() => {
  offProgress?.();
  offProgress = null;
});

defineExpose({ load });
</script>

<style scoped>
.rank-panel {
  width: 100%;
  height: 100%;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--window-bg);
  color: var(--window-fg);
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.head-left {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  flex-wrap: wrap;
}
.panel-title {
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--window-fg);
}
.fetch-time {
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.head-right {
  display: flex;
  gap: var(--sp-2);
  flex-shrink: 0;
}

.alert-line {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4);
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  flex-shrink: 0;
}
.alert-line.err {
  color: var(--fg-warning);
}

.rank-body {
  flex: 1 1 auto;
  min-height: 0;
}

.rank-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: var(--sp-3);
  padding: var(--sp-4);
}

.rank-card {
  position: relative;
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  padding: var(--sp-3) var(--sp-2) var(--sp-2);
  cursor: pointer;
  text-align: center;
  transition: transform var(--dur-fast) var(--ease-spring),
              box-shadow var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.rank-card:hover {
  transform: translateY(-3px);
  border-color: var(--el-color-primary-light-5);
  box-shadow: var(--elev-2);
}

.rank-badge {
  position: absolute;
  top: 6px;
  left: 6px;
  min-width: 22px;
  height: 20px;
  padding: 0 5px;
  border-radius: var(--r-full);
  font-size: var(--fs-sm);
  font-weight: var(--fw-bold);
  line-height: 20px;
  color: #fff;
  background: var(--el-color-info);
}
.rank-badge.r1 { background: #f7ba2a; }
.rank-badge.r2 { background: #a8abb2; }
.rank-badge.r3 { background: #c08a5a; }

.avatar-box {
  position: relative;
  width: 84px;
  height: 84px;
  margin: var(--sp-1) auto var(--sp-2);
  border-radius: var(--r-full);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex;
  align-items: center;
  justify-content: center;
}
.avatar-box img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  /* 悬停时头像轻微推近，与卡片抬升构成一组编排 */
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.rank-card:hover .avatar-box img { transform: scale(1.06); }
.avatar-fallback {
  font-size: var(--fs-2xl);
  font-weight: var(--fw-bold);
  letter-spacing: var(--ls-tight);
  color: var(--window-muted-fg);
}
.ava-spin {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, .35);
  color: #fff;
  font-size: var(--fs-lg);
}
.ava-flag {
  position: absolute;
  right: 0;
  bottom: 0;
  padding: 0 var(--sp-1);
  font-size: var(--fs-2xs);
  line-height: 14px;
  border-radius: var(--r-sm) 0 0 0;
  background: rgba(0, 0, 0, .5);
  color: #d1d5db;
}
.ava-flag.local {
  background: rgba(103, 194, 58, .85);
  color: #fff;
}

.name {
  font-size: var(--fs-base);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--window-fg);
  margin-bottom: var(--sp-1);
}

.trend {
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.trend.up { color: #67c23a; }
.trend.down { color: #f56c6c; }

/* 「全部作品」：常驻显示（hover 才出现的入口在亮色下几乎看不见，此前已踩过） */
.works-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 100%;
  margin-top: var(--sp-2);
  padding: 3px 0;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-full);
  background: var(--window-bg);
  color: var(--window-sub-fg);
  font-size: var(--fs-2xs);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.works-btn:hover {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}

/* 骨架屏 */
.skeleton { cursor: default; }
.skeleton:hover { transform: none; box-shadow: none; border-color: var(--divider-color); }
.ph-img {
  width: 84px;
  height: 84px;
  margin: var(--sp-1) auto var(--sp-2);
  border-radius: var(--r-full);
  background: var(--sidebar-hover-bg);
}
.ph-line {
  height: 12px;
  width: 70%;
  margin: 0 auto;
  border-radius: var(--r-sm);
  background: var(--sidebar-hover-bg);
}

.empty {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  color: var(--window-muted-fg);
  font-size: var(--fs-base);
}
.empty p { margin: 0; }
</style>
