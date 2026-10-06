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
          <el-select v-model="site" style="width:100%" :loading="sourcesLoading">
            <el-option label="自动（多源聚合并合并字段）" value="auto" />
            <el-option-group v-if="sources.length" label="已配置演员档案源">
              <el-option
                v-for="s in sources"
                :key="s.name"
                :label="`${s.name}${s.isDefault ? '（默认）' : ''}${s.available === -1 ? ' · 不可用' : ''}${s.capabilities?.length ? '（' + s.capabilities.map(c => c === 'image' ? '头像' : '档案').join('/') + '）' : ''}`"
                :value="s.name"
                :disabled="!s.enabled || s.available === -1" />
            </el-option-group>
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
import { useApi } from '@/composables/use-api'

const props = defineProps<{
  modelValue: boolean
  selectedCount?: number
}>()
const emit = defineEmits<{
  'update:modelValue': [v: boolean]
  confirm: [payload: { scope: 'selected' | 'missing' | 'all'; site: string; downloadImage: boolean; overrideInfo: boolean }]
}>()

const { api, hasApi } = useApi()

// 已配置的演员数据源（与设置页「演员信息数据源」一致：minnano / gfriends / theporndb / javdb / wikidata / r18）
// 叠加连通性(available)/默认(isDefault)/启用状态，使主页面尊重设置页配置
const sources = ref<{ name: string; capabilities?: string[]; available?: number; isDefault?: boolean; enabled?: boolean }[]>([])
const sourcesLoading = ref(false)

const scope = ref<'selected' | 'missing' | 'all'>('missing')
const site = ref<string>('auto')
const downloadImage = ref(true)
const overrideInfo = ref(false)

async function loadSources(): Promise<void> {
  if (!hasApi || typeof api.actor?.sources !== 'function') return
  sourcesLoading.value = true
  try {
    const r: any = await api.actor.sources()
    const list = r?.ok ? (r.data ?? []) : []
    if (Array.isArray(list)) {
      const mapped = list
        .filter((s: any) => s && s.name)
        .map((s: any) => ({
          name: String(s.name),
          capabilities: Array.isArray(s.capabilities) ? s.capabilities : [],
          available: typeof s.available === 'number' ? s.available : 0,
          isDefault: s.isDefault === true,
          enabled: s.enabled !== false,
        }))
      sources.value = mapped
      // 预选默认且可用的源；没有则回退「自动（多源聚合）」
      const def = mapped.find(s => s.isDefault && s.enabled && s.available !== -1)
      site.value = def ? def.name : 'auto'
    }
  } catch {
    /* 加载失败则用空列表 + 「自动」兜底 */
  } finally {
    sourcesLoading.value = false
  }
}

function onOpen(): void {
  // 没有选中项时回退到「仅未同步」
  if ((props.selectedCount ?? 0) === 0) scope.value = 'missing'
  void loadSources()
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
.tip { margin: 0 0 14px; color: var(--el-text-color-secondary); font-size: var(--fs-sm); line-height: 1.6; }
.hint { margin-left: 8px; color: var(--el-text-color-secondary); font-size: var(--fs-sm); }
</style>
