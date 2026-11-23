<!--
  在线片源探测岛（F6-3 从 VideoDetailPanel.vue 程序化切片迁出）
  ----------------------------------------------------------------------------
  模板/样式为面板原实现逐字切片；取数逻辑在 use-streaming-probe（stage-1 已隔离）。
  共享结构类（.vd-sec 与 .sec-、.ss-chip、.ss-probing 家族）由父组件 :deep 提供；
  keyframes（ss-spin/ss-blink/ss-pulse）为本岛私有副本，父组件自持一份供跨岛规则引用。

  注入契约：
    vid           —— getVid 语义（detail?.vid || item?.vid）
    detailVid     —— 区块可见性语义（原 v-if="detail?.vid"），隐藏时组件保持挂载
    dataId        —— 正片播放进度记录用（detail?.dataId，可空）
    payloadDetail —— 换片触发源（原 watch(() => payload.value?.detail)）
    close         —— 正片已加载到播放器后关闭详情面板（原 emit('close')）
-->
<template>
              <!-- T2 在线片源探测：紧跟预览图之后，看图不顺眼就能直接跳站在线看 -->
              <section v-if="detailVid" class="vd-sec">
                <div class="sec-head">
                  <h4 class="sec-title">
                    在线片源
                    <span class="sec-count ds-num">{{ streaming.results.length }}</span>
                  </h4>
                  <div class="sec-head-ops">
                    <!-- 不用 :loading：el-button loading 态会禁用点击，探测 10-20s 期间
                         再点「重新探测」完全没反应（用户反馈的 bug）。改为文案提示 +
                         icon 旋转，点击可重入 —— 主进程会 abort 旧探测重启新的一轮。 -->
                    <el-button size="small" type="warning" plain :icon="VideoPlay"
                      :loading="fullVideoLoading"
                      title="解析 MissAV 正片流并用内置播放器播放"
                      @click="playFullVideo">播放正片</el-button>
                    <el-button size="small" text :class="{ 'ss-probing': streaming.loading }"
                      @click="ensureSitesThenProbe(true)">
                      {{ streaming.loading ? '探测中…' : (streaming.probed ? '重新探测' : '开始探测') }}
                    </el-button>
                    <el-popover placement="bottom-end" :width="320" trigger="click">
                      <template #reference>
                        <el-button size="small" text :icon="Setting">设置</el-button>
                      </template>
                      <div class="ss-set">
                        <!-- 快捷项：单行紧凑排布，不再三行大开关占空间 -->
                        <div class="ss-set-quick">
                          <label class="ss-q-item">
                            <el-switch v-model="streamingSettings.hideFailed" size="small" />
                            <span>隐藏无资源</span>
                          </label>
                          <label class="ss-q-item">
                            <el-switch v-model="streamingSettings.multipleNavi" size="small" />
                            <span>多结果回搜索页</span>
                          </label>
                          <label class="ss-q-item">
                            <span>打开方式</span>
                            <el-radio-group v-model="streamingSettings.openMode" size="small">
                              <el-radio-button value="app">程序内</el-radio-button>
                              <el-radio-button value="browser">浏览器</el-radio-button>
                            </el-radio-group>
                          </label>
                        </div>
                        <div class="ss-set-title">
                          启用站点
                          <span class="ss-set-count ds-num">已扫 {{ probeScopedCount }}/{{ enabledSiteCount }}</span>
                          <span class="ss-set-batch">
                            <button type="button" class="ss-batch-btn" @click="batchSites('all')">全选</button>
                            <button type="button" class="ss-batch-btn" @click="batchSites('none')">全不选</button>
                            <button type="button" class="ss-batch-btn" @click="batchSites('default')">默认</button>
                          </span>
                        </div>
                        <div class="ss-set-list">
                          <el-checkbox
                            v-for="s in streamingSiteList"
                            :key="s.name"
                            :model-value="!streamingSettings.disabled.includes(s.name)"
                            :label="s.name"
                            @change="(v: any) => toggleStreamingSite(s.name, v)">
                            <span class="ss-site-name">{{ s.name }}</span>
                            <span v-if="s.ok || s.fail || s.timeout" class="ss-site-stat ds-num">✓{{ s.ok }} ✗{{ s.fail + s.timeout }}</span>
                          </el-checkbox>
                        </div>
                        <p class="ss-set-note">勾选即探测名单，新勾选的只增量扫描</p>
                      </div>
                    </el-popover>
                  </div>
                </div>
                <!-- 偏好筛选（对齐脚本 fullVideoPreference）：纯视图过滤，不重新发请求 -->
                <div class="ss-prefs">
                  <button v-for="p in PREF_OPTIONS" :key="p.key" type="button"
                    class="ss-chip" :class="{ on: streamingPref === p.key }"
                    @click="streamingPref = p.key">{{ p.label }}</button>
                  <span class="ss-pref-note">按站点页面标记过滤</span>
                </div>
                <!-- 探测过程：一张张站点卡片逐个点亮（排队→探测中→终态）。
                     【与结果区并存】重探/增量时已有结果继续展示，本轮探测中的
                     站点单独列在这里，完成后本面板自动消失 -->
                <div v-if="streaming.loading" class="ss-groups ss-probing-panel">
                  <div class="ss-group-head">
                    <span class="ss-dot is-probing" />
                    <span>本轮探测中的站点（其余站点结果保持不变）</span>
                    <span class="ds-num">{{ progressDone }}/{{ streamingProgress.order.length }}</span>
                    <el-icon class="spin" :size="13"><Loading /></el-icon>
                  </div>
                  <div class="ss-grid">
                    <div
                      v-for="name in streamingProgress.order"
                      :key="name"
                      class="ss-card ss-probe-card"
                      :class="'is-' + streamingProgress.items[name]?.status"
                      :title="`${name}：${probeStateText(streamingProgress.items[name])}${streamingProgress.items[name]?.error ? ' · ' + streamingProgress.items[name].error : ''}`">
                      <span class="ss-card-top">
                        <span class="ss-name">{{ name }}</span>
                        <span class="ss-probe-dot" />
                      </span>
                      <span class="ss-card-foot">
                        <span class="ss-state">{{ probeStateText(streamingProgress.items[name]) }}</span>
                      </span>
                    </div>
                  </div>
                </div>
                <div v-if="streaming.results.length" class="ss-groups">
                  <div v-if="streamingFound.length" class="ss-group">
                    <div class="ss-group-head">
                      <span class="ss-dot is-found" />
                      <span>有资源</span>
                      <span class="ds-num">{{ streamingFound.length }}</span>
                    </div>
                    <div class="ss-grid">
                      <!-- 点击在程序内观看（WebContentsView 闭环），不再跳系统浏览器；
                           href 保留（中键/右键仍可走浏览器），左键被内嵌接管 -->
                      <a
                        v-for="r in streamingFound"
                        :key="r.name"
                        class="ss-card is-found"
                        :href="streamingLink(r)"
                        :title="`在程序内观看 ${r.name}（中键=浏览器打开）：${streamingLink(r)}`"
                        @click.prevent="openEmbeddedWatch(r)">
                        <span class="ss-card-top">
                          <span class="ss-name">{{ r.name }}</span>
                          <span class="ss-card-ops">
                            <button type="button" class="ss-retry" title="只重新探测该站点"
                              @click.stop.prevent="retrySite(r)">
                              <el-icon :size="12"><Refresh /></el-icon>
                            </button>
                            <el-icon class="ss-card-link"><Monitor /></el-icon>
                          </span>
                        </span>
                        <span class="ss-card-foot">
                          <span class="ss-state">程序内观看</span>
                          <span v-if="r.tags" class="ss-tag">{{ r.tags }}</span>
                        </span>
                      </a>
                    </div>
                  </div>
                  <p v-else-if="streamingFoundAll.length" class="sec-hint">
                    找到 {{ streamingFoundAll.length }} 个有资源的站点，但没有符合「{{ prefLabel }}」筛选的
                  </p>
                  <div v-if="streamingNoRes.length" class="ss-group is-collapsible">
                    <!-- 组头可点：非「有资源」组默认收起，避免噪声淹没有效结果 -->
                    <button type="button" class="ss-group-head"
                      @click="groupCollapsed.noRes = !groupCollapsed.noRes">
                      <span class="ss-dot is-miss" />
                      <span>无资源</span>
                      <span class="ds-num">{{ streamingNoRes.length }}</span>
                      <el-icon class="ss-caret" :class="{ on: !groupCollapsed.noRes }"><ArrowRight /></el-icon>
                    </button>
                    <div v-show="!groupCollapsed.noRes" class="ss-grid">
                      <a
                        v-for="r in streamingNoRes"
                        :key="r.name"
                        class="ss-card is-miss"
                        :href="r.url"
                        :title="`${r.name}：${r.error || '未命中'}，程序内打开搜索页`"
                        @click.prevent="openEmbeddedWatch(r)">
                        <span class="ss-card-top">
                          <span class="ss-name">{{ r.name }}</span>
                          <button type="button" class="ss-retry" :title="`只重新探测 ${r.name}`"
                            @click.stop.prevent="retrySite(r)">
                            <el-icon :size="12"><Refresh /></el-icon>
                          </button>
                        </span>
                        <span class="ss-card-foot">
                          <span class="ss-state">{{ r.error || '打开搜索页' }}</span>
                        </span>
                      </a>
                    </div>
                  </div>
                  <div v-if="streamingFailed.length" class="ss-group is-collapsible">
                    <button type="button" class="ss-group-head"
                      @click="groupCollapsed.failed = !groupCollapsed.failed">
                      <span class="ss-dot is-failed" />
                      <span>连接失败 / 未探测</span>
                      <span class="ds-num">{{ streamingFailed.length }}</span>
                      <el-icon class="ss-caret" :class="{ on: !groupCollapsed.failed }"><ArrowRight /></el-icon>
                    </button>
                    <div v-show="!groupCollapsed.failed" class="ss-grid">
                      <a
                        v-for="r in streamingFailed"
                        :key="r.name"
                        class="ss-card is-failed"
                        :href="r.url"
                        :title="`${r.name}：${r.error || '网络失败'}，程序内打开`"
                        @click.prevent="openEmbeddedWatch(r)">
                        <span class="ss-card-top">
                          <span class="ss-name">{{ r.name }}</span>
                          <button type="button" class="ss-retry" :title="`只重新探测 ${r.name}`"
                            @click.stop.prevent="retrySite(r)">
                            <el-icon :size="12"><Refresh /></el-icon>
                          </button>
                        </span>
                        <span class="ss-card-foot">
                          <span class="ss-state">{{ r.error || '连接失败' }}</span>
                        </span>
                      </a>
                    </div>
                  </div>
                </div>
                <div v-if="!streaming.loading && !streaming.results.length" class="ss-manual">
                  <p class="sec-hint">结果缓存 24 小时；「重新探测」沿用已成功站点，只重探其余站点。</p>
                  <el-button size="small" :icon="Refresh" @click="ensureSitesThenProbe(true)">全量探测</el-button>
                </div>
              </section>
</template>

<script setup lang="ts">
import { Refresh, VideoPlay, Setting, Loading, Monitor, ArrowRight } from '@element-plus/icons-vue';
import { useStreamingProbe } from '../composables/use-streaming-probe';
import type { VideoDetail } from '@/types';

const props = defineProps<{
  /** getVid 语义：detail?.vid || item?.vid */
  vid: string;
  /** 区块可见性语义：原 v-if="detail?.vid"（隐藏不卸载，订阅/换片重查不中断） */
  detailVid: string;
  /** 本地库 dataId（正片播放进度记录，可空） */
  dataId?: number;
  /** 换片触发源：父组件传 payload?.detail */
  payloadDetail: VideoDetail | null;
}>();
const emit = defineEmits<{ close: [] }>();

const {
  streaming, streamingSettings, streamingPref, streamingProgress, progressDone, groupCollapsed, probeStateText,
  streamingFound, streamingFoundAll, streamingNoRes, streamingFailed, prefLabel,
  PREF_OPTIONS, enabledSiteCount, probeScopedCount, streamingSiteList,
  ensureSitesThenProbe, retrySite, streamingLink, openEmbeddedWatch, batchSites,
  toggleStreamingSite, playFullVideo, fullVideoLoading,
} = useStreamingProbe({
  getVid: () => props.vid,
  getDataId: () => props.dataId,
  detailChanged: () => props.payloadDetail,
  onClose: () => emit('close'),
});
</script>

<style scoped>
/* ===== T2 在线片源：分组卡片 =====
   这些类此前一个样式都没定义，<a> 默认 inline 全挤在同一行，根本分不清。
   现在按「有资源 / 无资源」分组，每站一张独立卡片。 */
/* 手动触发探测前的引导区：说明「为什么不再自动跑」并给出显式入口 */
.ss-manual {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--sp-2);
  padding: var(--sp-3);
  border: 1px solid var(--el-border-color-lighter, rgba(128, 128, 128, .24));
  border-radius: var(--r-sm);
}
.ss-manual .sec-hint { margin: 0; }
.ss-groups { display: flex; flex-direction: column; gap: var(--sp-4); }
.ss-group-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: 0 0 var(--sp-2);
  padding: 0;
  border: none;
  background: transparent;
  font-size: var(--fs-xs);
  font-weight: var(--fw-medium);
  font-family: inherit;
  color: var(--window-muted-fg);
  text-align: left;
  cursor: default;
  width: fit-content;
}
/* 可折叠组头：整行可点 + 箭头指示展开方向 */
.ss-group.is-collapsible > .ss-group-head {
  cursor: pointer;
  width: 100%;
  padding: 2px 0;
  border-radius: var(--r-sm);
  transition: color var(--dur-fast) var(--ease-standard);
}
.ss-group.is-collapsible > .ss-group-head:hover { color: var(--window-fg); }
.ss-caret {
  margin-left: auto;
  font-size: 12px;
  transition: transform var(--dur-fast) var(--ease-standard);
}
.ss-caret.on { transform: rotate(90deg); }
/* 单站重探按钮：卡片右上角小刷新，点击只重探该站 */
.ss-card-ops { display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.ss-retry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-sm);
  background: var(--card-bg);
  color: var(--window-muted-fg);
  cursor: pointer;
  padding: 0;
  transition: color var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard);
}
.ss-retry:hover {
  color: var(--el-color-primary);
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
}
.ss-retry :deep(.el-icon) { animation: none; }
.ss-probing .ss-retry :deep(.el-icon) { animation: ss-spin 1s linear infinite; }

/* 探测过程：站点卡片逐个点亮（排队灰 → 探测中蓝闪 → 终态绿/灰/红），完成后收拢 */
.ss-probing-panel .ss-dot.is-probing { background: var(--el-color-primary); animation: ss-blink 0.9s ease-in-out infinite; }
.ss-probe-card { cursor: default; }
.ss-probe-card.is-queued { opacity: .45; }
.ss-probe-card.is-probing {
  border-left-color: var(--el-color-primary);
  animation: ss-pulse 1.4s ease-in-out infinite;
}
.ss-probe-card.is-ok { border-left-color: var(--el-color-success); }
.ss-probe-card.is-ok .ss-state { color: var(--fg-success); }
.ss-probe-card.is-miss { opacity: .7; }
.ss-probe-card.is-error, .ss-probe-card.is-skipped { border-left-color: var(--el-color-danger); opacity: .6; }
.ss-probe-card.is-error .ss-state, .ss-probe-card.is-skipped .ss-state { color: var(--el-color-danger); }
.ss-probe-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: var(--divider-color);
}
.ss-probe-card.is-probing .ss-probe-dot { background: var(--el-color-primary); animation: ss-blink 0.9s ease-in-out infinite; }
.ss-probe-card.is-ok .ss-probe-dot { background: var(--el-color-success); }
.ss-probe-card.is-error .ss-probe-dot, .ss-probe-card.is-skipped .ss-probe-dot { background: var(--el-color-danger); }
.ss-probe-card.is-miss .ss-probe-dot { background: var(--window-muted-fg); }
@keyframes ss-pulse {
  0%, 100% { background: var(--card-bg); }
  50% { background: color-mix(in srgb, var(--el-color-primary) 8%, var(--card-bg)); }
}
@keyframes ss-blink { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
.spin { animation: ss-spin 1s linear infinite; }
@keyframes ss-spin { to { transform: rotate(360deg); } }
.ss-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; }
.ss-dot.is-found { background: var(--el-color-success); }
.ss-dot.is-miss { background: var(--window-muted-fg); opacity: .55; }
.ss-dot.is-failed { background: var(--el-color-danger); opacity: .8; }
.ss-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  gap: var(--sp-2);
}
.ss-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px var(--sp-3);
  border: 1px solid var(--divider-color);
  border-left: 3px solid var(--divider-color);
  border-radius: var(--r-sm);
  background: var(--sidebar-hover-bg);
  color: var(--window-fg);
  text-decoration: none;
  transition: border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring),
              opacity var(--dur-fast) var(--ease-standard);
}
.ss-card.is-found { border-left-color: var(--el-color-success); }
.ss-card.is-miss { opacity: .68; }
.ss-card.is-failed { opacity: .55; border-left-color: var(--el-color-danger); }
.ss-card:hover {
  opacity: 1;
  border-color: var(--el-color-primary);
  transform: translateY(-2px);
}
.ss-card-top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); min-width: 0; }
.ss-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
}
.ss-card-link { flex: 0 0 auto; font-size: 13px; color: var(--fg-success); }
.ss-card-foot { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ss-state {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}
.ss-card.is-found .ss-state { color: var(--fg-success); }
.ss-tag {
  flex: 0 0 auto;
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 16px;
  color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 14%, transparent);
}
/* 设置 popover：开关与站点勾选也补上布局，否则同样挤成一行 */
.ss-set { display: flex; flex-direction: column; gap: var(--sp-2); }
/* 快捷项单行横排：三个设置挤一行，不再各占一大行 */
.ss-set-quick {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px var(--sp-3);
}
.ss-q-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-xs);
  color: var(--window-fg);
  cursor: pointer;
  white-space: nowrap;
}
.ss-set-title { font-size: var(--fs-xs); font-weight: var(--fw-medium); color: var(--window-muted-fg); }
.ss-set-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 var(--sp-2);
  max-height: 220px;
  overflow-y: auto;
}
.ss-set-list :deep(.el-checkbox) { margin-right: 0; height: 24px; }
.ss-set-list :deep(.el-checkbox__label) {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 4px;
}
/* 站点信誉统计：成功/失败/超时三段计数，帮助用户决定要禁用哪个死站 */
.ss-site-name { font-size: var(--fs-sm); }
.ss-site-stat { margin-left: auto; padding-left: 8px; font-size: var(--fs-2xs); color: var(--window-muted-fg); white-space: nowrap; }
.ss-set-title { display: inline-flex; align-items: center; gap: 8px; }
.ss-set-count { font-weight: var(--fw-semibold); color: var(--el-color-primary); }
.ss-set-batch { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; }
.ss-batch-btn {
  padding: 1px 8px;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-sm);
  background: var(--card-bg);
  color: var(--window-sub-fg);
  font-size: var(--fs-2xs);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard);
}
.ss-batch-btn:hover { color: var(--el-color-primary); border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent); }
.ss-set-note {
  margin: 4px 0 0;
  font-size: var(--fs-xs);
  line-height: 1.5;
  color: var(--window-muted-fg);
}
/* 探测中的按钮：icon 旋转提示进行中；不用 el-button loading（会禁用点击，
   探测 10-20s 期间「重新探测」点了没反应） */
.ss-probing :deep(.el-icon) { animation: ss-spin 1s linear infinite; }
@keyframes ss-spin { to { transform: rotate(360deg); } }

/* 在线片源偏好筛选：chips 与磁力标签同一视觉语言 */
.ss-prefs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 2px 0 var(--sp-3);
}
.ss-pref-note { font-size: var(--fs-xs); color: var(--window-muted-fg); }

/* 磁力：标签筛选 chips（ss-chip 复用同一套规则） */
</style>
