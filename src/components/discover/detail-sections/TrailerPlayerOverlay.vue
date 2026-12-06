<!--
  预告片播放器浮层岛（F6-4 从 VideoDetailPanel.vue 程序化切片迁出）
  ----------------------------------------------------------------------------
  模板/私有样式为面板原实现逐字切片；播放器逻辑在 use-trailer-player（stage-1 已隔离）。
  共享结构类（.lb-root/.lb-stage/.lb-frame/.lb-img/.lb-broken/.lb-nav/.lb-index/.lb-label、
  .lb-enter-*/.lb-leave-* 过渡与 .icon-btn）由父组件 :deep 提供。

  注入契约：
    vid   —— getVid 语义（detail?.vid || item?.vid）
    links —— getLinks 语义（详情评论区链接，传给主进程做预告片线索）

  宿主交互（Esc 优先级保持原顺序）：
    父键盘 onKey 经 isOpen()/resetTrailer() 先处理预告片浮层，再处理大图/面板；
    头部封面格经 openTrailer() 打开浮层；面板关闭时父调 resetTrailer() 复位。
-->
<template>
        <!-- ===== 预告片播放器（照搬 other-func.js showTrailerOverlay） =====
             <video> 在弹层打开时只创建一次，之后切源 / 切画质复用同一元素：
             MP4 → el.src = url；HLS → hls.js attachMedia 生成 blob: URL。
             舞台内所有提示层都是绝对定位遮罩，与视频互斥，不再叠加。 -->
        <Transition name="lb">
          <div v-if="trailer.open && !trailer.minimized" class="lb-root tp-root" :class="{ 'is-minimized': trailer.minimized }" @click.self="resetTrailer()">
            <div v-if="trailer.minimized" class="tp-mini-row" @click="trailer.minimized = false">
              <el-icon><VideoPlay /></el-icon>
              <span class="text-ellipsis">{{ trailer.title }}</span>
              <span class="tp-state" :class="'is-' + trailerState">{{ trailerStateText }}</span>
              <button class="tp-mini-btn" @click.stop="trailer.minimized = false">恢复</button>
              <button class="tp-mini-btn" @click.stop="resetTrailer()">关闭</button>
            </div>
            <div class="tp-shell">
              <header class="tp-head">
                <div class="tp-head-main">
                  <span class="tp-title">🎞️ {{ trailer.title }}</span>
                  <span v-if="trailer.source" class="tp-source-chip">{{ trailer.source }}</span>
                  <span v-if="trailer.fromSuccess" class="tp-memory-chip">已记住</span>
                  <span class="tp-state" :class="`is-${trailerState}`">{{ trailerStateText }}</span>
                </div>
                <div class="tp-head-ops">
                  <el-button size="small" text :icon="Refresh" :loading="trailer.loading" @click="openTrailer(true)">重新解析</el-button>
                  <el-button v-if="trailer.fromSuccess" size="small" text @click="forgetTrailerSource">忘记此源</el-button>
                  <el-button size="small" text :icon="Download" :disabled="!trailer.playableUrl" @click="downloadTrailer">下载</el-button>
                  <button class="icon-btn tp-min" title="最小化（后台继续解析/播放）" @click.stop="trailer.minimized = true">
                    <el-icon><Minus /></el-icon>
                  </button>
                  <button class="icon-btn tp-close" title="关闭（Esc）" @click.stop="resetTrailer()">
                    <el-icon><Close /></el-icon>
                  </button>
                </div>
              </header>

              <div class="lb-stage trailer-stage tp-stage"
                :class="{ 'is-error': !!trailer.error, 'is-busy': trailer.loading }">
                <video
                  ref="trailerVideoEl"
                  :data-gen="trailer.gen"
                  class="trailer-video"
                  controls
                  autoplay
                  loop
                  playsinline
                  preload="auto"
                  @loadedmetadata="onTrailerProgress"
                  @loadeddata="onTrailerLoaded"
                  @canplay="onTrailerLoaded"
                  @playing="onTrailerPlaying"
                  @timeupdate="onTrailerTimeUpdate"
                  @progress="onTrailerProgress"
                  @volumechange="onTrailerVolumeChange"
                  @ended="onTrailerEnded"
                  @error="onTrailerError"></video>
                <div v-if="trailer.loading" class="tp-overlay tp-loading">
                  <el-icon class="is-loading"><Loading /></el-icon>
                  <span>{{ trailer.loadingText }}</span>
                  <small v-if="trailer.attempts.length">已跳过 {{ trailer.attempts.length }} 次尝试</small>
                </div>
                <div v-else-if="trailer.error" class="tp-overlay tp-broken lb-broken">
                  <el-icon><VideoPlay /></el-icon>
                  <span class="tp-broken-title">{{ trailer.error }}</span>
                  <small class="trailer-fail-note">
                    按脚本逻辑：先由浏览器真实加载当前源，失败切备用线路，仍失败才按已失败来源重新查询
                    （skip=DMM → source=JavTrailers,JavDB）。HLS 源由 hls.js 挂载 MediaSource 播放。
                  </small>
                  <div v-if="trailer.attempts.length" class="trailer-diag">
                    <div v-for="(a, i) in trailer.attempts.slice(-6)" :key="i" class="trailer-diag-row">
                      {{ shortUrl(a.url) }} · {{ a.reason }}
                    </div>
                  </div>
                  <div v-if="trailer.diagnostics.length" class="trailer-diag">
                    <div v-for="(d, i) in trailer.diagnostics" :key="`d${i}`" class="trailer-diag-row">· {{ d }}</div>
                  </div>
                  <el-button size="small" class="tp-retry" :icon="Refresh" @click="openTrailer(true)">重新解析</el-button>
                </div>
                <div v-else-if="trailer.url && !trailer.playing" class="tp-status">
                  {{ trailer.statusText || `正在加载 ${currentIsHls ? 'HLS（hls.js / MediaSource）' : 'MP4（原生播放）'}…` }}
                </div>
              </div>

              <section class="tp-info">
                <div class="tp-addr-row">
                  <span class="tp-addr-label">当前源地址</span>
                  <code class="tp-addr" :class="{ 'is-playable': !!trailer.playableUrl }" :title="trailer.currentUrl">
                    {{ trailer.currentUrl || '等待解析…' }}
                  </code>
                  <el-button v-if="trailer.currentUrl" size="small" text @click="copyUrl(trailer.currentUrl)">复制</el-button>
                  <el-button v-if="trailer.currentUrl" size="small" text @click="openInBrowser(trailer.currentUrl)">打开</el-button>
                </div>
                <div v-if="qualityOptions.length" class="tp-addr-row tp-quality-row">
                  <span class="tp-addr-label">画质</span>
                  <el-select v-model="trailer.quality" size="small" class="tp-quality-select"
                    :disabled="trailer.loading" @change="onQualityChange">
                    <el-option v-for="q in qualityOptions" :key="q.key" :label="q.label" :value="q.key" />
                  </el-select>
                  <span class="tp-hint">{{ currentIsHls ? 'HLS · hls.js / MediaSource' : 'MP4 · 原生播放' }}</span>
                  <span v-if="trailer.endpoint" class="tp-hint">节点 {{ trailer.endpoint }}</span>
                </div>
                <button class="tp-sources-head" type="button" @click="trailer.showSources = !trailer.showSources">
                  <span>备用线路 {{ trailer.urls.length }} 条 · {{ trailer.source || '等待解析' }}</span>
                  <span class="ds-num">{{ trailer.showSources ? '收起 ▲' : '展开 ▼' }}</span>
                </button>
                <div v-if="trailer.showSources" class="tp-sources">
                  <div
                    v-for="(u, i) in trailer.urls"
                    :key="`${i}-${u}`"
                    class="tp-source-row"
                    :class="{
                      'is-current': i === trailer.urlIndex && !trailer.error,
                      'is-ok': trailer.playableUrl === u,
                      'is-fail': sourceStatus(i) === 'fail',
                    }"
                    :title="u"
                    @click="switchTrailerLine(i)">
                    <span class="tp-idx ds-num">{{ i + 1 }}</span>
                    <span class="tp-src-name">{{ lineLabel(u) }}</span>
                    <span class="tp-src-type" :class="{ 'is-hls': isHlsUrl(u) }">
                      {{ isHlsUrl(u) ? 'HLS' : 'MP4' }}
                    </span>
                    <code class="tp-src-url">{{ shortUrl(u) }}</code>
                    <span class="tp-src-state">{{ sourceStatusText(i) }}</span>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </Transition>
</template>

<script setup lang="ts">
import { Refresh, Close, Download, VideoPlay, Minus, Loading } from '@element-plus/icons-vue';
import { useTrailerPlayer } from '../composables/use-trailer-player';
import { openInBrowser } from '@/utils/open-external';

const props = defineProps<{
  /** getVid 语义：detail?.vid || item?.vid */
  vid: string;
  /** getLinks 语义：详情评论区链接（响应式传入） */
  links: Array<{ url: string; kind: string }>;
  /** 3.4 JavDB 兜底：当前详情来源页地址 */
  sourceUrl?: string;
}>();

const {
  trailer, trailerVideoEl, currentIsHls, qualityOptions, trailerState, trailerStateText,
  openTrailer, resetTrailer, forgetTrailerSource, downloadTrailer, copyUrl, onQualityChange, switchTrailerLine,
  shortUrl, lineLabel, sourceStatus, sourceStatusText, isHlsUrl,
  onTrailerLoaded, onTrailerPlaying, onTrailerProgress, onTrailerTimeUpdate, onTrailerEnded, onTrailerError,
  onTrailerVolumeChange,
} = useTrailerPlayer({
  getVid: () => props.vid,
  getLinks: () => props.links,
  getSourceUrl: () => props.sourceUrl || '',
});

defineExpose({
  /** 父组件封面格「预告片」入口 */
  openTrailer,
  /** 父组件 Esc / 面板关闭时复位浮层 */
  resetTrailer,
  /** Esc 优先级判定：浮层打开中先归浮层处理 */
  isOpen: () => trailer.open,
});
</script>

<style scoped>
.trailer-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  flex: 1 1 0;
  min-height: 0;
}
/* 【关键】必须给 video 明确尺寸：HLS/MSE 在读到元数据前固有尺寸只有 300×150，
   旧版只写 max-width/max-height → 画面缩在舞台中间一小块。 */
.trailer-video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}
.tp-stage { display: block; height: auto; min-height: 0; background: #000; }
.tp-stage.is-error .trailer-video { visibility: hidden; }
.tp-stage.is-busy .trailer-video { opacity: .42; }
.tp-overlay {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  padding: var(--sp-4);
  background: rgba(5, 7, 12, .94);
  color: rgba(255, 255, 255, .84);
  font-size: var(--fs-sm);
  text-align: center;
}
.tp-loading .el-icon { font-size: 30px; }
.tp-loading small,
.trailer-fail-note { font-size: var(--fs-xs); opacity: .66; line-height: 1.6; }
/* 错误态：不透明底色 + 顶部对齐可滚动，视频被 is-error 隐藏 */
.tp-broken {
  justify-content: flex-start;
  overflow: auto;
  padding: clamp(18px, 4vh, 40px) var(--sp-4);
  background: #080b12;
}
.tp-broken > .el-icon { font-size: 30px; color: #fca5a5; }
.tp-broken-title { font-size: var(--fs-base); font-weight: var(--fw-bold); color: #fecaca; }
.tp-broken .trailer-fail-note { max-width: min(620px, 92%); }
.tp-broken .trailer-diag { max-width: min(720px, 94%); }
.tp-retry { margin-top: var(--sp-2); }
/* 加载状态条贴舞台底部，不挡播放器控件、不占舞台中间 */
.tp-status {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 3;
  padding: 10px 16px 14px;
  background: linear-gradient(to top, rgba(0, 0, 0, .88), rgba(0, 0, 0, 0));
  color: rgba(255, 255, 255, .82);
  font-size: var(--fs-xs);
  text-align: center;
  pointer-events: none;
}
/* ===== 预告片播放页（tp-*）：标题条 + 全尺寸舞台 + 紧凑信息区 ===== */
.tp-root { padding: var(--sp-3); background: rgba(0, 0, 0, .78); }
/* 【最小化态】浮层缩成右下角小条：只显示标题与恢复按钮，解析/播放后台继续 */
.tp-root.is-minimized {
  top: auto;
  left: auto;
  right: 16px;
  bottom: 16px;
  width: 320px;
  height: auto;
  padding: var(--sp-2) var(--sp-3);
  background: rgba(16, 24, 32, .92);
  justify-content: flex-start;
  cursor: pointer;
}
.tp-root.is-minimized .tp-shell { display: none; }
.tp-root.is-minimized .tp-mini-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  color: #fff;
  font-size: 13px;
}
.tp-root.is-minimized .tp-mini-row .el-icon { color: var(--el-color-primary); }
.tp-mini-btn {
  border: none;
  background: transparent;
  color: #fff;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 12px;
}
.tp-mini-btn:hover { background: rgba(255, 255, 255, .16); }
.tp-shell {
  container-type: inline-size;
  container-name: tp;
  display: flex;
  flex-direction: column;
  width: min(1240px, 95vw);
  height: 100%;
  min-height: 0;
  flex: 1 1 0;
  border: 1px solid rgba(255, 255, 255, .14);
  border-radius: 14px;
  background: linear-gradient(180deg, #0c111b 0%, #05070c 100%);
  box-shadow: 0 28px 80px rgba(0, 0, 0, .7);
  overflow: hidden;
}
.tp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  flex: 0 0 auto;
  min-height: 48px;
  padding: 7px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, .09);
  background: rgba(255, 255, 255, .035);
}
.tp-head-main { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
.tp-title {
  flex: 0 0 auto;
  font-size: var(--fs-base);
  font-weight: var(--fw-bold);
  letter-spacing: .01em;
  color: rgba(255, 255, 255, .94);
}
.tp-source-chip, .tp-state, .tp-memory-chip {
  flex: 0 0 auto;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 3px 9px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  border: 1px solid rgba(255, 255, 255, .16);
  background: rgba(255, 255, 255, .1);
  color: rgba(255, 255, 255, .78);
}
.tp-memory-chip { color: #7dd3fc; border-color: rgba(125, 211, 252, .42); background: rgba(56, 189, 248, .14); }
.tp-state.is-ok { color: #86efac; border-color: rgba(134, 239, 172, .4); background: rgba(34, 197, 94, .14); }
.tp-state.is-error { color: #fca5a5; border-color: rgba(252, 165, 165, .4); background: rgba(239, 68, 68, .14); }
.tp-state.is-loading, .tp-state.is-trying { color: #fcd34d; border-color: rgba(252, 211, 77, .36); background: rgba(234, 179, 8, .12); }
.tp-head-ops { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.tp-shell .tp-head-ops .el-button { color: rgba(255, 255, 255, .8); }
.tp-close { position: static; color: rgba(255, 255, 255, .8); }
.tp-close:hover { color: #fff; }

.tp-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 0 0 auto;
  max-height: 32%;
  overflow: auto;
  padding: 10px 16px 12px;
  border-top: 1px solid rgba(255, 255, 255, .09);
  background: rgba(255, 255, 255, .035);
}
.tp-addr-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.tp-addr-label {
  flex: 0 0 72px;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .5);
}
.tp-addr {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 5px 10px;
  border: 1px solid rgba(255, 255, 255, .08);
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, .06);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .72);
}
.tp-addr.is-playable { color: #86efac; background: rgba(34, 197, 94, .1); border-color: rgba(34, 197, 94, .25); }
.tp-shell .tp-info .el-button { color: rgba(255, 255, 255, .68); }
/* 画质条：脚本 trailer-quality-select 的 Electron 版 */
.tp-quality-row { margin-top: 2px; }
.tp-quality-select { width: 110px; flex: 0 0 auto; }
.tp-hint {
  flex: 0 0 auto;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .45);
  white-space: nowrap;
}
.tp-sources-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  width: 100%;
  padding: 6px 10px;
  border: 1px solid rgba(255, 255, 255, .1);
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, .045);
  color: rgba(255, 255, 255, .6);
  font-size: var(--fs-2xs);
  cursor: pointer;
}
.tp-sources-head:hover { color: rgba(255, 255, 255, .9); background: rgba(255, 255, 255, .09); }
.tp-sources {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 150px;
  overflow: auto;
}
.tp-source-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, .04);
  cursor: pointer;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .72);
}
.tp-source-row:hover { background: rgba(255, 255, 255, .1); }
.tp-source-row.is-current { border-color: rgba(56, 189, 248, .5); }
.tp-source-row.is-ok { background: rgba(34, 197, 94, .12); }
.tp-source-row.is-fail { opacity: .55; }
.tp-idx { flex: 0 0 20px; text-align: center; opacity: .6; }
.tp-src-name {
  flex: 0 0 auto;
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--fw-bold);
}
.tp-src-label { flex: 0 0 auto; opacity: .6; }
.tp-src-type {
  flex: 0 0 auto;
  padding: 0 5px;
  border: 1px solid rgba(255, 255, 255, .18);
  border-radius: 3px;
  font-size: 10px;
  line-height: 16px;
  letter-spacing: .04em;
  opacity: .75;
}
.tp-src-type.is-hls {
  color: #7dd3fc;
  border-color: rgba(125, 211, 252, .4);
  background: rgba(56, 189, 248, .12);
}
.tp-src-url {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: .55;
}
.tp-src-state { flex: 0 0 auto; }
.tp-source-row.is-ok .tp-src-state { color: #86efac; }
.tp-source-row.is-fail .tp-src-state { color: #fca5a5; }
@container tp (max-width: 760px) {
  .tp-head { flex-wrap: wrap; gap: 2px; }
  .tp-source-chip, .tp-state, .tp-memory-chip { max-width: 150px; }
  .tp-hint, .tp-src-label, .tp-src-url { display: none; }
  .tp-src-name { max-width: none; flex: 1 1 auto; }
  .tp-addr-label { flex-basis: 64px; }
}
/* 错误态诊断：逐条列出尝试过的源与失败原因，便于定位网络/代理问题 */
.trailer-diag {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: min(680px, 90%);
  max-height: 108px;
  overflow: auto;
  margin-top: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, .06);
  text-align: left;
}
.trailer-diag-row {
  font-size: var(--fs-2xs);
  line-height: 1.5;
  color: rgba(255, 255, 255, .6);
  word-break: break-all;
}

/* 胶片条：直接跳页
   overflow-y 必须显式关掉：只写 overflow-x:auto 时另一个轴会算成 auto，
   一旦被主图区挤矮（见 .lb-img 的说明）就会在缩略图上冒出竖向滚动条。 */
</style>
