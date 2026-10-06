<!--
  详情/编辑页通用 InfoRow：左侧 Label + 右侧 Value / 插槽
  Label MinWidth 80（对应 Window_Edit.xaml DockPanel Label MinWidth 80）
--><template>
  <div class="info-row">
    <div class="info-label">
      <span>{{ label }}</span>
      <span v-if="required" class="req">*</span>
    </div>
    <div class="info-value" v-if="!$slots.default && !$slots.value">
      <span v-if="!copy" class="val" :title="String(value ?? '')">{{ value ?? emptyText }}</span>
      <el-button v-else link size="small" @click="onCopy" :title="`点击复制 ${value}`">
        <span class="val" :title="String(value ?? '')">{{ value ?? emptyText }}</span>
        <el-icon style="margin-left:4px;opacity:.6"><CopyDocument /></el-icon>
      </el-button>
    </div>
    <div class="info-value slot" v-else>
      <slot :value="value" />
      <slot name="value" :value="value" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { CopyDocument } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';

const props = withDefaults(defineProps<{
  label: string;
  value?: any;
  copy?: boolean;
  required?: boolean;
  emptyText?: string;
}>(), { emptyText: '—' });

const emit = defineEmits(['click-copy']);

function onCopy() {
  if (!props.value) { ElMessage.info('空值，无可复制内容'); return; }
  try {
    navigator.clipboard?.writeText(String(props.value));
    ElMessage.success('已复制到剪贴板');
    emit('click-copy');
  } catch {
    ElMessage.warning('复制失败');
  }
}
</script>

<style scoped>
.info-row { display:grid; grid-template-columns: 80px 1fr; gap: var(--sp-3); padding:6px 0; align-items:center; }
.info-label { color: var(--window-muted-fg); font-size: var(--fs-base); text-align:right; padding-right:6px; }
.info-label .req { color:var(--el-color-danger); margin-left:2px; }
.info-value { color: var(--window-fg); font-size: var(--fs-base); min-width:0; }
.info-value .val { user-select:text; word-break:break-all; }
.info-value.slot { padding-top: 0; }
</style>
