<!-- 视频分页条：页码 + 每页条目数 + 跳转 -->
<template>
  <div class="pager-wrap">
    <span class="total text-muted">共 <b>{{ total }}</b> 条</span>
    <el-pagination
      v-model:current-page="localPage"
      v-model:page-size="localSize"
      :page-sizes="[24, 48, 72, 96, 144, 240, 480]"
      :total="total"
      layout="sizes, prev, pager, next, jumper"
      background
      small
      @size-change="onChange"
      @current-change="onChange" />
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  page?: number;
  pageSize?: number;
  total?: number;
}>(), { page: 1, pageSize: 48, total: 0 });

const emit = defineEmits<{
  'update:page': [number];
  'update:pageSize': [number];
  change: [{ page: number; pageSize: number }];
}>();

const localPage = ref(props.page);
const localSize = ref(props.pageSize);

watch(() => props.page,     v => localPage.value = v);
watch(() => props.pageSize, v => localSize.value = v);

function onChange(v: number): void {
  // 单参数兼容 el-pagination 的 @current-change 和 @size-change
  // v 是 number：区分 pageSize 变化（整数且为 page-sizes 之一）还是 current 变化
  emit('update:page', localPage.value);
  emit('update:pageSize', localSize.value);
  emit('change', { page: localPage.value, pageSize: localSize.value });
}
</script>

<style scoped>
.pager-wrap {
  display: flex; align-items: center; justify-content: flex-end;
  gap: 14px;
  padding: 8px 14px;
  border-top: 1px solid var(--divider-color);
  background: var(--window-bg);
  flex-shrink: 0;
}
.text-muted { font-size: 12.5px; color: var(--window-muted-fg); }
.text-muted b { color: var(--window-fg); margin: 0 2px; }
</style>