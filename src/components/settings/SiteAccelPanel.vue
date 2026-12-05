<!--
  设置页 · 站点访问加速（方案 A 镜像池 / B DoH / C IP 兜底）
  默认全关：不配置时应用行为与改动前完全一致。
-->
<template>
  <div class="set-panel">
    <!-- 页面标题由 SettingsView 的 content-head 统一渲染，这里不再重复一遍「站点加速」 -->

    <!-- ===== A 镜像池 ===== -->
    <section class="set-card">
      <div class="set-card-hd"><span class="set-card-t">镜像域名池</span><span class="set-card-d">主域名失败后自动切换，30 秒生效</span></div>
      <div class="set-card-bd">
        <p class="sa-hint">这里显示的是<strong>当前生效的全部域名</strong>（内置 + 自动发现 + 自定义），按实测延迟排序。内置域名始终保留在池内，保存时只记录你新增的域名；删除内置项后保存会自动恢复。</p>
        <div v-for="f in mirrorFamilies" :key="f.id" class="sa-mirror-family">
          <div class="sa-mirror-hd">
            <div class="sa-mirror-title">
              <span class="sa-mirror-name">{{ f.label }}</span>
              <span v-if="preferredHostOf(f.id)" class="sa-preferred" :title="`当前实际使用的根地址：${preferredUrlOf(f.id)}`">首选 {{ preferredHostOf(f.id) }}</span>
            </div>
            <button type="button" class="sa-link" title="清空自定义与自动发现域名，只保留内置域名" @click="resetFamily(f)">恢复默认</button>
          </div>
          <el-input v-model="f.text" type="textarea" :rows="2" class="set-w-full"
            placeholder="https://域名（每行一个，第一项为首选）" />
        </div>
        <div class="sa-actions">
          <el-button size="small" type="primary" :loading="saving" @click="saveMirrors">保存</el-button>
          <el-button size="small" :loading="loadingHealth" title="刷新健康状态（失败次数为跨启动累计，仅保留近 24h 历史；成功不清零）" @click="loadHealth">健康状态</el-button>
        </div>
        <div v-if="health.length" class="sa-health">
          <div v-if="noMirrorFamilies.length" class="sa-nomirror-tip">
            {{ noMirrorFamilies.join('、') }} 的镜像域名池全部冷却中，请在上方镜像域名池补充备用域名
          </div>
          <div v-for="h in sortedHealth" :key="h.host" class="sa-health-row">
            <span class="sa-health-host">{{ h.family }} · {{ h.host }}</span>
            <span v-if="latText(h)" class="sa-health-lat">{{ latText(h) }}</span>
            <span
              class="sa-health-state"
              :class="h.noMirror ? 'is-nomirror' : (h.coolingMs > 0 ? 'is-cool' : (h.failures > 0 ? 'is-fail' : 'is-ok'))"
              :title="h.noMirror ? '族内全部镜像冷却中，请求保持原域名并按原有失败/降级逻辑处理' : (h.coolingMs > 0 ? '冷却中，请求会自动切到同族镜像' : (h.lastError ? `最近失败：${h.lastError}` : ''))">
              <template v-if="h.noMirror">族内镜像全部冷却</template>
              <template v-else-if="h.coolingMs > 0">冷却 {{ Math.ceil(h.coolingMs / 60000) }} 分</template>
              <template v-else-if="h.failures > 0">
                失败 {{ h.failures }} 次<span v-if="h.lastFailureAt" class="sa-health-when"> · {{ shortTime(h.lastFailureAt) }}</span>
              </template>
              <template v-else>正常</template>
            </span>
          </div>
        </div>
      </div>
    </section>

    <!-- ===== B DoH ===== -->
    <section class="set-card">
      <div class="set-card-hd"><span class="set-card-t">DNS over HTTPS</span><span class="set-card-d">重启后生效</span></div>
      <div class="set-card-bd">
        <div class="sa-row">
          <span class="sa-row-label">模式</span>
          <el-radio-group v-model="dohMode">
            <el-radio value="off">关闭</el-radio>
            <el-radio value="automatic">自动</el-radio>
            <el-radio value="secure">强制</el-radio>
          </el-radio-group>
        </div>
        <div v-if="dohMode !== 'off'" class="sa-row sa-row-top">
          <span class="sa-row-label">端点</span>
          <div class="sa-row-body">
            <el-input v-model="dohServersText" type="textarea" :rows="2" placeholder="每行一个 DoH 端点" />
            <button type="button" class="sa-link" @click="resetDoh">恢复默认端点</button>
          </div>
        </div>
        <div class="sa-actions">
          <el-button size="small" type="primary" :loading="saving" @click="saveDoh">保存</el-button>
        </div>
      </div>
    </section>

    <!-- ===== C 静态 IP 映射 ===== -->
    <section class="set-card">
      <div class="set-card-hd"><span class="set-card-t">静态 IP 映射</span><span class="set-card-d">在 DNS 层映射，重启后生效</span></div>
      <div class="set-card-bd">
        <div class="sa-row">
          <span class="sa-row-label">启用</span>
          <el-switch v-model="ipMapEnabled" @change="saveIpMapEnabled" />
        </div>
        <el-input v-model="ipMapText" type="textarea" :rows="3" class="set-w-full"
          placeholder="域名 = IP（每行一个，多个 IP 用逗号分隔）" />
        <div class="sa-actions">
          <el-button size="small" type="primary" :loading="saving" @click="saveIpMap">保存</el-button>
        </div>
      </div>
    </section>

    <!-- ===== D 自动收集 IP ===== -->
    <section class="set-card">
      <div class="set-card-hd"><span class="set-card-t">自动收集 IP</span><span class="set-card-d">直连成功时记录，达阈值自动应用</span></div>
      <div class="set-card-bd">
        <div class="sa-row">
          <span class="sa-row-label">开启</span>
          <el-switch v-model="autoIpCollect" @change="saveAutoIpSwitch" />
        </div>
        <p class="sa-hint">仅直连模式收集、代理模式跳过；同一 IP 命中 2 次以上才生效，7 天未访问自动过期。开启时自动启用上方 IP 映射，达阈值的 IP 重启后生效。</p>
        <div v-if="autoIpEntries.length" class="sa-health">
          <div v-for="e in autoIpEntries" :key="e.host + e.ip" class="sa-health-row">
            <span class="sa-health-host">{{ e.host }} → {{ e.ip }}</span>
            <span class="sa-health-state is-ok">命中 {{ e.hits }} 次</span>
          </div>
        </div>
        <p v-else class="sa-hint">暂无记录，开启后正常访问几次目标站点即可累积。</p>
        <div class="sa-actions">
          <el-button size="small" :loading="loadingAutoIp" @click="loadAutoIp">刷新</el-button>
          <el-button size="small" :disabled="!autoIpEntries.length" :loading="clearingAutoIp" @click="clearAutoIp">清空</el-button>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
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
type Health = {
  family: string; host: string; failures: number; coolingMs: number; latencyMs: number
  ewmaMs?: number; noMirror?: boolean; preferred?: boolean
  lastFailureAt?: number; lastError?: string
}
type AutoIpEntry = { host: string; ip: string; hits: number; at: number }
type MirrorFamily = {
  id: string
  label: string
  /** 内置镜像（仅作兜底；展示以网关快照为准，避免前后端 FAMILIES 漂移） */
  builtIn: string[]
  /** 输入框内容：网关当前生效的完整镜像池（内置 + 自动发现 + 自定义），可直接编辑 */
  text: string
}

/** 国内可达的公共 DoH 端点，作为默认填充（用户切到自动模式无需自己找端点） */
const DEFAULT_DOH_SERVERS = [
  'https://doh.pub/dns-query',
  'https://dns.alidns.com/dns-query',
]

const { api, hasApi } = useApi()
const saving = ref(false)
const loadingHealth = ref(false)
const loadingAutoIp = ref(false)
const clearingAutoIp = ref(false)

const dohMode = ref<AccelConfig['dohMode']>('off')
const dohServersText = ref(DEFAULT_DOH_SERVERS.join('\n'))
const mirrorFamilies = ref<MirrorFamily[]>([
  { id: 'javlib', label: 'JavLibrary', builtIn: ['https://www.c99i.com', 'https://www.h103n.com'], text: '' },
  { id: 'javdb', label: 'JavDB', builtIn: ['https://javdb580.com'], text: '' },
  { id: 'netflav', label: 'Netflav', builtIn: ['https://netflav5.com'], text: '' },
  // 【2026-11-29 盘点修复】javbus builtIn 必须与 site-gateway FAMILIES primary 同步
  //（11-25 primary 已改 www.javsee.bond，面板漏改）：预填/恢复默认若写 javbus.com，
  // 保存后会进入镜像池成为 failover 候选——而该域名在本环境不可能成功，只会白撞 15s。
  { id: 'javbus', label: 'JavBus', builtIn: ['https://www.javsee.bond'], text: '' },
])
const ipMapText = ref('')
const ipMapEnabled = ref(false)
const autoIpCollect = ref(false)
const health = ref<Health[]>([])
const autoIpEntries = ref<AutoIpEntry[]>([])

/** 取 URL 的 hostname（展示/判重统一口径，非法值回落原串） */
function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase() } catch { return String(url).toLowerCase() }
}
function hostLabel(url: string): string {
  try { return new URL(url).hostname } catch { return String(url).replace(/^https?:\/\//i, '').replace(/\/.*$/, '') }
}
/** 按 hostname 合并多组域名并去重；保留首个出现的完整 origin */
function mergeMirrorUrls(...groups: string[][]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const group of groups) {
    for (const raw of Array.isArray(group) ? group : []) {
      const v = String(raw || '').trim().replace(/\/+$/, '')
      if (!/^https?:\/\//i.test(v)) continue
      const key = hostOf(v)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(v)
    }
  }
  return out
}

/**
 * 【2026-12-05 修复】展示必须等于网关实际生效池，不能只读配置里的增量镜像。
 * 网关 snapshot() 已枚举 mirrorsOf(def)（内置 + 用户配置 + 自动发现，按延迟排序），
 * 优先用它同源展示；老主进程无快照数据时退回「内置 + 配置」合并，绝不再二选一。
 */
function setMirrorFamilies(m: Record<string, string[]>, snapshot: Health[] = []): void {
  for (const f of mirrorFamilies.value) {
    const saved = Array.isArray(m?.[f.id]) ? m[f.id] : []
    const fromGateway = snapshot.filter(h => h.family === f.id).map(h => h.host)
    f.text = mergeMirrorUrls(fromGateway, f.builtIn, saved).join('\n')
  }
}
function resetFamily(f: MirrorFamily): void {
  f.text = f.builtIn.join('\n')
}
/** 当前首选域名：以网关标注为准，旧快照按有效延迟第一项兜底 */
function preferredUrlOf(id: string): string {
  const marked = health.value.find(h => h.family === id && h.preferred)
  if (marked) return marked.host
  return sortedHealth.value.find(h => h.family === id)?.host || ''
}
function preferredHostOf(id: string): string {
  const url = preferredUrlOf(id)
  return url ? hostLabel(url) : ''
}
function resetDoh(): void {
  dohServersText.value = DEFAULT_DOH_SERVERS.join('\n')
}
/**
 * 输入框内容合并回 mirrors 配置：每行一个域名，只保留 http(s) 开头。
 * 内置域名不写回配置——网关 mergedMirrors 恒定注入内置项，写回只会导致配置固化旧域名、
 * 将来内置 primary 变更时无法生效。展示是「完整池」，存储仍保持「增量」语义。
 */
function mirrorsFromFamilies(): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const f of mirrorFamilies.value) {
    const builtInKeys = new Set(f.builtIn.map(hostOf))
    const list = f.text.split('\n')
      .map(s => s.trim().replace(/\/+$/, ''))
      .filter(s => /^https?:\/\//i.test(s))
      .filter(s => !builtInKeys.has(hostOf(s)))
    if (list.length) out[f.id] = list
  }
  return out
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
  dohServersText.value = (cfg.dohServers?.length ? cfg.dohServers : DEFAULT_DOH_SERVERS).join('\n')
  // 先取治理快照（内含网关枚举的完整镜像池），再用它填输入框，保证展示与真实生效池同源
  await loadHealth()
  setMirrorFamilies(cfg.mirrors, health.value)
  ipMapEnabled.value = !!cfg.ipMapEnabled
  autoIpCollect.value = !!cfg.autoIpCollect
  if (api?.discovery?.siteIpMap) {
    const map = await runActionData<Record<string, string>>(() => api.discovery.siteIpMap(), { silent: true })
    ipMapText.value = ipMapToText(map || {})
  }
  await loadAutoIp()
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
  const on = autoIpCollect.value
  const r = await runAction(() => api.discovery.setSiteAccelConfig({ autoIpCollect: on }), { silent: true, label: '保存自动收集开关' })
  if (!r.ok) { autoIpCollect.value = !on; return }
  // 「默认应用」：开启收集时同时启用 IP 映射（保留现有手动映射），
  // 这样达阈值的自动 IP 下次重启即生效，无需再手动点「应用并启用」。
  if (on && api?.discovery?.siteIpMap && api?.discovery?.setSiteIpMap) {
    const map = await runActionData<Record<string, string>>(() => api.discovery.siteIpMap(), { silent: true })
    const m = await runAction(() => api.discovery.setSiteIpMap({ map: map || {}, enabled: true }), { silent: true, label: '启用 IP 映射' })
    if (m.ok) ipMapEnabled.value = true
    else ElMessage.warning('自动收集已开启，但 IP 映射启用失败，请在「静态 IP 映射」中手动启用')
  }
}

async function clearAutoIp(): Promise<void> {
  if (!hasApi || !api?.discovery?.clearAutoIp) return
  clearingAutoIp.value = true
  try {
    const r = await runAction(() => api.discovery.clearAutoIp(), { label: '清空自动 IP' })
    if (r.ok) { ElMessage.success('已清空自动收集记录'); await loadAutoIp() }
  } finally { clearingAutoIp.value = false }
}

/** 健康行只显示时分，完整时间/失败原因放 title，避免卡片变宽 */
function shortTime(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 【⑩】族内按有效延迟升序展示（EWMA 优先，无样本排后）——仅排序，不改数据 */
const sortedHealth = computed(() => {
  const eff = (h: Health) => (h.ewmaMs && h.ewmaMs > 0 ? h.ewmaMs : (h.latencyMs && h.latencyMs > 0 ? h.latencyMs : Number.MAX_SAFE_INTEGER))
  return health.value.slice().sort((a, b) => eff(a) - eff(b))
})

/** 【⑩】族内全部镜像冷却的族标签 → 横幅提示「该补充备用域名了」 */
const noMirrorFamilies = computed(() => {
  const labels: Record<string, string> = { javlib: 'JavLibrary', javdb: 'JavDB', netflav: 'Netflav', javbus: 'JavBus' }
  const out: string[] = []
  for (const h of health.value) {
    if (!h.noMirror) continue
    const label = labels[h.family] || h.family
    if (!out.includes(label)) out.push(label)
  }
  return out
})

/** 【⑩】延迟徽标：最近一次实测 + EWMA 平均（无样本不显示） */
function latText(h: Health): string {
  const parts: string[] = []
  if (h.latencyMs && h.latencyMs > 0) parts.push(`最近 ${h.latencyMs}ms`)
  if (h.ewmaMs && h.ewmaMs > 0) parts.push(`均 ${h.ewmaMs}ms`)
  return parts.join(' · ')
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
  // 有默认端点，允许用户清空输入框（保存时回落到默认），不再强制拦截
  let servers = dohServersText.value.split('\n').map(s => s.trim()).filter(Boolean)
  if (dohMode.value !== 'off' && !servers.length) {
    servers = [...DEFAULT_DOH_SERVERS]
    dohServersText.value = servers.join('\n')
  }
  saving.value = true
  try {
    const r = await runAction(() => api.discovery.setSiteAccelConfig({ dohMode: dohMode.value, dohServers: servers }), { label: '保存 DoH 设置' })
    if (r.ok) ElMessage.success('DoH 设置已保存，重启应用后生效')
  } finally { saving.value = false }
}

/** 独立开关：只改 enabled，保留已填的手动映射 */
async function saveIpMapEnabled(): Promise<void> {
  if (!hasApi || !api?.discovery?.setSiteIpMap) return
  const on = ipMapEnabled.value
  const r = await runAction(() => api.discovery.setSiteIpMap({ map: textToIpMap(ipMapText.value), enabled: on }), { silent: true, label: '切换 IP 映射' })
  if (!r.ok) { ipMapEnabled.value = !on; return }
  if (on) ElMessage.success('IP 映射已启用，重启应用后生效')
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
.sa-mirror-hd { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.sa-mirror-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.sa-mirror-name { font-size: var(--fs-sm); font-weight: 600; color: var(--fg-base); }
.sa-preferred { padding: 1px 6px; border: 1px solid color-mix(in srgb, var(--fg-success) 35%, transparent); border-radius: var(--r-sm); color: var(--fg-success); font-size: var(--fs-2xs); white-space: nowrap; }
.sa-link { border: 0; background: none; padding: 0; font-size: var(--fs-2xs); color: var(--fg-accent); cursor: pointer; }
.sa-link:hover { text-decoration: underline; }
.sa-row { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; }
.sa-row-top { align-items: flex-start; }
.sa-row-label { flex: 0 0 var(--set-label-w); color: var(--fg-muted); font-size: var(--fs-sm); }
.sa-row-body { flex: 1; min-width: 0; }
.sa-row-body .sa-link { display: inline-block; margin-top: 4px; }
.sa-actions { display: flex; gap: 8px; margin-top: 10px; }
.sa-nomirror-tip { margin: 8px 0 4px; padding: 6px 10px; border: 1px dashed var(--fg-danger); border-radius: var(--r-sm); color: var(--fg-danger); font-size: 12px; line-height: 1.5; }
.sa-health { margin-top: 12px; border-top: 1px solid var(--border-color); padding-top: 8px; }
.sa-health-row { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; font-size: 12px; }
.sa-health-host { color: var(--fg-base); word-break: break-all; flex: 1; min-width: 0; }
.sa-health-lat { white-space: nowrap; color: var(--fg-muted); font-variant-numeric: tabular-nums; }
.sa-health-state { white-space: nowrap; }
.sa-health-state.is-ok { color: var(--fg-success); }
.sa-health-state.is-fail { color: var(--fg-warning); }
.sa-health-state.is-cool { color: var(--fg-warning); }
.sa-health-state.is-nomirror { color: var(--fg-danger); font-weight: 600; }
.sa-health-when { color: var(--fg-muted); }
</style>
