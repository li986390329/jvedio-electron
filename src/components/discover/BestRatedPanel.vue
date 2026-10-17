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
  <div class="best-panel">
    <!-- 头部 -->
    <div class="panel-head">
      <div class="head-left">
        <span class="panel-title">{{ payload?.title || titleFallback }}</span>

        <el-tag v-if="loading" size="small" type="info" effect="plain">获取中…</el-tag>
        <el-tag v-else-if="payload?.stale" size="small" type="warning" effect="plain">旧缓存</el-tag>
        <el-tag v-else-if="payload?.fromCache" size="small" effect="plain">缓存</el-tag>
        <el-tag v-else-if="payload" size="small" type="success" effect="plain">实时</el-tag>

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

    <!-- 提示条 -->
    <div v-if="errorText" class="alert-line err">
      <el-icon><WarningFilled /></el-icon>
      <span>{{ errorText }}</span>
    </div>
    <div v-else-if="!loading && payload" class="alert-line">
      <el-icon><InfoFilled /></el-icon>
      <span>
        共 {{ payload.list.length }} 部 · 本地已收录 {{ inLibraryCount }} 部 ·
        {{ currentModeLabel }} · 第 {{ payload.page || 1 }}{{ payload.pageCount ? ` / ${payload.pageCount}` : '' }} 页
      </span>
    </div>

    <!-- 骨架屏：与全应用一致的 shimmer 语言 -->
    <div v-if="loading && !payload" class="grid">
      <div v-for="n in 10" :key="n" class="card skeleton">
        <div class="ph-img ds-skeleton"></div>
        <div class="ph-line ds-skeleton"></div>
        <div class="ph-line short ds-skeleton"></div>
      </div>
    </div>

    <!-- 列表 -->
    <el-scrollbar v-else-if="payload && payload.list.length" class="panel-body">
      <div class="grid">
        <div
          v-for="(item, i) in payload.list"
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
            <span v-if="item.inLibrary" class="owned-flag" title="本地库已收录该番号">已在库</span>
            <!-- 悬停提示：卡片整体可点，这行只负责把「点进去能看到什么」说清楚 -->
            <span class="cover-hint">查看详情</span>
          </div>

          <div class="vid text-ellipsis">{{ item.vid }}</div>
          <div class="title clamp-2">{{ item.title }}</div>
        </div>
      </div>
    </el-scrollbar>

    <!-- 空态 -->
    <div v-else-if="!loading" class="empty">
      <el-icon :size="36"><Trophy /></el-icon>
      <p>暂无榜单数据，点击「刷新」重新获取</p>
    </div>

    <!-- 影片详情（应用内查看，替代跳转浏览器） -->
    <VideoDetailPanel
      :visible="detailVisible"
      :item="detailItem"
      @close="detailVisible = false"
      @search-vid="vid => emit('searchVid', vid)" />

    <!-- 翻页 -->
    <div v-if="payload" class="pager">
      <el-pagination
        size="small"
        layout="prev, pager, next, jumper"
        :current-page="payload.page || 1"
        :page-size="20"
        :total="(payload.pageCount || (payload.page || 1)) * 20"
        :pager-count="7"
        :disabled="loading"
        @current-change="onPageChange" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Refresh, Link, InfoFilled, WarningFilled, Trophy } from '@element-plus/icons-vue';
import VideoDetailPanel from '@/components/discover/VideoDetailPanel.vue';
import { useApi } from '@/composables/use-api';
import { toFileUrl } from '@/utils/image.utils';
import type { DiscoveryPayload, VideoRankItem } from '@/types';

const props = defineProps<{ kind?: 'bestRated' | 'newRelease' }>();
const emit = defineEmits<{ searchVid: [vid: string] }>();

const { api, hasApi } = useApi();

const loading = ref(false);
const payload = ref<DiscoveryPayload<VideoRankItem> | null>(null);
const errorText = ref('');
const mode = ref<'month' | 'all'>('month');
/** 封面加载失败记录：1=主图挂了（试镜像），2=镜像也挂了 */
const broken = ref<Record<string, number>>({});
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

const inLibraryCount = computed(() => (payload.value?.list || []).filter(x => x.inLibrary).length);

/** 封面：本地已入库 → 远程主图 → onerror 镜像 */
function coverSrc(item: VideoRankItem): string {
  if (item.localCoverPath) return toFileUrl(item.localCoverPath);
  const lvl = broken.value[item.videoId || item.vid] || 0;
  if (lvl === 0 && item.coverUrl) return item.coverUrl;
  if (lvl <= 1 && item.coverFallbackUrl) return item.coverFallbackUrl;
  return '';
}

function onCoverError(item: VideoRankItem): void {
  const key = item.videoId || item.vid;
  broken.value[key] = (broken.value[key] || 0) + 1;
}

async function load(force = false, page = payload.value?.page || 1): Promise<void> {
  if (!hasApi || !api?.discovery?.videoRanking) {
    errorText.value = '当前环境不支持在线榜单（缺少 discovery IPC）';
    return;
  }
  loading.value = true;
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
      broken.value = {};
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
  }
}

function onModeChange(v: any): void {
  mode.value = v === 'all' ? 'all' : 'month';
  void load(false, 1);
}

function onPageChange(p: number): void {
  void load(false, p);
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
  if (hasApi && api?.videoOps?.openWeb) {
    void api.videoOps.openWeb(url);
    return;
  }
  window.open(url, '_blank');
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
    broken.value = {};
    errorText.value = '';
    mode.value = 'month';
    void load(false, 1);
  },
);

defineExpose({ load });
</script>

<style scoped>
.best-panel {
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
.alert-line.err {
  color: var(--fg-warning);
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

/* 「已在库」改挂右上：底部让给悬停提示条，避免两块角标叠在一起 */
.owned-flag {
  position: absolute;
  right: 0;
  top: 0;
  padding: 0 5px;
  font-size: var(--fs-2xs);
  line-height: 15px;
  border-radius: 0 0 0 var(--r-sm);
  background: rgba(103, 194, 58, .9);
  color: #fff;
}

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

.pager {
  display: flex;
  justify-content: center;
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
  border-top: 1px solid var(--divider-color);
  flex-shrink: 0;
}

/* 骨架屏 */
.skeleton { cursor: default; }
.skeleton:hover { transform: none; box-shadow: none; border-color: var(--divider-color); }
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
