<!--
  ActorEditDialog.vue：演员信息编辑 / 新增
  - 编辑模式：传入 actor（含 ActorID），保存走 actor:update
  - 新增模式：不传 actor，保存走 actor:create
  - 字段模型对照 Jvedio-master Entity/ActorInfo.cs
-->
<template>
  <el-dialog
    :model-value="modelValue"
    :title="isEdit ? '编辑演员信息' : '新增演员'"
    width="620px"
    :close-on-click-modal="false"
    append-to-body
    @update:model-value="$emit('update:modelValue', $event)"
    @closed="onClosed">
    <el-form :model="form" label-width="88px" size="default">
      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item label="姓名" required>
            <el-input v-model="form.ActorName" placeholder="必填" maxlength="100" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="性别">
            <el-select v-model="form.Gender" style="width:100%">
              <el-option :value="0" label="未知" />
              <el-option :value="1" label="女" />
              <el-option :value="2" label="男" />
            </el-select>
          </el-form-item>
        </el-col>

        <el-col :span="12">
          <el-form-item label="生日">
            <el-input v-model="form.Birthday" placeholder="1995-01-20" maxlength="30" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="年龄">
            <el-input-number v-model="form.Age" :min="0" :max="120" controls-position="right" style="width:100%" />
          </el-form-item>
        </el-col>

        <el-col :span="12">
          <el-form-item label="身高(cm)">
            <el-input-number v-model="form.Height" :min="0" :max="250" controls-position="right" style="width:100%" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="体重(kg)">
            <el-input-number v-model="form.Weight" :min="0" :max="200" controls-position="right" style="width:100%" />
          </el-form-item>
        </el-col>

        <el-col :span="8">
          <el-form-item label="罩杯">
            <el-select v-model="form.Cup" style="width:100%" filterable allow-create default-first-option>
              <el-option v-for="c in CUPS" :key="c" :value="c" :label="c === 'Z' ? '未知' : c" />
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="16">
          <el-form-item label="三围">
            <div class="three">
              <el-input-number v-model="form.Chest" :min="0" :max="200" controls-position="right" placeholder="胸" />
              <el-input-number v-model="form.Waist" :min="0" :max="200" controls-position="right" placeholder="腰" />
              <el-input-number v-model="form.Hipline" :min="0" :max="200" controls-position="right" placeholder="臀" />
            </div>
          </el-form-item>
        </el-col>

        <el-col :span="12">
          <el-form-item label="血型">
            <el-select v-model="form.BloodType" style="width:100%" clearable>
              <el-option v-for="b in BLOODS" :key="b" :value="b" :label="b" />
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="评分">
            <el-input-number v-model="form.Grade" :min="0" :max="5" :step="0.5" controls-position="right" style="width:100%" />
          </el-form-item>
        </el-col>

        <el-col :span="12">
          <el-form-item label="国家/地区">
            <el-input v-model="form.Country" maxlength="100" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="民族">
            <el-input v-model="form.Nation" maxlength="100" />
          </el-form-item>
        </el-col>

        <el-col :span="12">
          <el-form-item label="出生地">
            <el-input v-model="form.BirthPlace" maxlength="200" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="爱好">
            <el-input v-model="form.Hobby" maxlength="200" />
          </el-form-item>
        </el-col>

        <el-col :span="16">
          <el-form-item label="个人主页">
            <el-input v-model="form.WebUrl" placeholder="https://..." maxlength="500" />
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="来源站">
            <el-input v-model="form.WebType" placeholder="javdb/bus..." maxlength="50" />
          </el-form-item>
        </el-col>

        <el-col :span="24">
          <el-form-item label="头像(远程)">
            <el-input v-model="form.ImageUrl" placeholder="远程图片地址；留空则沿用现有" maxlength="500" />
          </el-form-item>
        </el-col>

        <el-col v-if="form.ImagePath" :span="24">
          <el-form-item label="本地头像">
            <div class="local-path">{{ form.ImagePath }}</div>
          </el-form-item>
        </el-col>

        <el-col :span="24">
          <el-form-item label="备注">
            <el-input v-model="form.ExtraInfo" type="textarea" :rows="2" maxlength="1000" />
          </el-form-item>
        </el-col>
      </el-row>
    </el-form>

    <template #footer>
      <el-button @click="$emit('update:modelValue', false)">取 消</el-button>
      <el-button type="primary" :loading="saving" @click="onSave">保 存</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { useApi } from '@/composables/use-api'

const props = defineProps<{
  modelValue: boolean
  /** 传入则为编辑模式，不传为新增 */
  actor?: Record<string, any> | null
}>()
const emit = defineEmits<{
  'update:modelValue': [v: boolean]
  saved: [actor: any]
}>()

const { api, hasApi } = useApi()

const CUPS = ['Z', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K']
const BLOODS = ['A', 'B', 'O', 'AB']

const saving = ref(false)
const isEdit = computed(() => !!props.actor?.ActorID)

function emptyForm(): Record<string, any> {
  return {
    ActorName: '', Gender: 0, Birthday: '', Age: 0, Height: 0, Weight: 0,
    Cup: 'Z', Chest: 0, Waist: 0, Hipline: 0, BloodType: '', Grade: 0,
    Country: '', Nation: '', BirthPlace: '', Hobby: '',
    WebUrl: '', WebType: '', ImageUrl: '', ImagePath: '', ExtraInfo: '',
  }
}

const form = ref<Record<string, any>>(emptyForm())

watch(() => [props.modelValue, props.actor] as const, ([open, actor]) => {
  if (!open) return
  const base = emptyForm()
  if (actor) {
    for (const k of Object.keys(base)) {
      const v = (actor as any)[k]
      if (v !== undefined && v !== null) base[k] = v
    }
    base.ActorID = (actor as any).ActorID
  }
  form.value = base
}, { immediate: true, deep: true })

function onClosed(): void {
  form.value = emptyForm()
}

const NUM_FIELDS = ['Gender', 'Age', 'Height', 'Weight', 'Chest', 'Waist', 'Hipline', 'Grade']

async function onSave(): Promise<void> {
  if (!hasApi) { ElMessage.warning('当前环境不支持保存'); return }
  const name = String(form.value.ActorName || '').trim()
  if (!name) { ElMessage.warning('请填写演员姓名'); return }

  saving.value = true
  try {
    // 数值字段统一转 number，避免表单把空值写成字符串导致后续比较异常
    const payload: Record<string, any> = {}
    for (const [k, v] of Object.entries(form.value)) {
      if (k === 'ActorID' || k === 'ImagePath') continue
      payload[k] = NUM_FIELDS.includes(k) ? Number(v) || 0 : (typeof v === 'string' ? v.trim() : v)
    }
    payload.ActorName = name
    if (!payload.Cup) payload.Cup = 'Z'

    const r: any = isEdit.value
      ? await api.actor.update({ actorId: Number((props.actor as any).ActorID), fields: payload })
      : await api.actor.create(payload)

    if (r?.ok) {
      ElMessage.success(isEdit.value ? '已保存' : '已新增演员')
      emit('saved', r.data)
      emit('update:modelValue', false)
    } else {
      ElMessage.error(r?.error || '保存失败')
    }
  } catch (e: any) {
    ElMessage.error('保存异常：' + (e?.message || String(e)))
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.three { display: flex; gap: var(--sp-2); width: 100%; }
.three :deep(.el-input-number) { flex: 1; }
.local-path {
  font-size: var(--fs-sm); color: var(--window-muted-fg); word-break: break-all;
  background: var(--sidebar-bg); padding: var(--sp-1) var(--sp-2); border-radius: 6px; width: 100%;
}
</style>
