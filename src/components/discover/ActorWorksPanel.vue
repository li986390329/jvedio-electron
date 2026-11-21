<!--
  发现栏目 · 演员作品页（应用内查看）
  背景：演员排行榜此前点卡片只能「在本地库里搜该演员」，而站点上本来就有
  /cn/vl_star.php?s=<starId> 的作品清单页 —— 本地没有的片子就永远看不到。

  现在：榜单卡片上的「全部作品」打开本面板，抓取并解析作品页（format 见仓库根
  actorVideo.html），点卡片再打开 VideoDetailPanel，与「高评价 / 新发行」共用一套详情。

  结构（Teleport 到 body 的右侧抽屉）：
    - 头部：演员名 / 星级 ID / 状态标记 / 操作（本地库检索、刷新、浏览器打开、关闭）
    - 工具条：筛选模式（有评论的影片 / 所有的影片）+ 分页
    - 主体：作品网格（封面三级降级 + 「已在库」角标）
    - 点击卡片 → VideoDetailPanel（应用内详情，与高评价一致）

  与 VideoDetailPanel 同样的硬约束：浮层必须从 --titlebar-height 下方开始，
  否则头部操作按钮会被无边框窗的自定义标题栏（z-index 3000）压住。
-->
<template>
  <Teleport to="body">
    <Transition name="aw">
      <div v-if="visible" class="aw-root">
        <div class="aw-mask" @click="close" />

        <aside class="aw-panel" role="dialog" aria-modal="true" aria-label="演员作品">
          <!-- ===== 头部 ===== -->
          <header class="aw-head">
            <div class="actor">
              <div class="ava">
                <img class="ds-img-cover"
                  v-if="avatarSrc"
                  :src="avatarSrc"
                  :alt="actorName"
                  referrerpolicy="no-referrer"
                  @error="onAvatarError" />
                <span v-else class="ava-ph">{{ Array.from(actorName || '?')[0] }}</span>
              </div>
              <div class="actor-txt">
                <div class="line">
                  <span class="name">{{ actorName || '演员作品' }}</span>
                  <FetchStateTag :loading="loading" :payload="payload" />
                  <!-- 文案必须是「已收录」：这里表达的是「本地演员库有这个人」，
                       与影片详情头部那个「加入意向收藏」按钮是两回事，
                       共用「已收藏」三个字会让人以为自己收藏过这位演员。 -->
                  <el-tag v-if="actor?.inLibrary" size="small" type="success" effect="dark">已收录</el-tag>
                  <el-tag v-else size="small" type="info" effect="plain">未收录</el-tag>
                </div>
                <div class="sub">
                  <span v-if="payload?.title">{{ payload.title }}</span>
                  <span v-if="payload?.fetchedAtText" class="dot">· 获取于 {{ formatFetchAt(payload.fetchedAt || payload.fetchedAtText) }}</span>
                </div>
              </div>
            </div>

            <div class="head-ops">
              <el-button
                size="small"
                type="primary"
                :icon="Search"
                title="在本地库中检索该演员的作品"
                @click="onSearchActor">
                本地库检索
              </el-button>
              <!-- 演员已收录时给「打开档案」：影片详情里的演员项走的是同一个入口 -->
              <el-button
                v-if="actor?.actorId"
                size="small"
                :icon="User"
                title="打开演员列表页并选中该演员"
                @click="onOpenActorProfile">
                演员档案
              </el-button>
              <el-button size="small" :icon="Refresh" :loading="loading" @click="() => load(true)">
                刷新
              </el-button>
              <el-button
                size="small"
                :icon="Link"
                title="在系统浏览器中打开作品页"
                @click="openSource">
                浏览器打开
              </el-button>
              <button class="icon-btn" title="关闭（Esc）" @click="close">
                <el-icon><Close /></el-icon>
              </button>
            </div>
          </header>

          <!-- ===== 工具条：模式 + 分页 ===== -->
          <div v-if="payload" class="aw-bar">
            <el-radio-group
              v-if="modes.length > 1"
              v-model="mode"
              size="small"
              @change="onModeChange">
              <el-radio-button v-for="m in modes" :key="m.value" :value="m.value">
                {{ m.label }}
              </el-radio-button>
            </el-radio-group>

            <span class="count ds-num">
              共 {{ items.length }} 部
              <template v-if="libraryCount">· 本地已收录 {{ libraryCount }} 部</template>
            </span>

            <!-- 进度：已加载 X / 共 Y 页（无限滚动，不再需要上一页/下一页） -->
            <span v-if="payload.pageCount" class="ds-num">{{ payload.page || 1 }} / {{ payload.pageCount }} 页</span>
          </div>

          <!-- ===== 主体 ===== -->
          <el-scrollbar ref="awScrollRef" class="aw-body" @scroll="onListScroll">
            <!-- 三态块：错误块 / 提示条 / 骨架 / 空态 / 主体，判据统一走 view-state.ts -->
            <StateBlock
              :loading="loading"
            loading-text="正在获取演员作品列表…"
              :error="errorText"
              :has-data="items.length > 0"
              empty-text="没有解析到作品，点击「刷新」重试或改用浏览器打开">
              <template #error-action>
                <el-button size="small" :icon="Link" @click="openSource">改为浏览器打开</el-button>
              </template>
              <template #empty-icon>
                <el-icon :size="34"><Film /></el-icon>
              </template>
              <template #skeleton>
                <div class="grid">
                  <div v-for="n in 12" :key="n" class="card ds-skeleton-card">
                    <div class="ph-img ds-skeleton"></div>
                    <div class="ph-line ds-skeleton"></div>
                  </div>
                </div>
              </template>

              <div class="grid">
                <div
                  v-for="(item, i) in items"
                  :key="item.videoId || item.vid"
                  class="card ds-enter"
                  :class="{ owned: item.inLibrary }"
                  :title="item.title"
                  @click="onPick(item)">
                  <div class="cover-box">
                    <img class="ds-img-cover"
                      v-if="coverSrc(item)"
                      :src="coverSrc(item)"
                      :alt="item.vid"
                      loading="lazy"
                      referrerpolicy="no-referrer"
                      @error="onCoverError(item)" />
                    <div v-else class="cover-fallback">{{ item.vid || '—' }}</div>

                    <!-- 角标竖排挂右上：底部要留给悬停提示条，两枚角标横排会撞车 -->
                    <div class="flags">
                      <span v-if="item.wished" class="wish-flag" title="已加入意向收藏（发现 → 意向收藏可查看）">已收藏</span>
                      <span v-if="item.inLibrary" class="owned-flag" title="本地库已收录该番号">已在库</span>
                    </div>
                    <span class="cover-hint">查看详情</span>
                  </div>
                  <div class="vid text-ellipsis">{{ item.vid }}</div>
                  <div class="title clamp-2">{{ item.title }}</div>
                </div>
              </div>
            </StateBlock>

            <p v-if="payload?.sourceUrl" class="aw-foot">来源：{{ payload.sourceUrl }}</p>
          </el-scrollbar>
        </aside>

        <!-- 作品 → 影片详情（与高评价共用同一套面板） -->
        <VideoDetailPanel
          :visible="detailVisible"
          :item="detailItem"
          @close="detailVisible = false"
          @search-vid="vid => emit('searchVid', vid)"
          @goto-actor="(...a) => emit('gotoActor', ...a)" />
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Refresh, Link, Close, Search, Film, User,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { useImageFallback, useImageFallbackGroup } from '@/composables/use-image-fallback';
import { openInBrowser } from '@/utils/open-external';
import { pickImage } from '@/utils/image.utils';
import { formatFetchAt } from '@/utils/format';
import StateBlock from '@/components/common/StateBlock.vue';
import VideoDetailPanel from './VideoDetailPanel.vue';
import FetchStateTag from './FetchStateTag.vue';
import type {
  ActorRankItem, ActorWorksMode, ActorWorksPayload, VideoRankItem,
} from '@/types';

const props = defineProps<{ visible: boolean; actor?: ActorRankItem | null }>();
const emit = defineEmits<{
  close: [];
  searchActor: [name: string];
  searchVid: [vid: string];
  gotoActor: [actorId: number, name: string];
}>();

const { api, hasApi } = useApi();

const loading = ref(false);
const payload = ref<ActorWorksPayload | null>(null);
const errorText = ref('');
const mode = ref<ActorWorksMode>('comments');
const page = ref(1);
const actorName = computed(() => payload.value?.actorName || props.actor?.name || '');
const modes = computed(() => payload.value?.modes || []);
const libraryCount = computed(() => items.value.filter(x => x.inLibrary).length);
/** 无限滚动：已累积的作品（跨页追加，按 videoId 去重） */
const items = ref<VideoRankItem[]>([]);
/** 列表滚动容器（ElScrollbar 实例，wrapRef 提供真实滚动尺寸） */
const awScrollRef = ref<any>(null);
const loadingMore = ref(false);
const hasMore = computed(() => (payload.value?.page || 1) < (payload.value?.pageCount || 1));

/* ---------- 演员头像：本地优先（与排行榜卡片一致） ---------- */
/**
 * 以前这里有个分支写出来两个分支干同一件事（`avatarBroken = true`），
 * 且切换演员时不重置 —— 上一个演员头像挂了，下一个演员的本地头像也被判失效。
 * 现在候选链换了数据会自动回到第 0 级。
 */
const avatar = useImageFallback(() => {
  const a = props.actor;
  if (!a) return [];
  return [a.localAvatarPath ? pickImage(a.localAvatarPath, '') : '', a.avatarUrl];
});
const avatarSrc = computed<string>(() => avatar.src.value);

function onAvatarError(): void {
  avatar.onError();
}

/* ---------- 作品封面：本地大图 → 远程主图 → onerror 镜像 ---------- */
const covers = useImageFallbackGroup<VideoRankItem>((item) => [
  item.localCoverPath ? pickImage(item.localCoverPath, '') : '',
  item.coverUrl,
  item.coverFallbackUrl,
]);

function coverSrc(item: VideoRankItem): string {
  return covers.srcOf(item);
}
function onCoverError(item: VideoRankItem): void {
  covers.onError(item);
}

/* ---------- 详情面板 ---------- */
const detailVisible = ref(false);
const detailItem = ref<VideoRankItem | null>(null);

function onPick(item: VideoRankItem): void {
  if (!item?.videoId && !item?.detailUrl) return;
  detailItem.value = item;
  detailVisible.value = true;
}

/* ---------- 加载 ---------- */
async function load(force = false, page = 1): Promise<void> {
  const a = props.actor;
  if (!a) return;
  if (!hasApi || !api?.discovery?.actorWorks) {
    errorText.value = '当前环境不支持在线作品页（缺少 discovery IPC）';
    return;
  }
  loading.value = true;
  errorText.value = '';
  if (!payload.value) payload.value = null; // 仅首次无数据时清空；强制刷新时保留旧内容避免闪烁（DISC-3）
  try {
    const r = await api.discovery.actorWorks({
      starId: a.starId || '',
      url: a.starUrl || '',
      name: a.name || '',
      mode: mode.value,
      page,
      force,
    });
    if (r?.ok && r.data) {
      payload.value = r.data;
      const list = (r.data.list || []) as VideoRankItem[];
      if (page > 1) {
        // 无限滚动追加：按 videoId 去重
        const seen = new Set(items.value.map(x => x.videoId));
        for (const it of list) if (!seen.has(it.videoId)) items.value.push(it);
      } else {
        items.value = list;
        covers.reset();
      }
      if (r.data.stale) {
        errorText.value = `重新获取失败，当前展示上次缓存内容：${r.data.error || '网络错误'}`;
      }
    } else {
      errorText.value = r?.error || '获取演员作品失败';
    }
  } catch (e: any) {
    errorText.value = e?.message || String(e);
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

function onModeChange(): void {
  page.value = 1;
  items.value = [];
  void load(false, 1);
}
/** 列表滚动到底（余量 400px）→ 追加下一页（无限滚动，不再需要点上一页/下一页） */
function onListScroll(): void {
  if (loading.value || loadingMore.value || !hasMore.value) return;
  // ElScrollbar 的 @scroll 只带 scrollTop/scrollLeft —— 真实尺寸要从 wrapRef 读
  const wrap = (awScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (!wrap) return;
  if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 400) {
    const next = (payload.value?.page || 1) + 1;
    page.value = next;
    void load(false, next); // 显式传页码（不传=默认抓第 1 页，等于永远刷第一页）
  }
}

function onSearchActor(): void {
  const n = actorName.value;
  if (!n) return;
  emit('searchActor', n);
  close();
}

/** 打开演员列表页并选中：与影片详情里点「已收录演员」是同一个入口 */
function onOpenActorProfile(): void {
  const id = Number(props.actor?.actorId || 0);
  if (!id) { ElMessage.info('本地演员库未收录该演员'); return; }
  emit('gotoActor', id, actorName.value);
  close();
}

function openSource(): void {
  const url = payload.value?.sourceUrl || props.actor?.starUrl;
  if (!url) return;
  openInBrowser(url);
}

function close(): void {
  detailVisible.value = false;
  emit('close');
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') close();
}

watch(() => props.visible, v => {
  if (v) {
    window.addEventListener('keydown', onKey);
    void load(false);
  } else {
    window.removeEventListener('keydown', onKey);
    detailVisible.value = false;
  }
});

// 换演员（榜单里点另一位）→ 重置状态后重新加载
watch(() => props.actor?.starId || props.actor?.name, () => {
  if (!props.visible) return;
  page.value = 1;
  mode.value = 'comments';
  void load(false);
});

onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

defineExpose({ load });
</script>

<style scoped>
/* ===== 浮层骨架 ===== */
.aw-root {
  position: fixed;
  /* 与详情面板同理：避开 z-index 3000 的自定义标题栏 */
  top: var(--titlebar-height, 30px);
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 2200;
  display: flex;
  justify-content: flex-end;
}
.aw-mask {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, .45);
}
html:not(.dark) .aw-mask {
  background: rgba(20, 24, 31, .32);
  backdrop-filter: blur(2px);
}

.aw-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(1080px, 96vw);
  height: 100%;
  background: var(--window-bg);
  color: var(--window-fg);
  border-left: 1px solid var(--divider-color);
  box-shadow: var(--elev-3);
  container: aw / inline-size;
}

.aw-enter-active, .aw-leave-active { transition: opacity var(--dur-base) var(--ease-standard); }
.aw-enter-active .aw-panel, .aw-leave-active .aw-panel {
  transition: transform var(--dur-slow) var(--ease-decelerate);
}
.aw-enter-from, .aw-leave-to { opacity: 0; }
.aw-enter-from .aw-panel, .aw-leave-to .aw-panel { transform: translateX(28px); }

/* ===== 头部 ===== */
.aw-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.actor { display: flex; align-items: center; gap: var(--sp-3); flex: 1; min-width: 0; }
.ava {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border-radius: var(--r-full);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex;
  align-items: center;
  justify-content: center;
}
/* 铺满父框的图片：下沉到 .ds-img-cover（design-system.css） */
.ava-ph { font-size: var(--fs-lg); font-weight: var(--fw-bold); color: var(--window-muted-fg); }
.actor-txt { min-width: 0; }
.actor-txt .line { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.actor-txt .name {
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--window-fg);
}
.actor-txt .sub {
  margin-top: 2px;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.actor-txt .sub .dot { margin-left: 4px; }

.head-ops { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--window-muted-fg);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard),
              color var(--dur-fast) var(--ease-standard);
}
.icon-btn:hover {
  color: var(--window-fg);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.icon-btn:hover .el-icon { transform: rotate(90deg); }
.icon-btn .el-icon { transition: transform var(--dur-base) var(--ease-spring); }

/* ===== 工具条 ===== */
.aw-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
}
.count { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.pager { margin-left: auto; display: flex; align-items: center; gap: var(--sp-2); }
.pg {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--window-sub-fg);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.pg:hover:not(:disabled) {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 8%, transparent);
}
.pg:disabled { opacity: .38; cursor: not-allowed; }
.pg-num { font-size: var(--fs-xs); color: var(--window-sub-fg); }

/* ===== 主体 ===== */
.aw-body { flex: 1 1 auto; min-height: 0; }
.aw-body :deep(.el-scrollbar__wrap) { padding: var(--sp-4) var(--sp-4) var(--sp-6); }

/* 无限滚动：底部追加中提示 */
.aw-load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  padding: var(--sp-3) 0;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.aw-load-spin {
  width: 14px;
  height: 14px;
  border-radius: var(--r-full);
  border: 2px solid color-mix(in srgb, var(--el-color-primary) 25%, transparent);
  border-top-color: var(--el-color-primary);
  animation: aw-spin .8s linear infinite;
}
@keyframes aw-spin { to { transform: rotate(360deg); } }

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  gap: var(--sp-3);
}

.card {
  cursor: pointer;
  border-radius: var(--r-md);
  transition: transform var(--dur-fast) var(--ease-spring);
}
.card:hover { transform: translateY(-3px); }
.cover-box {
  position: relative;
  width: 100%;
  aspect-ratio: 147 / 200;
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  border: 1px solid var(--divider-color);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: border-color var(--dur-fast) var(--ease-standard),
              box-shadow var(--dur-fast) var(--ease-standard);
}
.card:hover .cover-box {
  border-color: var(--el-color-primary-light-5);
  box-shadow: var(--elev-2);
}
/* 铺满父框的图片：下沉到 .ds-img-cover（design-system.css） */
.cover-fallback {
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  padding: 0 var(--sp-2);
  text-align: center;
  word-break: break-all;
}
/* 两枚角标竖排挂右上：底部让给悬停提示条，同时出现时也不会叠在一起 */
.flags {
  position: absolute;
  top: 0;
  right: 0;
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
.owned-flag { background: rgba(103, 194, 58, .92); }
.wish-flag { background: rgba(230, 162, 60, .92); }
.cover-hint {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 3px 0;
  font-size: var(--fs-2xs);
  text-align: center;
  color: #fff;
  background: rgba(0, 0, 0, .55);
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.card:hover .cover-hint { opacity: 1; }

.vid {
  margin-top: var(--sp-2);
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--window-fg);
}
.title {
  margin-top: 2px;
  font-size: var(--fs-xs);
  line-height: var(--lh-snug);
  color: var(--window-muted-fg);
}

/* 提示条 / 错误块 / 空态：统一走 design-system 的 .ds-note / .ds-error / .ds-empty */
.aw-body :deep(.ds-note) { margin-bottom: var(--sp-3); }

.aw-foot {
  margin: var(--sp-5) 0 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
  text-align: right;
  word-break: break-all;
}

/* 骨架：卡片外形的 hover 屏蔽由 .ds-skeleton-card 统一负责，这里只留几何 */
.ph-img {
  width: 100%;
  aspect-ratio: 147 / 200;
  border-radius: var(--r-md);
  background: var(--sidebar-hover-bg);
}
.ph-line {
  height: 12px;
  width: 70%;
  margin: var(--sp-2) 0 0;
  border-radius: var(--r-sm);
  background: var(--sidebar-hover-bg);
}

/* ===== 响应式 ===== */
@container aw (max-width: 760px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(126px, 1fr)); }
}
@container aw (max-width: 620px) {
  .aw-bar { flex-wrap: wrap; }
  .head-ops :deep(.el-button span) { display: none; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); }
}
</style>
