<template>
  <div class="startup-view">
    <div class="startup-left">
      <h1 class="app-title">Jvedio</h1>
      <p class="app-subtitle">Electron + Vue 3 重构版</p>
    </div>
    <div class="startup-right">
      <div class="action-card">
        <h2>阶段 0 - 骨架验证</h2>
        <p class="desc">Element Plus 按钮渲染测试：</p>
        <div class="btn-group">
          <el-button type="primary" @click="onPrimary">Primary (主蓝 #409EFF)</el-button>
          <el-button type="success">Success</el-button>
          <el-button type="warning">Warning</el-button>
          <el-button type="danger">Danger</el-button>
          <el-button type="info">Info</el-button>
        </div>
        <el-divider />
        <div class="next-actions">
          <el-button type="primary" size="large" @click="goMain">
            <el-icon style="margin-right:6px"><Right /></el-icon>
            进入主界面
          </el-button>
          <el-button size="large" @click="goSettings">打开设置</el-button>
        </div>
        <el-alert type="success" :closable="false" show-icon
          title="阶段 0 骨架验证通过"
          description="npm run dev 正常运行，Element Plus 可正常渲染。"
          style="margin-top: 24px" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router';
import { Right } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
const router = useRouter();
function onPrimary() { ElMessage.success('Element Plus 主按钮渲染正常！'); }
function goMain() { router.push('/main'); }
function goSettings() { router.push('/settings'); }
</script>

<style scoped>
.startup-view { display: flex; width: 100vw; height: 100vh; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); }
.startup-left { width: 200px; padding: 60px 40px; color: #fff; display: flex; flex-direction: column; }
.app-title { font-size: 48px; margin: 0 0 12px 0; font-weight: 700; letter-spacing: 2px; }
.app-subtitle { font-size: 14px; opacity: 0.85; margin: 0; }
.startup-right { flex: 1; display: flex; align-items: center; justify-content: center; padding: 40px; }
.action-card { background: #fff; border-radius: 10px; padding: 36px 40px; width: 100%; max-width: 560px; box-shadow: 0 10px 40px rgba(0,0,0,0.2); }
.action-card h2 { margin: 0 0 8px 0; color: #303133; }
.desc { color: #909399; margin: 0 0 20px 0; }
.btn-group { display: flex; flex-wrap: wrap; gap: 10px; }
.next-actions { display: flex; gap: 12px; margin-top: 16px; }
</style>
