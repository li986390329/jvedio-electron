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
                <img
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
                  <el-tag v-if="loading" size="small" type="info" effect="plain">获取中…</el-tag>
                  <el-tag v-else-if="payload?.stale" size="small" type="warning" effect="plain">旧缓存</el-tag>
                  <el-tag v-else-if="payload?.fromCache" size="small" effect="plain">缓存</el-tag>
                  <el-tag v-else-if="payload" size="small" type="success" effect="plain">实时</el-tag>
                  <el-tag v-if="actor?.inLibrary" size="small" type="success" effect="dark">已收藏</el-tag>
                </div>
                <div class="sub">
                  <span v-if="payload?.title">{{ payload.title }}</span>
                  <span v-if="payload?.fetchedAtText" class="dot">· 获取于 {{ payload.fetchedAtText }}</span>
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
              共 {{ payload.list.length }} 部
              <template v-if="libraryCount">· 本地已收录 {{ libraryCount }} 部</template>
            </span>

            <div class="pager">
              <button class="pg" :disabled="page <= 1" title="上一页" @click="goPage(page - 1)">
                <el-icon><ArrowLeft /></el-icon>
              </button>
              <span class="pg-num ds-num">
                {{ payload.page || 1 }}<template v-if="payload.pageCount"> / {{ payload.pageCount }}</template>
              </span>
              <button
                class="pg"
                :disabled="!!payload.pageCount && page >= payload.pageCount"
                title="下一页"
                @click="goPage(page + 1)">
                <el-icon><ArrowRight /></el-icon>
              </button>
            </div>
          </div>

          <!-- ===== 主体 ===== -->
          <el-scrollbar class="aw-body">
            <div v-if="errorText && payload" class="aw-note">
              <el-icon><InfoFilled /></el-icon>
              <span>{{ errorText }}</span>
            </div>

            <div v-if="errorText && !payload" class="aw-error">
              <el-icon><WarningFilled /></el-icon>
              <div>
                <p>{{ errorText }}</p>
                <el-button size="small" :icon="Link" @click="openSource">改为浏览器打开</el-button>
              </div>
            </div>

            <div v-if="loading && !payload" class="grid">
              <div v-for="n in 12" :key="n" class="card skeleton">
                <div class="ph-img ds-skeleton"></div>
                <div class="ph-line ds-skeleton"></div>
              </div>
            </div>

            <div v-else-if="payload && payload.list.length" class="grid">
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

                  <span v-if="item.inLibrary" class="owned-flag">已在库</span>
                  <span class="cover-hint">查看详情</span>
                </div>
                <div class="vid text-ellipsis">{{ item.vid }}</div>
                <div class="title clamp-2">{{ item.title }}</div>
              </div>
            </div>

            <div v-else-if="!loading" class="empty">
              <el-icon :size="34"><Film /></el-icon>
              <p>没有解析到作品，点击「刷新」重试或改用浏览器打开</p>
            </div>

            <p v-if="payload?.sourceUrl" class="aw-foot">来源：{{ payload.sourceUrl }}</p>
          </el-scrollbar>
        </aside>

        <!-- 作品 → 影片详情（与高评价共用同一套面板） -->
        <VideoDetailPanel
          :visible="detailVisible"
          :item="detailItem"
          @close="detailVisible = false"
          @search-vid="vid => emit('searchVid', vid)" />
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Refresh, Link, Close, Search, Film, WarningFilled, InfoFilled, ArrowLeft, ArrowRight,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { pickImage } from '@/utils/image.utils';
import VideoDetailPanel from './VideoDetailPanel.vue';
import type {
  ActorRankItem, ActorWorksMode, ActorWorksPayload, VideoRankItem,
} from '@/types';

const props = defineProps<{ visible: boolean; actor?: ActorRankItem | null }>();
const emit = defineEmits<{ close: []; searchActor: [name: string]; searchVid: [vid: string] }>();

const { api, hasApi } = useApi();

const loading = ref(false);
const payload = ref<ActorWorksPayload | null>(null);
const errorText = ref('');
const mode = ref<ActorWorksMode>('comments');
const page = ref(1);
/** 封面降级：key=videoId/vid，1=主图挂了试镜像，2=放弃 */
const broken = ref<Record<string, number>>({});
const avatarBroken = ref(false);

const actorName = computed(() => payload.value?.actorName || props.actor?.name || '');
const modes = computed(() => payload.value?.modes || []);
const libraryCount = computed(() => (payload.value?.list || []).filter(x => x.inLibrary).length);

/* ---------- 演员头像：本地优先（与排行榜卡片一致） ---------- */
const avatarSrc = computed<string>(() => {
  const a = props.actor;
  if (!a) return '';
  if (a.localAvatarPath && !avatarBroken.value) return pickImage(a.localAvatarPath, '');
  return avatarBroken.value ? '' : (a.avatarUrl || '');
});
function onAvatarError(): void {
  const a = props.actor;
  if (a?.localAvatarPath && !avatarBroken.value) avatarBroken.value = true;
  else avatarBroken.value = true;
}

/* ---------- 作品封面：本地大图 → 远程主图 → onerror 镜像 ---------- */
function coverSrc(item: VideoRankItem): string {
  const key = item.videoId || item.vid;
  const lv = broken.value[key] || 0;
  if (item.localCoverPath) return pickImage(item.localCoverPath, '');
  if (lv === 0) return item.coverUrl || item.coverFallbackUrl || '';
  if (lv === 1) return item.coverFallbackUrl || '';
  return '';
}
function onCoverError(item: VideoRankItem): void {
  const key = item.videoId || item.vid;
  const cur = broken.value[key] || 0;
  if (cur < 2) broken.value = { ...broken.value, [key]: cur + 1 };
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
async function load(force = false): Promise<void> {
  const a = props.actor;
  if (!a) return;
  if (!hasApi || !api?.discovery?.actorWorks) {
    errorText.value = '当前环境不支持在线作品页（缺少 discovery IPC）';
    return;
  }
  loading.value = true;
  errorText.value = '';
  if (force || !payload.value) payload.value = null;
  try {
    const r = await api.discovery.actorWorks({
      starId: a.starId || '',
      url: a.starUrl || '',
      name: a.name || '',
      mode: mode.value,
      page: page.value,
      force,
    });
    if (r?.ok && r.data) {
      payload.value = r.data;
      broken.value = {};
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
  }
}

function onModeChange(): void {
  page.value = 1;
  void load(false);
}
function goPage(p: number): void {
  const next = Math.max(1, p);
  if (next === page.value) return;
  page.value = next;
  void load(false);
}

function onSearchActor(): void {
  const n = actorName.value;
  if (!n) return;
  emit('searchActor', n);
  close();
}

function openSource(): void {
  const url = payload.value?.sourceUrl || props.actor?.starUrl;
  if (!url) return;
  if (hasApi && api?.videoOps?.openWeb) void api.videoOps.openWeb(url);
  else window.open(url, '_blank');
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
  avatarBroken.value = false;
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
.ava img { width: 100%; height: 100%; object-fit: cover; display: block; }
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
.cover-box img { width: 100%; height: 100%; object-fit: cover; display: block; }
.cover-fallback {
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  padding: 0 var(--sp-2);
  text-align: center;
  word-break: break-all;
}
.owned-flag {
  position: absolute;
  top: 0;
  right: 0;
  padding: 0 5px;
  font-size: var(--fs-2xs);
  line-height: 15px;
  border-radius: 0 0 0 var(--r-sm);
  background: rgba(103, 194, 58, .92);
  color: #fff;
}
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

.aw-note {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-bottom: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-sm);
  font-size: var(--fs-xs);
  color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
}

.aw-error {
  display: flex;
  gap: var(--sp-3);
  padding: var(--sp-4);
  border-radius: var(--r-md);
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 40%, transparent);
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
  color: var(--fg-warning);
}
.aw-error p { margin: 0 0 var(--sp-2); font-size: var(--fs-sm); }

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  padding: var(--sp-6) 0;
  color: var(--window-muted-fg);
  font-size: var(--fs-sm);
}
.empty p { margin: 0; }

.aw-foot {
  margin: var(--sp-5) 0 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
  text-align: right;
  word-break: break-all;
}

/* 骨架 */
.skeleton { cursor: default; }
.skeleton:hover { transform: none; }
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
