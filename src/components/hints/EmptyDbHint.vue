<!--
  EmptyDbHint：主界面未选库 / 选了库但为空时的引导卡片
  问题 1 修复：改为「数据库是空的」文案 + 「扫描新增」「新建数据库」两个真实点击的按钮（不再无响应）
-->
<script setup lang="ts">
import { Coin, ArrowLeft, DocumentAdd } from '@element-plus/icons-vue';

defineEmits<{
  (e: 'go-startup'): void;
  (e: 'scan-new'): void;
  (e: 'create-database'): void;
}>();
</script>

<style scoped>
.empty-db-wrap { padding: var(--sp-6); }
.card {
  max-width: 480px; text-align: center;
  background: var(--card-bg, #fff);
  border: 1px dashed var(--divider-color, #e5e7eb);
  border-radius: var(--r-2xl);
  padding: var(--sp-8) var(--sp-7);
  animation: ds-fade-up var(--dur-slower) var(--ease-decelerate) backwards;
}
.big-ico {
  color: var(--el-color-primary-light-5);
  margin-bottom: var(--sp-2);
  animation: pulse 1.8s ease-in-out infinite;
}
@keyframes pulse { 0%,100%{ transform: scale(1);} 50%{ transform: scale(1.08);} }
.title {
  font-size: var(--fs-xl); color: var(--window-fg, #303133);
  margin: var(--sp-2) 0 var(--sp-2);
  font-weight: var(--fw-semibold); letter-spacing: var(--ls-tight);
}
.desc {
  font-size: var(--fs-md); color: var(--window-muted-fg, #909399);
  margin: 0 0 var(--sp-6); line-height: var(--lh-relaxed);
}
.actions { display: flex; justify-content: center; gap: var(--sp-3); flex-wrap: wrap; }
.secondary-row { margin-top: var(--sp-4); }
</style>

<template>
  <div class="empty-db-wrap flex-center flex-1 w-full">
    <div class="card">
      <div class="big-ico">
        <el-icon :size="64"><Coin /></el-icon>
      </div>
      <!-- 问题 1：对齐需求文案 -->
      <h2 class="title">数据库是空的</h2>
      <p class="desc">从「扫描新增」开始，或新建一个数据库导入旧版 Jvedio 数据</p>
      <div class="actions">
        <!-- 问题 1：两个按钮都有真实的 emit，不再是无响应 -->
        <el-button
          type="primary"
          size="large"
          :icon="DocumentAdd"
          @click="$emit('scan-new')">
          扫描新增
        </el-button>
        <el-button
          size="large"
          @click="$emit('create-database')">
          新建数据库
        </el-button>
      </div>
      <div class="secondary-row">
        <el-button link type="primary" @click="$emit('go-startup')">
          <el-icon style="margin-right:6px"><ArrowLeft /></el-icon>返回启动页
        </el-button>
      </div>
    </div>
  </div>
</template>
