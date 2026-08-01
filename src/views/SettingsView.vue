<template>
  <div class="settings-view">
    <div class="settings-container">
      <div class="settings-header">
        <h2>设置</h2>
        <el-button link @click="goBack">← 返回</el-button>
      </div>
      <el-tabs v-model="activeTab" tab-position="left" class="settings-tabs">
        <el-tab-pane label="通用" name="general">
          <el-form label-width="120px">
            <el-form-item label="语言">
              <el-select v-model="language">
                <el-option label="简体中文" :value="0" />
                <el-option label="English" :value="1" />
                <el-option label="日本語" :value="2" />
              </el-select>
            </el-form-item>
            <el-form-item label="深色模式"><el-switch v-model="dark" /></el-form-item>
            <el-form-item label="卡片宽度"><el-slider v-model="cardWidth" :min="120" :max="360" /></el-form-item>
          </el-form>
        </el-tab-pane>
        <el-tab-pane label="扫描" name="scan"><el-empty description="扫描设置占位（阶段 0 骨架）" /></el-tab-pane>
        <el-tab-pane label="下载" name="download"><el-empty description="下载设置占位（阶段 0 骨架）" /></el-tab-pane>
        <el-tab-pane label="截图" name="screenshot"><el-empty description="截图设置占位（阶段 0 骨架）" /></el-tab-pane>
        <el-tab-pane label="网络" name="network"><el-empty description="网络/代理设置占位（阶段 0 骨架）" /></el-tab-pane>
        <el-tab-pane label="重命名" name="rename"><el-empty description="重命名设置占位（阶段 0 骨架）" /></el-tab-pane>
        <el-tab-pane label="主题" name="theme"><el-empty description="主题设置占位（阶段 0 骨架）" /></el-tab-pane>
        <el-tab-pane label="插件" name="plugin"><el-empty description="插件设置占位（阶段 0 骨架）" /></el-tab-pane>
      </el-tabs>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
const router = useRouter();
const activeTab = ref('general');
const language = ref(0);
const dark = ref(false);
const cardWidth = ref(200);
function goBack() { router.back(); }
</script>

<style scoped>
.settings-view { width:100vw; height:100vh; background: var(--el-bg-color); }
.settings-container { max-width: 1000px; margin: 0 auto; padding: 24px 32px; height: 100%; box-sizing: border-box; }
.settings-header { display:flex; justify-content:space-between; align-items:center; margin-bottom:16px; }
.settings-header h2 { margin: 0; }
.settings-tabs { background: var(--el-fill-color-blank); border-radius: 4px; height: calc(100% - 72px); padding: 16px; }
</style>
