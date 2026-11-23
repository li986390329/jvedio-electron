<!--
  设置页 · 站点访问加速（方案 A 镜像池 / B DoH / C IP 兜底）
  默认全关：不配置时应用行为与改动前完全一致。
-->
<template>
  <div class="set-panel">
    <div class="set-head">
      <div>
        <h3 class="set-head-t">站点访问加速</h3>
        <p class="set-head-d">为发现页常用的境外站点提供镜像轮换、DNS 加密解析与静态 IP 兜底。三项默认关闭，按需开启。</p>
      </div>
    </div>

    <el-alert
      class="set-alert"
      type="info"
      show-icon
      :closable="false"
      title="这些手段只加速「能连上」的站点，无法突破网络层的完全封锁；请遵守当地法律法规。" />

    <!-- ===== A 镜像池 ===== -->
    <section class="set-card">
      <div class="set-card-hd"><span class="set-card-t">镜像域名池</span><span class="set-card-d">主域名连续失败 2 次后冷却 10 分钟，自动切到下一个</span></div>
      <div class="set-card-bd">
        <p class="sa-hint">每行一个域名，<b>第一项为首选</b>；留空 = 用内置默认。<code>javlib</code> 内置 3 个可直接轮换；<code>javdb</code> / <code>netflav</code> 内置只有 1 个，必须在这里填入备用域名才会真正切换。</p>
        <div v-for="f in mirrorFamilies" :key="f.id" class="sa-mirror-family">
          <div class="sa-mirror-hd">
            <span class="sa-mirror-name">{{ f.label }}</span>
            <span class="sa-mirror-tag" :class="f.builtIn.length > 1 ? 'is-multi' : 'is-single'">
              {{ f.builtIn.length > 1 ? `内置 ${f.builtIn.length} 个可轮换` : '内置仅 1 个 · 填备用域名才切换' }}
            </span>
          </div>
          <el-input
            v-model="f.text"
            type="textarea"
            :rows="2"
            class="set-w-full"
            :placeholder="f.placeholder" />
          <p class="sa-mirror-effective">当前生效：{{ effectiveMirrors(f).join(' → ') }}</p>
        </div>
        <div class="sa-actions">
          <el-button size="small" type="primary" :loading="saving" @click="saveMirrors">保存镜像池</el-button>
          <el-button size="small" :loading="loadingHealth" @click="loadHealth">刷新健康状态</el-button>
        </div>
        <div v-if="health.length" class="sa-health">
          <div v-for="h in health" :key="h.host" class="sa-health-row">
            <span class="sa-health-host">{{ h.family }} · {{ h.host }}</span>
            <span class="sa-health-state" :class="h.coolingMs > 0 ? 'is-cool' : 'is-ok'">
              {{ h.coolingMs > 0 ? `冷却 ${Math.ceil(h.coolingMs / 60000)} 分钟` : `正常 · ${h.failures} 次失败` }}
            </span>
          </div>
        </div>
      </div>
    </section>

    <!-- ===== B DoH ===== -->
    <section class="set-card">
      <div class="set-card-hd"><span class="set-card-t">DNS over HTTPS</span><span class="set-card-d">仅对 Chromium 网络栈生效</span></div>
      <div class="set-card-bd">
        <el-form label-width="var(--set-label-w)" class="set-form">
          <el-form-item label="解析模式">
            <el-radio-group v-model="dohMode">
              <el-radio value="off">关闭（默认）</el-radio>
              <el-radio value="automatic">自动（失败回退系统 DNS）</el-radio>
              <el-radio value="secure">强制（不推荐）</el-radio>
            </el-radio-group>
          </el-form-item>
          <el-form-item label="DoH 端点">
            <el-input
              v-model="dohServersText"
              class="set-w-full"
              placeholder="https://your-doh.example/dns-query（每行一个）" />
          </el-form-item>
        </el-form>
        <p class="sa-hint">强制模式在你当前网络实测更慢（QUIC 被干扰），除非你清楚后果，否则用「自动」。端点需重启应用生效。</p>
        <div class="sa-actions">
          <el-button size="small" type="primary" :loading="saving" @click="saveDoh">保存 DoH 设置</el-button>
        </div>
      </div>
    </section>

    <!-- ===== C IP 兜底 ===== -->
    <section class="set-card">
      <div class="set-card-hd"><span class="set-card-t">静态 IP 映射</span><span class="set-card-d">在 DNS 层映射，保持域名与证书</span></div>
      <div class="set-card-bd">
        <el-form label-width="var(--set-label-w)" class="set-form">
          <el-form-item label="启用映射">
            <el-switch v-model="ipMapEnabled" />
          </el-form-item>
        </el-form>
        <p class="sa-hint">格式 <code>域名 = IP</code>，每行一个；多个 IP 用逗号分隔。修改后需重启应用生效。</p>
        <el-input
          v-model="ipMapText"
          type="textarea"
          :rows="4"
          class="set-w-full"
          placeholder="www.c99i.com = 1.2.3.4" />
        <div class="sa-actions">
          <el-button size="small" type="primary" :loading="saving" @click="saveIpMap">保存 IP 映射</el-button>
        </div>

        <div class="sa-autoip">
          <div class="sa-autoip-hd">
            <div>
              <span class="sa-autoip-t">自动收集 IP</span>
              <span class="set-card-d">直连成功时自动记录解析 IP</span>
            </div>
            <el-switch v-model="autoIpCollect" @change="saveAutoIpSwitch" />
          </div>
          <p class="sa-hint">直连且开启后，访问上方站点成功时自动记录域名解析到的 IP。同一 IP 命中 2 次以上才可用，7 天未访问自动过期。代理模式不会收集。</p>
          <div v-if="autoIpEntries.length" class="sa-health">
            <div v-for="e in autoIpEntries" :key="e.host + e.ip" class="sa-health-row">
              <span class="sa-health-host">{{ e.host }} → {{ e.ip }}</span>
              <span class="sa-health-state is-ok">命中 {{ e.hits }} 次</span>
            </div>
          </div>
          <p v-else class="sa-hint">暂无收集记录。开启后正常访问几次上述站点即可累积。</p>
          <div class="sa-actions">
            <el-button size="small" :loading="loadingAutoIp" @click="loadAutoIp">刷新记录</el-button>
            <el-button size="small" type="primary" :disabled="!autoIpEntries.length" :loading="applyingAutoIp" @click="applyAutoIp">应用到映射并启用</el-button>
            <el-button size="small" :disabled="!autoIpEntries.length" :loading="clearingAutoIp" @click="clearAutoIp">清空</el-button>
          </div>
          <p class="sa-hint">「应用」把达阈值的自动 IP 合入手动映射（手动项优先）并启用，重启后生效。</p>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useApi } from '@/composables/use-api'
import { runAction, runActionData } from '@/composables/use-async-action'

type AccelConfig = {
  dohMode: 'off' | 'automatic' | 'secure'
  dohServers: string[]
  mirrors: Record<string, string[]>
  ipMapEnabled: boolean
  autoIpCollect: boolean
}
type Health = { family: string; host: string; failures: number; coolingMs: number; latencyMs: number }
type AutoIpEntry = { host: string; ip: string; hits: number; at: number }
type MirrorFamily = {
  id: string
  label: string
  /** 内置镜像（只读展示）；与 site-gateway.service.ts 的 FAMILIES 同源 */
  builtIn: string[]
  /** 用户输入的镜像（每行一个），空 = 用内置 */
  text: string
  placeholder: string
}

const { api, hasApi } = useApi()
const saving = ref(false)
const loadingHealth = ref(false)
const loadingAutoIp = ref(false)
const applyingAutoIp = ref(false)
const clearingAutoIp = ref(false)

const dohMode = ref<AccelConfig['dohMode']>('off')
const dohServersText = ref('')
// 三个站族的输入框；builtIn 与 site-gateway.service.ts 的 FAMILIES 保持一致（仅作提示用）
const mirrorFamilies = ref<MirrorFamily[]>([
  {
    id: 'javlib', label: 'JavLibrary',
    builtIn: ['https://www.c99i.com', 'https://www.h103n.com', 'https://www.javsee.bond'],
    text: '', placeholder: 'https://www.c99i.com\nhttps://www.h103n.com\nhttps://www.javsee.bond',
  },
  {
    id: 'javdb', label: 'JavDB',
    builtIn: ['https://javdb580.com'],
    text: '', placeholder: 'https://javdb580.com\nhttps://你的备用域名.com',
  },
  {
    id: 'netflav', label: 'Netflav',
    builtIn: ['https://netflav5.com'],
    text: '', placeholder: 'https://netflav5.com\nhttps://你的备用域名.com',
  },
])
const ipMapText = ref('')
const ipMapEnabled = ref(false)
const autoIpCollect = ref(false)
const health = ref<Health[]>([])
const autoIpEntries = ref<AutoIpEntry[]>([])

/** 把配置里的 mirrors 分配到三个站族输入框；没配的留空（=用内置默认） */
function setMirrorFamilies(m: Record<string, string[]>): void {
  for (const f of mirrorFamilies.value) {
    f.text = Array.isArray(m?.[f.id]) ? m[f.id].join('\n') : ''
  }
}
/** 把三个输入框合并回 mirrors 配置：每行一个域名，只保留 http(s) 开头 */
function mirrorsFromFamilies(): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const f of mirrorFamilies.value) {
    const list = f.text.split('\n').map(s => s.trim().replace(/\/+$/, '')).filter(s => /^https?:\/\//i.test(s))
    if (list.length) out[f.id] = list
  }
  return out
}
/** 当前实际生效的镜像：用户输入优先，否则内置 */
function effectiveMirrors(f: MirrorFamily): string[] {
  const list = f.text.split('\n').map(s => s.trim().replace(/\/+$/, '')).filter(s => /^https?:\/\//i.test(s))
  return list.length ? list : f.builtIn
}
function textToIpMap(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const i = line.indexOf('=')
    if (i < 0) continue
    const key = line.slice(0, i).trim()
    const val = line.slice(i + 1).trim()
    if (key && val) out[key] = val
  }
  return out
}
function ipMapToText(m: Record<string, string>): string {
  return Object.entries(m || {}).map(([k, v]) => `${k} = ${v}`).join('\n')
}

async function loadConfig(): Promise<void> {
  if (!hasApi || !api?.discovery?.siteAccelConfig) return
  const cfg = await runActionData<AccelConfig>(() => api.discovery.siteAccelConfig(), { silent: true })
  if (!cfg) return
  dohMode.value = cfg.dohMode || 'off'
  dohServersText.value = (cfg.dohServers || []).join('\n')
  setMirrorFamilies(cfg.mirrors)
  ipMapEnabled.value = !!cfg.ipMapEnabled
  autoIpCollect.value = !!cfg.autoIpCollect
  if (api?.discovery?.siteIpMap) {
    const map = await runActionData<Record<string, string>>(() => api.discovery.siteIpMap(), { silent: true })
    ipMapText.value = ipMapToText(map || {})
  }
  await Promise.all([loadHealth(), loadAutoIp()])
}

async function loadAutoIp(): Promise<void> {
  if (!hasApi || !api?.discovery?.autoIpPool) return
  loadingAutoIp.value = true
  try {
    const pool = await runActionData<Record<string, Record<string, { hits: number; at: number }>>>(() => api.discovery.autoIpPool(), { silent: true })
    const entries: AutoIpEntry[] = []
    for (const [host, ips] of Object.entries(pool || {})) {
      for (const [ip, rec] of Object.entries(ips || {})) {
        entries.push({ host, ip, hits: rec?.hits || 0, at: rec?.at || 0 })
      }
    }
    entries.sort((a, b) => b.hits - a.hits || b.at - a.at)
    autoIpEntries.value = entries
  } finally {
    loadingAutoIp.value = false
  }
}

async function saveAutoIpSwitch(): Promise<void> {
  if (!hasApi || !api?.discovery?.setSiteAccelConfig) return
  const r = await runAction(() => api.discovery.setSiteAccelConfig({ autoIpCollect: autoIpCollect.value }), { silent: true, label: '保存自动收集开关' })
  if (!r.ok) autoIpCollect.value = !autoIpCollect.value   // 失败回滚开关
}

async function clearAutoIp(): Promise<void> {
  if (!hasApi || !api?.discovery?.clearAutoIp) return
  clearingAutoIp.value = true
  try {
    const r = await runAction(() => api.discovery.clearAutoIp(), { label: '清空自动 IP' })
    if (r.ok) { ElMessage.success('已清空自动收集记录'); await loadAutoIp() }
  } finally { clearingAutoIp.value = false }
}

async function applyAutoIp(): Promise<void> {
  if (!hasApi || !api?.discovery?.applyAutoIp) return
  applyingAutoIp.value = true
  try {
    const r = await runAction(() => api.discovery.applyAutoIp(), { label: '应用自动 IP' })
    if (r.ok) {
      ElMessage.success(`已应用 ${r.data?.applied ?? 0} 个域名的自动 IP，重启后生效`)
      if (api?.discovery?.siteIpMap) {
        const map = await runActionData<Record<string, string>>(() => api.discovery.siteIpMap(), { silent: true })
        ipMapText.value = ipMapToText(map || {})
      }
      ipMapEnabled.value = true
    }
  } finally { applyingAutoIp.value = false }
}

async function loadHealth(): Promise<void> {
  if (!hasApi || !api?.discovery?.siteHealth) return
  loadingHealth.value = true
  try {
    health.value = (await runActionData<Health[]>(() => api.discovery.siteHealth(), { silent: true })) || []
  } finally {
    loadingHealth.value = false
  }
}

async function saveMirrors(): Promise<void> {
  if (!hasApi || !api?.discovery?.setSiteAccelConfig) return
  saving.value = true
  try {
    const r = await runAction(() => api.discovery.setSiteAccelConfig({ mirrors: mirrorsFromFamilies() }), { label: '保存镜像池' })
    if (r.ok) { ElMessage.success('镜像池已保存，最多 30 秒后生效（无需重启）'); await loadHealth() }
  } finally { saving.value = false }
}

async function saveDoh(): Promise<void> {
  if (!hasApi || !api?.discovery?.setSiteAccelConfig) return
  if (dohMode.value !== 'off' && !dohServersText.value.trim()) {
    ElMessage.warning('请至少填写一个 DoH 端点')
    return
  }
  saving.value = true
  try {
    const servers = dohServersText.value.split('\n').map(s => s.trim()).filter(Boolean)
    const r = await runAction(() => api.discovery.setSiteAccelConfig({ dohMode: dohMode.value, dohServers: servers }), { label: '保存 DoH 设置' })
    if (r.ok) ElMessage.success('DoH 设置已保存，重启应用后生效')
  } finally { saving.value = false }
}

async function saveIpMap(): Promise<void> {
  if (!hasApi || !api?.discovery?.setSiteIpMap) return
  saving.value = true
  try {
    const r = await runAction(
      () => api.discovery.setSiteIpMap({ map: textToIpMap(ipMapText.value), enabled: ipMapEnabled.value }),
      { label: '保存 IP 映射' },
    )
    if (r.ok) ElMessage.success(`已保存 ${r.data?.count ?? 0} 条映射，重启应用后生效`)
  } finally { saving.value = false }
}

onMounted(() => { void loadConfig() })
</script>

<style scoped>
.sa-hint { margin: 4px 0 10px; color: var(--fg-muted); font-size: 12px; line-height: 1.6; }
.sa-hint code { color: var(--fg-accent); }
.sa-hint b { color: var(--fg-base); font-weight: 600; }
.set-w-full { width: 100%; }
.sa-mirror-family { margin-bottom: 14px; padding: 10px 12px; border: 1px solid var(--divider-color); border-radius: var(--r-md); }
.sa-mirror-hd { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.sa-mirror-name { font-size: var(--fs-sm); font-weight: 600; color: var(--fg-base); }
.sa-mirror-tag { font-size: var(--fs-2xs); line-height: 1; padding: 3px 6px; border-radius: var(--r-sm); }
.sa-mirror-tag.is-multi { color: var(--fg-success); background: color-mix(in srgb, var(--fg-success) 12%, transparent); }
.sa-mirror-tag.is-single { color: var(--fg-warning); background: color-mix(in srgb, var(--fg-warning) 12%, transparent); }
.sa-mirror-effective { margin: 6px 0 0; font-size: var(--fs-xs); color: var(--fg-muted); word-break: break-all; }
.sa-actions { display: flex; gap: 8px; margin-top: 10px; }
.sa-health { margin-top: 12px; border-top: 1px solid var(--border-color); padding-top: 8px; }
.sa-health-row { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; font-size: 12px; }
.sa-health-host { color: var(--fg-base); word-break: break-all; }
.sa-health-state { white-space: nowrap; }
.sa-health-state.is-ok { color: var(--fg-success); }
.sa-health-state.is-cool { color: var(--fg-warning); }
.sa-autoip { margin-top: 16px; border-top: 1px solid var(--border-color); padding-top: 12px; }
.sa-autoip-hd { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.sa-autoip-t { color: var(--fg-base); font-weight: 600; margin-right: 8px; }
</style>
