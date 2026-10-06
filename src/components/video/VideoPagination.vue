<!-- 视频分页条：页码 + 每页条目数 + 跳转 -->
<template>
  <div class="pager-wrap">
    <span class="total ds-num">共 <b>{{ total }}</b> 条</span>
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
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border-top: 1px solid var(--divider-color);
  background: var(--window-bg);
  flex-shrink: 0;
  /* 分页条同样按自身宽度降级，而不是窗口宽度 */
  container: pager / inline-size;
}
.total {
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
  white-space: nowrap;
}
.total b {
  color: var(--window-fg);
  font-weight: var(--fw-semibold);
  margin: 0 2px;
}
/* 极窄：jumper 输入框与 size 下拉比"共 N 条"更值得保住空间 */
@container pager (max-width: 520px) {
  .pager-wrap { gap: var(--sp-2); padding: var(--sp-2); }
  .total { display: none; }
}
</style>