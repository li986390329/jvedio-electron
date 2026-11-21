<!--
  发现栏目 · 意向收藏
  ------------------------------------------------------------
  榜单 / 高评价 / 新发行里看到的远程影片，「现在不想下载、以后可能会要」的
  那部分需要一个落脚点。之前只能靠外部浏览器收藏 —— 关掉详情页就找不回来了。

  数据：<userData>/discovery-wishlist.json（主进程 discovery-wishlist.ts）
    收藏那一刻的信息整体存快照（番号/封面/评分/制片商…），因此**离线可看**：
    回头站点被墙了，清单里依然知道收藏的是什么。
    入库状态（inLibrary）不落盘 —— 每次列清单都重新比对本地库，
    这样「收藏后才扫描入库」的片子会自动亮出「已在库」并给出跳转。

  【列表而不是卡片】这个栏目的用途是「回头检索」而不是「逛」：
  一行一把信息（封面 + 番号 + 标题 + 评分 + 发行 + 入库状态 + 操作），
  几十条时扫视成本低得多；想看详情点行还是同一套影片详情面板。
-->
<template>
  <div class="wish-panel">
    <!-- 头部：统计 + 筛选操作（标题由上方 tab 表达，不再重复） -->
    <div class="panel-head">
      <div class="head-left">
        <span v-if="!loading && items.length" class="head-stat ds-num">
          共 {{ items.length }} 部 · 已入库 {{ inLibraryCount }} 部 · 待找 {{ items.length - inLibraryCount }} 部
        </span>
        <span v-else-if="!loading && !errorText" class="head-stat">还没有收藏任何影片</span>
      </div>

      <div class="head-right">
        <el-radio-group v-model="filter" size="small">
          <el-radio-button value="all">全部</el-radio-button>
          <el-radio-button value="pending">未收录</el-radio-button>
          <el-radio-button value="owned">已入库</el-radio-button>
        </el-radio-group>
        <!-- 排序：维度 + 方向分开两个控件
             （合成一个「评分↓」下拉会把 6 个维度 × 2 个方向摊成 12 个选项，翻起来很累） -->
        <el-select v-model="sortKey" size="small" class="sort-sel">
          <el-option label="收藏时间" value="added" />
          <el-option label="评分" value="rating" />
          <el-option label="发行日期" value="release" />
          <el-option label="番号" value="vid" />
          <el-option label="标题" value="title" />
          <el-option label="时长" value="duration" />
        </el-select>
        <el-button
          size="small"
          class="sort-dir"
          :icon="sortDir === 'desc' ? SortDown : SortUp"
          :title="sortDir === 'desc' ? '当前倒序，点击切成正序' : '当前正序，点击切成倒序'"
          @click="sortDir = sortDir === 'desc' ? 'asc' : 'desc'">
          {{ sortDir === 'desc' ? '倒序' : '正序' }}
        </el-button>
        <el-input
          v-model="kw"
          size="small"
          clearable
          placeholder="番号 / 标题"
          class="kw-input"
          :prefix-icon="Search" />
        <el-button size="small" :icon="Refresh" :loading="loading" @click="load">
          刷新
        </el-button>
        <el-button
          v-if="items.length"
          size="small"
          :icon="Delete"
          title="清空整个清单"
          @click="onClear">
          清空
        </el-button>
      </div>
    </div>

    <!-- 三态块：错误提示条 / 骨架 / 空态 / 主体 -->
    <StateBlock
      :loading="loading"
      :error="errorText"
      :has-data="!!shown.length"
      :blocking="false"
      fill
      :empty-text="emptyText">
      <template #empty-icon>
        <el-icon :size="36"><Star /></el-icon>
      </template>

      <template #skeleton>
        <div class="wish-list">
          <div v-for="n in 6" :key="n" class="row ds-skeleton-card">
            <div class="sk-cover ds-skeleton"></div>
            <div class="sk-lines">
              <div class="ds-skeleton sk-line" style="width: 42%"></div>
              <div class="ds-skeleton sk-line" style="width: 78%"></div>
              <div class="ds-skeleton sk-line short" style="width: 30%"></div>
            </div>
          </div>
        </div>
      </template>

      <el-scrollbar class="panel-body">
        <div class="wish-list">
          <div
            v-for="(it, i) in shown"
            :key="keyOf(it)"
            class="row ds-enter"
            :class="{ owned: it.inLibrary }">
            <!-- 封面：本地已入库大图 → 远程主图 → 镜像；策展编号锚点压在左上 -->
            <div class="cover-box" @click="onOpenDetail(it)">
              <img class="ds-img-cover"
                v-if="coverSrc(it)"
                :src="coverSrc(it)"
                :alt="it.vid"
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="onCoverError(it)" />
              <div v-else class="cover-fallback ds-num">{{ it.vid || '—' }}</div>
              <span class="row-anchor ds-ed-num" aria-hidden="true">{{ String(i + 1).padStart(2, '0') }}</span>
              <span class="cover-hint ds-caption">
                <el-icon><View /></el-icon> 看详情
              </span>
            </div>

            <div class="row-main" @click="onOpenDetail(it)">
              <div class="line-1">
                <span class="vid ds-num">{{ it.vid || it.videoId || '—' }}</span>
                <el-tag v-if="it.inLibrary" size="small" type="success" effect="dark">已在库</el-tag>
                <el-tag v-else size="small" type="info" effect="plain">未收录</el-tag>
                <span v-if="it.rating" class="score ds-num">{{ it.rating.toFixed(2) }}</span>
              </div>

              <div class="title clamp-2" :title="it.title">{{ it.title || '（无标题）' }}</div>

              <div class="line-2 ds-num">
                <span v-if="it.releaseDate">{{ it.releaseDate }}</span>
                <span v-if="it.duration">{{ it.duration }} 分钟</span>
                <span v-if="it.maker" class="text-ellipsis">{{ it.maker }}</span>
                <span v-if="it.label">{{ it.label }}</span>
              </div>

              <div class="line-3">
                <span v-for="g in it.genres.slice(0, 4)" :key="g" class="chip">{{ g }}</span>
                <span v-if="it.cast.length" class="cast text-ellipsis">{{ it.cast.slice(0, 3).join(' / ') }}</span>
              </div>

              <div v-if="it.note" class="note">备注：{{ it.note }}</div>

              <div class="added ds-num">收藏于 {{ addedText(it) }}</div>
            </div>

            <div class="row-ops">
              <el-button
                size="small"
                :icon="View"
                title="查看影片详情"
                @click.stop="onOpenDetail(it)">
                详情
              </el-button>
              <el-button
                v-if="it.inLibrary"
                size="small"
                type="primary"
                :icon="Search"
                title="在本地库中查看"
                @click.stop="onSearchVid(it)">
                库中查看
              </el-button>
              <el-button
                size="small"
                :icon="EditPen"
                title="编辑备注"
                @click.stop="onEditNote(it)" />
              <el-button
                size="small"
                :icon="Link"
                title="在系统浏览器中打开详情页"
                @click.stop="openInBrowser(it.sourceUrl)" />
              <el-button
                size="small"
                type="danger"
                :icon="Delete"
                title="取消收藏"
                @click.stop="onRemove(it)" />
            </div>
          </div>
        </div>
      </el-scrollbar>
    </StateBlock>

    <!-- 影片详情（复用同一个详情面板，收藏状态在里面也能改） -->
    <VideoDetailPanel
      :visible="detailVisible"
      :item="detailItem"
      @close="detailVisible = false"
      @search-vid="vid => emit('searchVid', vid)"
      @wish-changed="load"
      @goto-actor="(...a) => emit('gotoActor', ...a)" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Refresh, Delete, Link, Search, Star, View, EditPen, SortDown, SortUp,
} from '@element-plus/icons-vue';
import VideoDetailPanel from '@/components/discover/VideoDetailPanel.vue';
import { useApi } from '@/composables/use-api';
import { runActionData } from '@/composables/use-async-action';
import { useImageFallbackGroup } from '@/composables/use-image-fallback';
import { openInBrowser } from '@/utils/open-external';
import { toFileUrl } from '@/utils/image.utils';
import StateBlock from '@/components/common/StateBlock.vue';
import type { VideoRankItem, WishItem } from '@/types';

const emit = defineEmits<{
  searchVid: [vid: string];
  gotoActor: [actorId: number, name: string];
}>();

const { api, hasApi } = useApi();

const loading = ref(false);
const errorText = ref('');
const items = ref<WishItem[]>([]);
const filter = ref<'all' | 'pending' | 'owned'>('all');
/** 排序维度；方向另有一个开关，两者相乘得到最终顺序 */
type SortKey = 'added' | 'rating' | 'release' | 'vid' | 'title' | 'duration';
const sortKey = ref<SortKey>('added');
const sortDir = ref<'desc' | 'asc'>('desc');
const kw = ref('');

/** 取出某个维度的排序值（统一成 number | string，便于比较与判空） */
function sortValue(it: WishItem, key: SortKey): number | string {
  switch (key) {
    case 'added': return it.addedAt || 0;
    case 'rating': return it.rating || 0;
    case 'duration': return it.duration || 0;
    case 'release': return it.releaseDate || '';
    case 'vid': return it.vid || '';
    case 'title': return it.title || '';
    default: return '';
  }
}

/**
 * 两个条目的先后：
 *  - **空值恒沉底**（未评分 / 无发行日期的一堆不该因为切了方向就抢占顶部）；
 *  - 文本用 localeCompare('ja')，否则中日文片名会按 UTF-16 码位排，读起来是乱的；
 *  - 同值时用番号兜底，保证顺序稳定（不然每次重排都可能微调位置）。
 */
function compareBy(a: WishItem, b: WishItem, key: SortKey, dir: 'desc' | 'asc'): number {
  const x = sortValue(a, key);
  const y = sortValue(b, key);
  const xe = x === '' || x === 0;
  const ye = y === '' || y === 0;
  if (xe || ye) {
    if (xe && ye) return String(a.vid || '').localeCompare(String(b.vid || ''), 'ja');
    return xe ? 1 : -1;
  }
  const r = typeof x === 'number' && typeof y === 'number'
    ? x - y
    : String(x).localeCompare(String(y), 'ja');
  return dir === 'desc' ? -r : r;
}

/** 封面降级：本地已入库 → 远程主图 → 镜像（与榜单卡片同一套顺序） */
const covers = useImageFallbackGroup<WishItem>((it) => [
  it.localCoverPath ? toFileUrl(it.localCoverPath) : '',
  it.coverUrl,
  it.coverFallbackUrl,
]);

const detailVisible = ref(false);
const detailItem = ref<VideoRankItem | null>(null);

const inLibraryCount = computed(() => items.value.filter(x => x.inLibrary).length);

/** 去重键：服务端按「番号宽松 / videoId」去重，这里保留同样的顺序，UI 与存储一致 */
function keyOf(it: WishItem): string {
  return it.vid ? `vid:${it.vid.toUpperCase().replace(/[\s\-_]/g, '')}` : `id:${it.videoId}`;
}

const shown = computed(() => {
  const k = kw.value.trim().toLowerCase();
  let list = items.value;
  if (filter.value === 'pending') list = list.filter(x => !x.inLibrary);
  else if (filter.value === 'owned') list = list.filter(x => x.inLibrary);
  if (k) {
    list = list.filter(x =>
      (x.vid || '').toLowerCase().includes(k)
      || (x.title || '').toLowerCase().includes(k)
      || (x.videoId || '').toLowerCase().includes(k));
  }
  const arr = [...list];
  arr.sort((a, b) => compareBy(a, b, sortKey.value, sortDir.value));
  return arr;
});

const emptyText = computed(() => {
  if (kw.value.trim()) return '没有匹配的收藏';
  if (filter.value === 'pending') return '收藏的影片都已入库了';
  if (filter.value === 'owned') return '还没有收藏的影片入库';
  return '还没有收藏任何影片 —— 在影片详情里点「收藏」加入这里';
});

function coverSrc(it: WishItem): string {
  return covers.srcOf(it);
}
function onCoverError(it: WishItem): void {
  covers.onError(it);
}

function addedText(it: WishItem): string {
  const d = new Date(Number(it.addedAt) || 0);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 收藏条目 → 详情面板要的 VideoRankItem 形状（两者番号/封面/详情地址语义一致） */
function toRankItem(it: WishItem): VideoRankItem {
  return {
    rank: 0,
    videoId: it.videoId,
    vid: it.vid,
    title: it.title,
    coverUrl: it.coverUrl,
    coverFallbackUrl: it.coverFallbackUrl,
    detailUrl: it.sourceUrl,
    inLibrary: it.inLibrary,
    dataId: it.dataId,
    localCoverPath: it.localCoverPath,
  };
}

function onOpenDetail(it: WishItem): void {
  detailItem.value = toRankItem(it);
  detailVisible.value = true;
}

function onSearchVid(it: WishItem): void {
  const vid = it.vid || it.videoId;
  if (!vid) return;
  detailVisible.value = false;
  emit('searchVid', vid);
}

async function load(): Promise<void> {
  if (!hasApi || !api?.discovery?.wishlistList) {
    errorText.value = '当前环境不支持意向收藏（缺少 discovery IPC）';
    return;
  }
  const data = await runActionData(() => api.discovery.wishlistList(), {
    silent: true,
    loading,
    onError: (msg) => { errorText.value = msg },
  });
  items.value = Array.isArray(data?.items) ? data!.items : [];
  covers.reset();
}

async function onRemove(it: WishItem): Promise<void> {
  const r = await runActionData(() => api.discovery.wishlistRemove({
    videoId: it.videoId, vid: it.vid,
  }), { label: '取消收藏' });
  if (r?.removed) {
    ElMessage.success(`已取消收藏：${it.vid || it.videoId}`);
    await load();
  }
}

async function onEditNote(it: WishItem): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt(
      `给「${it.vid}」写点备注（例如想看的理由、想找的版本）`, '编辑备注', {
        inputValue: it.note || '',
        inputPlaceholder: '留空即清除备注',
        inputType: 'textarea',
        confirmButtonText: '保存',
        cancelButtonText: '取消',
      });
    const r = await runActionData(() => api.discovery.wishlistNote({
      videoId: it.videoId, vid: it.vid, note: String(value ?? ''),
    }), { label: '保存备注' });
    if (r?.updated) await load();
  } catch { /* 用户取消：不做任何事 */ }
}

async function onClear(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `将清空 ${items.value.length} 条意向收藏（影片详情里的收藏状态会一并复位），此操作不可撤销。`,
      '清空意向收藏',
      { type: 'warning', confirmButtonText: '清空', cancelButtonText: '取消' });
  } catch { return; }
  const r = await runActionData(() => api.discovery.wishlistClear(), { success: false });
  if (r) ElMessage.success(`已清空 ${r.cleared} 条意向收藏`);
  await load();
}

// 详情面板里改了收藏状态 → 这里跟着刷新（ emits wish-changed 已接 ）
onMounted(() => { void load(); });
defineExpose({ load });
</script>

<style scoped>
.wish-panel {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--window-bg);
  color: var(--window-fg);
  container: wish / inline-size;
}

.panel-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
  flex-wrap: wrap;
}
.head-left {
  flex: 1 1 220px;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: var(--sp-3);
  flex-wrap: wrap;
}
.head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.head-right {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-shrink: 0;
}
.sort-sel { width: 104px; }
.kw-input { width: 168px; }

.panel-body { flex: 1 1 auto; min-height: 0; }
.panel-body :deep(.el-scrollbar__wrap) { padding: var(--sp-3) var(--sp-4) var(--sp-6); }

/* ===== 列表行 ===== */
.wish-list {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}
.row {
  position: relative;
  display: flex;
  align-items: stretch;
  gap: var(--sp-4);
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  background: var(--card-bg);
  transition: border-color var(--dur-base) var(--ease-standard),
              background var(--dur-base) var(--ease-standard),
              box-shadow var(--dur-base) var(--ease-standard),
              transform var(--dur-base) var(--ease-spring);
}
/* 策展式左侧渐显线：hover 时从顶部展开，比整块换底更克制 */
.row::before {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 2px;
  background: var(--el-color-primary);
  transform: scaleY(0);
  transform-origin: top;
  transition: transform var(--dur-base) var(--ease-smooth);
}
.row:hover {
  border-color: var(--cf-frame-hi);
  background: color-mix(in srgb, var(--el-color-primary) 4%, var(--card-bg));
  box-shadow: var(--elev-2);
  transform: translateX(2px);
}
.row:hover::before { transform: scaleY(1); }
.row.owned { border-left: 2px solid var(--el-color-success); }

.cover-box {
  position: relative;
  flex-shrink: 0;
  width: auto;
  height: 118px;
  border-radius: var(--r-sm);
  overflow: hidden;
  cursor: zoom-in;
  background: var(--sidebar-hover-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 0 0 3px var(--cf-mat), 0 0 0 4px var(--cf-frame);
  transition: box-shadow var(--dur-base) var(--ease-standard);
}
.row:hover .cover-box {
  box-shadow: 0 0 0 3px var(--cf-mat), 0 0 0 4px var(--cf-frame-hi);
}
/* 编号锚点压在封面左上 */
.row-anchor {
  position: absolute;
  top: -3px;
  left: 3px;
  z-index: 2;
  font-size: var(--fs-3xl);
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, .4));
}
/* 铺满父框的图片：下沉到 .ds-img-cover（design-system.css） */
.cover-fallback {
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  padding: 0 4px;
  text-align: center;
  word-break: break-all;
}
.cover-hint.ds-caption {
  inset: auto 3px 3px 3px;
  z-index: 3;
  gap: 4px;
}
.cover-box:hover .cover-hint.ds-caption { opacity: 1; transform: translateY(0); }

.row-main {
  flex: 1 1 auto;
  min-width: 0;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.line-1 {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}
.vid {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wider);
  color: var(--el-color-primary);
}
.score {
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 15px;
  color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 16%, transparent);
}
.title {
  font-size: var(--fs-base);
  line-height: var(--lh-snug);
  color: var(--window-fg);
}
.line-2 {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  min-width: 0;
}
.line-3 {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  flex-wrap: wrap;
}
.chip {
  flex-shrink: 0;
  padding: 0 var(--sp-2);
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 16px;
  color: var(--window-sub-fg);
  background: var(--sidebar-hover-bg);
  border: 1px solid var(--divider-color);
}
.cast { font-size: var(--fs-2xs); color: var(--window-muted-fg); min-width: 0; }
.note {
  font-size: var(--fs-xs);
  color: var(--window-sub-fg);
  padding: 2px var(--sp-2);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
  border-left: 2px solid var(--el-color-warning);
  word-break: break-word;
}
.added { margin-top: auto; font-size: var(--fs-2xs); color: var(--window-muted-fg); }

.row-ops {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: var(--sp-1);
}
.row-ops :deep(.el-button + .el-button) { margin-left: 0; }

/* 骨架：与真实行同构（84×118 封面 + 三行文本） */
.sk-cover { width: 84px; height: 118px; border-radius: var(--r-sm); flex-shrink: 0; }
.sk-lines {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  justify-content: center;
}
.sk-line { height: 14px; border-radius: var(--r-sm); }
.sk-line.short { height: 11px; }

.row.ds-skeleton-card {
  display: flex;
  gap: var(--sp-3);
  padding: var(--sp-3);
}

/* ===== 响应式（容器查询） ===== */
@container wish (max-width: 900px) {
  .head-right { flex-wrap: wrap; }
  .kw-input { width: 132px; }
}
@container wish (max-width: 720px) {
  .row { flex-wrap: wrap; }
  .row-ops {
    flex-direction: row;
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
