<!--
  设置页 · 同步（补全）设置
  控制「同步 / 补全」任务的并发请求数。运行中修改即时生效。
  持久化到 config 键 `ScrapeConfig`（ScrapeConfigDefaults）。
-->
<template>
  <div class="set-panel">
    <div class="set-head">
      <div>
        <h3 class="set-head-t">同步（补全）设置</h3>
        <p class="set-head-d">
          控制「同步 / 补全」任务的并发请求数。运行中修改<b>即时生效</b>，
          无需重启任务：调大立刻拉起更多排队任务，调小则已启动的任务跑完不再补充。
        </p>
      </div>
    </div>

    <section class="set-card">
      <div class="set-card-hd">
        <span class="set-card-t">并发数</span>
        <span class="set-card-d ds-num">当前 {{ scrape.Concurrency }} 个</span>
      </div>
      <div class="set-card-bd">
        <div class="set-row">
          <el-input-number
            v-model="scrape.Concurrency"
            :min="1" :max="8" :step="1"
            class="set-w-num"
            @change="applyLive" />
          <span class="set-hint-inline">个（1~8，默认 2）</span>
        </div>

        <!-- 直观的档位提示：数字框看不出「2 和 6 差多少风险」，一排刻度能 -->
        <div class="conc-bar" :aria-hidden="true">
          <i
            v-for="n in 8"
            :key="n"
            class="conc-seg"
            :class="{ on: n <= scrape.Concurrency }" />
        </div>

        <p class="set-hint">
          <el-icon :size="13"><InfoFilled /></el-icon>
          <span>
            并发越高补全越快，但过高易被站点限流或触发验证码。建议 2~4；
            网络受限（GFW）环境下保持 2 更稳妥。
          </span>
        </p>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { InfoFilled } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { ScrapeConfigDefaults } from '../../../electron/services/config-service';

const props = defineProps<{ scrape: ScrapeConfigDefaults }>();
const { api, hasApi } = useApi();

/** 运行中实时生效：数字一改就推给主进程调度器（即便还没点「保存设置」） */
function applyLive(): void {
  const n = Number(props.scrape?.Concurrency) || 2;
  if (hasApi && typeof api?.scrape?.setConcurrency === 'function') {
    api.scrape.setConcurrency(n).catch(() => {});
  }
}
</script>

<style scoped>
/* 并发刻度：8 段对应 1~8，已选段主色、未选段淡底。
   数字框本身给不出「量」的感觉，这一排是纯补充信息、不参与操作。 */
.conc-bar { display: flex; gap: 3px; margin: var(--sp-3) 0; max-width: 240px; }
.conc-seg {
  flex: 1 1 auto;
  height: 6px;
  border-radius: var(--r-full);
  background: color-mix(in srgb, var(--window-fg) 10%, transparent);
  transition: background var(--dur-base) var(--ease-standard);
}
.conc-seg.on { background: var(--el-color-primary); }
</style>
