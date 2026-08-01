<template>
  <div class="details-view">
    <div class="details-container">
      <div class="details-header">
        <el-button link @click="goBack">← 返回列表</el-button>
        <h2>视频详情（阶段 0 骨架）</h2>
        <div class="header-actions"><el-button type="primary">编辑</el-button></div>
      </div>
      <el-empty description="详情页占位（阶段 0 骨架）" style="height:400px" />
    </div>
  </div>
</template>
<script setup lang="ts">
import { useRouter } from 'vue-router';
const router = useRouter();
function goBack() { router.back(); }
</script>
<style scoped>
.details-view { width:100vw; height:100vh; background: var(--el-bg-color); }
.details-container { padding: 24px; }
.details-header { display:flex; align-items:center; gap:16px; margin-bottom: 16px; }
.details-header h2 { flex:1; margin: 0; }
</style>
