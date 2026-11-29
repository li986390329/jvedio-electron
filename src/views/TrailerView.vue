<!--
  预告片独立窗口（#/trailer?code=…&url=…&source=…&type=…）
  ----------------------------------------------------------------------------
  脚本 3.1.2 的 TrailerStandalone 对应物：
    · 带 url  → 直接挂载播放（脚本 boot() 的 xi.open 分支）
    · 只带 code → 在独立窗口内重新解析（脚本 boot() 的 Qt.show 分支）
  播放器逻辑完全复用 use-trailer-player：HLS→hls.js/MediaSource、备用线路、
  失败换源、静音自动回落、成功源记忆都保持与详情弹窗一致。
-->
<template>
  <div class="trailer-standalone">
    <header class="ts-head">
      <div class="ts-head-main">
        <span class="ts-title">🎞️ {{ trailer.title || '预告片' }}</span>
        <span v-if="trailer.source" class="ts-chip">{{ trailer.source }}</span>
        <span v-if="trailer.fromSuccess" class="ts-chip is-memory">已记住</span>
        <span class="ts-chip" :class="'is-' + trailerState">{{ trailerStateText }}</span>
      </div>
      <div class="ts-head-ops">
        <el-button size="small" text :icon="Refresh" :loading="trailer.loading" @click="openTrailer(true)">
          重新解析
        </el-button>
        <el-button v-if="trailer.fromSuccess" size="small" text @click="forgetTrailerSource">忘记此源</el-button>
        <el-button size="small" text :icon="Download" :disabled="!trailer.playableUrl" @click="downloadTrailer">
          下载
        </el-button>
        <button class="ts-icon-btn" title="关闭窗口（Esc）" @click="closeWindow">
          <el-icon><Close /></el-icon>
        </button>
      </div>
    </header>

    <div class="ts-stage" :class="{ 'is-error': !!trailer.error, 'is-busy': trailer.loading }">
      <video
        ref="trailerVideoEl"
        :data-gen="trailer.gen"
        class="ts-video"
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

      <div v-if="trailer.loading" class="ts-overlay">
        <el-icon class="is-loading"><Loading /></el-icon>
        <span>{{ trailer.loadingText }}</span>
        <small v-if="trailer.attempts.length">已跳过 {{ trailer.attempts.length }} 次尝试</small>
      </div>
      <div v-else-if="trailer.error" class="ts-overlay is-broken">
        <el-icon><VideoPlay /></el-icon>
        <strong>{{ trailer.error }}</strong>
        <div v-if="trailer.attempts.length" class="ts-diag">
          <div v-for="(a, i) in trailer.attempts.slice(-6)" :key="i" class="ts-diag-row">
            {{ shortUrl(a.url) }} · {{ a.reason }}
          </div>
        </div>
        <div v-if="trailer.diagnostics.length" class="ts-diag">
          <div v-for="(d, i) in trailer.diagnostics" :key="`d${i}`" class="ts-diag-row">· {{ d }}</div>
        </div>
        <el-button size="small" :icon="Refresh" @click="openTrailer(true)">重新解析</el-button>
      </div>
      <div v-else-if="trailer.url && !trailer.playing" class="ts-status">
        {{ trailer.statusText || `正在加载 ${currentIsHls ? 'HLS（hls.js / MediaSource）' : 'MP4（原生播放）'}…` }}
      </div>
    </div>

    <section class="ts-info">
      <div class="ts-row">
        <span class="ts-label">当前源</span>
        <code class="ts-addr" :title="trailer.currentUrl">{{ trailer.currentUrl || '等待解析…' }}</code>
        <el-button v-if="trailer.currentUrl" size="small" text @click="copyUrl(trailer.currentUrl)">复制</el-button>
        <el-button v-if="trailer.currentUrl" size="small" text @click="openInBrowser(trailer.currentUrl)">浏览器打开</el-button>
      </div>
      <div v-if="qualityOptions.length" class="ts-row">
        <span class="ts-label">画质</span>
        <el-select v-model="trailer.quality" size="small" class="ts-quality"
          :disabled="trailer.loading" @change="onQualityChange">
          <el-option v-for="q in qualityOptions" :key="q.key" :label="q.label" :value="q.key" />
        </el-select>
        <span class="ts-hint">{{ currentIsHls ? 'HLS · hls.js / MediaSource' : 'MP4 · 原生播放' }}</span>
        <span v-if="trailer.endpoint" class="ts-hint">节点 {{ trailer.endpoint }}</span>
      </div>
      <button type="button" class="ts-sources-head" @click="trailer.showSources = !trailer.showSources">
        <span>备用线路 {{ trailer.urls.length }} 条 · {{ trailer.source || '等待解析' }}</span>
        <span>{{ trailer.showSources ? '收起 ▲' : '展开 ▼' }}</span>
      </button>
      <div v-if="trailer.showSources" class="ts-sources">
        <div v-for="(u, i) in trailer.urls" :key="`${i}-${u}`" class="ts-source"
          :class="{
            'is-current': i === trailer.urlIndex && !trailer.error,
            'is-ok': trailer.playableUrl === u,
            'is-fail': sourceStatus(i) === 'fail',
          }" :title="u" @click="switchTrailerLine(i)">
          <span class="ts-idx">{{ i + 1 }}</span>
          <span class="ts-src-name">{{ lineLabel(u) }}</span>
          <span class="ts-src-type" :class="{ 'is-hls': isHlsUrl(u) }">{{ isHlsUrl(u) ? 'HLS' : 'MP4' }}</span>
          <code class="ts-src-url">{{ shortUrl(u) }}</code>
          <span>{{ sourceStatusText(i) }}</span>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { Close, Download, Loading, Refresh, VideoPlay } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { useTrailerPlayer } from '@/components/discover/composables/use-trailer-player';
import { openInBrowser } from '@/utils/open-external';
import type { TrailerOpenPayload } from '../../electron/shared/api-contract';

const route = useRoute();
const { api, hasApi } = useApi();
const code = ref(String(route.query.code || ''));
const links = ref<Array<{ url: string; kind: string }>>([]);

const {
  trailer, trailerVideoEl, currentIsHls, qualityOptions, trailerState, trailerStateText,
  openTrailer, openDirectTrailer, forgetTrailerSource, downloadTrailer, copyUrl,
  onQualityChange, switchTrailerLine, shortUrl, lineLabel, sourceStatus, sourceStatusText,
  isHlsUrl, onTrailerLoaded, onTrailerPlaying, onTrailerProgress, onTrailerTimeUpdate,
  onTrailerEnded, onTrailerError, onTrailerVolumeChange,
} = useTrailerPlayer({
  getVid: () => code.value,
  getLinks: () => links.value,
});

let started = false;
let offTrailerOpen: (() => void) | undefined;

function start(p: TrailerOpenPayload): void {
  if (started || (!p.code && !p.url)) return;
  started = true;
  if (p.url) {
    void openDirectTrailer({ code: p.code, url: p.url, source: p.source, type: p.type });
  } else if (p.code) {
    void openTrailer();
  }
}

function applyPayload(p: TrailerOpenPayload): void {
  if (!p) return;
  if (p.code) code.value = p.code;
  if (Array.isArray(p.links)) links.value = p.links;
  start(p);
}

function closeWindow(): void {
  const w: any = api?.window;
  if (typeof w?.closeTrailer === 'function') w.closeTrailer();
  else if (typeof w?.close === 'function') void w.close();
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') closeWindow();
}

onMounted(() => {
  // 首帧参数从 URL 读，不依赖 IPC 到达时机（did-finish-load 可能早于 Vue 挂载）
  start({
    code: code.value,
    url: String(route.query.url || ''),
    source: String(route.query.source || ''),
    type: route.query.type === 'hls' || route.query.type === 'video' ? route.query.type : undefined,
  });
  if (hasApi && typeof api?.window?.onTrailerOpen === 'function') {
    offTrailerOpen = api.window.onTrailerOpen(applyPayload);
  }
  window.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  offTrailerOpen?.();
  window.removeEventListener('keydown', onKey);
});
</script>

<style scoped>
.trailer-standalone {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: #05070c;
  color: rgba(255, 255, 255, .88);
  font-size: var(--fs-sm, 13px);
}
.ts-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex: 0 0 auto;
  min-height: 44px;
  padding: 6px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, .09);
  background: #0c111b;
}
.ts-head-main { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ts-title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ts-chip {
  flex: 0 0 auto;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, .16);
  background: rgba(255, 255, 255, .08);
  font-size: var(--fs-2xs, 11px);
  color: rgba(255, 255, 255, .72);
}
.ts-chip.is-memory { color: #7dd3fc; border-color: rgba(125, 211, 252, .42); }
.ts-chip.is-ok { color: #86efac; border-color: rgba(134, 239, 172, .4); }
.ts-chip.is-error { color: #fca5a5; border-color: rgba(252, 165, 165, .4); }
.ts-chip.is-loading, .ts-chip.is-trying { color: #fcd34d; border-color: rgba(252, 211, 77, .36); }
.ts-head-ops { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.ts-head-ops .el-button { color: rgba(255, 255, 255, .8); }
.ts-icon-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: rgba(255, 255, 255, .8);
  cursor: pointer;
}
.ts-icon-btn:hover { background: rgba(255, 255, 255, .12); }
.ts-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1 1 auto;
  min-height: 0;
  background: #000;
}
.ts-video { display: block; width: 100%; height: 100%; object-fit: contain; background: #000; }
.ts-stage.is-error .ts-video { visibility: hidden; }
.ts-stage.is-busy .ts-video { opacity: .42; }
.ts-overlay {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 20px;
  background: rgba(5, 7, 12, .94);
  text-align: center;
  overflow: auto;
}
.ts-overlay .el-icon { font-size: 30px; }
.ts-overlay small { opacity: .66; }
.ts-overlay.is-broken { justify-content: flex-start; background: #080b12; }
.ts-overlay.is-broken > .el-icon { color: #fca5a5; }
.ts-overlay.is-broken strong { color: #fecaca; }
.ts-diag {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: min(720px, 94%);
  max-height: 108px;
  overflow: auto;
  padding: 8px 12px;
  border-radius: 6px;
  background: rgba(255, 255, 255, .06);
  text-align: left;
}
.ts-diag-row { font-size: var(--fs-2xs, 11px); line-height: 1.5; opacity: .62; word-break: break-all; }
.ts-status {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 3;
  padding: 10px 16px 14px;
  background: linear-gradient(to top, rgba(0, 0, 0, .88), rgba(0, 0, 0, 0));
  color: rgba(255, 255, 255, .82);
  font-size: var(--fs-2xs, 11px);
  text-align: center;
  pointer-events: none;
}
.ts-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 0 0 auto;
  max-height: 30%;
  overflow: auto;
  padding: 10px 14px 12px;
  border-top: 1px solid rgba(255, 255, 255, .09);
  background: #0c111b;
}
.ts-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ts-row .el-button { color: rgba(255, 255, 255, .68); }
.ts-label { flex: 0 0 60px; font-size: var(--fs-2xs, 11px); opacity: .5; }
.ts-addr {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 5px 9px;
  border: 1px solid rgba(255, 255, 255, .08);
  border-radius: 5px;
  background: rgba(255, 255, 255, .06);
  font-size: var(--fs-2xs, 11px);
  color: rgba(255, 255, 255, .72);
}
.ts-quality { width: 110px; flex: 0 0 auto; }
.ts-hint { flex: 0 0 auto; font-size: var(--fs-2xs, 11px); opacity: .45; white-space: nowrap; }
.ts-sources-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 6px 10px;
  border: 1px solid rgba(255, 255, 255, .1);
  border-radius: 5px;
  background: rgba(255, 255, 255, .045);
  color: rgba(255, 255, 255, .6);
  font-size: var(--fs-2xs, 11px);
  cursor: pointer;
}
.ts-sources-head:hover { color: rgba(255, 255, 255, .9); background: rgba(255, 255, 255, .09); }
.ts-sources { display: flex; flex-direction: column; gap: 3px; max-height: 120px; overflow: auto; }
.ts-source {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: rgba(255, 255, 255, .04);
  cursor: pointer;
  font-size: var(--fs-2xs, 11px);
}
.ts-source:hover { background: rgba(255, 255, 255, .1); }
.ts-source.is-current { border-color: rgba(56, 189, 248, .5); }
.ts-source.is-ok { background: rgba(34, 197, 94, .12); }
.ts-source.is-fail { opacity: .55; }
.ts-idx { flex: 0 0 20px; text-align: center; opacity: .6; }
.ts-src-name { flex: 0 0 auto; max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ts-src-type {
  flex: 0 0 auto;
  padding: 0 5px;
  border: 1px solid rgba(255, 255, 255, .18);
  border-radius: 3px;
  font-size: 10px;
  line-height: 16px;
}
.ts-src-type.is-hls { color: #7dd3fc; border-color: rgba(125, 211, 252, .4); }
.ts-src-url { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .55; }
</style>
