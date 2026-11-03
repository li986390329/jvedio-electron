<!--
  发现栏目 · 影片详情面板（应用内查看）
  背景：榜单卡片此前点击后直接跳外部浏览器，来回切换代价高且看不到预览图/下载链接。
  现在改为在主窗口内右侧抽屉中展示：核心信息 + 预览图 + 评论里抽出的下载/预览链接。

  【结构】Teleport 到 body 的固定浮层：
    - 遮罩（点击关闭）+ 右侧面板（滑入）
    - 头部：番号 / 标题 / 状态标记 / 操作（在库中查看、刷新、浏览器打开、关闭）
    - 主体：封面 + 元信息 → 类别 / 演员 → 预览图（点开大图）→ 下载链接 → 用户评论

  【三个坑，改这里前务必知道】
  1. 浮层必须避开顶部标题栏：无边框窗的 .title-bar 是 z-index 3000 的自定义标题栏，
     .vd-root 若 inset:0 会把头部操作按钮顶到标题栏底下（看得见却点不到）。
  2. 封面此前是 object-fit:cover —— 海报被裁掉一圈「看不全」；现在改 contain 并放大，
     右侧信息同步加大字号，避免「图小、字小、一片空白」。
  3. 大图预览的左右翻页此前等于没有：按钮尺寸小、与关闭手势抢点击、没有键盘与胶片条。
     现在左右按钮独立热区 + ←/→ 键盘 + 底部胶片条 + 封面也进序列。
  远程图可能被墙：封面与预览图都做了「主图 → 镜像兜底 → 占位」三级降级。
-->
<template>
  <Teleport to="body">
    <Transition name="vd">
      <div v-if="visible" class="vd-root">
        <div class="vd-mask" @click="close" />

        <aside class="vd-panel" role="dialog" aria-modal="true" aria-label="影片详情">
          <!-- ===== 头部 ===== -->
          <header class="vd-head">
            <div class="head-main">
            <div class="head-line">
              <span class="vd-vid ds-num">{{ detail?.vid || item?.vid || '—' }}</span>
              <FetchStateTag :loading="loading" :payload="payload" />
              <!--
                入库状态三种：**必须在 succeeded 之后才判定**。
                加载中说「未收录」会闪一下错误的颜色，所以只有 succeeded 出现未命中才给「未收录」。
              -->
              <el-tag v-if="detail?.inLibrary" size="small" type="success" effect="dark">已在库</el-tag>
              <el-tag v-else-if="detail" size="small" type="info" effect="plain">
                {{ detail.vid ? '本地未收录' : '无番号，无法比对本地库' }}
              </el-tag>
              <!--
                意向收藏标记：与「已在库」并列 —— 一个说「本地库里有没有这部片子」，
                一个说「我有没有把它收进清单」，两件事互不蕴含，得各给一个标记。
                取的是本地查到的 wished（点按钮会立刻变），不是 payload 里的快照：
                否则刚点完「收藏」，标记要等到下次重新抓取才跟着变。
              -->
              <el-tag v-if="wished" size="small" type="warning" effect="dark">已收藏</el-tag>
            </div>
              <h3 class="vd-title">{{ detail?.title || item?.title || '影片详情' }}</h3>
            </div>

            <div class="head-ops">
              <el-button
                v-if="detail?.inLibrary || item?.inLibrary"
                size="small"
                type="primary"
                :icon="Search"
                @click="onSearchVid">
                在库中查看
              </el-button>
              <el-button
                size="small"
                :type="wished ? 'warning' : 'default'"
                :icon="wished ? StarFilled : Star"
                :loading="wishPending"
                :title="wished ? '取消意向收藏' : '加入意向收藏（发现 → 意向收藏可查看清单）'"
                @click="onToggleWish">
                {{ wished ? '已收藏' : '收藏' }}
              </el-button>
              <el-button size="small" :icon="Refresh" :loading="loading" @click="() => load(true)">
                刷新
              </el-button>
              <el-button
                size="small"
                :icon="Link"
                title="在系统浏览器中打开详情页"
                @click="openSource">
                浏览器打开
              </el-button>
              <button class="icon-btn" title="关闭（Esc）" @click="close">
                <el-icon><Close /></el-icon>
              </button>
            </div>
          </header>

          <!-- ===== 主体 ===== -->
          <el-scrollbar class="vd-body">
            <!-- 三态块：错误块 / 提示条 / 骨架 / 空态 / 主体，判据统一走 view-state.ts -->
            <StateBlock
              :loading="loading"
              :error="errorText"
              :has-data="!!detail"
              empty-text="没有解析到影片详情">
              <template #error-action>
                <el-button size="small" :icon="Link" @click="openSource">改为浏览器打开</el-button>
              </template>

              <!-- 骨架：几何是本页特有的（横版电影感构图），留在本地 CSS -->
              <template #skeleton>
                <div class="vd-skeleton">
                  <div class="sk-hero">
                    <div class="ds-skeleton sk-cover"></div>
                    <div class="sk-lines">
                      <div v-for="n in 8" :key="n" class="ds-skeleton sk-line" :style="{ width: `${90 - n * 6}%` }"></div>
                    </div>
                  </div>
                </div>
              </template>

              <template v-if="detail">
              <!-- 概览：横向电影感主视觉
                   构图说明：封面做「模糊铺底 + 前景海报」，海报不再被强制成竖版比例
                   （站点横版封面居多，强拉 147/200 会压出大片灰边）；右侧用
                   评分条 + 信息网格 + 数据轨填满横向空间，避免「左边很高、右边很空」。 -->
              <section class="vd-hero" :class="{ 'no-cover': !coverSrc }">
                <div
                  v-if="coverSrc"
                  class="hero-bg"
                  :style="{ backgroundImage: `url(&quot;${coverSrc}&quot;)` }"
                  aria-hidden="true"></div>
                <div class="hero-scrim" aria-hidden="true"></div>

                <div class="hero-inner">
                  <figure class="cover-box" :class="{ clickable: !!coverSrc }" @click="openLightbox(0)">
                    <img
                      v-if="coverSrc"
                      :src="coverSrc"
                      :alt="detail.vid"
                      referrerpolicy="no-referrer"
                      @error="onCoverError" />
                    <div v-else class="cover-fallback">{{ detail.vid || '—' }}</div>
                    <span v-if="coverSrc" class="cover-zoom" title="点击看大图">
                      <el-icon><ZoomIn /></el-icon>
                    </span>
                  </figure>

                  <div class="hero-info">
                    <!-- 评分：大数字 + 进度条，成为右侧视觉锚点 -->
                    <div class="score-line">
                      <div class="score-num ds-num">{{ detail.rating ? detail.rating.toFixed(2) : '—' }}</div>
                      <div class="score-side">
                        <!-- <span class="score-k">站内评分</span> -->
                        <div class="score-bar" role="presentation">
                          <i :style="{ width: `${Math.min(100, Math.max(0, (detail.rating || 0) * 10))}%` }"></i>
                        </div>
                        <span class="score-sub ds-num">满分 10</span>
                      </div>
                    </div>

                    <div class="meta-grid">
                      <div class="meta-item"> 
                        <span class="k">识别码</span>
                        <span class="v ds-num">{{ detail.vid || '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">发行日期</span>
                        <span class="v ds-num">{{ detail.releaseDate || '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">时长</span>
                        <span class="v ds-num">{{ detail.duration ? `${detail.duration} 分钟` : '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">导演</span>
                        <span class="v">{{ detail.director || '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">制作商</span>
                        <span class="v">{{ detail.maker || '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">发行商</span>
                        <span class="v">{{ detail.label || '—' }}</span>
                      </div>
                    </div>

                    <!-- 数据轨：想要 / 看过 / 拥有 -->
                    <div class="stat-rail">
                      <div class="stat">
                        <b class="ds-num">{{ detail.wanted || 0 }}</b>
                        <span>想要</span>
                      </div>
                      <div class="stat">
                        <b class="ds-num">{{ detail.watched || 0 }}</b>
                        <span>看过</span>
                      </div>
                      <!-- <div class="stat">
                        <b class="ds-num">{{ detail.owned || 0 }}</b>
                        <span>拥有</span>
                      </div> -->
                    </div>
                  </div>
                </div>
              </section>

              <!-- 类别 -->
              <section v-if="detail.genres.length" class="vd-sec">
                <h4 class="sec-title">类别</h4>
                <div class="chip-row">
                  <span v-for="g in detail.genres" :key="g" class="chip">{{ g }}</span>
                </div>
              </section>

              <!-- 演员
                   标记三态必须分清（以前只有「有/没有」两态）：
                     actorId>0  → 已收录（可点，跳本地演员档案）
                     hasLocalImage → 库里没这个人，但磁盘上有历史头像
                     都没有      → 未收录
                   早先这里写的是「已收藏」，与头部「加入意向收藏」按钮同名不同义，
                   两条数据互相矛盾时会让人以为演员已经被收藏了。 -->
              <section v-if="detail.cast.length" class="vd-sec">
                <h4 class="sec-title">演员</h4>
                <div class="cast-row">
                  <button
                    v-for="c in detail.cast"
                    :key="c.name"
                    type="button"
                    class="cast-item"
                    :class="{ clickable: !!c.actorId }"
                    :title="castTitle(c)"
                    @click="onCastClick(c)">
                    <div class="avatar">
                      <img
                        v-if="castSrc(c)"
                        :src="castSrc(c)"
                        :alt="c.name"
                        loading="lazy"
                        referrerpolicy="no-referrer"
                        @error="onCastError(c)" />
                      <span v-else class="avatar-ph">{{ Array.from(c.name)[0] || '?' }}</span>
                    </div>
                    <span class="cast-name text-ellipsis">{{ c.name }}</span>
                    <span v-if="c.actorId" class="cast-flag is-owned">已收录</span>
                    <span v-else-if="c.hasLocalImage" class="cast-flag is-image">有头像</span>
                    <span v-else class="cast-flag is-none">未收录</span>
                  </button>
                </div>
              </section>

              <!-- 预览图 -->
              <section v-if="detail.thumbs.length" class="vd-sec">
                <h4 class="sec-title">
                  预览图
                  <span class="sec-count ds-num">{{ detail.thumbs.length }}</span>
                  <!-- 预加载进度：看不到这一行时说明图已经全在本地缓存里了 -->
                  <span v-if="preload.running" class="sec-load ds-num">
                    预加载 {{ preload.done }}/{{ preload.total }}
                  </span>
                </h4>
                <p v-if="thumbsAllBroken" class="sec-hint">
                  站点预览图在当前网络下不可达（多为图床被墙），可点「浏览器打开」在网页中查看
                </p>
                <div class="thumb-grid">
                  <button
                    v-for="(t, i) in detail.thumbs"
                    :key="`${t.full}-${i}`"
                    type="button"
                    class="thumb-tile"
                    :class="{ broken: thumbBroken(i) }"
                    @click="openLightbox(i + 1)">
                    <img class="ds-img-cover"
                      v-if="!thumbBroken(i)"
                      :src="t.thumb"
                      :alt="`预览图 ${i + 1}`"
                      loading="lazy"
                      referrerpolicy="no-referrer"
                      @error="onThumbError(i)" />
                    <span v-else class="tile-ph ds-num">{{ i + 1 }}</span>
                  </button>
                </div>
              </section>

              <!-- 下载 / 预览链接 -->
              <section v-if="linkGroups.length" class="vd-sec">
                <h4 class="sec-title">
                  资源链接
                  <span class="sec-count ds-num">{{ detail.links.length }}</span>
                </h4>
                <div v-for="g in linkGroups" :key="g.kind" class="link-group">
                  <div class="group-head">
                    <span class="group-tag" :class="`t-${g.kind}`">{{ g.label }}</span>
                    <span class="group-count ds-num">{{ g.items.length }}</span>
                  </div>
                  <div v-for="l in g.items" :key="l.url" class="link-row">
                    <div class="link-main">
                      <div class="link-title" :title="l.url">{{ l.title }}</div>
                      <div class="link-sub">
                        <span class="host">{{ l.host }}</span>
                        <span v-if="l.from">· 来自 {{ l.from }}</span>
                        <span v-if="l.date">· {{ l.date }}</span>
                      </div>
                    </div>
                    <div class="link-ops">
                      <el-button size="small" :icon="DocumentCopy" @click="copyLink(l)">复制</el-button>
                      <el-button size="small" type="primary" :icon="Link" @click="openLink(l)">打开</el-button>
                    </div>
                  </div>
                </div>
                <p class="sec-hint">链接来自站点评论区，由网友发布，请自行判断安全性</p>
              </section>

              <!-- 评论 -->
              <section v-if="detail.comments.length" class="vd-sec">
                <h4 class="sec-title">
                  用户评论
                  <span class="sec-count ds-num">{{ detail.comments.length }}</span>
                </h4>
                <div class="cmt-list">
                  <div v-for="c in shownComments" :key="c.id || c.text" class="cmt">
                    <div class="cmt-head">
                      <span class="cmt-user">{{ c.user || '匿名' }}</span>
                      <span v-if="c.rating" class="cmt-score ds-num">{{ c.rating }}</span>
                      <span class="cmt-date ds-num">{{ c.date }}</span>
                    </div>
                    <!-- 正文按片段渲染：[url=…]點擊進入下載[/url] 保留成可点链接 -->
                    <p class="cmt-text">
                      <template v-for="(s, si) in segmentsOf(c)" :key="si">
                        <a
                          v-if="s.type === 'link'"
                          class="cmt-link"
                          :href="s.url"
                          :title="s.url"
                          @click.prevent="openSegLink(s)">{{ s.text }}</a>
                        <span v-else>{{ s.text }}</span>
                      </template>
                    </p>
                  </div>
                </div>
                <button
                  v-if="detail.comments.length > shownComments.length"
                  class="more-btn"
                  @click="showAll = true">
                  展开剩余 {{ detail.comments.length - shownComments.length }} 条
                </button>
              </section>

              <p v-if="payload?.fetchedAtText" class="vd-foot">
                本次内容获取时间：{{ payload.fetchedAtText }}
              </p>
              </template>
            </StateBlock>
          </el-scrollbar>
        </aside>

        <!-- ===== 预览图大图：左右翻页 + 键盘 + 胶片条 ===== -->
        <Transition name="lb">
          <div v-if="lb.open" class="lb-root" @click.self="lb.open = false">
            <div class="lb-stage">
              <button
                class="lb-nav prev"
                :disabled="gallery.length < 2"
                title="上一张（←）"
                @click.stop="stepLightbox(-1)">
                <el-icon><ArrowLeft /></el-icon>
              </button>

              <div class="lb-frame">
                <img
                  v-if="lbSrc"
                  class="lb-img"
                  :src="lbSrc"
                  :alt="currentLabel"
                  referrerpolicy="no-referrer"
                  @error="onLbError" />
                <div v-else class="lb-broken">
                  <el-icon><PictureFilled /></el-icon>
                  <p>这张图在当前网络下加载失败</p>
                  <el-button size="small" :icon="Link" @click.stop="openCurrentOriginal">
                    用浏览器打开原图
                  </el-button>
                </div>
              </div>

              <button
                class="lb-nav next"
                :disabled="gallery.length < 2"
                title="下一张（→）"
                @click.stop="stepLightbox(1)">
                <el-icon><ArrowRight /></el-icon>
              </button>
            </div>

            <span class="lb-index ds-num">{{ lb.index + 1 }} / {{ gallery.length }}</span>
            <span class="lb-label">{{ currentLabel }}</span>

            <!-- 胶片条：直接跳到某一张，比只能左右点更省事 -->
            <div v-if="gallery.length > 1" class="lb-strip" @click.stop>
              <button
                v-for="(g, i) in gallery"
                :key="`${g.full}-${i}`"
                type="button"
                class="strip-tile"
                :class="{ on: i === lb.index }"
                :title="g.label"
                @click="lb.index = i">
                <img class="ds-img-cover"
                  v-if="!stripBroken(i)"
                  :src="g.thumb"
                  :alt="g.label"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                  @error="onStripError(i)" />
                <span v-else class="strip-ph ds-num">{{ i + 1 }}</span>
              </button>
            </div>

            <button class="icon-btn lb-close" title="关闭（Esc）" @click.stop="lb.open = false">
              <el-icon><Close /></el-icon>
            </button>
          </div>
        </Transition>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Refresh, Link, Close, Search, DocumentCopy, ZoomIn, PictureFilled,
  ArrowLeft, ArrowRight, Star, StarFilled,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { runActionData } from '@/composables/use-async-action';
import { useImageFallback, useImageFallbackGroup } from '@/composables/use-image-fallback';
import { toFileUrl } from '@/utils/image.utils';
import { openInBrowser } from '@/utils/open-external';
import { preloadImages } from '@/utils/image-preload';
import StateBlock from '@/components/common/StateBlock.vue';
import FetchStateTag from './FetchStateTag.vue';
import type {
  VideoDetail, VideoDetailCast, VideoDetailComment, VideoDetailCommentSegment,
  VideoDetailLink, VideoDetailPayload, VideoRankItem, WishInput,
} from '@/types';

const props = defineProps<{ visible: boolean; item?: VideoRankItem | null }>();
const emit = defineEmits<{
  close: [];
  searchVid: [vid: string];
  wishChanged: [];
  /** 点击已收录演员 → 打开演员列表页并选中该演员（actorId + 名字） */
  gotoActor: [actorId: number, name: string];
}>();

const { api, hasApi } = useApi();

const loading = ref(false);
const payload = ref<VideoDetailPayload | null>(null);
const errorText = ref('');
/**
 * 图片降级统一走候选链 —— 以前这里散着 5 个 broken Map
 * （coverLevel / brokenThumbs / brokenCast / lbLevels / stripBroken），
 * 每种的边界都不一样（有的少一级就放弃，有的到底了还在加计数）。
 */
const showAll = ref(false);

const detail = computed<VideoDetail | null>(() => payload.value?.detail || null);

/* ---------- 封面：本地已入库 → 主图 → 镜像 ---------- */
const { src: coverSrc, onError: onCoverError } = useImageFallback(() => {
  const d = detail.value;
  if (!d) return [];
  return [
    d.localCoverPath ? toFileUrl(d.localCoverPath) : '',
    d.coverUrl,
    d.coverFallbackUrl,
  ];
});

/* ---------- 演员头像：本地优先（key 用演员对象，换影片自动重来） ----------
   注意这里只有一级候选：主进程已经把「本地头像 vs 远程地址」的决策做完了
   （见 discovery-service.resolveLocalActorAvatar），渲染层再叠一条远程地址反而会让
   已经在本地的演员走一遍网络。 */
const castImgs = useImageFallbackGroup<VideoDetailCast>((c) => [
  c.localAvatarPath ? toFileUrl(c.localAvatarPath) : '',
]);

function castSrc(c: VideoDetailCast): string {
  return castImgs.srcOf(c);
}
function onCastError(c: VideoDetailCast): void {
  castImgs.onError(c);
}

/** 演员项提示：把「为什么是这个标记」讲清楚，否则三个色标没法自己解释 */
function castTitle(c: VideoDetailCast): string {
  if (c.actorId) {
    const alias = c.localAlias ? `（本地库中记为「${c.localAlias}」）` : '';
    return `本地演员库已收录${alias}，点击查看演员档案`;
  }
  if (c.hasLocalImage) return '本地演员库未收录（仅有历史缓存头像），同步演员后可查看档案';
  return '本地演员库未收录';
}

/** 点击演员演员：已收录 → 跳本地演员档案；未收录 → 只提示，不放一个点了没反应的按钮 */
function onCastClick(c: VideoDetailCast): void {
  if (!c.actorId) {
    ElMessage.info(`本地演员库未收录「${c.name}」，同步该演员后可查看档案`);
    return;
  }
  emit('gotoActor', c.actorId, c.localAlias || c.name);
}

/* ---------- 预览图 ---------- */
const thumbImgs = useImageFallbackGroup<number>((i) => [detail.value?.thumbs?.[i]?.thumb || '']);

function thumbBroken(i: number): boolean {
  return thumbImgs.isBroken(i);
}
function onThumbError(i: number): void {
  thumbImgs.onError(i);
}
const thumbsAllBroken = computed(() => {
  const d = detail.value;
  if (!d || !d.thumbs.length) return false;
  return d.thumbs.every((_, i) => thumbImgs.isBroken(i));
});

/* ---------- 大图浏览 ----------
   序列 = [封面, ...预览图]：封面也常是唯一能看清海报的地方。
   openLightbox(0) 是封面，预览图从第 1 项起。 */
interface GalleryItem { thumb: string; full: string; label: string }

const gallery = computed<GalleryItem[]>(() => {
  const d = detail.value;
  if (!d) return [];
  const out: GalleryItem[] = [];
  if (coverSrc.value) out.push({ thumb: coverSrc.value, full: coverSrc.value, label: '封面' });
  (d.thumbs || []).forEach((t, i) => {
    out.push({ thumb: t.thumb || t.full, full: t.full || t.thumb, label: `截图 ${i + 1}` });
  });
  return out;
});

const lb = reactive({ open: false, index: 0 });
/** 大图降级：原图(full) → 缩略图(thumb) → 放弃 */
const lbImgs = useImageFallbackGroup<number>((i) => {
  const it = gallery.value[i];
  return it ? [it.full, it.thumb] : [];
});
/** 胶片条缩略图降级 */
const stripImgs = useImageFallbackGroup<number>((i) => [gallery.value[i]?.thumb || '']);

const currentItem = computed<GalleryItem | null>(() => gallery.value[lb.index] || null);
const currentLabel = computed(() => currentItem.value?.label || '预览图');

const lbSrc = computed<string>(() => lbImgs.srcOf(lb.index));

function onLbError(): void {
  lbImgs.onError(lb.index);
}
function onStripError(i: number): void {
  stripImgs.onError(i);
}
function stripBroken(i: number): boolean {
  return stripImgs.isBroken(i);
}

/** 换了一部影片：按数字下标存的降级记录要清掉，否则上一部的"图挂了"会连累下一部 */
watch(detail, () => {
  thumbImgs.reset();
  stripImgs.reset();
  lbImgs.reset();
});

/* ---------- 图片预加载 ----------
   详情 panel 里十几张远程预览图，纯靠 <img loading="lazy"> 是「滚到哪才下载」，
   于是每滚一格都白块很久。这里在详情到手的第一时间把图拉进浏览器缓存，
   滚动时直接命中 —— 顺序也有讲究：封面（立刻要看）→ 预览图。 */
const preload = reactive({ running: false, done: 0, total: 0 });
/** 上一批预加载的取消器：换片 / 关面板时掐掉，别让旧请求抢新图的带宽 */
let preloadCtrl: AbortController | null = null;

function cancelPreload(): void {
  try { preloadCtrl?.abort() } catch { /* ignore */ }
  preloadCtrl = null;
  preload.running = false;
}

async function startPreload(): Promise<void> {
  cancelPreload();
  const d = detail.value;
  if (!d) return;
  // 过滤掉空串：进度条分母要等于「真的要下的图」，不能把没有封面也算进去
  const urls = [coverSrc.value, ...(d.thumbs || []).map(t => t.thumb || '')].filter(Boolean) as string[];
  if (!urls.length) return;
  const ctrl = new AbortController();
  preloadCtrl = ctrl;
  preload.running = true;
  preload.done = 0;
  preload.total = urls.length;
  // 封面先单发（并发 1），再拉预览图：第一屏要尽快可看
  await preloadImages([urls[0]], { concurrency: 1, timeoutMs: 15_000, signal: ctrl.signal });
  if (ctrl.signal.aborted) return;
  preload.done = 1;
  await preloadImages(urls.slice(1), {
    concurrency: 4,
    timeoutMs: 20_000,
    signal: ctrl.signal,
    onProgress: p => { preload.done = Math.min(urls.length, p.done + 1) },
  });
  if (ctrl.signal.aborted) return;
  preload.running = false;
}

watch(detail, () => { void startPreload(); });

/** 大图浏览：把当前 + 相邻两张的大图提前拉下来，左右翻页才不会每张都等。
    只预热相邻 —— 全部大图动辄几十 MB，没必要也没意义。 */
function preloadNeighbors(): void {
  const g = gallery.value;
  if (g.length < 2) return;
  const n = g.length;
  const idx = [(lb.index + n - 1) % n, lb.index, (lb.index + 1) % n];
  const urls = idx.map(i => g[i]?.full || g[i]?.thumb || '');
  void preloadImages(urls.filter(Boolean), { concurrency: 2, timeoutMs: 25_000 });
}

function openLightbox(i: number): void {
  if (!gallery.value.length) return;
  lb.index = Math.min(Math.max(0, i), gallery.value.length - 1);
  lb.open = true;
  nextTick(() => { preloadNeighbors(); });
}
function stepLightbox(step: number): void {
  const n = gallery.value.length;
  if (!n) return;
  lb.index = (lb.index + step + n) % n;
  preloadNeighbors();
}

function openCurrentOriginal(): void {
  openInBrowser(currentItem.value?.full || currentItem.value?.thumb);
}

/* ---------- 评论片段：链接可点 ---------- */
function segmentsOf(c: VideoDetailComment): VideoDetailCommentSegment[] {
  if (Array.isArray(c.segments) && c.segments.length) return c.segments;
  return [{ type: 'text', text: c.text || '' }];
}

function openSegLink(s: VideoDetailCommentSegment): void {
  openInBrowser(s.url);
}

/* ---------- 链接分组 ---------- */
const LINK_LABEL: Record<VideoDetailLink['kind'], string> = {
  download: '下载',
  preview: '在线预览',
  magnet: '磁力链接',
};
const linkGroups = computed(() => {
  const d = detail.value;
  if (!d) return [];
  const order: VideoDetailLink['kind'][] = ['download', 'preview', 'magnet'];
  return order
    .map(kind => ({
      kind,
      label: LINK_LABEL[kind],
      items: d.links.filter(l => l.kind === kind),
    }))
    .filter(g => g.items.length);
});

async function copyLink(l: VideoDetailLink): Promise<void> {
  try {
    await navigator.clipboard?.writeText(l.url);
    ElMessage.success('已复制链接');
  } catch {
    ElMessage.warning('复制失败，请手动选取');
  }
}

function openLink(l: VideoDetailLink): void {
  openInBrowser(l.url);
}

function openSource(): void {
  openInBrowser(detail.value?.sourceUrl || props.item?.detailUrl);
}

/* ---------- 意向收藏 ----------
   详情属于「应用内查看」入口，片子未必在本地库里。收藏把当时能拿到的信息
   整份存快照（番号/封面/评分/…），清单页离线也能看到收藏的是什么。 */
const wished = ref(false);
const wishPending = ref(false);

function wishPayload(): WishInput {
  const d = detail.value;
  const it = props.item;
  return {
    videoId: d?.videoId || it?.videoId || '',
    vid: d?.vid || it?.vid || '',
    title: d?.title || it?.title || '',
    coverUrl: d?.coverUrl || it?.coverUrl || '',
    coverFallbackUrl: d?.coverFallbackUrl || it?.coverFallbackUrl || '',
    sourceUrl: d?.sourceUrl || it?.detailUrl || '',
    releaseDate: d?.releaseDate || '',
    duration: Number(d?.duration) || 0,
    rating: Number(d?.rating) || 0,
    director: d?.director || '',
    maker: d?.maker || '',
    label: d?.label || '',
    genres: Array.isArray(d?.genres) ? [...d.genres] : [],
    cast: (d?.cast || []).map(c => c?.name).filter(Boolean) as string[],
  };
}

async function refreshWishState(): Promise<void> {
  const p = wishPayload();
  if (!p.videoId && !p.vid) { wished.value = false; return; }
  const r = await runActionData(() => api.discovery.wishlistHas(p), { silent: true });
  wished.value = !!r?.has;
}

async function onToggleWish(): Promise<void> {
  const p = wishPayload();
  if (!p.videoId && !p.vid) {
    ElMessage.warning('这部片子没有番号/影片 ID，无法加入收藏');
    return;
  }
  wishPending.value = true;
  try {
    if (wished.value) {
      const r = await runActionData(() => api.discovery.wishlistRemove(p), { label: '取消收藏' });
      if (r?.removed) {
        wished.value = false;
        ElMessage.success('已从意向收藏移除');
        emit('wishChanged');
      }
    } else {
      const r = await runActionData(() => api.discovery.wishlistAdd(p), { label: '加入意向收藏' });
      if (r) {
        wished.value = true;
        ElMessage.success(r.added ? '已加入意向收藏，可在「发现 → 意向收藏」查看' : '已在意向收藏中（已刷新信息）');
        emit('wishChanged');
      }
    }
  } finally {
    wishPending.value = false;
  }
}

watch(detail, () => { void refreshWishState(); });

function onSearchVid(): void {
  const vid = detail.value?.vid || props.item?.vid;
  if (!vid) return;
  emit('searchVid', vid);
  close();
}

/* ---------- 评论展开 ---------- */
const shownComments = computed(() => {
  const list = detail.value?.comments || [];
  return showAll.value ? list : list.slice(0, 5);
});

/* ---------- 加载 ---------- */
async function load(force = false): Promise<void> {
  const it = props.item;
  if (!it) return;
  if (!hasApi || !api?.discovery?.videoDetail) {
    errorText.value = '当前环境不支持在线详情（缺少 discovery IPC）';
    return;
  }
  loading.value = true;
  errorText.value = '';
  if (!payload.value) payload.value = null; // 仅首次无数据时清空；强制刷新时保留旧内容避免闪烁（DISC-2）
  try {
    const r = await api.discovery.videoDetail({
      videoId: it.videoId || '',
      url: it.detailUrl || '',
      force,
    });
    if (r?.ok && r.data) {
      payload.value = r.data;
      // 图片降级记录由 watch(detail) 统一清，不用在这里逐个 reset
      showAll.value = false;
      if (r.data.stale) {
        errorText.value = `重新获取失败，当前展示上次缓存内容：${r.data.error || '网络错误'}`;
      }
    } else {
      errorText.value = r?.error || '获取详情失败';
    }
  } catch (e: any) {
    errorText.value = e?.message || String(e);
  } finally {
    loading.value = false;
  }
}

function close(): void {
  lb.open = false;
  emit('close');
}

/* ---------- 键盘：Esc 关闭；大图打开时 ←/→ 翻页 ---------- */
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (lb.open) { lb.open = false; return; }
    close();
    return;
  }
  if (!lb.open) return;
  if (e.key === 'ArrowLeft') { stepLightbox(-1); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { stepLightbox(1); e.preventDefault(); }
}

watch(() => props.visible, v => {
  if (v) {
    window.addEventListener('keydown', onKey);
    void load(false);
  } else {
    window.removeEventListener('keydown', onKey);
    lb.open = false;
    // 面板关了，还在排队的图没必要继续下载（用户在看别的）
    cancelPreload();
    wished.value = false;
  }
});

// 面板开着时换片（榜单里点另一张卡）→ 重新加载
watch(() => props.item?.videoId || props.item?.vid, () => {
  if (props.visible) void load(false);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  cancelPreload();
});

defineExpose({ load });
</script>

<style scoped>
/* ===== 浮层骨架 ===== */
.vd-root {
  position: fixed;
  /* 关键：无边框窗的自定义标题栏 z-index=3000，浮层必须从标题栏下方开始，
     否则头部右侧的「刷新 / 浏览器打开 / 关闭」会被标题栏压住 —— 看得见却点不到。 */
  top: var(--titlebar-height, 30px);
  right: 0;
  bottom: 0;
  left: 0;
  /* 必须高于演员作品面板（2200）：详情也会从作品面板里打开，
     层级低了会被父面板整块盖住 —— 看得见却点不到。 */
  z-index: 2400;
  display: flex;
  justify-content: flex-end;
}
.vd-mask {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, .45);
}
html:not(.dark) .vd-mask {
  background: rgba(20, 24, 31, .32);
  backdrop-filter: blur(2px);
}

.vd-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(920px, 94vw);
  height: 100%;
  background: var(--window-bg);
  color: var(--window-fg);
  border-left: 1px solid var(--divider-color);
  box-shadow: var(--elev-3);
  /* 容器查询：真实可用宽由面板自身决定，断点必须查容器而不是视口 */
  container: vd / inline-size;
}

/* 进出场：遮罩淡入 + 面板右侧滑入 */
.vd-enter-active, .vd-leave-active {
  transition: opacity var(--dur-base) var(--ease-standard);
}
.vd-enter-active .vd-panel, .vd-leave-active .vd-panel {
  transition: transform var(--dur-slow) var(--ease-decelerate);
}
.vd-enter-from, .vd-leave-to { opacity: 0; }
.vd-enter-from .vd-panel, .vd-leave-to .vd-panel { transform: translateX(28px); }

/* ===== 头部 ===== */
.vd-head {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.head-main { flex: 1; min-width: 0; }
.head-line {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}
.vd-vid {
  font-size: var(--fs-xl);
  font-weight: var(--fw-bold);
  letter-spacing: var(--ls-snug);
  color: var(--el-color-primary);
}
.vd-title {
  margin: 4px 0 0;
  font-size: var(--fs-base);
  font-weight: var(--fw-regular);
  line-height: var(--lh-snug);
  color: var(--window-sub-fg);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.head-ops {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-shrink: 0;
}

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
              color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-standard);
}
.icon-btn:hover {
  color: var(--window-fg);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.icon-btn:hover .el-icon { transform: rotate(90deg); }
.icon-btn .el-icon { transition: transform var(--dur-base) var(--ease-spring); }

/* ===== 主体 ===== */
.vd-body {
  flex: 1 1 auto;
  min-height: 0;
}
.vd-body :deep(.el-scrollbar__wrap) { padding: var(--sp-4) var(--sp-4) var(--sp-6); }

/* 错误块 / 提示条：统一走 design-system 的 .ds-error / .ds-note，这里只补间距 */
.vd-body :deep(.ds-note) { margin-bottom: var(--sp-3); }

/* ===== 概览：横向电影感主视觉 =====
   层次（isolation 隔离，避免 backdrop 影响外部）：
     .hero-bg    封面放大模糊铺满 → 把剩下的横向空间变成「有内容的背景」
     .hero-scrim 斜向渐变遮罩 → 保证前景文字对比度，亮暗主题自动适配
     .hero-inner 海报（自然比例）+ 信息区 */
.vd-hero {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  background: var(--card-bg);
  isolation: isolate;
}
.hero-bg {
  position: absolute;
  inset: -32%;
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
  filter: blur(46px) saturate(1.3);
  transform: scale(1.04);
  opacity: .5;
  z-index: 0;
}
html:not(.dark) .hero-bg { opacity: .3; }
/* 斜向遮罩：左侧（海报+文字区）压得更实，右侧保留一点画面 */
.hero-scrim {
  position: absolute;
  inset: 0;
  z-index: 1;
  background: linear-gradient(
    102deg,
    color-mix(in srgb, var(--window-bg) 94%, transparent) 0%,
    color-mix(in srgb, var(--window-bg) 82%, transparent) 34%,
    color-mix(in srgb, var(--window-bg) 52%, transparent) 72%,
    color-mix(in srgb, var(--window-bg) 34%, transparent) 100%);
}
.hero-inner {
  position: relative;
  z-index: 2;
  display: flex;
  /* display: grid;
  grid-template-columns: clamp(160px, 23%, 216px) minmax(0, 1fr); */
  gap: var(--sp-5);
  padding: var(--sp-4);
  align-items: start;
  min-height: 236px;
}

.cover-box {
  position: relative;
  width: 100%;
  margin: 0;
  border-radius: var(--r-md);
  overflow: hidden;
  /* 不锁比例：横版/竖版封面都按自身比例显示，不再压出灰边 */
  display: flex;
  align-items: flex-start;
  justify-content: center;
  box-shadow: 0 14px 34px rgba(0, 0, 0, .38);
  background: color-mix(in srgb, var(--window-fg) 8%, var(--card-bg));
}
.cover-box img {
  width: 100%;
  height: auto;
  display: block;
}
.cover-box.clickable { cursor: zoom-in; }
.cover-box img { transition: transform var(--dur-slow) var(--ease-smooth); }
.cover-box.clickable:hover img { transform: scale(1.03); }
/* 没封面时给占位一个竖版比例，避免信息块挤成一条 */
.vd-hero.no-cover .cover-box { aspect-ratio: 147 / 200; align-items: center; }
.cover-zoom {
  position: absolute;
  right: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-full);
  background: rgba(0, 0, 0, .45);
  color: #fff;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.cover-box.clickable:hover .cover-zoom { opacity: 1; }
.cover-fallback {
  font-size: var(--fs-base);
  color: var(--window-muted-fg);
  padding: 0 var(--sp-2);
  text-align: center;
  word-break: break-all;
}

/* 右侧信息区：评分条 → 信息网格 → 数据轨，纵向三段填满，不留大片空白 */
.hero-info {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  /* min-width: 0; */
}
.score-line {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
}
.score-num {
  font-size: 40px;
  line-height: 1;
  font-weight: var(--fw-bold);
  letter-spacing: -0.02em;
  color: var(--fg-warning);
}
.score-side {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.score-k {
  flex-shrink: 0;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.score-bar {
  flex: 1 1 auto;
  height: 6px;
  border-radius: var(--r-full);
  overflow: hidden;
  background: color-mix(in srgb, var(--window-fg) 10%, transparent);
}
.score-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--el-color-warning), var(--el-color-warning-light-3));
  transition: width var(--dur-slow) var(--ease-decelerate);
}
.score-sub {
  flex-shrink: 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}

.stat-rail {
  display: flex;
  /* gap: var(--sp-2); */
  /* flex-wrap: wrap; */
}
.stat {
  flex: 1 1 92px;
  min-width: 87px;
  text-align: center;
  margin-right: 8px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: var(--sp-2);
  border-radius: var(--r-md);
  border: 1px solid var(--divider-color);
  background: color-mix(in srgb, var(--window-bg) 34%, transparent);
}
.stat b {
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  color: var(--window-fg);
}
.stat span {
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}

.meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(148px, 1fr));
  gap: var(--sp-2) var(--sp-4);
  align-content: start;
}
.meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding-bottom: var(--sp-2);
  border-bottom: 1px dashed var(--divider-color);
}
.meta-item .k {
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
}
.meta-item .v {
  min-width: 0;
  font-size: var(--fs-md);
  color: var(--window-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-item .v.score {
  color: var(--fg-warning);
  font-weight: var(--fw-semibold);
}

/* 分区 */
.vd-sec { margin-top: var(--sp-5); }
.sec-title {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: 0 0 var(--sp-3);
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--window-muted-fg);
}
/* 微型标签 + 渐隐细线：窄面板里比 el-divider 的贯通灰线更安静 */
.sec-title::after {
  content: '';
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, var(--divider-color), transparent);
}
.sec-count {
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 15px;
  color: var(--window-sub-fg);
  background: var(--sidebar-hover-bg);
}
/* 预加载进度：一眼区分「正在拉图」和「图全部就位」 */
.sec-load {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 15px;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.sec-hint {
  margin: var(--sp-2) 0 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}

/* chips */
.chip-row, .cast-row { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.chip {
  padding: 2px var(--sp-3);
  border-radius: var(--r-full);
  font-size: var(--fs-sm);
  color: var(--window-sub-fg);
  background: var(--sidebar-hover-bg);
  border: 1px solid var(--divider-color);
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.chip:hover {
  color: var(--el-color-primary);
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}

/* 演员
   button 元素自带的 padding/字体/背景要清掉，否则和 .chip 排在一起高度对不齐。 */
.cast-item {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 3px var(--sp-2) 3px 3px;
  border-radius: var(--r-full);
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  max-width: 240px;
  font: inherit;
  color: inherit;
  text-align: left;
  transition: border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
/* 「可点」要给明确反馈：只有本地有档案的演员点了才有去处 */
.cast-item.clickable { cursor: pointer; }
.cast-item.clickable:hover {
  border-color: color-mix(in srgb, var(--el-color-primary) 55%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.cast-item:not(.clickable) { cursor: help; }
.avatar {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: var(--r-full);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex;
  align-items: center;
  justify-content: center;
}
.avatar img { width: 100%; height: 100%; object-fit: cover; }
.avatar-ph { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.cast-name { font-size: var(--fs-sm); color: var(--window-fg); }
/* 三态标记：语义色当文字用（项目约定 --fg-* 才是文字变量） */
.cast-flag {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 14px;
  white-space: nowrap;
}
.cast-flag.is-owned {
  color: var(--fg-success);
  background: color-mix(in srgb, var(--el-color-success) 14%, transparent);
}
.cast-flag.is-image {
  color: var(--fg-info);
  background: color-mix(in srgb, var(--el-color-info) 14%, transparent);
}
.cast-flag.is-none {
  color: var(--window-muted-fg);
  background: var(--sidebar-hover-bg);
}

/* 预览图 */
.thumb-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: var(--sp-2);
}
.thumb-tile {
  position: relative;
  padding: 0;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-sm);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  aspect-ratio: 4 / 3;
  cursor: zoom-in;
  transition: border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
.thumb-tile:hover {
  transform: translateY(-2px);
  border-color: var(--el-color-primary);
}
/* 铺满父框的图片：下沉到 .ds-img-cover（design-system.css） */
.thumb-tile.broken { cursor: default; }
.thumb-tile.broken:hover { transform: none; border-color: var(--divider-color); }
.tile-ph {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}

/* 链接 */
.link-group { margin-bottom: var(--sp-3); }
.group-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-bottom: var(--sp-2);
}
.group-tag {
  padding: 1px 8px;
  border-radius: var(--r-sm);
  font-size: var(--fs-2xs);
  font-weight: var(--fw-semibold);
  border: 1px solid transparent;
}
.group-tag.t-download {
  color: var(--fg-success);
  background: color-mix(in srgb, var(--el-color-success) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-success) 34%, transparent);
}
.group-tag.t-preview {
  color: var(--fg-info);
  background: color-mix(in srgb, var(--el-color-info) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-info) 34%, transparent);
}
.group-tag.t-magnet {
  color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-warning) 34%, transparent);
}
.group-count { font-size: var(--fs-2xs); color: var(--window-muted-fg); }

.link-row {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  background: var(--card-bg);
  margin-bottom: var(--sp-2);
  transition: border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.link-row:hover {
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 7%, transparent);
}
.link-main { flex: 1; min-width: 0; }
.link-title {
  font-size: var(--fs-base);
  color: var(--window-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.link-sub {
  margin-top: 2px;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.link-sub .host { color: var(--window-sub-fg); }
.link-ops { display: flex; gap: var(--sp-2); flex-shrink: 0; }

/* 评论 */
.cmt-list { display: flex; flex-direction: column; gap: var(--sp-2); }
.cmt {
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-md);
  border: 1px solid var(--divider-color);
  background: var(--card-bg);
}
.cmt-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}
.cmt-user { color: var(--window-sub-fg); font-weight: var(--fw-medium); }
.cmt-score {
  padding: 0 5px;
  border-radius: var(--r-full);
  line-height: 14px;
  color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 16%, transparent);
}
.cmt-date { margin-left: auto; }
.cmt-text {
  margin: 4px 0 0;
  font-size: var(--fs-sm);
  line-height: var(--lh-normal);
  color: var(--window-fg);
  white-space: pre-wrap;
  word-break: break-word;
}
/* 评论里的链接：必须一眼看出是链接，且可点 */
.cmt-link {
  color: var(--el-color-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard);
}
.cmt-link:hover { color: var(--el-color-primary-light-3); }
.more-btn {
  margin-top: var(--sp-2);
  padding: var(--sp-1) var(--sp-3);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-full);
  background: transparent;
  color: var(--window-sub-fg);
  font-size: var(--fs-xs);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.more-btn:hover {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

.vd-foot {
  margin: var(--sp-5) 0 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
  text-align: right;
}

/* 骨架屏：与真实概览同构，避免加载完成时布局跳一下 */
.sk-hero {
  display: grid;
  grid-template-columns: clamp(160px, 23%, 216px) minmax(0, 1fr);
  gap: var(--sp-5);
  padding: var(--sp-4);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
}
.sk-cover { width: 100%; aspect-ratio: 147 / 200; border-radius: var(--r-md); }
.sk-lines { display: flex; flex-direction: column; gap: var(--sp-3); padding-top: var(--sp-2); }
.sk-line { height: 14px; border-radius: var(--r-sm); }

/* ===== 预览图大图 =====
   同样要避开标题栏；z-index 必须高于标题栏（3000），否则关闭按钮被压住点不到。 */
.lb-root {
  position: fixed;
  top: var(--titlebar-height, 30px);
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 3400;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  padding: var(--sp-4);
  background: rgba(0, 0, 0, .92);
}
/* 【必须 flex: 1 1 0】舞台高度不能被图片内容带着走 —— 见下方 .lb-img 的说明 */
.lb-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  width: 100%;
  min-height: 0;
  flex: 1 1 0;
}
.lb-frame {
  position: relative;
  flex: 1 1 0;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
/* 【关键】绝对定位铺满 + contain。
   以前是「裸 img，只给 max-width/max-height」：
     · 竖屏图固有高度很大，会把 flex 容器的 hypothetical size 撑起来，
       反挤下面的胶片条 → 胶片条被压矮 → 溢出 → 冒出竖向滚动条；
     · 横屏切竖屏时舞台高度随之变化，主图与胶片条一起跳一下。
   现在主图框永远等于舞台剩余空间，图片只在框内缩放，比例怎么变都不影响外框。 */
.lb-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: var(--r-sm);
}
.lb-broken {
  /* 加载失败时沿用同一个框：不会在竖/横之间换来换去导致布局抖 */
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  color: #c9ced6;
  font-size: var(--fs-sm);
}
.lb-broken .el-icon { font-size: 28px; opacity: .8; }
.lb-broken p { margin: 0; }

/* 左右翻页：独立大热区，不再和「点空白关闭」抢手势 */
.lb-nav {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 72px;
  border: none;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .12);
  color: #fff;
  font-size: 20px;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
.lb-nav:hover:not(:disabled) {
  background: rgba(255, 255, 255, .26);
  transform: scale(1.04);
}
.lb-nav:disabled { opacity: .3; cursor: default; }

.lb-index {
  flex: 0 0 auto;
  padding: 2px 12px;
  border-radius: var(--r-full);
  font-size: var(--fs-base);
  color: #fff;
  background: rgba(255, 255, 255, .16);
}
.lb-label { flex: 0 0 auto; font-size: var(--fs-xs); color: rgba(255, 255, 255, .66); }

/* 胶片条：直接跳页
   overflow-y 必须显式关掉：只写 overflow-x:auto 时另一个轴会算成 auto，
   一旦被主图区挤矮（见 .lb-img 的说明）就会在缩略图上冒出竖向滚动条。 */
.lb-strip {
  flex: 0 0 auto;
  display: flex;
  gap: 6px;
  max-width: 100%;
  padding: 6px;
  overflow-x: auto;
  overflow-y: hidden;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .06);
  scrollbar-width: thin;
}
.strip-tile {
  flex-shrink: 0;
  width: 52px;
  height: 40px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  overflow: hidden;
  background: rgba(255, 255, 255, .08);
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
/* 铺满父框的图片：下沉到 .ds-img-cover（design-system.css） */
.strip-tile:hover { transform: translateY(-2px); }
.strip-tile.on { border-color: var(--el-color-primary); }
.strip-ph {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .6);
}

.lb-close {
  position: absolute;
  top: var(--sp-3);
  right: var(--sp-4);
  color: #fff;
}
.lb-close:hover { color: #fff; }
.lb-enter-active, .lb-leave-active { transition: opacity var(--dur-base) var(--ease-standard); }
.lb-enter-from, .lb-leave-to { opacity: 0; }

/* ===== 响应式（容器查询：阈值按面板实际宽度定） ===== */
@container vd (max-width: 820px) {
  .score-num { font-size: 34px; }
  .meta-grid { grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); }
}
@container vd (max-width: 700px) {
  .hero-inner { grid-template-columns: clamp(132px, 26%, 180px) minmax(0, 1fr); gap: var(--sp-4); }
  .sk-hero { grid-template-columns: clamp(132px, 26%, 180px) minmax(0, 1fr); gap: var(--sp-4); }
  .hero-bg { filter: blur(34px); }
}
@container vd (max-width: 560px) {
  /* 窄面板：改成纵向堆叠，海报居中，信息铺满整宽 */
  .hero-inner, .sk-hero { grid-template-columns: minmax(0, 1fr); }
  .cover-box { max-width: 220px; margin: 0 auto; }
  .hero-scrim {
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--window-bg) 92%, transparent) 0%,
      color-mix(in srgb, var(--window-bg) 74%, transparent) 100%);
  }
  .head-ops :deep(.el-button span) { display: none; }
  .link-row { flex-wrap: wrap; }
  .link-ops { width: 100%; }
}
</style>
