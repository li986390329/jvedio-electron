<!--
  设置页 · 同步（补全）设置
  控制「同步 / 补全」任务的并发请求数。运行中修改即时生效。
  持久化到 config 键 `ScrapeConfig`（ScrapeConfigDefaults）。
-->
<template>
  <div class="panel">
    <div class="panel-head">
      <div>
        <h3>同步（补全）设置</h3>
        <p class="desc">
          控制「同步 / 补全」任务的并发请求数。运行中修改<b>即时生效</b>，
          无需重启任务：调大立刻拉起更多排队任务，调小则已启动的任务跑完不再补充。
        </p>
      </div>
    </div>

    <div class="blk">
      <div class="blk-hd"><span class="blk-title">并发数</span></div>
      <div class="opt-grid">
        <el-input-number
          v-model="scrape.Concurrency"
          :min="1" :max="8" :step="1" size="small"
          @change="applyLive" />
        <span class="opt-unit">个（1~8，默认 2）</span>
      </div>
      <div class="sync-tip">
        <el-icon :size="13"><InfoFilled /></el-icon>
        <span>并发越高补全越快，但过高易被站点限流或触发验证码。建议 2~4；
          网络受限（GFW）环境下保持 2 更稳妥。</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { InfoFilled } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { ScrapeConfigDefaults } from '../../../electron/services/config-service';

const props = defineProps<{ scrape: ScrapeConfigDefaults }>();
const { api, hasApi } = useApi();

/** 运行中实时生效：滑块一改就推给主进程调度器（即便还没点「保存设置」） */
function applyLive(): void {
  const n = Number(props.scrape?.Concurrency) || 2;
  if (hasApi && typeof api?.scrape?.setConcurrency === 'function') {
    api.scrape.setConcurrency(n).catch(() => {});
  }
}
</script>

<style scoped>
.panel { display: flex; flex-direction: column; }
.panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--sp-4); }
.panel-head h3 { margin: 0 0 4px; font-size: var(--fs-lg); font-weight: var(--fw-semibold); }
.panel-head .desc { margin: 0; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }
.panel-head .desc b { color: var(--window-fg); }
.blk { border: 1px solid var(--divider-color); border-radius: 10px; padding: 10px 12px; margin-top: 14px; }
.blk-hd { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.blk-title { font-size: var(--fs-base); font-weight: var(--fw-semibold); color: var(--window-fg); }
.opt-grid { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; }
.opt-unit { font-size: var(--fs-sm); color: var(--window-muted-fg); }
.sync-tip {
  display: flex; align-items: flex-start; gap: 6px;
  margin-top: 10px; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.5;
}
</style>
