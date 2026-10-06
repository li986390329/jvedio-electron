<!-- 同步演员信息 · 实时进度 -->
<template>
    <el-dialog
    :model-value="modelValue"
    :title="done ? (canceled ? '同步已取消' : '同步完成') : '正在同步演员信息'"
    width="480px"
    :close-on-click-modal="false"
    :show-close="true"
    :before-close="onBeforeClose"
    append-to-body
    @update:model-value="$emit('update:modelValue', $event)">
    <div class="progress-box">
      <div class="bar-row">
        <el-progress
          :percentage="pct"
          :status="done ? (canceled || hasError ? 'warning' : 'success') : undefined"
          :stroke-width="14" />
        <span class="count">{{ current }}/{{ total }}</span>
      </div>

      <div class="current" v-if="currentName && !done">
        <el-icon class="spin"><Loading /></el-icon>
        <span>{{ currentName }}：{{ currentMsg }}</span>
      </div>

      <div class="log" ref="logRef">
        <div v-for="(it, i) in items" :key="i" class="log-item" :class="{ ok: it.ok, fail: it.ok === false }">
          <span class="dot" />
          <span class="name">{{ it.name }}</span>
          <span class="msg">{{ it.message }}</span>
        </div>
      </div>

      <el-alert
        v-if="done"
        :type="canceled ? 'warning' : hasError ? 'warning' : 'success'"
        :closable="false"
        :title="summaryText" />
    </div>

    <template #footer>
      <el-button v-if="!done" @click="$emit('cancel')">取消</el-button>
      <el-button v-else type="primary" @click="$emit('update:modelValue', false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue'
import { Loading } from '@element-plus/icons-vue'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [v: boolean]
  cancel: []
}>()

interface ProgressItem { name: string; message: string; ok?: boolean }
interface ProgressPayload {
  phase?: string
  current?: number
  total?: number
  name?: string
  ok?: boolean
  message?: string
}

const total = ref(0)
const current = ref(0)
const currentName = ref('')
const currentMsg = ref('')
const items = ref<ProgressItem[]>([])
const done = ref(false)
const hasError = ref(false)
const canceled = ref(false)
const logRef = ref<HTMLElement | null>(null)

const pct = computed(() => {
  if (!total.value) return 0
  return Math.min(100, Math.round((current.value / total.value) * 100))
})

const summaryText = computed(() => {
  const last = items.value[items.value.length - 1]
  return last?.message || '同步完成'
})

function reset(): void {
  total.value = 0; current.value = 0; currentName.value = ''
  currentMsg.value = ''; items.value = []; done.value = false; hasError.value = false; canceled.value = false
}

function push(payload: ProgressPayload): void {
  switch (payload.phase) {
    case 'start':
      reset()
      total.value = payload.total || 0
      break
    case 'fetch':
      current.value = payload.current || 0
      currentName.value = payload.name || ''
      currentMsg.value = payload.message || '抓取中…'
      break
    case 'item':
      current.value = payload.current || current.value
      if (payload.name) {
        items.value.push({ name: payload.name, message: payload.message || '', ok: payload.ok })
      }
      break
    case 'done':
      done.value = true
      current.value = payload.total || current.value
      if (payload.message) items.value.push({ name: '汇总', message: payload.message, ok: true })
      break
    case 'error':
      done.value = true
      hasError.value = true
      if (payload.message) items.value.push({ name: '出错', message: payload.message, ok: false })
      break
    case 'canceled':
      done.value = true
      canceled.value = true
      if (payload.message) items.value.push({ name: '已取消', message: payload.message, ok: false })
      break
  }
  // 自动滚动到底部
  nextTick(() => {
    if (logRef.value) logRef.value.scrollTop = logRef.value.scrollHeight
  })
}

defineExpose({ push, reset })

// 打开时清空
watch(() => props.modelValue, (v) => { if (v) reset() })

/**
 * 右上角关闭（X）按钮处理：
 * - 同步进行中点击 X → 视为「取消同步」（触发父组件的 cancelSync 中断后台任务），
 *   并保持弹窗打开，待后台回报 canceled 状态后再由用户关闭，避免中断过程"闪退"丢失进度。
 * - 同步已完成（done）点击 X → 直接关闭。
 */
function onBeforeClose(close: () => void): void {
  if (done.value) { close(); return }
  // 进行中：先中止，不立即关闭
  emit('cancel')
}
</script>

<style scoped>
.progress-box { display: flex; flex-direction: column; gap: var(--sp-3); }
.bar-row { display: flex; align-items: center; gap: var(--sp-3); }
.bar-row .el-progress { flex: 1; }
.count { font-size: var(--fs-base); color: var(--el-text-color-secondary); min-width: 48px; text-align: right; }
.current { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-base); color: var(--el-color-primary); }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { from { transform: rotate(0); } to { transform: rotate(360deg); } }
.log {
  max-height: 240px; overflow: auto; border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px; padding: var(--sp-2) var(--sp-3); background: var(--el-fill-color-light);
}
.log-item { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); line-height: 1.9; }
.log-item .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--el-color-info); flex-shrink: 0; }
.log-item.ok .dot { background: var(--el-color-success); }
.log-item.fail .dot { background: var(--el-color-danger); }
.log-item .name { font-weight: var(--fw-semibold); color: var(--el-text-color-primary); }
.log-item .msg { color: var(--el-text-color-secondary); }
.log-item.ok .msg { color: var(--el-color-success); }
.log-item.fail .msg { color: var(--el-color-danger); }
</style>
