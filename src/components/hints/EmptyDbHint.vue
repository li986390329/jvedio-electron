<script setup lang="ts">
import { Coin, ArrowLeft } from '@element-plus/icons-vue';
defineEmits<{ 'go-startup': [] }>();
</script>

<style scoped>
.empty-db-wrap { padding: 24px; }
.card {
  max-width: 420px; text-align: center;
  background: var(--card-bg, #fff);
  border: 1px dashed var(--divider-color, #e5e7eb);
  border-radius: 16px;
  padding: 32px 28px;
}
.big-ico {
  color: var(--el-color-primary-light-5);
  margin-bottom: 8px;
  animation: pulse 1.8s ease-in-out infinite;
}
@keyframes pulse { 0%,100%{ transform: scale(1);} 50%{ transform: scale(1.08);} }
.title { font-size: 18px; color: var(--window-fg, #303133); margin: 8px 0 6px; }
.desc  { font-size: 13px; color: var(--window-muted-fg, #909399); margin: 0 0 18px; }
.actions { display: flex; justify-content: center; gap: 10px; }
</style>
<template>
  <div class="empty-db-wrap flex-center flex-1 w-full">
    <div class="card">
      <div class="big-ico">
        <el-icon :size="64"><Coin /></el-icon>
      </div>
      <h2 class="title">还未选择任何数据库</h2>
      <p class="desc">请先在启动页选择或新建一个数据库，然后再进入主界面。</p>
      <div class="actions">
        <el-button type="primary" size="large" @click="$emit('go-startup')">
          <el-icon style="margin-right:6px"><ArrowLeft /></el-icon>返回启动页
        </el-button>
      </div>
    </div>
  </div>
</template>