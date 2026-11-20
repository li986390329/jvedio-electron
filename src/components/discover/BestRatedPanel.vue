<!--
  发现栏目 · 高评价
  数据源：JavLibrary /cn/vl_bestrated.php
    - 上个月：/cn/vl_bestrated.php            （mode 为空 / 1）
    - 全部  ：/cn/vl_bestrated.php?&mode=2&
    - 翻页  ：/cn/vl_bestrated.php?&mode=2&page=2
  - 上个月 / 全部 一键切换，上一页 / 下一页 / 跳页翻页
  - 顶部展示榜单标题、本次内容获取时间、缓存/实时标记，「刷新」强制重抓
  - 封面：本地已入库优先用本地大图 → 远程主图 → onerror 镜像兜底
  - 卡片标注「已在库」
  - 【点击行为】不再跳外部浏览器，改为在应用内打开「影片详情」面板：
    核心信息 + 预览图 + 评论区抽出的下载/预览链接；面板内再按需跳库或跳浏览器
-->
<template>
  <div class="best-panel ds-view-root">
    <!-- 头部 -->
    <div class="panel-head">
      <div class="head-left">
        <span class="panel-title">{{ payload?.title || titleFallback }}</span>

        <FetchStateTag :loading="loading" :payload="payload" />

        <span v-if="payload?.fetchedAtText" class="fetch-time">
          本次内容获取时间：{{ payload.fetchedAtText }}
        </span>
      </div>

      <div class="head-right">
        <el-radio-group v-model="mode" size="small" @change="onModeChange">
          <el-radio-button v-for="m in modes" :key="m.value" :value="m.value">
            {{ m.label }}
          </el-radio-button>
        </el-radio-group>
        <el-button size="small" :icon="Refresh" :loading="loading" @click="load(true)">
          刷新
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
      :error="errorText"
      :has-data="items.length > 0"
            loading-text="正在获取高评价榜单…"
      :blocking="false"
      fill
      empty-text="暂无榜单数据，点击「刷新」重新获取">
      <template #empty-icon>
        <el-icon :size="36"><Trophy /></el-icon>
      </template>

      <!-- 概览行：与错误提示条互斥（报错时统计数字没有意义） -->
      <div v-if="!loading && !errorText" class="alert-line">
        <el-icon><InfoFilled /></el-icon>
        <span>
          共 {{ payload?.pageCount ? payload.pageCount * 20 : items.length }} 部 · 本地已收录 {{ inLibraryCount }} 部 ·
          {{ currentModeLabel }} · 已加载 {{ payload?.page || 1 }}{{ payload?.pageCount ? ` / ${payload.pageCount}` : '' }} 页
        </span>
      </div>

      <!-- 骨架屏：与全应用一致的 shimmer 语言 -->
      <template #skeleton>
        <div class="grid">
          <div v-for="n in 10" :key="n" class="card ds-skeleton-card">
            <div class="ph-img ds-skeleton"></div>
            <div class="ph-line ds-skeleton"></div>
            <div class="ph-line short ds-skeleton"></div>
          </div>
        </div>
      </template>

      <!-- 列表 -->
      <el-scrollbar ref="listScrollRef" class="panel-body" @scroll="onListScroll">
      <div class="grid">
        <div
          v-for="(item, i) in items"
          :key="item.videoId || item.vid"
          class="card ds-enter"
          :class="{ owned: item.inLibrary }"
          :style="{ '--i': i }"
          :title="item.title"
          @click="onPick(item)">
          <div class="cover-box">
            <img
              v-if="coverSrc(item)"
              :src="coverSrc(item)"
              :alt="item.vid"
              loading="lazy"
              referrerpolicy="no-referrer"
              @error="onCoverError(item)" />
            <div v-else class="cover-fallback">{{ item.vid || '—' }}</div>

            <span class="rank-badge" :class="rankClass(item.rank)">{{ item.rank }}</span>
            <!-- 角标竖排挂右上：底部要留给悬停提示条，两枚角标横排在窄卡上又会撞车 -->
            <div class="flags">
              <span v-if="item.wished" class="wish-flag" title="已加入意向收藏（发现 → 意向收藏可查看）">已收藏</span>
              <span v-if="item.inLibrary" class="owned-flag" title="本地库已收录该番号">已在库</span>
            </div>
            <!-- 悬停提示：卡片整体可点，这行只负责把「点进去能看到什么」说清楚 -->
            <span class="cover-hint">查看详情</span>
          </div>

          <div class="vid text-ellipsis">{{ item.vid }}</div>
          <div class="title clamp-2">{{ item.title }}</div>
        </div>
      </div>
      </el-scrollbar>
    </StateBlock>

    <!-- 影片详情（应用内查看，替代跳转浏览器） -->
    <VideoDetailPanel
      :visible="detailVisible"
      :item="detailItem"
      @close="detailVisible = false"
      @search-vid="vid => emit('searchVid', vid)"
      @goto-actor="(...a) => emit('gotoActor', ...a)" />

    <!-- 无限滚动：到底自动追加下一页（不再需要点页码） -->
    <div v-if="loadingMore" class="load-more-hint">
      <span class="load-more-spin"></span>
      正在加载下一页…
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Refresh, Link, InfoFilled, Trophy } from '@element-plus/icons-vue';
import VideoDetailPanel from '@/components/discover/VideoDetailPanel.vue';
import FetchStateTag from '@/components/discover/FetchStateTag.vue';
import { useApi } from '@/composables/use-api';
import { useImageFallbackGroup } from '@/composables/use-image-fallback';
import { openInBrowser } from '@/utils/open-external';
import { toFileUrl } from '@/utils/image.utils';
import StateBlock from '@/components/common/StateBlock.vue';
import type { DiscoveryPayload, VideoRankItem } from '@/types';

const props = defineProps<{ kind?: 'bestRated' | 'newRelease' }>();
const emit = defineEmits<{
  searchVid: [vid: string];
  gotoActor: [actorId: number, name: string];
}>();

const { api, hasApi } = useApi();

const loading = ref(false);
const payload = ref<DiscoveryPayload<VideoRankItem> | null>(null);
const items = ref<VideoRankItem[]>([]);
/** 列表滚动容器（ElScrollbar 实例，wrapRef 提供真实滚动尺寸） */
const listScrollRef = ref<any>(null);
const loadingMore = ref(false);
const errorText = ref('');
const mode = ref<'month' | 'all'>('month');
/**
 * 封面降级：本地已入库 → 远程主图 → onerror 镜像。
 * 以前本地图挂了会一直返回同一个 file:// 地址（broken 计数涨到天上去、图始终裂着），
 * 现在本地失败会正常退到远程主图。
 */
const covers = useImageFallbackGroup<VideoRankItem>((item) => [
  item.localCoverPath ? toFileUrl(item.localCoverPath) : '',
  item.coverUrl,
  item.coverFallbackUrl,
]);
/** 详情面板：点击卡片后在应用内打开（此前是跳外部浏览器） */
const detailVisible = ref(false);
const detailItem = ref<VideoRankItem | null>(null);

/** 不同栏目的模式标签（高评价=上个月/全部，新发行=有评论影片/所有影片） */
const MODE_LABELS: Record<'bestRated' | 'newRelease', { month: string; all: string; title: string }> = {
  bestRated:  { month: '上个月',     all: '全部',     title: '高评价' },
  newRelease: { month: '有评论影片', all: '所有影片', title: '新发行' },
};

/** 顶部下拉的模式选项：以本地映射为准（与链接语义一致，且与用户命名对齐） */
const modes = computed(() => {
  const m = MODE_LABELS[props.kind || 'bestRated'];
  return [
    { value: 'month' as const, label: m.month },
    { value: 'all' as const, label: m.all },
  ];
});

/** 标题兜底（榜单未加载时） */
const titleFallback = computed(() => MODE_LABELS[props.kind || 'bestRated'].title);

/** 信息行里的当前模式短标签 */
const currentModeLabel = computed(() => {
  const m = MODE_LABELS[props.kind || 'bestRated'];
  return (payload.value?.mode === 'all' ? m.all : m.month);
});

const inLibraryCount = computed(() => items.value.filter(x => x.inLibrary).length);
/** 还有下一页（解析器从站点分页栏提取的总页数） */
const hasMore = computed(() => {
  const p = payload.value;
  if (!p) return false;
  return (p.page || 1) < (p.pageCount || 1);
});

/** 封面：本地已入库 → 远程主图 → onerror 镜像 */
function coverSrc(item: VideoRankItem): string {
  return covers.srcOf(item);
}

function onCoverError(item: VideoRankItem): void {
  covers.onError(item);
}

async function load(force = false, page = 1): Promise<void> {
  if (!hasApi || !api?.discovery?.videoRanking) {
    errorText.value = '当前环境不支持在线榜单（缺少 discovery IPC）';
    return;
  }
  if (page > 1) loadingMore.value = true; else loading.value = true;
  errorText.value = '';
  try {
    const r = await api.discovery.videoRanking({
      kind: props.kind || 'bestRated',
      mode: mode.value,
      page,
      force,
    });
    if (r?.ok && r.data) {
      payload.value = r.data;
      const list = (r.data.list || []) as VideoRankItem[];
      if (page > 1) {
        // 无限滚动追加：按 videoId 去重（站点偶发重复条目）
        const seen = new Set(items.value.map(x => x.videoId));
        for (const it of list) if (!seen.has(it.videoId)) items.value.push(it);
      } else {
        items.value = list;
        covers.reset();
      }
      if (r.data.stale) {
        errorText.value = `重新获取失败，当前展示上次缓存内容：${r.data.error || '网络错误'}`;
      } else if (force) {
        ElMessage.success(`已重新获取（${r.data.fetchedAtText}）`);
      }
    } else {
      errorText.value = r?.error || '获取榜单失败';
    }
  } catch (e: any) {
    errorText.value = e?.message || String(e);
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

function onModeChange(v: any): void {
  mode.value = v === 'all' ? 'all' : 'month';
  items.value = [];
  void load(false, 1);
}

/** 列表滚动到底（余量 400px）→ 追加下一页（无限滚动，不再需要点页码） */
function onListScroll(): void {
  // ElScrollbar 的 @scroll 只带 scrollTop/scrollLeft —— 真实尺寸要从 wrapRef 读
  const wrap = (listScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (!wrap) return;
  if (loading.value || loadingMore.value || !hasMore.value) return;
  if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 400) {
    void load(false, (payload.value?.page || 1) + 1);
  }
}

/**
 * 点击卡片 → 打开应用内详情面板。
 * 【为什么不直接跳库】已在库的片子同样需要看预览图 / 下载链接，
 * 统一进面板后由面板头部的「在库中查看」负责跳库，行为更可预期。
 */
function onPick(item: VideoRankItem): void {
  if (!item?.vid && !item?.videoId) return;
  detailItem.value = item;
  detailVisible.value = true;
}

function openSource(): void {
  const url = payload.value?.sourceUrl;
  if (!url) return;
  openInBrowser(url);
}

/** TOP3 名次高亮 */
function rankClass(rank: number): string {
  if (rank === 1) return 'r1';
  if (rank === 2) return 'r2';
  if (rank === 3) return 'r3';
  return '';
}

onMounted(() => void load(false, 1));

// 切换栏目（高评价 ↔ 新发行）时 kind 变化，但组件被复用，onMounted 不会重跑，
// 需在此监听 kind 变化并重新拉取对应榜单，否则下方内容不随标题切换。
watch(
  () => props.kind,
  () => {
    payload.value = null;
    items.value = [];
    covers.reset();
    errorText.value = '';
    mode.value = 'month';
    void load(false, 1);
  },
);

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
  flex-wrap: wrap;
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
  align-items: center;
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

.panel-body {
  flex: 1 1 auto;
  min-height: 0;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: var(--sp-3);
  padding: var(--sp-4);
}

.card {
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  padding: var(--sp-2);
  cursor: pointer;
  transition: transform var(--dur-fast) var(--ease-spring),
              box-shadow var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.card:hover {
  transform: translateY(-3px);
  border-color: var(--el-color-primary-light-5);
  box-shadow: var(--elev-2);
}
.card.owned {
  border-color: var(--el-color-success-light-5);
}

.cover-box {
  position: relative;
  width: 100%;
  aspect-ratio: 147 / 200;
  border-radius: var(--r-sm);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex;
  align-items: center;
  justify-content: center;
}
.cover-box img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  /* 悬停时封面推近，与卡片抬升构成一组编排 */
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.card:hover .cover-box img { transform: scale(1.05); }
.cover-fallback {
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
  padding: 0 var(--sp-2);
  text-align: center;
  word-break: break-all;
}

.rank-badge {
  position: absolute;
  top: var(--sp-1);
  left: var(--sp-1);
  min-width: 20px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--r-full);
  font-size: var(--fs-xs);
  font-weight: var(--fw-bold);
  line-height: 18px;
  color: #fff;
  background: rgba(0, 0, 0, .6);
}
.rank-badge.r1 { background: #f7ba2a; }
.rank-badge.r2 { background: #a8abb2; }
.rank-badge.r3 { background: #c08a5a; }

/* 两枚角标竖排挂右上：底部让给悬停提示条，同时出现时也不会叠在一起。
   收藏角标用 warning 语义色（与「已加入意向收藏」按钮同色），和「已在库」的绿区分开 */
.flags {
  position: absolute;
  right: 0;
  top: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}
.owned-flag,
.wish-flag {
  padding: 0 5px;
  font-size: var(--fs-2xs);
  line-height: 15px;
  border-radius: var(--r-sm);
  color: #fff;
}
.owned-flag { background: rgba(103, 194, 58, .9); }
.wish-flag { background: rgba(230, 162, 60, .92); }

/* 悬停提示：告诉用户「点进去是在应用内看详情，不是跳浏览器」 */
.cover-hint {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 3px 0 4px;
  text-align: center;
  font-size: var(--fs-2xs);
  letter-spacing: var(--ls-snug);
  color: #fff;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, .72));
  opacity: 0;
  transform: translateY(6px);
  pointer-events: none;
  transition: opacity var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-decelerate);
}
.card:hover .cover-hint { opacity: 1; transform: translateY(0); }

.vid {
  margin-top: var(--sp-2);
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--window-fg);
}
.title {
  margin-top: 2px;
  font-size: var(--fs-xs);
  line-height: var(--lh-snug);
  color: var(--window-muted-fg);
  min-height: 30px;
}
.clamp-2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 无限滚动：底部追加中提示 */
.load-more-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-4) var(--sp-4);
  border-top: 1px solid var(--divider-color);
  flex-shrink: 0;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.load-more-spin {
  width: 14px;
  height: 14px;
  border-radius: var(--r-full);
  border: 2px solid color-mix(in srgb, var(--el-color-primary) 25%, transparent);
  border-top-color: var(--el-color-primary);
  animation: lm-spin .8s linear infinite;
}
@keyframes lm-spin { to { transform: rotate(360deg); } }

/* 骨架屏：卡片外形的 hover 屏蔽由 .ds-skeleton-card 统一负责，这里只留几何 */
.ph-img {
  width: 100%;
  aspect-ratio: 147 / 200;
  border-radius: var(--r-sm);
  background: var(--sidebar-hover-bg);
}
.ph-line {
  height: 11px;
  width: 80%;
  margin-top: var(--sp-2);
  border-radius: var(--r-sm);
  background: var(--sidebar-hover-bg);
}
.ph-line.short { width: 55%; }
</style>
