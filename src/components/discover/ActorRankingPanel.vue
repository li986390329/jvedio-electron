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
  <div class="rank-panel ds-view-root">
    <!-- 头部：状态 + 获取时间 + 数量，同一行元数据（标题由上方 tab 表达，不再重复） -->
    <div class="panel-head">
      <div class="head-left">
        <FetchStateTag :loading="loading" :payload="payload" />

        <!-- 元信息收进一行：状态标签 · 获取时间 · 数量。原「本次内容获取时间：YYYY-MM-DD HH:mm:ss」
             独占一行且文案冗长，压成「获取于 11-21 00:22」并归入同一行（本年度省年份）。 -->
        <template v-if="payload?.fetchedAtText">
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="fetch-time ds-num" :title="`完整时间：${payload.fetchedAtText}`">
            获取于 {{ formatFetchAt(payload.fetchedAt || payload.fetchedAtText) }}
          </span>
          <span class="head-meta-sep" aria-hidden="true">·</span>
          <span class="head-stat ds-num">共 {{ payload?.list?.length ?? 0 }} 位</span>
          <span class="head-stat ds-num">本地头像 {{ localCount }}/{{ payload?.list?.length ?? 0 }}</span>
        </template>
        <span v-if="avatarRunning" class="fetch-time ds-num">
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

    <!-- 三态块：错误提示条 / 骨架 / 空态 / 主体，判据统一走 view-state.ts -->
    <StateBlock
      :loading="loading"
      loading-text="正在获取演员排行榜…"
      :error="errorText"
      :has-data="!!payload?.list?.length"
      :blocking="false"
      fill
      empty-text="暂无榜单数据，点击「刷新」重新获取">
      <template #empty-icon>
        <el-icon :size="36"><User /></el-icon>
      </template>

      <!-- 骨架屏：与全应用一致的 shimmer 语言 -->
      <template #skeleton>
        <div class="rank-grid">
          <div v-for="n in 12" :key="n" class="rank-card ds-skeleton-card">
            <div class="ph-img ds-skeleton"></div>
            <div class="ph-line ds-skeleton"></div>
          </div>
        </div>
      </template>

      <!-- 榜单主体 -->
      <el-scrollbar class="rank-body">
      <div class="rank-grid">
        <div
          v-for="(item, i) in payload?.list ?? []"
          :key="item.starId || item.name"
          class="rank-card ds-enter"
          :title="`${item.name}（#${item.rank}）— 点击查看本地作品`"
          @click="onPick(item)">
          <!-- 策展编号锚点：超大描边数字，前三名着金属色 -->
          <span class="rank-anchor ds-ed-num" :class="rankClass(item.rank)" aria-hidden="true">
            {{ String(item.rank).padStart(2, '0') }}
          </span>

          <div class="avatar-box" :class="{ loading: avatarStates[item.name] === 'loading' }">
            <!-- 只有图片层做圆形裁剪；角标放在裁剪层之外，否则圆形右下角会把角标整块裁掉 -->
            <div class="avatar-clip">
              <img
                v-if="avatarSrc(item)"
                :src="avatarSrc(item)"
                :alt="item.name"
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="onImgError(item)" />
              <div v-else class="avatar-fallback">{{ initial(item.name) }}</div>
              <span v-if="avatarStates[item.name] === 'loading'" class="ava-spin">
                <el-icon class="is-loading"><Loading /></el-icon>
              </span>
            </div>

            <!-- 头像状态点：不用文字 pill 压在头像上，悬停 title 说明含义 -->
            <span
              v-if="item.localAvatarPath && avatarStates[item.name] !== 'loading'"
              class="ava-dot local"
              title="使用本地头像"
              aria-label="使用本地头像"></span>
            <span
              v-else-if="item.inLibrary && avatarStates[item.name] !== 'loading'"
              class="ava-dot library"
              title="本地库已有该演员"
              aria-label="本地库已有该演员"></span>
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
    </StateBlock>

    <!-- 演员作品页（应用内查看，点作品再进影片详情） -->
    <ActorWorksPanel
      :visible="worksVisible"
      :actor="worksActor"
      @close="worksVisible = false"
      @search-actor="name => emit('searchActor', name)"
      @search-vid="vid => emit('searchVid', vid)"
      @goto-actor="(...a) => emit('gotoActor', ...a)" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Refresh, Link, User, Picture, Loading, Close, Film,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { runActionData } from '@/composables/use-async-action';
import { useImageFallbackGroup } from '@/composables/use-image-fallback';
import { openInBrowser } from '@/utils/open-external';
import { pickImage } from '@/utils/image.utils';
import { formatFetchAt } from '@/utils/format';
import StateBlock from '@/components/common/StateBlock.vue';
import ActorWorksPanel from './ActorWorksPanel.vue';
import FetchStateTag from './FetchStateTag.vue';
import type { ActorRankItem, DiscoveryPayload } from '@/types';

const emit = defineEmits<{
  searchActor: [name: string];
  searchVid: [vid: string];
  gotoActor: [actorId: number, name: string];
}>();

const { api, hasApi } = useApi();

const loading = ref(false);
const payload = ref<DiscoveryPayload<ActorRankItem> | null>(null);
const errorText = ref('');

/** 头像加载失败的条目：local=本地图坏了，remote=远程图也坏了 */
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

/** 头像降级：本地头像 → 远程头像（都挂了返回 '' 走首字母占位） */
const avatars = useImageFallbackGroup<ActorRankItem>((item) => [
  // 【修复】空候选不进链：此前空 localAvatarPath 占了第 0 级，onError 推进后
  // pickAt 跳空取到的还是同一个坏 URL，src 不变化 → @error 不再触发 →
  // 「加载失败显示名字首字」永不生效。空候选直接剔除，失败一次即落到首字。
  ...(item.localAvatarPath ? [pickImage(item.localAvatarPath, '')] : []),
  ...(item.avatarUrl ? [item.avatarUrl] : []),
]);

/** 头像地址：本地优先 → 远程兜底 */
function avatarSrc(item: ActorRankItem): string {
  return avatars.srcOf(item);
}

/** 图片加载失败：本地坏了试远程；远程也坏了则加入补全队列 */
function onImgError(item: ActorRankItem): void {
  avatars.onError(item);
  // 整条链都断了 → 单个主动抓取（有节流，不会重复打）
  if (avatars.isBroken(item) && avatarStates[item.name] !== 'loading' && avatarStates[item.name] !== 'failed') {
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
  const t0 = Date.now();
  try {
    const r = await api.discovery.actorRanking({ force });
    if (r?.ok && r.data) {
      payload.value = r.data;
      if (r.data.stale) {
        errorText.value = `重新获取失败，当前展示上次缓存内容：${r.data.error || '网络错误'}`;
      } else if (force) {
        // force=true 必定绕过磁盘缓存真实联网（见 discovery-service loadWithCache）。
        // 显示耗时让用户可验证「确实重新请求过」；若万一命中 fromCache 则不谎报成功。
        const secs = ((Date.now() - t0) / 1000).toFixed(1);
        ElMessage.success(r.data.fromCache
          ? `本次未重新抓取，展示缓存（${formatFetchAt(r.data.fetchedAt || r.data.fetchedAtText)}）`
          : `已联网重新获取 · 耗时 ${secs}s（${formatFetchAt(r.data.fetchedAt || r.data.fetchedAtText)}）`);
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

  // 失败语义按原样保留：整批失败才把头像逐个标 failed；批量内部的失败由 results[].ok 决定
  const d = await runActionData(() => api.discovery.actorAvatars({
    names: targets.map(t => ({ name: t.name, remoteUrl: t.avatarUrl })),
  }), { silent: true });
  avatarRunning.value = false;
  if (d) {
    for (const res of (d.results || [])) {
      applyAvatarResult(res.name || '', (res.ok && res.localAvatarPath) ? res.localAvatarPath : '', !!res.ok);
    }
    if (d.failed) ElMessage.warning(`头像补全完成：成功 ${d.success}，失败 ${d.failed}`);
  } else {
    ElMessage.error('头像补全失败');
    for (const t of targets) avatarStates[t.name] = 'failed';
  }
}

/** 把补全结果写回列表（同时清掉「已损坏」标记，让新图生效） */
function applyAvatarResult(name: string, path: string, ok: boolean): void {
  if (!name) return;
  avatarStates[name] = ok ? 'done' : 'failed';
  if (!ok) {
    // 补全失败：强制回退首字（srcOf 置空由模板 v-if/v-else 处理）
    const list = payload.value?.list || [];
    for (const it of list) {
      if (it.name === name) {
        it.localAvatarPath = '';
        avatars.resetOne(it);
        avatars.onError(it);
      }
    }
    return;
  }
  const list = payload.value?.list || [];
  for (const it of list) {
    if (it.name === name) {
      it.localAvatarPath = path;
      avatars.resetOne(it);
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
  openInBrowser(url);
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
/* 根容器十件套下沉到 .ds-view-root（src/styles/design-system.css） */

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
.fetch-time {
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  white-space: nowrap;
}
/* 元信息单行：分隔符比文字再弱一档，视觉上把「时间 · 数量 · 头像」串成一句 */
.head-meta-sep { color: var(--divider-color); font-size: var(--fs-xs); }
.head-stat {
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  white-space: nowrap;
}
.head-right {
  display: flex;
  gap: var(--sp-2);
  flex-shrink: 0;
}

.rank-body {
  flex: 1 1 auto;
  min-height: 0;
}

.rank-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(124px, 1fr));
  gap: var(--sp-4);
  padding: var(--sp-5);
}

.rank-card {
  position: relative;
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  padding: var(--sp-4) var(--sp-2) var(--sp-2);
  cursor: pointer;
  text-align: center;
  overflow: hidden;
  transition: transform var(--dur-base) var(--ease-spring),
              box-shadow var(--dur-base) var(--ease-standard),
              border-color var(--dur-base) var(--ease-standard);
}
.rank-card::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 2px;
  background: var(--el-color-primary);
  transform: scaleX(0);
  transform-origin: left;
  transition: transform var(--dur-base) var(--ease-smooth);
}
.rank-card:hover {
  transform: translateY(-4px);
  border-color: var(--cf-frame-hi);
  box-shadow: var(--elev-3);
}
.rank-card:hover::before { transform: scaleX(1); }

/* 策展编号锚点：超大描边数字压在卡片左上，不参与布局 */
.rank-anchor {
  position: absolute;
  top: 2px;
  left: var(--sp-2);
  z-index: 0;
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.rank-card:hover .rank-anchor { transform: translateY(-2px); }
.rank-anchor.r1 { -webkit-text-stroke-color: var(--cf-num-gold);   color: color-mix(in srgb, var(--cf-num-gold) 12%, transparent); }
.rank-anchor.r2 { -webkit-text-stroke-color: var(--cf-num-silver); color: color-mix(in srgb, var(--cf-num-silver) 12%, transparent); }
.rank-anchor.r3 { -webkit-text-stroke-color: var(--cf-num-bronze); color: color-mix(in srgb, var(--cf-num-bronze) 12%, transparent); }

.avatar-box {
  position: relative;
  z-index: 1;
  width: 88px;
  height: 88px;
  margin: var(--sp-2) auto var(--sp-3);
  border-radius: var(--r-full);
  /* 不能在这里 overflow:hidden：圆形裁剪会把贴在下缘的「本地/在库」角标一起裁掉。
     裁剪只作用于内层 .avatar-clip，角标作为兄弟节点留在框外。 */
  background: var(--sidebar-hover-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  /* 装裱：一圈卡纸 + 细描边，让头像像展品一样被"框"起来 */
  box-shadow: 0 0 0 4px var(--cf-mat), 0 0 0 5px var(--cf-frame);
  transition: box-shadow var(--dur-base) var(--ease-standard);
}
.avatar-clip {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex;
  align-items: center;
  justify-content: center;
}
.rank-card:hover .avatar-box {
  box-shadow: 0 0 0 4px var(--cf-mat), 0 0 0 5px var(--cf-frame-hi);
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
/* 状态点：文字 pill 太抢眼，改成贴在外框右下缘的小圆点；title 承载说明 */
.ava-dot {
  position: absolute;
  z-index: 2;
  right: 3px;
  bottom: 7px;
  width: 10px;
  height: 10px;
  border-radius: var(--r-full);
  border: 2px solid var(--card-bg);
  box-sizing: content-box;
}
.ava-dot.local { background: var(--el-color-success); }
.ava-dot.library { background: var(--el-color-primary); }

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

/* 骨架屏：卡片外形的 hover 屏蔽由 .ds-skeleton-card 统一负责，这里只留几何 */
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
</style>
