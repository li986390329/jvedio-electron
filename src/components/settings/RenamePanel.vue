<!-- 设置页 · 重命名 -->
<template>
  <div class="panel">
    <div class="panel-head">
      <div>
        <h3>重命名</h3>
        <p class="desc">批量重命名影片文件时的默认规则。</p>
      </div>
    </div>

    <el-form :model="rn" label-width="180px" class="form">
      <el-form-item label="去除标题空格"><el-switch v-model="rn.RemoveTitleSpace" /></el-form-item>
      <el-form-item label="添加重命名标签"><el-switch v-model="rn.AddRenameTag" /></el-form-item>
      <el-form-item label="占位符（空值）">
        <el-input v-model="rn.DEFAULT_NULL_STRING" style="width:200px" placeholder="NULL" />
      </el-form-item>
      <el-form-item label="字段分隔（外/内）">
        <div style="display:flex; gap:8px; align-items:center;">
          <el-input v-model="outSplit" style="width:120px" placeholder="外部分隔，如 -" />
          <el-input v-model="inSplit" style="width:120px" placeholder="内部分隔，如 _" />
        </div>
      </el-form-item>
      <el-form-item label="命名模板">
        <el-input v-model="rn.FormatString" style="width:520px" placeholder="留空使用默认模板" />
      </el-form-item>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { RenameConfigDefaults } from '../../../electron/services/config-service';

const props = defineProps<{ rn: RenameConfigDefaults }>();
const rn = props.rn;

// OutSplit / InSplit 允许为 null（未设置），表单需要 string
const outSplit = computed<string>({
  get: () => rn.OutSplit ?? '',
  set: (v: string) => { rn.OutSplit = v && v.trim() ? v : null; },
});
const inSplit = computed<string>({
  get: () => rn.InSplit ?? '',
  set: (v: string) => { rn.InSplit = v && v.trim() ? v : null; },
});
</script>

<style scoped>
.panel-head { margin-bottom: 12px; }
.panel-head h3 { margin: 0 0 4px; font-size: var(--fs-lg); font-weight: var(--fw-semibold); }
.panel-head .desc { margin: 0; font-size: var(--fs-sm); color: var(--window-muted-fg); }
.form { max-width: 760px; }
</style>
