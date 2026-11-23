<!--
  磁力聚合搜索岛（F6-2 从 VideoDetailPanel.vue 原样迁出）
  ----------------------------------------------------------------------------
  六引擎聚合（结果入库持久化，本地优先 + 分源 tab 切换）。
  模板/样式为面板原实现逐行搬运；取数逻辑在 use-magnet-aggregate（stage-1 已隔离）。

  注入契约：
    vid           —— getVid 语义（detail?.vid || item?.vid），composable 取源与进度过滤用
    detailVid     —— 区块可见性语义（原 v-if="detail?.vid"）：detail 无番号时区块隐藏，
                     但组件保持挂载（进度订阅与换片重查不中断，与面板级订阅的原行为一致）
    payloadDetail —— 换片触发源（原 watch(() => payload.value?.detail)）
-->
<template>
  <!-- 磁力聚合搜索（other-func2 六引擎）：结果入库持久化，本地优先 + 分源 tab 切换 -->
  <section v-if="detailVid" class="vd-sec">
    <div class="sec-head">
      <h4 class="sec-title">
        磁力搜索
        <span class="sec-count ds-num">{{ magnetAggView.length }}</span>
        <span v-if="magnetLocalTip" class="mg-local-chip" title="数据来自本地数据库，点击重新搜索联网更新">本地 · {{ magnetLocalTip }}</span>
      </h4>
      <div class="sec-head-ops">
        <el-select v-model="magnetAgg.sort" size="small" class="mag-sort">
          <el-option label="多站来源" value="sources" />
          <el-option label="体积最大" value="size" />
          <el-option label="最新发布" value="newest" />
        </el-select>
        <el-button size="small" text :icon="Refresh" :class="{ 'ss-probing': magnetAgg.loading }"
          @click="loadMagnetAgg(true)">
          {{ magnetAgg.loading ? '搜索中…' : '重新搜索' }}
        </el-button>
      </div>
    </div>
    <!-- 引擎 tab：可点击切换（全部=聚合去重；单引擎=该源原始列表）；搜索中逐个点亮 -->
    <div class="mg-engines">
      <button type="button" class="mg-tab" :class="{ on: magnetAgg.activeTab === 'all' }"
        @click="magnetAgg.activeTab = 'all'">
        全部 · {{ magnetAggMerged.length }}
      </button>
      <button v-for="e in magnetEngines" :key="e.name" type="button"
        class="mg-tab" :class="[{ on: magnetAgg.activeTab === e.name }, 'is-' + e.status]"
        :title="e.name + '：' + (e.status === 'ok' ? e.count + ' 条' : e.status === 'loading' ? '搜索中' : e.status === 'empty' ? '无结果' : e.error || '失败')"
        @click="magnetAgg.activeTab = e.name">
        <span class="dot" />
        {{ e.name }}<template v-if="e.count"> · {{ e.count }}</template>
      </button>
      <span v-if="magnetAgg.loading && !magnetAgg.engines.length" class="sec-hint">正在连接磁力搜索引擎…</span>
    </div>
    <!-- 搜索结果：标题 + 体积/日期/来源 + 复制/打开/详情 -->
    <div v-if="magnetAggView.length" class="mag-agg-list">
      <div v-for="(m, i) in (magnetAgg.showAll || magnetAggView.length <= 30 ? magnetAggView : magnetAggView.slice(0, 30))" :key="m.maglink + i" class="link-row mag-row">
        <div class="link-main">
          <div class="link-title" :title="m.title">{{ m.title || m.maglink }}</div>
          <div class="link-sub">
            <span v-if="m.size" class="mag-size ds-num">{{ m.size }}</span>
            <span v-if="m.date" class="ds-num">· {{ m.date }}</span>
            <template v-if="m.sources">
              <span class="mg-src-chip" :class="{ multi: m.sources.length > 1 }">{{ m.sources.length }} 站来源</span>
              <span v-for="s2 in m.sources" :key="s2" class="mag-tag">{{ s2 }}</span>
            </template>
            <span v-else class="mg-src-chip">{{ m.engine }}</span>
          </div>
        </div>
        <div class="link-ops">
          <el-button size="small" :icon="DocumentCopy" title="复制磁力链接"
            @click="copyText(m.maglink, '磁力链接已复制')">复制</el-button>
          <el-button size="small" type="primary" :icon="Link" title="唤起系统 BT 客户端"
            @click="openInBrowser(m.maglink)">打开</el-button>
          <el-button v-if="m.src" size="small" :icon="Download" title="打开引擎详情页"
            @click="openInBrowser(m.src)">详情</el-button>
        </div>
      </div>
      <el-button v-if="!magnetAgg.showAll && magnetAggView.length > 30"
        size="small" text class="mg-more"
        @click="magnetAgg.showAll = true">
        展开全部 {{ magnetAggView.length }} 条
      </el-button>
    </div>
    <p v-else-if="magnetAgg.searched && !magnetAgg.loading" class="sec-hint">
      <template v-if="magnetAgg.engines.some(e => e.count > 0)">
        引擎已返回 {{ magnetAgg.engines.reduce((n, e) => n + e.count, 0) }} 条但未能聚合展示，点「重新搜索」重试
      </template>
      <template v-else>六个磁力引擎均未搜索到该番号的资源（可点「重新搜索」重试）</template>
    </p>
  </section>
</template>

<script setup lang="ts">
import { Refresh, DocumentCopy, Link, Download } from '@element-plus/icons-vue';
import { useMagnetAggregate } from '../composables/use-magnet-aggregate';
import { openInBrowser } from '@/utils/open-external';
import { copyText } from '@/utils/clipboard';
import type { VideoDetail } from '@/types';

const props = defineProps<{
  /** getVid 语义：detail?.vid || item?.vid（composable 取源与进度事件过滤） */
  vid: string;
  /** 区块可见性语义：原 v-if="detail?.vid"（detail 无番号时隐藏但不卸载本组件） */
  detailVid: string;
  /** 换片触发源：父组件传 payload?.detail（原 watch 源） */
  payloadDetail: VideoDetail | null;
}>();

const { magnetAgg, magnetEngines, magnetAggMerged, magnetAggView, magnetLocalTip, loadMagnetAgg } =
  useMagnetAggregate({ getVid: () => props.vid, detailChanged: () => props.payloadDetail });
</script>

<style scoped>
/* ===== 本岛私有样式（自面板原样迁出） =====
   共享结构类（.vd-sec 与 .sec-、.link-、.mag- 前缀族）由父组件 :deep 提供 */
.mg-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 10px;
  border-radius: var(--r-full);
  border: 1px solid var(--divider-color);
  background: var(--card-bg);
  color: var(--window-sub-fg);
  font-size: var(--fs-xs);
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.mg-tab:hover { color: var(--el-color-primary); border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent); }
.mg-tab.on { color: #fff; background: var(--el-color-primary); border-color: var(--el-color-primary); }
.mg-tab .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--divider-color); flex: 0 0 auto; }
.mg-tab.is-loading .dot { background: var(--el-color-primary); animation: ss-blink 0.9s ease-in-out infinite; }
.mg-tab.is-ok .dot { background: var(--el-color-success); }
.mg-tab.is-empty { opacity: .6; }
.mg-tab.is-error .dot { background: var(--el-color-danger); }
/* 本地数据标识：标题旁的小徽标（库内数据 + 最近搜索时间） */
.mg-local-chip {
  padding: 1px 8px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 16px;
  color: var(--fg-success);
  background: color-mix(in srgb, var(--el-color-success) 12%, transparent);
  vertical-align: middle;
}
.mg-engines {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: var(--sp-3);
}
.mg-src-chip {
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 16px;
  color: var(--window-muted-fg);
  background: color-mix(in srgb, var(--window-muted-fg) 12%, transparent);
}
.mg-src-chip.multi {
  color: #fff;
  background: var(--el-color-primary);
  font-weight: var(--fw-semibold);
}
.mg-more { margin-top: var(--sp-2); }
@keyframes ss-blink { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
</style>
