<!-- 无Tab空状态：引导用户从侧栏打开 -->
<template>
  <div class="empty-tab-wrap w-full h-full flex-center">
    <div class="card">
      <div class="big-ico">
        <el-icon :size="58" color="var(--el-color-primary-light-5)"><Grid /></el-icon>
      </div>
      <h3 class="title">欢迎使用 Jvedio</h3>
      <p class="desc">从<span style="color:var(--el-color-primary)">左侧菜单</span>选择一个分类开始浏览，或点击下方按钮快速打开「全部视频」。</p>
      <div class="actions flex-center gap-8 mt-8 flex-wrap">
        <el-button type="primary" @click="$emit('open-all')">
          <el-icon style="margin-right:5px"><VideoCamera /></el-icon>全部视频
        </el-button>
        <el-button @click="$emit('open-fav')">
          <el-icon style="margin-right:5px"><Star /></el-icon>我的收藏
        </el-button>
        <el-button @click="$emit('open-actor')">
          <el-icon style="margin-right:5px"><User /></el-icon>演员列表
        </el-button>
        <el-button @click="$emit('open-label')">
          <el-icon style="margin-right:5px"><CollectionTag /></el-icon>我的标签
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Grid, VideoCamera, Star, User, CollectionTag } from '@element-plus/icons-vue';
defineEmits<{ 'open-all': []; 'open-fav': []; 'open-actor': []; 'open-label': [] }>();
</script>

<style scoped>
.card {
  max-width: 520px;
  padding: 28px;
  text-align: center;
  background: var(--card-bg, #fff);
  border: 1px dashed var(--divider-color, #e5e7eb);
  border-radius: 16px;
}
.big-ico { margin-bottom: 4px; }
.title { font-size: 16px; margin: 6px 0 4px; color: var(--window-fg); }
.desc  { font-size: 13px; color: var(--window-muted-fg); margin: 0; line-height: 1.6; }
.mt-8 { margin-top: 16px; }
.gap-8 { gap: 8px; }
</style>