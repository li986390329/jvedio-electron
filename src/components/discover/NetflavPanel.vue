<!--
  NetflavPanel.vue - Netflav 浏览（发现栏同级）
  ------------------------------------------------------------
  【UI】与发现页同构，不再自绘一套：
    .ds-view-root 根容器 + 具名容器 / .panel-head 工具栏 /
    StateBlock 三态 / .grid + .card 网格（147:200 封面）/ .pager。
  四个栏目（推荐给你 / 热门女优 / 年度精选 / 其他影片）由顶栏 TabBar 切换，
  本面板按 props.kind 渲染，不再自绘一层栏目导航；年度内的片单/有码/中文保留下钻。
  数据：discovery_netflav_cache 7 天本地优先（仅主动刷新重抓）；封面走主进程代理落盘。
  卡片：点击整卡弹影片详情；番号 chip 点击复制；年度片单封面点开大图灯箱（.stop 不进片单）。
-->
<template>
  <div class="nf-panel ds-view-root">
    <!-- 栏目切换由顶栏 TabBar 承担（侧栏每个栏目已开成独立 tab），本面板按 props.kind 渲染 -->
    <!-- 面板工具栏：标题 / 获取时间 / 数量 + 二级筛选 / 刷新 -->
    <div class="panel-head" v-if="!showingYear">
      <div class="head-left">
        <el-button
          v-if="showingActressFilms || showingPlaylistFilms"
          link size="small" :icon="ArrowLeft"
          @click="showingPlaylistFilms ? backToYear() : backToActress()">返回</el-button>
        <span class="panel-title">{{ panelTitle }}</span>
        <span v-if="localTip" class="fetch-time">获取于 {{ localTip }}</span>
        <span v-if="homeRevalidating" class="nf-revalidating ds-num">后台更新中…</span>
        <span v-else-if="homeStaleError" class="nf-stale ds-num" :title="homeStaleError">更新失败 · 显示旧数据</span>
        <span v-if="!loading && displayCount" class="head-stat ds-num">共 {{ displayCount }} 条</span>
        <span v-if="showingActresses && avatarProgress.total" class="avatar-progress">
          <span class="ds-num">头像 {{ avatarProgress.done }}/{{ avatarProgress.total }}</span>
          <span class="avatar-progress-track"><i :style="{ width: avatarProgress.pct + '%' }"></i></span>
        </span>
      </div>
      <div class="head-right">
        <el-radio-group v-if="activeTab === 'others'" v-model="catSel" size="small">
          <el-radio-button v-for="c in CATS" :key="c.key" :value="c.key">{{ c.label }}</el-radio-button>
        </el-radio-group>
        <el-button size="small" :icon="Refresh" :loading="loading" @click="refreshCurrent">刷新</el-button>
      </div>
    </div>

    <!-- 年度精選：子 tab 导航常驻（不受数据态影响）——空态/加载/错误都在视图区内联展示 -->
    <el-scrollbar v-if="showingYear" class="panel-body">
      <div class="nf-year-bar">
        <el-select
          v-model="yearSel" size="small" class="nf-year-sel"
          placeholder="年份" :disabled="loading">
          <el-option v-for="y in years" :key="y" :label="y" :value="y" />
        </el-select>
        <div class="nf-pills">
          <button
            v-for="v in yearViews" :key="v.key"
            type="button" class="nf-pill"
            :class="{ active: yearView === v.key }"
            @click="yearView = v.key">
            {{ v.label }}<span class="nf-pill-count ds-num">{{ v.count }}</span>
          </button>
        </div>
        <div class="nf-bar-spacer" />
        <span v-if="localTip" class="fetch-time ds-num">获取于 {{ localTip }}</span>
        <span v-if="loading" class="nf-bar-loading ds-num">加载中…</span>
        <span v-else-if="homeRevalidating" class="nf-bar-loading ds-num">后台更新中…</span>
        <span v-else-if="homeStaleError" class="nf-bar-loading ds-num" :title="homeStaleError">更新失败 · 显示旧数据</span>
        <el-button size="small" :icon="Refresh" circle :loading="loading" title="刷新" @click="refreshCurrent" />
      </div>

      <template v-if="yearData">
        <!-- 片单：一行一片单（站点原样式）——头部片单码 + 「前往片单」按钮，封面网格展示全部 -->
        <template v-if="yearView === 'playlist'">
          <div v-if="yearData.playlists.length" class="nf-playlist-list">
            <div
              v-for="p in yearPlaylists"
              :key="p.code"
              class="nf-playlist-row ds-enter"
              :title="`前往片单 ${p.code}`"
              @click="openPlaylist(p)">
              <div class="pl-row-head">
                <span class="pl-code ds-num">{{ p.code }}</span>
                <button type="button" class="pl-go" @click.stop="openPlaylist(p)">前往片单 →</button>
              </div>
              <!-- 【滚轮+拖拽】悬浮条上 deltaY→横向滚动（边缘放行页面滚动）；按住拖动 scrollLeft；
                   拖拽产生的 click 在 capture 阶段拦截，防误开片单/大图 -->
              <div
                class="pl-strip"
                @scroll.passive="onStripScroll(p, $event)"
                @wheel="onStripWheel(p, $event)"
                @mousedown="onStripMouseDown(p, $event)"
                @click.capture="onStripClickCapture">
                <!-- 【占位满宽】全部槽位都渲染（滚动条长度真实反映图片总数）；
                     【渲染门槛 = imageSrc 唯一判定】已本地化的图无条件立即显示——
                     可视窗口（visibleCount）只决定「是否排队下载」，不扣住渲染；
                     否则换键/跨年后已缓存图会被窗口计数扣成 pending 空槽（用户实测痛点） -->
                <div
                  v-for="(c, ci) in p.covers"
                  :key="ci"
                  class="pl-slot"
                  :class="{
                    'is-previewable': !!imageSrc[plKey(p, ci)],
                    'is-pending': !imageSrc[plKey(p, ci)] && ci >= visibleCountOf(p),
                  }"
                  :title="!imageSrc[plKey(p, ci)] ? (ci >= visibleCountOf(p) ? '横向滚动加载此图' : '封面加载中') : '点击查看大图'"
                  @click.stop="openCoverPreview(p, ci)">
                  <img
                    v-if="imageSrc[plKey(p, ci)]"
                    :src="imageSrc[plKey(p, ci)]"
                    class="ds-img-cover"
                    loading="lazy"
                decoding="async" referrerpolicy="no-referrer"
                    @error="onImgFail(plKey(p, ci))" />
                  <div v-else-if="ci < visibleCountOf(p)" class="pl-slot-ph ds-skeleton"></div>
                </div>
              </div>
            </div>
          </div>
          <div v-else class="nf-year-blank">该年度未解析到片单数据，点击「刷新」重试</div>
          <!-- 片单总量少（站点每页 10~11 个），分页已移除：全部一次渲染 -->
        </template>

        <!-- 有码 / 中文：影片网格（点击弹详情），各自分页 -->
        <template v-else>
          <div v-if="(yearView === 'censored' ? yearCensored : yearChineseSub).length" class="grid">
            <div
              v-for="(m, i) in (yearView === 'censored' ? visibleYearCensored : visibleYearChineseSub)"
              :key="m.videoId + i"
              class="card ds-enter"
              :title="`点击查看详情：${m.title}`"
              @click="openDetail(m)">
              <div class="cover-box">
                <img
                  v-if="imageSrc[m.videoId]"
                  :src="imageSrc[m.videoId]"
                  class="ds-img-cover" loading="lazy"
                decoding="async" referrerpolicy="no-referrer"
                  @error="onImgFail(m.videoId)" />
                <div v-else class="cover-fallback">{{ m.code || '暂无封面' }}</div>
                <span v-if="m.missav" class="missav-flag">MissAV</span>
                <div v-if="m.disliked || m.viewed || m.cached" class="nf-state-flags">
                  <span v-if="m.disliked" class="nf-dislike-flag" title="已标记不感兴趣（详情面板可撤销）">不感兴趣</span>
                  <span v-if="m.viewed" class="nf-viewed-flag" title="已在应用内打开过在线详情（发现 → 在线查看）">已查看</span>
                  <span v-if="m.cached" class="nf-cached-flag" title="详情已缓存到本地，可在「在线查看」中找到">已缓存</span>
                </div>
              </div>
              <div class="vid text-ellipsis">{{ m.code || 'Netflav' }}</div>
              <div class="title clamp-2">{{ m.title }}</div>
            </div>
          </div>
          <div v-else class="nf-year-blank">该区块未解析到影片，点击「刷新」重试</div>
        </template>
      </template>

      <!-- 数据未到：加载骨架 / 空态或错误（原因内联展示，不再被整体顶掉） -->
      <template v-else-if="loading">
        <div class="grid">
          <div v-for="n in 10" :key="n" class="card ds-skeleton-card">
            <div class="ph-img ds-skeleton"></div>
            <div class="ph-line ds-skeleton"></div>
            <div class="ph-line short ds-skeleton"></div>
          </div>
        </div>
      </template>
      <div v-else class="nf-year-blank">
        <el-icon :size="34"><Film /></el-icon>
        <p>{{ error || '暂无年度数据，点击「刷新」重新获取' }}</p>
      </div>
    </el-scrollbar>

    <!-- 三态：错误提示条 / 骨架 / 空态 / 正文，判据统一走 view-state.ts（年度分支在外，自行管理） -->
    <StateBlock
      v-else
      :loading="loading"
      :error="error"
      :has-data="displayCount > 0"
      :blocking="false"
      fill
      dismissible
      :loading-text="loadingText"
      :empty-text="emptyText"
      @dismiss="error = ''">
      <template #empty-icon><el-icon :size="36"><Film /></el-icon></template>

      <div v-if="showingActresses && !loading && !error" class="alert-line">
        <el-icon><InfoFilled /></el-icon>
        <span>点击女优查看其影片</span>
      </div>

      <template #skeleton>
        <div :class="showingActresses ? 'actress-grid' : 'grid'">
          <div v-for="n in 10" :key="n" class="card ds-skeleton-card" :class="showingActresses ? 'actress-card' : ''">
            <div class="ph-img ds-skeleton" :class="showingActresses ? 'round' : ''"></div>
            <div class="ph-line ds-skeleton"></div>
            <div v-if="!showingActresses" class="ph-line short ds-skeleton"></div>
          </div>
        </div>
      </template>

      <!-- 热门女优一级列表：小尺寸头像卡片 + 无限滚动（到底自动追加，滚动条真实反映已加载量） -->
      <el-scrollbar v-if="showingActresses" ref="actressScrollRef" class="panel-body" @scroll="onActressScroll">
        <div class="actress-grid">
          <div
            v-for="(a, i) in visibleActresses"
            :key="a.listPath"
            class="card actress-card ds-enter"
            :title="`查看 ${a.name} 的影片`"
            @click="openActress(a)">
            <div class="nf-avatar nf-avatar-sm" :class="{ 'is-loading': imageLoading[avatarKey(a)] && !imageSrc[avatarKey(a)] }">
              <img
                v-if="imageSrc[avatarKey(a)]"
                :src="imageSrc[avatarKey(a)]"
                :alt="a.name"
                loading="lazy"
                decoding="async"
                referrerpolicy="no-referrer"
                @error="onImgFail(avatarKey(a))" />
              <div v-else-if="imageLoading[avatarKey(a)]" class="nf-avatar-loading" aria-label="头像加载中">
                <span class="nf-avatar-spinner"></span>
              </div>
              <div v-else class="nf-avatar-fallback">{{ initial(a.name) }}</div>
            </div>
            <span class="nf-name text-ellipsis">{{ a.name }}</span>
            <span v-if="a.videoCount" class="nf-count ds-num">{{ a.videoCount }} 影片</span>
          </div>
          <!-- 加载中占位：滚动到底追加下一批时显示 -->
          <div v-if="visibleActresses.length < (home?.actresses?.length ?? 0) && loading" class="nf-more-loading ds-num">
            正在加载更多…
          </div>
        </div>
      </el-scrollbar>


      <!-- 影片卡片网格（推荐 / 分类 / 女优影片共用） -->
      <el-scrollbar v-else class="panel-body">
        <div class="grid">
          <div
            v-for="(m, i) in pagedCards"
            :key="m.videoId + i"
            class="card ds-enter"
            :title="`点击查看详情：${m.title}`"
            @click="openDetail(m)">
            <div class="cover-box">
              <img
                v-if="imageSrc[m.videoId]"
                :src="imageSrc[m.videoId]"
                class="ds-img-cover"
                loading="lazy"
                decoding="async"
                referrerpolicy="no-referrer"
                @error="onImgFail(m.videoId)" />
              <div v-else class="cover-fallback">{{ m.code || '暂无封面' }}</div>
              <span v-if="m.missav" class="missav-flag">MissAV</span>
              <div v-if="m.disliked || m.viewed || m.cached" class="nf-state-flags">
                <span v-if="m.disliked" class="nf-dislike-flag" title="已标记不感兴趣（详情面板可撤销）">不感兴趣</span>
                <span v-if="m.viewed" class="nf-viewed-flag" title="已在应用内打开过在线详情（发现 → 在线查看）">已查看</span>
                <span v-if="m.cached" class="nf-cached-flag" title="详情已缓存到本地，可在「在线查看」中找到">已缓存</span>
              </div>
              <span class="cover-hint">查看详情</span>
            </div>
            <div class="vid text-ellipsis">{{ m.code || 'Netflav' }}</div>
            <div class="title clamp-2">{{ m.title }}</div>
            <div class="card-sub">
              <span v-if="m.date" class="ds-num">{{ m.date }}</span>
              <button
                v-if="m.code"
                type="button" class="code-chip"
                :title="`复制番号 ${m.code}`"
                @click.stop="copyCode(m.code!)">
                <el-icon><DocumentCopy /></el-icon>{{ m.code }}
              </button>
            </div>
          </div>
        </div>
        <el-pagination
          v-if="cards.length > PAGE_SIZE"
          v-model:current-page="pageNo"
          class="nf-pager" layout="prev, pager, next" :page-size="PAGE_SIZE"
          :total="cards.length" hide-on-single-page />
      </el-scrollbar>
    </StateBlock>

    <!-- 影片详情弹窗：与发现页（高评价/新发行/演员作品）同一套 VideoDetailPanel。
         详情从 Netflav 影片页 JSON 解析（主进程 discovery:videoDetail 的 netflav 分支），
         番号对上后在线片源探测 / 磁力 / 预告片等能力全部自动复用。 -->
    <VideoDetailPanel
      :visible="detailVisible"
      :item="detailItem"
      @close="detailVisible = false"
      @search-vid="vid => emit('searchVid', vid)"
      @wish-changed="onWishChanged"
      @dislike-changed="onDislikeChanged"
      @goto-actor="(...a) => emit('gotoActor', ...a)" />

    <!-- 片单封面大图预览：点击单张封面打开灯箱，在该片单的全部封面间左右切换。
         teleport 到 body + z-index 3500（高于 title-bar 3000），避免被浮层容器裁切/遮挡。
         只放已缓存的 file:// 图（原 URL 在浏览器里多半裂图），未加载的不放进列表。 -->
    <ElImageViewer
      v-if="coverPreview.visible"
      :url-list="coverPreview.list"
      :initial-index="coverPreview.index"
      :z-index="3500"
      teleported
      @close="coverPreview.visible = false" />
  </div>
</template>

<script lang="ts">
/* ---------- 模块级缓存（跨挂载，对齐发现 tab 的秒开体验） ----------
 *  面板随侧栏 tab 切换反复 unmount/mount，数据与图片代理结果若留在组件
 *  实例里就全丢了：数据还好（主进程 7 天 DB 缓存），但 70+ 张封面/头像
 *  每次都要重新过一遍 IPC 队列，看起来就像整页在重新请求。
 *  模块级保留后：再次进入 tab 直接渲染上一次的数据与 file:// 图片，零 IPC。
 *  （vue/reactive 不在这里 import —— 与 <script setup> 合并成同一模块，那边已有。） */
export interface NfCard {
  videoId: string; title: string; date: string; cover: string;
  desc?: string; missav?: boolean; code?: string;
  /** 主进程每次 IPC 实时回填的本地状态（Netflav 番号在 code 里） */
  disliked?: boolean;
  viewed?: boolean;
  cached?: boolean;
  sources?: string[];
}
export interface NfHome {
  recommended: NfCard[];
  actresses: Array<{ name: string; listPath: string; avatar?: string; videoCount?: number }>;
  censored: NfCard[];
  uncensored: NfCard[];
  chineseSub: NfCard[];
  years: string[];
  fetchedAt: number;
  /** SWR 瞬时状态（主进程不写进缓存）：后台刷新中 / 失败保留旧缓存 */
  revalidating?: boolean;
  stale?: boolean;
  error?: string;
}

export interface NfYearPlaylist {
  code: string; href: string; covers: string[];
}
/** 年度页数据（站点年度页真实布局：片单横排 + 有碼/中文两个影片网格；演员横排已从 UI 移除，
 *  topActresses 仍保留在数据里供主进程身份校验，渲染层不展示） */
export interface NfYearPage {
  topActresses: Array<{ name: string; listPath: string; avatar?: string; videoCount?: number }>;
  playlists: NfYearPlaylist[];
  censored: NfCard[];
  chineseSub: NfCard[];
}

/** 主页聚合（推荐/女优/三分类）：整个会话一份 */
let moduleHome: NfHome | null = null;
/** 女优影片页 listPath → cards / 年份 → 年度页数据 / 片单 href → cards（本次会话内有效） */
const moduleActressFilms = new Map<string, NfCard[]>();
const moduleYearPages = new Map<string, NfYearPage>();
const modulePlaylistFilms = new Map<string, NfCard[]>();
/** 图片代理结果（file:// 路径）：磁盘持久化在主进程，内存映射跨挂载保留 ——
 *  头像/封面第二次进入 tab 不再逐张重新加载 */
const moduleImageSrc = reactive<Record<string, string>>({});
const moduleImageLoading = reactive<Record<string, boolean>>({});
/** 代理失败的 key 负缓存：失败图（图床不可达/被拒）不再逐次挂载重试 ——
 *  失败本身也是「持久在本地」的一部分；2026-11-29 加 60s TTL，网络恢复后允许自动重试；
 *  强制刷新时清空允许重试 */
const moduleImageFailed = new Map<string, number>();
const IMAGE_FAIL_TTL_MS = 60_000;
function imageFailedRecently(key: string): boolean {
  const at = moduleImageFailed.get(key);
  if (at === undefined) return false;
  if (Date.now() - at > IMAGE_FAIL_TTL_MS) { moduleImageFailed.delete(key); return false; }
  return true;
}
function markImageFailed(key: string): void {
  moduleImageFailed.set(key, Date.now());
}

/** 判断模块缓存里的数据是否够新（主进程 TTL 7 天，会话内直接信模块缓存）。
 *  needRecommended=true 时额外要求推荐轮播非空：主页曾因站点 SSR 抖动只解析出
 *  女优/分类、recommended=[]，这种「半空壳」命中后会一直显示「该栏目暂无影片」，
 *  即使之后 force 刷新解析成功也回不来 —— 推荐 tab 必须把它当未命中继续取。 */
function moduleHomeUsable(needRecommended = false): boolean {
  if (!moduleHome) return false;
  if (needRecommended && !moduleHome.recommended?.length) return false;
  return true;
}
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { ElImageViewer, ElMessage } from 'element-plus';
import { ArrowLeft, DocumentCopy, Film, InfoFilled, Refresh } from '@element-plus/icons-vue';
import StateBlock from '@/components/common/StateBlock.vue';
import VideoDetailPanel from '@/components/discover/VideoDetailPanel.vue';
import { useApi } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';
import { formatFetchAt } from '@/utils/format';
import { applyDislikeFlag, type DislikeChange } from '@/utils/dislike-flags';
import { applyWishFlag, type WishChange } from '@/utils/wish-flags';
import type { VideoRankItem } from '@/types';

const props = withDefaults(defineProps<{
  /** 侧栏 payload.kind：recommended / actress / year / others */
  kind?: 'recommended' | 'actress' | 'year' | 'others';
}>(), { kind: 'recommended' });

const { api, hasApi } = useApi();
const emit = defineEmits<{
  /** 详情弹窗里点「按番号搜索」→ MainView 切视频列表搜索（与发现页同款） */
  searchVid: [vid: string];
  /** 点已收录演员 → 打开演员列表并选中（与发现页同款） */
  gotoActor: [actorId: number, name: string];
}>();

const TABS = [
  { key: 'recommended', label: '推荐给你' },
  { key: 'actress',     label: '热门女优' },
  { key: 'year',        label: '年度精选' },
  { key: 'others',      label: '其他影片' },
] as const;
const CATS = [
  { key: 'censored',   label: '有码', field: 'censored' },
  { key: 'uncensored', label: '无码', field: 'uncensored' },
  { key: 'chineseSub', label: '中文', field: 'chineseSub' },
] as const;

type TabKey = typeof TABS[number]['key'];
type CatKey = typeof CATS[number]['key'];

const PAGE_SIZE = 30;
/** 女优专页合并后可能有上百位，一次全渲染会触发上百个头像代理请求 → 分页 */
const ACTRESS_PAGE_SIZE = 40;
/** 无限滚动追加步长 */
const ACTRESS_STEP = ACTRESS_PAGE_SIZE;
const loading = ref(false);
const error = ref('');
/** 正在获取的内容名（如「片单 FAU3DWU0」「东条奈奈的影片」），用于 loading/error 文案区分。
 *  以前所有请求共用「正在获取 Netflav 内容…」+ 裸路径错误，用户切到别的页面后
 *  分不清是哪个请求还在转、哪个列表失败了。 */
const loadingLabel = ref('');
/** 请求序号：每次发起请求自增，只有最新一次能写回 loading/error/数据。
 *  切换栏目/视图时 cancelPending() 让旧请求失效——否则片单页的请求返回后
 *  仍会把「抓取失败」写进已经切走的页面，提示条关不掉、loading 也一直转。 */
let reqSeq = 0;
/** 让当前进行中的请求作废并清理提示态（切栏目/视图/返回时调用） */
function cancelPending(): void {
  reqSeq += 1;
  loading.value = false;
  loadingLabel.value = '';
  error.value = '';
}
const home = ref<NfHome | null>(null);
const activeTab = ref<TabKey>((props.kind as TabKey) || 'recommended');
const view = ref<'actressList' | 'actressFilms' | 'playlistFilms'>('actressList');
const listTitle = ref('');
const currentListPath = ref('');
const yearSel = ref('');
const catSel = ref<CatKey>('censored');
/** 分页状态（替代「加载更多」）：当前页码 */
const pageNo = ref(1);
const actressVisibleCount = ref(ACTRESS_PAGE_SIZE);
/** 女优列表滚动容器（ElScrollbar 实例，wrapRef 提供真实滚动尺寸） */
const actressScrollRef = ref<any>(null);
/** 年度页子 tab（片单/有码/中文）。演员 tab 已按用户要求移除；
 *  片单总量少（站点每页 10~11 个），全部一次渲染不分页（2026-11-21 用户要求）。 */
type YearView = 'playlist' | 'censored' | 'chinese';
const yearView = ref<YearView>('playlist');
const localTip = ref('');
/** 主页 SWR：缓存先回后后台正在重抓 / 重抓失败但旧缓存仍可用。
 *  与 loading 分开——后台刷新绝不闪骨架、不抢错误提示条。 */
const homeRevalidating = ref(false);
const homeStaleError = ref('');
const yearData = ref<NfYearPage | null>(null);
const actressFilms = ref<NfCard[]>([]);
const playlistFilms = ref<NfCard[]>([]);

/* ---------- 派生状态 ---------- */
const showingActresses = computed(() => activeTab.value === 'actress' && view.value === 'actressList');
const showingActressFilms = computed(() => activeTab.value === 'actress' && view.value === 'actressFilms');
const showingYear = computed(() => activeTab.value === 'year' && view.value !== 'playlistFilms');
const showingPlaylistFilms = computed(() => activeTab.value === 'year' && view.value === 'playlistFilms');

const cards = computed<NfCard[]>(() => {
  const h = home.value;
  if (!h) return [];
  // 旧缓存/半空壳可能没有 recommended 字段：返回空数组而不是 undefined，
  // 否则 pagedCards 的 .slice() 会抛错，整页白屏（看起来就是「解析成功但不展示」）。
  if (activeTab.value === 'recommended') return h.recommended || [];
  if (showingPlaylistFilms.value) return playlistFilms.value; // 片单影片列表（StateBlock 通用网格渲染）
  if (showingYear.value) return []; // 年度子 tab 有独立布局（演员/片单行/两网格）
  if (activeTab.value === 'actress') return actressFilms.value;
  return h[catSel.value] || [];
});
const pagedCards = computed(() =>
  cards.value.slice((pageNo.value - 1) * PAGE_SIZE, pageNo.value * PAGE_SIZE));
const visibleActresses = computed(() =>
  (home.value?.actresses ?? []).slice(0, actressVisibleCount.value));
/** 女优列表滚动到底 → 追加下一批（无限滚动，滚动条高度真实反映已加载量） */
function onActressScroll(): void {
  // ElScrollbar 的 @scroll 只带 scrollTop/scrollLeft —— 真实尺寸要从 wrapRef 读
  const wrap = (actressScrollRef.value as any)?.wrapRef as HTMLElement | undefined;
  if (!wrap) return;
  const total = home.value?.actresses?.length ?? 0;
  if (actressVisibleCount.value >= total) return;
  if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 400) {
    actressVisibleCount.value = Math.min(actressVisibleCount.value + ACTRESS_STEP, total);
  }
}
/** 年度页各区块数据 + 当前子 tab 的分页切片 */
const yearCensored = computed(() => yearData.value?.censored ?? []);
const yearChineseSub = computed(() => yearData.value?.chineseSub ?? []);
/** 年度工具条的三个 pill：各区块计数（yearData 到达前为 0） */
const yearViews = computed(() => [
  { key: 'playlist', label: '片单', count: yearData.value?.playlists.length ?? 0 },
  { key: 'censored', label: '有码', count: yearCensored.value.length },
  { key: 'chinese', label: '中文', count: yearChineseSub.value.length },
] as Array<{ key: YearView; label: string; count: number }>);
/** 片单全量（站点每页 10~11 个，不分页） */
const yearPlaylists = computed(() => yearData.value?.playlists ?? []);
/** 年度网格无限滚动：有码/中文各自的可视条数（滚动到底追加 PAGE_SIZE） */
const yearCensoredVisible = ref(PAGE_SIZE);
const yearChineseVisible = ref(PAGE_SIZE);
const visibleYearCensored = computed(() =>
  yearCensored.value.slice(0, yearCensoredVisible.value));
const visibleYearChineseSub = computed(() =>
  yearChineseSub.value.slice(0, yearChineseVisible.value));
function extendYearGrid(): void {
  if (yearView.value === 'censored') {
    yearCensoredVisible.value = Math.min(yearCensoredVisible.value + PAGE_SIZE, yearCensored.value.length);
  } else if (yearView.value === 'chinese') {
    yearChineseVisible.value = Math.min(yearChineseVisible.value + PAGE_SIZE, yearChineseSub.value.length);
  }
}

/* ---------- 片单封面条：手动拖拽 + 悬浮滚轮横滚 ----------
 *  拖拽：mousedown 记录起点，window mousemove 直接改 scrollLeft，
        移动超过 5px 视为拖拽（抑制点击，防止误开片单/大图）。
  滚轮：悬浮在封面条上时 deltaY 转横向滚动；已到边缘则放行页面滚动。 */
let dragState: { code: string; startX: number; startScroll: number } | null = null;
let suppressClick = false;
function onStripMouseDown(p: NfYearPlaylist, e: MouseEvent): void {
  const el = e.currentTarget as HTMLElement | null;
  if (!el || el.scrollWidth <= el.clientWidth) return; // 无滚动余量不启用拖拽
  suppressClick = false;
  dragState = { code: p.code, startX: e.clientX, startScroll: el.scrollLeft };
  const move = (ev: MouseEvent) => {
    if (!dragState) return;
    const dx = ev.clientX - dragState.startX;
    if (Math.abs(dx) > 5) suppressClick = true; // 拖拽后抑制误触点击
    el.scrollLeft = dragState.startScroll - dx;
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}
function onStripWheel(p: NfYearPlaylist, e: WheelEvent): void {
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  const canScroll = el.scrollWidth > el.clientWidth;
  const atStart = el.scrollLeft <= 0 && e.deltaY < 0;
  const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth && e.deltaY > 0;
  if (canScroll && !atStart && !atEnd) {
    e.preventDefault();
    el.scrollLeft += e.deltaY;
  }
}

/** URL 短指纹（FNV-1a 32bit → base36）：片单封面键必须带 URL 指纹——
 *  站点不同年度页的「同码片单」封面组完全不同（2026-11-21 实测 /2024 与 /2025
 *  同码首图 vema00233pl vs royd00271pl），纯 码+槽位 键会让 2025 先看的图
 *  占住缓存，切 2024 时 queueImages 直接跳过 → 永远显示上一年的封面。 */
function urlTag(u?: string): string {
  if (!u) return 'x';
  let h = 0x811c9dc5;
  for (let i = 0; i < u.length; i++) {
    h ^= u.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** 片单封面走图片代理的 key（逐张独立缓存；带 URL 指纹，跨年度不串图） */
function plKey(p: NfYearPlaylist, i: number): string {
  return `pl:${p.code}:${i}:${urlTag(p.covers?.[i])}`;
}

/* ---------- 片单封面按可视区加载 ----------
 *  全部槽位都渲染（滚动条长度真实），但图片只加载「可视槽位窗口」内的：
 *  stride = 条总宽 / 封面数（含间距的精确步长），窗口终点 = ceil((scrollLeft+clientWidth)/stride)+1。
 *  拖拽/滚轮/拖滚动条任何滚动方式都触发 onStripScroll → 进入视区的槽位立即排队下载。 */
const PL_ROW_VISIBLE = 5;
const plVisible = reactive<Record<string, number>>({});
function visibleCountOf(p: NfYearPlaylist): number {
  return plVisible[p.code] || PL_ROW_VISIBLE;
}
function growVisibleWindow(p: NfYearPlaylist, el: HTMLElement): void {
  if (el.scrollWidth <= el.clientWidth) return;
  const stride = el.scrollWidth / Math.max(1, p.covers.length);
  const need = Math.min(p.covers.length, Math.ceil((el.scrollLeft + el.clientWidth) / stride) + 1);
  if (need > visibleCountOf(p)) plVisible[p.code] = need;
}
function onStripScroll(p: NfYearPlaylist, e: Event): void {
  const el = e.currentTarget as HTMLElement | null;
  if (el) growVisibleWindow(p, el);
}
/** 拖拽产生的 click 在 capture 阶段拦截（防误开片单/大图） */
function onStripClickCapture(e: MouseEvent): void {
  if (!suppressClick) return;
  e.stopPropagation();
  e.preventDefault();
  suppressClick = false;
}
/** 初始测量：首帧渲染后按每条实际宽度设定可视槽数（PL_ROW_VISIBLE 只是 SSR 前兜底值）。
 *  在图片队列 watch 里 nextTick 调用；plVisible 更新会再触发该 watch 补排新槽位。 */
function measureStrips(): void {
  document.querySelectorAll<HTMLElement>('.nf-playlist-list .pl-strip').forEach(el => {
    const code = el.closest('.nf-playlist-row')?.querySelector('.pl-code')?.textContent?.trim();
    const p = yearPlaylists.value.find(x => x.code === code);
    if (p) growVisibleWindow(p, el);
  });
}

/* ---------- 行级垂直激活（IntersectionObserver） ----------
 *  不分页后全部行一次渲染：若挂载时就把 10 行 × 窗口张数全部排队，下载队列（并发 5）
 *  会被屏外的行占满——用户滚到的行只能慢慢等（实测「进入可视区还在加载中」）。
 *  行进入视口附近（提前 400px 预热）才激活排队；激活一次即止（缓存持久，无需反复观察）。 */
const rowActive = reactive<Record<string, boolean>>({});
let rowObserver: IntersectionObserver | null = null;
function observeRows(): void {
  if (typeof IntersectionObserver === 'undefined') {
    // 环境兜底：无 IO 就全部激活（退化为旧行为，不会漏图）
    yearPlaylists.value.forEach(p => { rowActive[p.code] = true; });
    return;
  }
  rowObserver?.disconnect();
  rowObserver = new IntersectionObserver(entries => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const code = (en.target as HTMLElement).querySelector('.pl-code')?.textContent?.trim();
      const p = code ? yearPlaylists.value.find(x => x.code === code) : null;
      if (p && !rowActive[p.code]) rowActive[p.code] = true; // 触发图片队列 watch 补排
      rowObserver?.unobserve(en.target);
    }
  }, { rootMargin: '400px 0px' });
  document.querySelectorAll('.nf-playlist-list .nf-playlist-row').forEach(el => rowObserver!.observe(el));
}
/** 头像加载进度：只统计有真实头像 URL 的可见女优，代理成功写入 imageSrc 即算完成。
 *  头像图床要逐张走主进程代理，用户需要看到「加载到第几张」而不是一片首字占位。 */
const avatarProgress = computed(() => {
  if (!showingActresses.value) return { done: 0, total: 0, pct: 0 };
  const list = visibleActresses.value.filter(a => /^https?:\/\//i.test(String(a.avatar || '')));
  const done = list.filter(a => !!imageSrc[avatarKey(a)]).length;
  return { done, total: list.length, pct: list.length ? Math.round(done / list.length * 100) : 0 };
});
const displayCount = computed(() => {
  if (showingActresses.value) return home.value?.actresses?.length ?? 0;
  if (showingPlaylistFilms.value) return playlistFilms.value.length;
  if (showingYear.value) {
    return ({ playlist: yearData.value?.playlists.length,
      censored: yearCensored.value.length, chinese: yearChineseSub.value.length } as Record<YearView, number | undefined>)[yearView.value] ?? 0;
  }
  return cards.value.length;
});
const years = computed(() => [...(home.value?.years || [])].sort().reverse());
const panelTitle = computed(() => {
  const base = TABS.find(t => t.key === activeTab.value)?.label || 'Netflav';
  if (showingActressFilms.value) return `${base} · ${listTitle.value}`;
  if (showingPlaylistFilms.value) return `${base} · 片单 ${listTitle.value}`;
  if (activeTab.value === 'year' && yearSel.value) return `${base} · ${yearSel.value}`;
  if (activeTab.value === 'others') return `${base} · ${CATS.find(c => c.key === catSel.value)?.label || ''}`;
  return base;
});
const emptyText = computed(() => {
  if (showingActresses.value) return '暂无女优数据，点击「刷新」重新获取';
  if (showingYear.value && !years.value.length) return '暂无年份数据，点击「刷新」重新获取';
  if (showingYear.value && !yearData.value) return '暂无年度数据，点击「刷新」重新获取';
  return '该栏目暂无影片，点击「刷新」重新获取';
});
/** 加载文案带内容名：切到片单页就显示「正在获取「片单 FAU3DWU0」…」，
 *  不再所有请求都是同一句「正在获取 Netflav 内容…」让人分不清在等什么。 */
const loadingText = computed(() =>
  loadingLabel.value ? `正在获取「${loadingLabel.value}」…` : '正在获取 Netflav 内容…');

/* ---------- 图片代理：影片封面 + 女优头像共用一条并发队列 ----------
 *  dmm / imgur 图床被墙，渲染层直连 img 全部裂图。走 discovery:netflavImage
 *  （主进程 net + 本地持久化），首次加载后 file:// 秒出。并发 5 防打爆。
 *  只把 http(s) 真图排队：SSR 里的 data:image 1x1 占位不是图片，
 *  旧写法会把它直接塞进 src，显示成空白/灰块。
 *  imageSrc/imageLoading 用模块级 reactive：磁盘持久化在主进程，内存映射
 *  跨挂载保留 —— 头像/封面第二次进入 tab 不再逐张重新加载。 */
const imageSrc = moduleImageSrc;
const imageLoading = moduleImageLoading;
let imageQueue: Array<{ key: string; url: string }> = [];
let imageActive = 0;
const IMG_CONCURRENCY = 5;

/** 女优头像的缓存 key（主进程会哈希成安全文件名） */
function avatarKey(a: { listPath: string }): string {
  return 'actress:' + a.listPath;
}

function queueImages(items: Array<{ key: string; url?: string }>): void {
  const pending: Array<{ key: string; url: string }> = [];
  for (const it of items) {
    if (!it.url || !/^https?:\/\//i.test(it.url)) continue;
    if (imageSrc[it.key] || imageLoading[it.key] || imageFailedRecently(it.key)) continue;
    // 同步标记 loading 占位，防止批量预检在途时 watch 再次触发导致重复入队
    imageLoading[it.key] = true;
    pending.push({ key: it.key, url: it.url });
  }
  if (!pending.length) return;
  void precheckAndQueue(pending);
}

/** 批量预检：一次 IPC 拿回所有「已缓存且有效」的 file://，命中的直接显示（零网络、零逐张往返）；
 *  只有 miss 的才进单张下载队列。应用重启后内存映射全空，这一步决定「能不能秒开」。 */
async function precheckAndQueue(pending: Array<{ key: string; url: string }>): Promise<void> {
  const cachedKeys = new Set<string>();
  if (hasApi && api?.discovery?.netflavImageBatch) {
    try {
      const r = await api.discovery.netflavImageBatch({
        items: pending.map(p => ({ key: p.key, url: p.url })),
      });
      if (r?.ok && Array.isArray(r.data?.files)) {
        for (const f of r.data.files) {
          if (!f?.key || !f?.file) continue;
          imageSrc[f.key] = pathToFileUrlOf(f.file);
          cachedKeys.add(f.key);
        }
      }
    } catch { /* 预检失败：下面会把全部 pending 退回逐张下载，行为与旧版一致 */ }
  }
  const misses: Array<{ key: string; url: string }> = [];
  for (const it of pending) {
    if (cachedKeys.has(it.key) || imageSrc[it.key]) {
      delete imageLoading[it.key]; // 命中，loading 结束
    } else {
      misses.push(it); // imageLoading 保持 true，交给下载队列收尾
    }
  }
  if (misses.length) {
    imageQueue.push(...misses);
    void drainImages();
  }
}

async function drainImages(): Promise<void> {
  if (!hasApi || !api?.discovery?.netflavImage) return;
  while (imageActive < IMG_CONCURRENCY) {
    const next = imageQueue.shift();
    if (!next) break;
    imageActive += 1;
    void (async () => {
      try {
        const r = await api.discovery.netflavImage({ videoId: next.key, url: next.url });
        if (r?.ok && r.data?.file) {
          imageSrc[next.key] = pathToFileUrlOf(r.data.file);
        } else {
          // 主进程代理失败（图床抖动/格式问题）不再直接判死刑：
          // 用户浏览器能加载这些头像 → 回退到原始 URL 让渲染层直连（走系统代理），
          // 只有 <img> 真正裂图（onImgFail）才进负缓存。避免「一次失败整会话都是首字占位」。
          imageSrc[next.key] = next.url;
        }
      } catch {
        // 同上：IPC 异常也留一次直连机会，不立刻进负缓存
        imageSrc[next.key] = next.url;
      }
      finally {
        delete imageLoading[next.key];
        imageActive -= 1;
        void drainImages();
      }
    })();
  }
}

function pathToFileUrlOf(f: string): string {
  return 'file:///' + f.replace(/\\/g, '/');
}

/** 图片加载失败：删掉该条代理结果并记入负缓存，自然回落到首字占位块。
 *  负缓存让这张图 60s 内不再重试（刷新按钮会清空允许重来）。 */
function onImgFail(key: string): void {
  delete imageSrc[key];
  markImageFailed(key);
}

/** 强制刷新：清空负缓存，让之前失败的图有重试机会 */
function clearImageFailures(): void {
  moduleImageFailed.clear();
}

function initial(name: string): string {
  return (name || '?').trim().charAt(0) || '?';
}

/* ---------- 栏目 / 二级筛选 ---------- */
function resetPaging(): void {
  pageNo.value = 1;
  actressVisibleCount.value = ACTRESS_PAGE_SIZE;
}

function backToActress(): void {
  cancelPending(); // 返回时作废旧请求，清掉上一层的「列表抓取失败」与 loading
  view.value = 'actressList';
  resetPaging();
}

function ensureCat(force: boolean): void {
  const cat = CATS.find(c => c.key === catSel.value)!;
  const section = (home.value as any)?.[cat.field] as NfCard[] | undefined;
  if (section?.length && !force) return;
  const path = cat.key === 'censored' ? '/censored' : cat.key === 'uncensored' ? '/uncensored' : '/chinese-sub';
  void fetchList(path, cat.label, force, 'catSel');
}

/** 年份 / 分类切换由 v-model 驱动，避免模板事件参数类型在 EP 组件间漂移。
 *  先 cancelPending() 作废上一个请求的 loading/错误，防止旧请求回写串台。 */
watch(yearSel, y => { if (y) { cancelPending(); void fetchYear(y); } });
watch(catSel, () => { if (activeTab.value === 'others') { cancelPending(); ensureCat(false); } });

/** 年度片单「前往片单」→ 面板内新视图展示片单影片列表（/share?c={code} 解析） */
function openPlaylist(p: NfYearPlaylist): void {
  cancelPending();
  view.value = 'playlistFilms';
  listTitle.value = p.code;
  currentListPath.value = p.href.startsWith('/') ? p.href : `/${p.href}`;
  pageNo.value = 1;
  void fetchList(currentListPath.value, `片单 ${p.code}`, false, 'playlistFilms');
}

function backToYear(): void {
  cancelPending();
  // 回到年度列表态（非片单影片态即可，showingYear 据此判定）
  view.value = 'actressList';
  resetPaging();
}

async function openActress(a: { name: string; listPath: string }): Promise<void> {
  cancelPending(); // 进入新女优列表前先清，失败提示条/loading 不会串到新的一屏
  listTitle.value = a.name;
  currentListPath.value = a.listPath;
  view.value = 'actressFilms';
  resetPaging();
  await fetchList(a.listPath, a.name, false, 'actressFilms');
}

/** 刷新按钮：只重取当前正在看的那一层数据，而不是永远只刷主页 */
function refreshCurrent(): void {
  clearImageFailures();
  if (showingActressFilms.value && currentListPath.value) {
    void fetchList(currentListPath.value, listTitle.value, true, 'actressFilms');
  } else if (showingPlaylistFilms.value && currentListPath.value) {
    void fetchList(currentListPath.value, listTitle.value, true, 'playlistFilms');
  } else if (activeTab.value === 'year' && yearSel.value) {
    void fetchYear(yearSel.value, true);
  } else if (activeTab.value === 'others') {
    ensureCat(true);
  } else {
    void reload(true);
  }
}

async function fetchList(
  path: string, title: string, force = false,
  target: 'catSel' | 'actressFilms' | 'playlistFilms' = 'catSel',
  quiet = false,
): Promise<void> {
  if (!hasApi || !api?.discovery?.netflavList) return;
  // 女优影片页 / 片单页的模块缓存（本次会话抓过就直接用）
  const moduleMap = target === 'actressFilms' ? moduleActressFilms
    : target === 'playlistFilms' ? modulePlaylistFilms : null;
  if (target !== 'catSel' && !force && moduleMap!.has(path)) {
    const cached = moduleMap!.get(path)!;
    if (target === 'actressFilms') actressFilms.value = cached;
    else playlistFilms.value = cached;
    return;
  }
  const seq = ++reqSeq;
  if (!quiet) {
    loadingLabel.value = title || path;
    loading.value = true;
    error.value = '';
  }
  const r = await runAction(() => api.discovery.netflavList({ path, title, force }), {
    silent: true, label: `获取 ${title || path}`,
    onError: msg => { if (seq === reqSeq && !quiet) error.value = `${title || path}：${msg}`; },
  });
  // 【2026-11-27 修复】缓存写入不受 seq 守卫影响：后台完成时即使已切走 tab，
  // 数据本身有效，必须落模块缓存，切回时才能秒开。此前守卫在缓存写入之前，
  // 后台完成的数据被整个丢弃 → 切回命中不了缓存、又不会重新取 → 空白页。
  const cards = r.ok && r.data?.cards ? (r.data.cards as NfCard[]) : null;
  if (cards) {
    if (target === 'actressFilms') moduleActressFilms.set(path, cards);
    else if (target === 'playlistFilms') modulePlaylistFilms.set(path, cards);
    else if (home.value) {
      const field = path === '/censored' ? 'censored'
        : path === '/uncensored' ? 'uncensored'
        : path === '/chinese-sub' ? 'chineseSub' : null;
      if (field) (home.value as any)[field] = cards;
    }
  }
  // seq 守卫只挡「当前视图」的 UI 状态写入（loading/error/可见 ref），避免旧请求串到新栏目
  if (seq !== reqSeq) return;
  if (!quiet) {
    loading.value = false;
    loadingLabel.value = '';
  }
  if (!cards) return;
  error.value = '';
  if (target === 'actressFilms') actressFilms.value = cards;
  else if (target === 'playlistFilms') playlistFilms.value = cards;
}

async function fetchYear(year: string, force = false, quiet = false): Promise<void> {
  if (!hasApi || !api?.discovery?.netflavYear) return;
  // 年度页的模块缓存（本次会话抓过就直接用）
  if (!force && moduleYearPages.has(year)) {
    yearData.value = moduleYearPages.get(year)!;
    return;
  }
  const seq = ++reqSeq;
  const label = `${year} 年度精选`;
  if (!quiet) {
    loadingLabel.value = label;
    loading.value = true;
    error.value = '';
  }
  const r = await runAction(() => api.discovery.netflavYear({ year, force }), {
    silent: true, label: `获取 ${label}`,
    onError: msg => { if (seq === reqSeq && !quiet) error.value = `${label}：${msg}`; },
  });
  // 【2026-11-27 修复】年度页的解析、空数据校验与缓存写入全部不受 seq 守卫影响：
  // 后台完成时即使已切走 tab，数据本身有效就必须落模块缓存，切回时才能命中秒开。
  // 此前这些都在 `if (seq !== reqSeq) return` 之后，切走期间的后台结果被整个丢弃。
  let page: NfYearPage | null = null;
  if (r.ok && r.data) {
    const candidate: NfYearPage = {
      topActresses: (r.data.topActresses || []) as NfYearPage['topActresses'],
      playlists: (r.data.playlists || []) as NfYearPage['playlists'],
      censored: (r.data.censored || []) as NfCard[],
      chineseSub: (r.data.chineseSub || []) as NfCard[],
    };
    // 三个可见区块全空 = 异常（站点年度页必有内容）：不缓存也不展示。
    // 演员数据不再展示，故不计入校验，避免「只有演员、其余全空」时误判为正常。
    const total = candidate.playlists.length + candidate.censored.length + candidate.chineseSub.length;
    if (total) {
      page = candidate;
      moduleYearPages.set(year, candidate);
    }
  }
  // seq 守卫只挡「当前视图」的 UI 状态（loading/error/可见 ref），避免旧请求串到新栏目
  if (seq !== reqSeq) return;
  if (!quiet) {
    loading.value = false;
    loadingLabel.value = '';
  }
  // quiet（封面后台补全静默重拉）拿空数据时直接放弃，不扰动已展示的错误态
  if (!page) {
    if (!quiet && r.ok && r.data) error.value = '年度页数据为空（请重启应用加载最新主进程，或稍后重试）';
    return;
  }
  error.value = '';
  yearCensoredVisible.value = PAGE_SIZE;
  yearChineseVisible.value = PAGE_SIZE;
  // 片单可视窗口与行激活一并重置：片单码跨年度共享但封面数不同（20 vs 18），
  // 上一年的窗口计数对新年份没有意义（measureStrips/observeRows 会重新设定）
  for (const k of Object.keys(plVisible)) delete plVisible[k];
  for (const k of Object.keys(rowActive)) delete rowActive[k];
  yearData.value = page;
}

async function reload(force: boolean): Promise<void> {
  if (!hasApi || !api?.discovery?.netflavHome) {
    error.value = '当前环境不支持 Netflav 浏览';
    return;
  }
  // 模块缓存命中（非强制刷新）：直接渲染上次的数据，零 IPC —— 与发现 tab 秒开一致。
  // 推荐 tab 不允许「半空壳」（只有女优/分类、recommended=[]）命中，否则页面永远空着。
  const needRecommended = activeTab.value === 'recommended';
  if (!force && moduleHomeUsable(needRecommended)) {
    home.value = moduleHome;
    localTip.value = moduleHome!.fetchedAt ? localTipOf(moduleHome!.fetchedAt) : '';
    homeRevalidating.value = !!moduleHome!.revalidating;
    homeStaleError.value = moduleHome!.error || '';
    if (activeTab.value === 'year' && !yearSel.value && years.value.length) yearSel.value = years.value[0];
    if (activeTab.value === 'others') ensureCat(false);
    return;
  }
  const seq = ++reqSeq;
  loadingLabel.value = 'Netflav 首页内容';
  loading.value = true;
  error.value = '';
  const r = await runAction(() => api.discovery.netflavHome({ force }), {
    silent: true, label: '获取 Netflav 内容',
    onError: msg => { if (seq === reqSeq) error.value = `Netflav 首页：${msg}`; },
  });
  // 【2026-11-27 修复】主页数据落模块缓存不受 seq 守卫影响：切走期间后台完成也要缓存，
  // 切回任意 Netflav tab 时 reload(false) 才能秒开。守卫只挡当前视图的 loading/error/ref。
  // 【二次修复】按 fetchedAt 只接受更新的响应：慢的旧请求后返回不得把新缓存覆盖成旧空壳。
  if (r.ok && r.data) {
    const fetched = r.data as NfHome;
    if (!moduleHome || (fetched.fetchedAt || 0) > (moduleHome.fetchedAt || 0)) moduleHome = fetched;
  }
  if (seq !== reqSeq) return;
  loading.value = false;
  loadingLabel.value = '';
  if (!r.ok || !r.data) return;
  // 【2026-11-27 二次修复】用本次响应回填当前视图，不能再读共享的 moduleHome：
  // 并发 reload（切 tab + 刷新）时它已被更晚的请求换掉，「推荐给你」就会拿到空壳。
  home.value = r.data as NfHome;
  localTip.value = r.data.fetchedAt ? localTipOf(r.data.fetchedAt) : '';
  homeRevalidating.value = !!r.data.revalidating;
  homeStaleError.value = r.data.error || '';
  if (activeTab.value === 'year' && !yearSel.value && years.value.length) yearSel.value = years.value[0];
  // 从侧栏直接打开「其他影片」时没有经过 onTab，主页若没带该分类数据要补一次
  if (activeTab.value === 'others') ensureCat(false);
}

function localTipOf(ms: number): string {
  return formatFetchAt(ms);
}

/* ---------- 片单封面大图预览（Element Plus 灯箱） ---------- */
const coverPreview = reactive({
  visible: false,
  list: [] as string[],
  index: 0,
});
/** 点击片单里某张封面 → 收集该片单「已缓存」的封面 file:// 组成灯箱列表并打开。
 *  .stop 已阻止冒泡到 .nf-playlist-row 的 openPlaylist，所以不会误进片单页。
 *  未缓存的封面（无 file://）不放进列表——原 URL 在渲染层多半裂图，放进去只会看到空白。 */
function openCoverPreview(p: NfYearPlaylist, ci: number): void {
  const list = p.covers
    .map((_, i) => imageSrc[plKey(p, i)])
    .filter((u): u is string => !!u && u.startsWith('file://'));
  if (!list.length) return;
  coverPreview.list = list;
  // 点击的那张若未缓存，退到第一张；否则定位到它在已缓存列表里的位置
  const clicked = imageSrc[plKey(p, ci)];
  coverPreview.index = clicked ? Math.max(0, list.indexOf(clicked)) : 0;
  coverPreview.visible = true;
}

/* ---------- 影片详情弹窗（复用发现页 VideoDetailPanel） ---------- */
const detailVisible = ref(false);
const detailItem = ref<VideoRankItem | null>(null);

/** 卡片点击 → 弹发现页同款影片详情：信息从 Netflav 影片页
 *  （https://netflav5.com/video?id={hash}）JSON 解析（主进程 netflav 分支），
 *  不再直接开观看窗口 —— 观看入口在详情弹窗的在线片源区里。 */
function openDetail(m: NfCard): void {
  detailItem.value = {
    rank: 0,
    videoId: m.videoId,
    vid: m.code || '',
    title: m.title,
    coverUrl: m.cover,
    coverFallbackUrl: '',
    detailUrl: `https://netflav5.com/video?id=${m.videoId}`,
  };
  detailVisible.value = true;
}

/** 详情面板标记/撤销后即时同步所有 Netflav 数据源（当前视图 + 会话缓存）。
 *  Netflav 一处卡片会出现在推荐 / 分类 / 女优作品 / 年度页多处，
 *  只改当前数组会把别处留在旧状态，切回来标记又"消失"。 */
function onDislikeChanged(change: DislikeChange): void {
  for (const list of [
    home.value?.recommended, home.value?.censored, home.value?.uncensored, home.value?.chineseSub,
    actressFilms.value, playlistFilms.value,
    moduleHome?.recommended, moduleHome?.censored, moduleHome?.uncensored, moduleHome?.chineseSub,
  ]) applyDislikeFlag(list, change);
  for (const list of [yearData.value?.censored, yearData.value?.chineseSub]) applyDislikeFlag(list, change);
  for (const page of moduleYearPages.values()) {
    applyDislikeFlag(page.censored, change);
    applyDislikeFlag(page.chineseSub, change);
  }
  for (const list of moduleActressFilms.values()) applyDislikeFlag(list, change);
  for (const list of modulePlaylistFilms.values()) applyDislikeFlag(list, change);
}

/** 收藏角标即时同步：与不感兴趣同一套作用域（当前视图 + 各模块缓存） */
function onWishChanged(change: WishChange): void {
  for (const list of [
    home.value?.recommended, home.value?.censored, home.value?.uncensored, home.value?.chineseSub,
    actressFilms.value, playlistFilms.value,
    moduleHome?.recommended, moduleHome?.censored, moduleHome?.uncensored, moduleHome?.chineseSub,
  ]) applyWishFlag(list, change);
  for (const list of [yearData.value?.censored, yearData.value?.chineseSub]) applyWishFlag(list, change);
  for (const page of moduleYearPages.values()) {
    applyWishFlag(page.censored, change);
    applyWishFlag(page.chineseSub, change);
  }
  for (const list of moduleActressFilms.values()) applyWishFlag(list, change);
  for (const list of modulePlaylistFilms.values()) applyWishFlag(list, change);
}

async function copyCode(code: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(code);
    ElMessage.success(`已复制番号：${code}`);
  } catch {
    ElMessage.warning('复制失败，请手动选择番号文本');
  }
}

/**
 * 顶栏 tab 切换栏目 → props.kind 变化。NetflavPanel 无 :key、不重挂载，
 * 所以这里必须承接原 onTab 的全部副作用，否则切栏目后状态残留：
 * 作废旧请求、复位分页、回到列表态、初始化年份/分类。
 */
watch(() => props.kind, (k?: string) => {
  if (k && k !== activeTab.value) {
    cancelPending(); // 旧栏目的在途请求立即作废，loading/错误提示不串到新栏目
    activeTab.value = k as TabKey;
    resetPaging();
    // 【2026-11-27】组件无 :key、切 tab 复用实例，onMounted 不再跑；后台完成的
    // 数据已落模块缓存，但当前视图的 ref 可能被切走时的 seq 守卫挡住没写入。
    // 切回时必须从缓存回填，否则命中不了缓存又不会重新取 → 空白页。
    if (!home.value && moduleHome) {
      home.value = moduleHome;
      homeRevalidating.value = !!moduleHome.revalidating;
      homeStaleError.value = moduleHome.error || '';
    }
    if (k === 'recommended') {
      // 【2026-11-27 二次修复】「推荐给你」解析成功却空白的直接原因：
      // 后台刷新已把新数据写进 moduleHome，但切走时的 seq 守卫挡住了 home 赋值，
      // home 仍是上次留下的空壳；条件式回填（!home.value）救不了它。
      // 这里用有效缓存无条件覆盖（带 fetchedAt 比较，不让旧数据回退）。
      if (moduleHome?.recommended?.length
          && (!home.value || (moduleHome.fetchedAt || 0) >= (home.value.fetchedAt || 0))) {
        home.value = moduleHome;
        homeRevalidating.value = !!moduleHome.revalidating;
        homeStaleError.value = moduleHome.error || '';
      } else if (!moduleHome?.recommended?.length && !home.value?.recommended?.length) {
        // 缓存与视图都没有推荐数据：主动取一次（主进程 7 天缓存命中为零网络秒回）
        void reload(false);
      }
    }
    if (k === 'year') {
      if (view.value === 'playlistFilms') view.value = 'actressList'; // 回到年度列表态
      if (!yearSel.value && years.value.length) {
        yearSel.value = years.value[0]; // watch(yearSel) → fetchYear（命中模块缓存秒回）
      } else if (yearSel.value && !yearData.value) {
        // yearSel 已有值 → watch 不会重新触发，显式从缓存回填或重抓
        const cached = moduleYearPages.get(yearSel.value);
        if (cached) yearData.value = cached;
        else void fetchYear(yearSel.value);
      }
    }
    if (k === 'actress') {
      if (view.value === 'actressFilms') view.value = 'actressList';
      // 切回女优影片下钻态（若实例保留）：从缓存回填
      if (view.value === 'actressList' && currentListPath.value && !actressFilms.value.length) {
        const cached = moduleActressFilms.get(currentListPath.value);
        if (cached) actressFilms.value = cached;
      }
    }
    if (k === 'others') ensureCat(false);
  }
});

/** 后台补全推送的取消订阅（组件卸载时清理） */
let unsubYearCovers: (() => void) | null = null;
let unsubListUpdated: (() => void) | null = null;
let unsubHomeUpdated: (() => void) | null = null;

onMounted(() => {
  void reload(false);
  // 【SWR】主页缓存超过 24h / 点刷新时，主进程先回旧缓存、后台重抓后推送这里。
  // 只替换数据与元信息：不置 loading、不动 error，用户正在看的页面不会闪骨架；
  // 后台失败时保留已展示的旧数据，仅把「后台更新中」换成「更新失败 · 显示旧数据」。
  if (hasApi && api?.discovery?.onNetflavHomeUpdated) {
    unsubHomeUpdated = api.discovery.onNetflavHomeUpdated((payload: NfHome) => {
      if (!payload || !Array.isArray(payload.recommended)) return;
      homeRevalidating.value = false;
      homeStaleError.value = payload.error || '';
      if (payload.stale || !payload.recommended.length) return;
      // 缓存写入不受 seq 守卫影响：切走期间完成的刷新也要让下次进入秒开。
      if (!moduleHome || (payload.fetchedAt || 0) >= (moduleHome.fetchedAt || 0)) {
        moduleHome = payload;
      }
      if (!home.value || (payload.fetchedAt || 0) >= (home.value.fetchedAt || 0)) {
        home.value = payload;
        localTip.value = payload.fetchedAt ? localTipOf(payload.fetchedAt) : '';
        if (activeTab.value === 'year' && !yearSel.value && years.value.length) {
          yearSel.value = years.value[0];
        }
      }
    });
  }
  // 年度封面后台补全完成 → 静默重拉该年度（主进程已覆写缓存，IPC 直出带封面的数据）。
  // 不清 loading 不动错误态；用户已切走时只更新模块缓存，不抢当前视图。
  if (hasApi && api?.discovery?.onNetflavYearCovers) {
    unsubYearCovers = api.discovery.onNetflavYearCovers((p: { year: string }) => {
      const y = String(p?.year || '');
      if (!y) return;
      // 【2026-11-27】只在用户仍停留在该年度时才删旧缓存 + 静默重拉取回带封面的新数据。
      // 切到别的年度/tab 时不删缓存——此前无条件 delete 导致切走期间缓存被清空又不重取，
      // 切回时命中不了缓存、yearSel 已有值又不触发 fetchYear → 空白页。
      // 保留旧缓存不影响封面：图片队列 watch 仍会按 file:// 重新排队加载。
      if (activeTab.value === 'year' && yearSel.value === y) {
        moduleYearPages.delete(y);
        void fetchYear(y, false, true);
      }
    });
  }
  // 列表后台分页合并/封面补全完成 → 静默重拉该列表（用户还停在这一层时才拉）。
  // fetchList 内部 seq 守卫天然防竞态：重拉途中用户又点了别的女优，赋值会被丢弃。
  if (hasApi && api?.discovery?.onNetflavListUpdated) {
    unsubListUpdated = api.discovery.onNetflavListUpdated((p: { path: string }) => {
      const path0 = String(p?.path || '');
      if (!path0 || path0 !== currentListPath.value) return;
      const target0 = showingActressFilms.value ? 'actressFilms'
        : showingPlaylistFilms.value ? 'playlistFilms'
          : activeTab.value === 'others' ? 'catSel' : null;
      if (!target0) return;
      if (target0 === 'actressFilms') moduleActressFilms.delete(path0);
      else if (target0 === 'playlistFilms') modulePlaylistFilms.delete(path0);
      void fetchList(path0, listTitle.value, false, target0, true);
    });
  }
});

onUnmounted(() => {
  try { unsubHomeUpdated?.(); } catch { /* ignore */ }
  unsubHomeUpdated = null;
  try { unsubYearCovers?.(); } catch { /* ignore */ }
  unsubYearCovers = null;
  try { unsubListUpdated?.(); } catch { /* ignore */ }
  unsubListUpdated = null;
  try { rowObserver?.disconnect(); } catch { /* ignore */ }
  rowObserver = null;
});

/** 数据/栏目变化后：把「当前可见」卡片封面或女优头像排进图片代理队列。
 *  女优走分批可见列表，避免 /actress 合并后上百位一次性打爆头像请求。 */
watch([pagedCards, visibleActresses, actressVisibleCount, yearPlaylists, visibleYearCensored, visibleYearChineseSub, yearCensoredVisible, yearChineseVisible, yearData, yearView, activeTab, home, plVisible, rowActive], () => {
  if (showingActresses.value) {
    queueImages(visibleActresses.value.map(a => ({ key: avatarKey(a), url: a.avatar })));
  } else if (showingYear.value) {
    // 年度页按当前子 tab 排队：片单封面（只排「已激活行 × 可视窗口」内的槽位）/ 两个影片网格
    if (yearView.value === 'playlist') {
      // 首帧后测量可视槽数 + 挂行级观察器（plVisible/rowActive 更新会再触发本 watch）
      void nextTick(() => { measureStrips(); observeRows(); });
      queueImages(yearPlaylists.value
        .filter(p => rowActive[p.code])
        .flatMap(p => p.covers.slice(0, visibleCountOf(p)).map((c, ci) => ({ key: plKey(p, ci), url: c }))));
    } else {
      queueImages(visibleYearCensored.value.map(c => ({ key: c.videoId, url: c.cover })));
      queueImages(visibleYearChineseSub.value.map(c => ({ key: c.videoId, url: c.cover })));
    }
  } else {
    queueImages(pagedCards.value.map(c => ({ key: c.videoId, url: c.cover })));
  }
}, { immediate: true });
</script>

<style scoped>
/* 根容器十件套由 .ds-view-root 提供；这里只声明具名容器，断点按内容区实际宽度 */
.nf-panel { container: nf / inline-size; }

/* ===== 面板工具栏（与 BestRatedPanel / ActorRankingPanel 同款） ===== */
.panel-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0; flex-wrap: wrap;
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.head-left {
  display: flex; align-items: center; gap: var(--sp-2);
  min-width: 0; flex-wrap: wrap;
}
.panel-title {
  font-size: var(--fs-lg); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug); color: var(--window-fg);
}
.fetch-time, .head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.nf-revalidating {
  font-size: var(--fs-xs); color: var(--el-color-primary);
  padding: 1px 8px; border-radius: var(--r-full);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.nf-stale {
  font-size: var(--fs-xs);
  color: color-mix(in srgb, var(--el-color-warning) 85%, var(--window-fg));
}
.avatar-progress {
  display: inline-flex; align-items: center; gap: var(--sp-2);
  font-size: var(--fs-xs); color: var(--window-muted-fg);
}
.avatar-progress-track {
  width: 64px; height: 4px; border-radius: var(--r-full);
  background: var(--sidebar-hover-bg); overflow: hidden;
}
.avatar-progress-track i {
  display: block; height: 100%; border-radius: inherit;
  background: var(--el-color-primary);
  transition: width var(--dur-base) var(--ease-standard);
}
.head-right { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }
.nf-year-sel { width: 116px; }

.alert-line {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4);
  font-size: var(--fs-xs); color: var(--window-muted-fg); flex-shrink: 0;
}

/* ===== 网格与卡片 ===== */
.panel-body { flex: 1 1 auto; min-height: 0; }
.grid {
  display: grid;
  /* 横向卡片：Netflav 封面/阅览图都是横版（DMM pl.jpg 713x480，og:image 713x480），
     竖版 147:200 会裁掉一半画面 —— 对齐站点的 _16x10 卡片比例 */
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: var(--sp-3); padding: var(--sp-4);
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
.cover-box {
  position: relative; width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: var(--r-sm); overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex; align-items: center; justify-content: center;
}
.cover-box img {
  width: 100%; height: 100%; object-fit: cover; display: block;
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.card:hover .cover-box img { transform: scale(1.05); }
.cover-fallback {
  padding: 0 var(--sp-2);
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  line-height: var(--lh-snug); text-align: center;
  color: var(--window-muted-fg);
}
.missav-flag {
  position: absolute; top: var(--sp-1); right: var(--sp-1);
  padding: 0 var(--sp-2); border-radius: var(--r-full);
  font-size: var(--fs-2xs); line-height: 18px;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 14%, var(--card-bg));
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 35%, transparent);
}
/* 不感兴趣 / 已查看 / 已缓存：与 MissAV 分列左右，状态之间竖排避免叠角标 */
.nf-state-flags {
  position: absolute; top: var(--sp-1); left: var(--sp-1);
  z-index: 2;
  display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
}
.nf-dislike-flag,
.nf-viewed-flag,
.nf-cached-flag {
  padding: 0 var(--sp-2); border-radius: var(--r-full);
  font-size: var(--fs-2xs); line-height: 18px;
  color: #fff;
}
.nf-dislike-flag { background: rgba(245, 108, 108, .92); }
.nf-viewed-flag { background: rgba(64, 158, 255, .92); }
.nf-cached-flag { background: rgba(120, 130, 150, .9); }
.cover-hint {
  position: absolute; left: 0; right: 0; bottom: 0;
  padding: 3px 0 4px; text-align: center;
  font-size: var(--fs-2xs); letter-spacing: var(--ls-snug);
  color: #fff;
  background: linear-gradient(180deg, transparent, var(--overlay-bg));
  opacity: 0; transform: translateY(6px); pointer-events: none;
  transition: opacity var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-decelerate);
}
.card:hover .cover-hint { opacity: 1; transform: translateY(0); }

.vid {
  margin-top: var(--sp-2);
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug); color: var(--window-fg);
}
.title {
  margin-top: 2px; font-size: var(--fs-xs);
  line-height: var(--lh-snug); color: var(--window-muted-fg);
  min-height: 30px;
}
.clamp-2 {
  display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2;
  -webkit-box-orient: vertical; overflow: hidden;
}
.card-sub {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-1); margin-top: var(--sp-1);
  font-size: var(--fs-xs); color: var(--window-muted-fg);
}
.code-chip {
  display: inline-flex; align-items: center; gap: 3px;
  max-width: 62%;
  padding: 0 var(--sp-1); border-radius: var(--r-full);
  border: 1px solid var(--divider-color);
  background: var(--sidebar-hover-bg);
  color: var(--window-sub-fg);
  font-size: var(--fs-2xs); line-height: 18px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.code-chip:hover {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}

/* 女优列表：与 ActorRankingPanel 的 .rank-card / .avatar-box 同一套视觉，
   圆形头像 + 名称 + 影片数。用 .nf- 前缀避免 scoped 类名跨组件重复；改样式要两处同步。 */
.actress-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
  gap: var(--sp-3); padding: var(--sp-4);
}
.actress-card {
  display: flex; flex-direction: column; align-items: center;
  gap: var(--sp-2); text-align: center;
  padding: var(--sp-3) var(--sp-2) var(--sp-2);
}
.nf-avatar {
  position: relative;
  width: 64px; height: 64px;
  margin: var(--sp-1) auto var(--sp-2);
  border-radius: var(--r-full);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex; align-items: center; justify-content: center;
}
.nf-avatar img {
  width: 100%; height: 100%; object-fit: cover; display: block;
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.actress-card:hover .nf-avatar img { transform: scale(1.06); }
.nf-avatar-fallback {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  font-size: var(--fs-2xl); font-weight: var(--fw-bold);
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
/* 头像代理下载中：shimmer + 小转圈，避免「一片首字」看起来像没在加载 */
.nf-avatar.is-loading { background: var(--sidebar-hover-bg); }
.nf-avatar-loading {
  position: relative; width: 100%; height: 100%; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
}
.nf-avatar-loading::after {
  content: ''; position: absolute; inset: 0;
  background: linear-gradient(100deg, transparent 20%,
    color-mix(in srgb, var(--window-bg) 55%, transparent) 50%, transparent 80%);
  transform: translateX(-100%);
  animation: nf-shimmer 1.2s linear infinite;
}
.nf-avatar-spinner {
  position: relative; z-index: 1;
  width: 18px; height: 18px; border-radius: var(--r-full);
  border: 2px solid color-mix(in srgb, var(--el-color-primary) 25%, transparent);
  border-top-color: var(--el-color-primary);
  animation: nf-spin .8s linear infinite;
}
@keyframes nf-shimmer { to { transform: translateX(100%); } }
@keyframes nf-spin { to { transform: rotate(360deg); } }
.nf-name { font-size: var(--fs-sm); font-weight: var(--fw-medium); max-width: 100%; }
.nf-count { font-size: var(--fs-xs); color: var(--window-muted-fg); }

/* ===== 骨架 / 加载更多 ===== */
.ph-img {
  width: 100%; aspect-ratio: 16 / 10;
  border-radius: var(--r-sm); background: var(--sidebar-hover-bg);
}
.ph-line {
  height: 11px; width: 80%; margin-top: var(--sp-2);
  border-radius: var(--r-sm); background: var(--sidebar-hover-bg);
}
.ph-line.short { width: 55%; }
.ph-img.round {
  width: 64px; aspect-ratio: 1; border-radius: var(--r-full);
  margin: var(--sp-1) auto var(--sp-2);
}
.nf-pager {
  display: flex; justify-content: center;
  padding: var(--sp-3) var(--sp-4);
}

/* ===== 年度精選：子 tab（演员/片单/有码/中文）+ 各自视图 ===== */
/* 单个区块没解析到内容时的内联空态（subnav 常驻，不整体顶掉） */
/* ===== 年度精選：单行工具条（年份 + 区块 pill + 进度/刷新），替代旧双行 subnav ===== */
.nf-year-bar {
  display: flex; align-items: center; flex-wrap: wrap;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.nf-year-bar .nf-year-sel { width: 96px; flex-shrink: 0; }
.nf-pills { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.nf-pill {
  height: 26px; padding: 0 12px;
  font-size: var(--fs-xs); font-weight: var(--fw-medium);
  white-space: nowrap;
  border-radius: var(--r-full);
  border: 1px solid transparent;
  background: transparent; color: var(--window-sub-fg);
  cursor: pointer; user-select: none;
  transition: color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.nf-pill:hover { color: var(--window-fg); background: var(--sidebar-hover-bg); }
.nf-pill.active {
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--el-color-primary) 38%, transparent);
  font-weight: var(--fw-semibold);
}
.nf-pill-count { margin-left: 5px; font-size: var(--fs-2xs); opacity: .75; }
.nf-bar-spacer { flex: 1 1 auto; }
.nf-bar-loading { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.nf-year-blank {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--sp-3); padding: var(--sp-8, 64px) var(--sp-4);
  color: var(--window-muted-fg); font-size: var(--fs-sm);
}
/* 片单：一行一片单 —— 头部（片单码 + 前往片单）+ 全部封面横滚（站点原样式） */
.nf-playlist-list {
  display: flex; flex-direction: column;
  gap: var(--sp-3); padding: var(--sp-4);
}
.nf-playlist-row {
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg); overflow: hidden;
  cursor: pointer;
  transition: transform var(--dur-fast) var(--ease-spring),
              box-shadow var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.nf-playlist-row:hover {
  transform: translateY(-2px);
  border-color: var(--el-color-primary-light-5);
  box-shadow: var(--elev-2);
}
.pl-row-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-2); padding: var(--sp-2) var(--sp-3);
}
.pl-code { font-size: var(--fs-sm); font-weight: var(--fw-semibold); color: var(--window-fg); }
.pl-go {
  padding: 2px 12px; border-radius: var(--r-full);
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 40%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  color: var(--el-color-primary); font-size: var(--fs-xs); font-weight: var(--fw-semibold);
  cursor: pointer; transition: background var(--dur-fast) var(--ease-standard);
}
.pl-go:hover { background: color-mix(in srgb, var(--el-color-primary) 22%, transparent); }
/* 片单封面：从原来 104px 的横滚小条改成自适应网格 —— 横条时代一张图才 104×65，
   根本看不清番号。现在每行 minmax(132px,1fr)，封面 16/10 且明确给出高度，
   最多两行（超出折叠由外层滚动），图片能看清标题。 */
.pl-strip {
  /* 横向滚动的封面条：只渲染前 5 张大图，其余滚动到末尾/点 +N 追加渲染 */
  display: flex;
  gap: var(--sp-2);
  overflow-x: auto;
  padding: 0 var(--sp-3) var(--sp-3);
  scrollbar-width: thin;
}
.pl-slot {
  flex: 0 0 auto;
  width: 200px; aspect-ratio: 16 / 10;
  position: relative;
  border-radius: var(--r-sm); overflow: hidden;
  background: var(--sidebar-hover-bg);
  transition: box-shadow var(--dur-fast) var(--ease-standard);
}
/* 未渲染的占位槽：轻量空壳（无骨架动画 ×120），虚线边提示「此处有图未加载」 */
.pl-slot.is-pending {
  background: color-mix(in srgb, var(--sidebar-hover-bg) 55%, transparent);
  border: 1px dashed var(--divider-color);
}
.pl-slot.is-previewable { cursor: zoom-in; }
.pl-slot img {
  width: 100%; height: 100%; object-fit: cover; display: block;
  transition: transform var(--dur-slow) var(--ease-smooth);
}
.pl-slot-ph { width: 100%; height: 100%; }
.nf-playlist-row:hover .pl-slot img { transform: scale(1.05); }
.nf-playlist-row:hover .pl-slot { box-shadow: var(--elev-1); }

/* ===== 容器查询：侧栏可拖拽，不能用 @media 按窗口宽判断 ===== */
@container nf (max-width: 720px) {
  .panel-head { padding: var(--sp-2) var(--sp-3); }
  .grid { grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); }
  .head-right { flex-wrap: wrap; }
}
@container nf (max-width: 560px) {
  .grid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
  .actress-grid { grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); }
}
</style>
