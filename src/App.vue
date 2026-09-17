<template>
  <!-- #app 已在 main.css 中设为 flex-col + h-100%，此处直接渲染页面 -->
  <router-view />

  <!--
    视频压缩对话框：挂在根组件而不是 MainView，
    这样从设置页（此时 MainView 已卸载）也能唤起同一个实例。
  -->
  <CompressDialog
    v-model:visible="compressVisible"
    :videos="compressCandidates"
    @submitted="onCompressSubmitted" />
</template>

<script setup lang="ts">
import CompressDialog from '@/components/video/CompressDialog.vue';
import { useCompressDialog } from '@/composables/use-compress-dialog';
import { useTaskStore } from '@/stores/task.store';

const compressDlg = useCompressDialog();
const compressVisible = compressDlg.visible;
const compressCandidates = compressDlg.candidates;

const taskStore = useTaskStore();

/** 提交后立刻拉一次任务列表，让用户马上就能在任务面板看到进度 */
function onCompressSubmitted(): void {
  void taskStore.refresh();
}
</script>

<style scoped>
/* App 根不添加任何尺寸约束，所有全局约束统一在 styles/main.css 中处理 */
</style>
