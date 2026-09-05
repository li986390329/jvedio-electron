<!-- 同步演员信息 · 配置弹窗 -->
<template>
  <el-dialog
    :model-value="modelValue"
    title="同步演员信息"
    width="460px"
    append-to-body
    @update:model-value="$emit('update:modelValue', $event)"
    @open="onOpen">
    <div class="sync-form">
      <p class="tip">
        按演员名到数据源抓取资料并写回库内。「自动」会并行访问全部演员档案源再做
        <b>字段级合并</b>——minnano 给三围、Wikidata 给生日/简介、gFriends 给头像，互补而非互斥。
      </p>

      <el-form label-width="92px" label-position="right">
        <el-form-item label="同步范围">
          <el-radio-group v-model="scope">
            <el-radio-button value="selected" :disabled="selectedCount === 0">选中项 ({{ selectedCount }})</el-radio-button>
            <el-radio-button value="missing">仅未同步</el-radio-button>
            <el-radio-button value="all">全部</el-radio-button>
          </el-radio-group>
        </el-form-item>

        <el-form-item label="数据源">
          <el-select v-model="site" style="width:100%">
            <el-option label="自动（多源聚合并合并字段）" value="auto" />
            <el-option-group label="演员档案源">
              <el-option label="minnano-av（三围/生日/出身地）" value="minnano" />
              <el-option label="Wikidata + 维基百科（生日/出身地/简介）" value="wikidata" />
              <el-option label="gFriends（仅头像）" value="gfriends" />
            </el-option-group>
            <!-- <el-option-group label="影片站（弱解析，仅兜底）">
              <el-option label="JavBus" value="bus" />
              <el-option label="JavLibrary" value="library" />
              <el-option label="JavDB 影片站" value="db" />
              <el-option label="FC2" value="fc2" />
            </el-option-group> -->
          </el-select>
        </el-form-item>

        <el-form-item label="下载头像">
          <el-switch v-model="downloadImage" />
          <span class="hint">保存到本地 Actresses 目录</span>
        </el-form-item>

        <el-form-item label="覆盖已有">
          <el-switch v-model="overrideInfo" />
          <span class="hint">关闭时仅填补空缺字段</span>
        </el-form-item>
      </el-form>
    </div>

    <template #footer>
      <el-button @click="$emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" @click="onConfirm">开始同步</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue'

const props = defineProps<{
  modelValue: boolean
  selectedCount?: number
}>()
const emit = defineEmits<{
  'update:modelValue': [v: boolean]
  confirm: [payload: { scope: 'selected' | 'missing' | 'all'; site: string; downloadImage: boolean; overrideInfo: boolean }]
}>()

const scope = ref<'selected' | 'missing' | 'all'>('missing')
const site = ref<string>('auto')
const downloadImage = ref(true)
const overrideInfo = ref(false)

function onOpen(): void {
  // 没有选中项时回退到「仅未同步」
  if ((props.selectedCount ?? 0) === 0) scope.value = 'missing'
}
function onConfirm(): void {
  emit('update:modelValue', false)
  emit('confirm', {
    scope: scope.value,
    site: site.value,
    downloadImage: downloadImage.value,
    overrideInfo: overrideInfo.value,
  })
}
</script>

<style scoped>
.tip { margin: 0 0 14px; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
.hint { margin-left: 8px; color: var(--el-text-color-secondary); font-size: 12px; }
</style>
