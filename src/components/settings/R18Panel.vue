<template>
  <div class="r18-panel">
    <el-alert type="info" :closable="false" show-icon class="tip">
      数据来自你自备的 PostgreSQL 实例（已导入 r18 dotdev dump）。本模块只查询，不抓取网页；
      刮削时若未启用，将自动退为其它站点。
    </el-alert>

    <el-form :model="cfg" label-width="120px" class="form">
      <el-form-item label="启用数据源">
        <el-switch v-model="cfg.Enabled" />
        <span class="hint">关闭后刮削完全不走 r18，自动抓取退为其它站点</span>
      </el-form-item>

      <el-row :gutter="12">
        <el-col :span="16">
          <el-form-item label="主机 Host">
            <el-input v-model="cfg.Host" placeholder="localhost" />
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="端口">
            <el-input-number v-model="cfg.Port" :min="1" :max="65535" controls-position="right" class="full" />
          </el-form-item>
        </el-col>
      </el-row>

      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item label="用户名">
            <el-input v-model="cfg.User" placeholder="postgres" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="密码">
            <el-input v-model="cfg.Password" type="password" show-password placeholder="postgres 密码" />
          </el-form-item>
        </el-col>
      </el-row>

      <el-form-item label="数据库名">
        <el-input v-model="cfg.Database" placeholder="r18_db" />
      </el-form-item>

      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item label="语言偏好">
            <el-radio-group v-model="cfg.Language">
              <el-radio label="ja">日文优先</el-radio>
              <el-radio label="en">仅英文</el-radio>
            </el-radio-group>
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="优先尝试">
            <el-switch v-model="cfg.PreferFirst" active-text="优先" inactive-text="兜底" />
            <span class="hint">开启后 autoFetch 优先走 r18（~4ms 命中）</span>
          </el-form-item>
        </el-col>
      </el-row>

      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item label="连接超时(ms)">
            <el-input-number v-model="cfg.ConnectTimeoutMs" :min="1000" :step="1000" controls-position="right" class="full" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="查询超时(ms)">
            <el-input-number v-model="cfg.StatementTimeoutMs" :min="1000" :step="1000" controls-position="right" class="full" />
          </el-form-item>
        </el-col>
      </el-row>
    </el-form>

    <div class="actions">
      <el-button type="primary" :loading="testing" @click="onTest">测试连接</el-button>
      <el-button type="success" @click="onSave">保存</el-button>
      <span class="spacer" />
      <el-input v-model="probeVid" placeholder="试查番号，如 MIDV-123" class="probe-input" clearable @keyup.enter="onLookup" />
      <el-button :loading="looking" @click="onLookup">试查</el-button>
    </div>

    <el-alert v-if="testResult" :type="testResult.ok ? 'success' : 'error'" :closable="false" show-icon class="result">
      <template #title>{{ testResult.ok ? '连接成功' : '连接失败' }}</template>
      <div v-if="testResult.ok" class="result-body">
        <div>Schema 校验：通过 {{ testResult.schema?.passed }}/{{ testResult.schema?.total }}
          <span v-if="testResult.schema?.failures?.length">（失败 {{ testResult.schema.failures.length }}）</span>
        </div>
        <div v-if="testResult.stats">影片 {{ testResult.stats.videos }} 部 · 演员 {{ testResult.stats.actresses }} 位</div>
      </div>
      <div v-else>{{ testResult.error }}</div>
    </el-alert>

    <el-alert v-if="lookupResult" :type="lookupResult.ok ? 'success' : 'error'" :closable="false" show-icon class="result">
      <template #title>{{ lookupResult.ok ? '命中' : '未命中' }}</template>
      <div v-if="lookupResult.ok && lookupResult.result" class="result-body">
        <div>标题：{{ lookupResult.result.Title }}</div>
        <div>发售：{{ lookupResult.result.ReleaseDate }} · 时长：{{ lookupResult.result.Duration }} 分</div>
        <div>演员：{{ (lookupResult.result.ActorNames || []).join('、') }}</div>
        <div>类别：{{ (lookupResult.result.Genre || []).join('、') }}</div>
      </div>
      <div v-else>{{ lookupResult.error }}</div>
    </el-alert>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useApi } from '@/composables/use-api'
import { runAction } from '@/composables/use-async-action'
import { R18_CONFIG_DEFAULT, type R18Config } from '../../../electron/services/r18/types'

const { api, hasApi } = useApi()

const cfg = reactive<R18Config>({ ...R18_CONFIG_DEFAULT })
const testing = ref(false)
const looking = ref(false)
const probeVid = ref('')
const testResult = ref<any>(null)
const lookupResult = ref<any>(null)

onMounted(load)

async function load(): Promise<void> {
  if (!hasApi || !api?.config) return
  try {
    // config:get 返回 { ok, data } 信封，必须取 .data，否则会把 ok/data 两个键
    // 塞进配置对象，真正的字段一个都读不到
    const resp: any = await api.config.get('R18Config')
    const v = (resp?.ok ? resp.data : resp) as Partial<R18Config> | null
    if (v) Object.assign(cfg, v)
  } catch {
    /* 用默认值 */
  }
}

async function onTest(): Promise<void> {
  if (!hasApi || !api?.r18) return
  testing.value = true
  testResult.value = null
  // ⚠ r18:test 是扁平信封（{ ok, schema, stats, error }，没有 data 层），
  // 不能套 runAction —— 它只认 data，会把 schema / stats 整个丢掉。这里把异常
  // 折成一个 ok:false 的对象，让「连接失败」与「测试异常」走同一条提示路径。
  let r: any
  try { r = await api.r18.test({ ...cfg }) }
  catch (e: any) { r = { ok: false, error: e?.message || String(e) } }
  testing.value = false
  testResult.value = r
  if (!r?.ok) {
    ElMessage.error(`连接失败：${r?.error || '未知错误'}`)
    return
  }
  // 连接成功：自动开启数据源并持久化，避免「导入了库却仍提示未启用」的陷阱
  if (!cfg.Enabled) {
    cfg.Enabled = true
    try {
      if (api?.config) {
        await api.config.set('R18Config', { ...cfg })
        ElMessage.success('连接成功，已自动启用 R18 数据源')
        return
      }
    } catch { /* 保存失败不阻断，仍提示成功 */ }
  }
  ElMessage.success('连接成功')
}

async function onSave(): Promise<void> {
  if (!hasApi || !api?.config) { ElMessage.warning('当前环境不支持保存'); return }
  await runAction(() => api.config.set('R18Config', { ...cfg }), {
    label: '保存', success: '已保存 R18 配置',
  })
}

async function onLookup(): Promise<void> {
  if (!hasApi || !api?.r18) return
  const vid = probeVid.value.trim()
  if (!vid) { ElMessage.warning('请输入番号'); return }
  looking.value = true
  // ⚠ r18:lookup 返回扁平信封 { ok, result, error }（不是 { ok, data }），
  // 不能用 runAction —— 它只认 data，会把 result 整个丢掉。
  let r: any
  try { r = await api.r18.lookup(vid) }
  catch (e: any) { r = { ok: false, error: e?.message || String(e) } }
  looking.value = false
  lookupResult.value = r
  if (!r?.ok) ElMessage.error(`试查失败：${r?.error || '未知错误'}`)
}
</script>

<style scoped>
.r18-panel { max-width: 880px; }
.tip { margin-bottom: 16px; }
.form { margin-top: 4px; }
.full { width: 100%; }
.hint { margin-left: 10px; color: var(--el-text-color-secondary); font-size: var(--fs-sm); }
.actions { display: flex; align-items: center; gap: 10px; margin: 8px 0 16px; flex-wrap: wrap; }
.spacer { flex: 1; }
.probe-input { width: 220px; }
.result { margin-bottom: 12px; }
.result-body { font-size: var(--fs-base); line-height: 1.7; }
</style>
