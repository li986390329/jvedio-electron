<template>
  <div class="edit-view">
    <div class="edit-container">
      <div class="edit-header">
        <el-button link @click="goBack">← 返回</el-button>
        <h2>{{ isEdit ? '编辑视频' : '新增视频' }}（阶段 0 骨架）</h2>
        <div class="header-actions">
          <el-button @click="goBack">取消</el-button>
          <el-button type="primary">保存</el-button>
        </div>
      </div>
      <el-empty description="编辑页占位（阶段 0 骨架）" style="height:400px" />
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
const route = useRoute();
const router = useRouter();
const isEdit = computed(() => !!route.params.id);
function goBack() { router.back(); }
</script>
<style scoped>
.edit-view { width:100vw; height:100vh; background: var(--el-bg-color); }
.edit-container { padding: 24px; }
.edit-header { display:flex; align-items:center; gap:16px; margin-bottom: 16px; }
.edit-header h2 { flex:1; margin: 0; }
</style>
