<template>
  <div class="main-view">
    <div class="main-layout">
      <aside class="side-bar">
        <div class="side-header"><h3 class="logo-text">Jvedio</h3></div>
        <el-divider style="margin:0" />
        <div class="db-select">
          <el-select placeholder="选择数据库" style="width:100%" size="small">
            <el-option label="示例库" value="demo" />
          </el-select>
        </div>
        <el-menu mode="vertical" :default-active="menuActive" class="side-menu">
          <el-menu-item index="all"><el-icon><VideoCamera /></el-icon><span>全部视频</span></el-menu-item>
          <el-menu-item index="actor"><el-icon><User /></el-icon><span>演员</span></el-menu-item>
          <el-menu-item index="label"><el-icon><PriceTag /></el-icon><span>标签</span></el-menu-item>
          <el-menu-item index="favorite"><el-icon><Star /></el-icon><span>收藏</span></el-menu-item>
        </el-menu>
      </aside>
      <main class="content-area">
        <div class="tab-bar">
          <el-tabs type="card" class="main-tabs" closable>
            <el-tab-pane label="全部视频" name="all" />
          </el-tabs>
        </div>
        <div class="search-bar">
          <el-input v-model="keyword" placeholder="搜索 VID / 标题 / 演员..." clearable style="width:360px">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-button type="primary" style="margin-left:12px"><el-icon style="margin-right:4px"><RefreshLeft /></el-icon>扫描</el-button>
          <el-button><el-icon style="margin-right:4px"><Plus /></el-icon>新增</el-button>
          <div style="flex:1"></div>
          <el-radio-group v-model="viewMode" size="small">
            <el-radio-button :value="0"><el-icon><Grid /></el-icon></el-radio-button>
            <el-radio-button :value="3"><el-icon><List /></el-icon></el-radio-button>
          </el-radio-group>
        </div>
        <div class="content-body">
          <el-empty description="阶段 0 骨架：视频网格占位" />
        </div>
        <div class="status-bar">
          <span class="status-left">共 0 条结果</span>
          <span class="status-right">就绪</span>
        </div>
      </main>
    </div>
    <el-button type="primary" link style="position:absolute;top:12px;right:16px;z-index:100" @click="goStart">← 返回启动页</el-button>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { VideoCamera, User, PriceTag, Star, Search, RefreshLeft, Plus, Grid, List } from '@element-plus/icons-vue';
const router = useRouter();
const menuActive = ref('all');
const keyword = ref('');
const viewMode = ref(0);
function goStart() { router.push('/startup'); }
</script>

<style scoped>
.main-view { position: relative; width: 100vw; height: 100vh; background: var(--el-bg-color); overflow: hidden; }
.main-layout { display: flex; width: 100%; height: 100%; }
.side-bar { width: 200px; min-width: 200px; background: var(--el-bg-color-page); border-right: 1px solid var(--el-border-color-lighter); display:flex; flex-direction: column; }
.side-header { padding: 16px 20px; }
.logo-text { margin: 0; font-size: 20px; font-weight: 700; color: var(--el-color-primary); }
.db-select { padding: 12px; }
.side-menu { border-right: none; flex: 1; }
.content-area { flex: 1; display:flex; flex-direction: column; min-width: 0; }
.tab-bar { height: 30px; flex-shrink: 0; border-bottom: 1px solid var(--el-border-color-lighter); padding: 0 8px; }
.main-tabs :deep(.el-tabs__header) { margin: 0; border: none; }
.search-bar { padding: 12px 16px; display:flex; align-items:center; gap:8px; border-bottom: 1px solid var(--el-border-color-lighter); }
.content-body { flex: 1; overflow: auto; padding: 24px; }
.status-bar { height: 30px; flex-shrink: 0; border-top: 1px solid var(--el-border-color-lighter); display:flex; align-items:center; justify-content:space-between; padding: 0 16px; font-size:12px; color: var(--el-text-color-secondary); background: var(--el-bg-color-page); }
</style>
