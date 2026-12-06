<!--
  设置页 · 影片预告（Javxy 个人口令）
  对齐油猴脚本 3.4.0：预告片接口从内置 token 改为用户个人口令 Bearer 鉴权。
  口令在 Javxy 账号中心签发（jxk_xxx.xxx 格式），本面板负责：填写/验证/清除，
  以及查看账号状态与服务端预告中转开关。
-->
<template>
  <div class="set-panel javxy-panel">
    <div class="blk">
      <div class="blk-hd">
        <span class="blk-title">Javxy 个人口令</span>
        <el-tag :type="state.hasToken ? (state.status?.state === 'valid' ? 'success' : 'warning') : 'info'" size="small" effect="plain">
          {{ state.hasToken ? (state.status?.state === 'valid' ? '已验证' : '已填写') : '未设置' }}
        </el-tag>
      </div>
      <div class="step-body">
        <p class="javxy-note">
          脚本 3.4 起预告片接口要求个人口令。请在
          <a href="#" @click.prevent="openAccount">Javxy 账号中心</a>
          注册登录并创建口令（需开通 media 权限），填入下方后即可在详情弹窗播放预告片。
        </p>

        <div class="javxy-row">
          <span class="javxy-lb">个人口令</span>
          <el-input
            v-model="tokenInput"
            type="password"
            show-password
            size="small"
            placeholder="jxk_xxxxxxxxxxxxxxxx.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
            style="max-width: 480px"
            @keyup.enter="save"
          />
        </div>

        <div class="javxy-acts">
          <el-button type="primary" size="small" :loading="saving" :disabled="!tokenInput.trim()" @click="save">保存并验证</el-button>
          <el-button size="small" :disabled="!state.hasToken" :loading="clearing" @click="clear">清除口令</el-button>
          <el-button size="small" :loading="probing" @click="probe">检测预告中转</el-button>
        </div>

        <p v-if="message" class="javxy-msg" :class="messageKind">{{ message }}</p>

        <div v-if="state.status?.state === 'valid'" class="javxy-status ok">
          <el-icon><CircleCheck /></el-icon>
          <span>账号 {{ state.status.displayName || '已验证' }} · 口令有效</span>
        </div>
        <div v-else-if="state.hasToken" class="javxy-status warn">
          <el-icon><WarningFilled /></el-icon>
          <span>口令已保存但尚未验证通过，点「保存并验证」确认。</span>
        </div>

        <div v-if="proxy" class="javxy-proxy">
          <span>预告中转：</span>
          <el-tag :type="proxy.available ? 'success' : 'info'" size="small" effect="plain">
            {{ proxy.available ? '已开启' : (proxy.closed ? '已关闭' : '不可用') }}
          </el-tag>
          <span v-if="proxy.reason" class="javxy-proxy-reason">{{ proxy.reason }}</span>
        </div>
      </div>
    </div>

    <div class="blk">
      <div class="blk-hd"><span class="blk-title">说明</span></div>
      <ul class="javxy-help">
        <li>口令仅保存在本机，用于向 Javxy 请求预告片地址，不会上传到第三方。</li>
        <li>未填口令时仍可匿名查询，但额度受限，部分预告片会取不到。</li>
        <li>口令失效/权限变更时，预告片弹窗会直接提示原因，回到这里更新即可。</li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { CircleCheck, WarningFilled } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { runActionData } from '@/composables/use-async-action';

const { api, hasApi } = useApi();

const state = reactive<{
  hasToken: boolean;
  accountUrl: string;
  status: { state: string; displayName?: string; checkedAt: number } | null;
}>({ hasToken: false, accountUrl: 'https://javxy.cc.cd/account', status: null });
const tokenInput = ref('');
const saving = ref(false);
const clearing = ref(false);
const probing = ref(false);
const message = ref('');
const messageKind = ref<'ok' | 'err' | ''>('');
const proxy = ref<{ available: boolean; closed: boolean; reason?: string } | null>(null);

function say(text: string, kind: 'ok' | 'err'): void {
  message.value = text;
  messageKind.value = kind;
}

async function reload(): Promise<void> {
  if (!hasApi || !api?.discovery?.javxyAccount) return;
  const r = await runActionData(() => api.discovery.javxyAccount());
  if (r) {
    state.hasToken = !!r.hasToken;
    state.accountUrl = String(r.accountUrl || state.accountUrl);
    state.status = r.status || null;
  }
}

async function save(): Promise<void> {
  if (!hasApi) { ElMessage.warning('当前环境不支持保存口令'); return; }
  saving.value = true;
  say('', 'ok');
  try {
    const r = await runActionData(() => api.discovery.javxySetToken({ token: tokenInput.value.trim() }));
    if (r?.ok) {
      tokenInput.value = '';
      say(`口令已保存并验证成功${r.displayName ? `（${r.displayName}）` : ''}。`, 'ok');
      await reload();
    } else {
      say(r?.error || '验证失败，请检查口令是否正确。', 'err');
      await reload();
    }
  } finally {
    saving.value = false;
  }
}

async function clear(): Promise<void> {
  try {
    await ElMessageBox.confirm('确认清除本机保存的 Javxy 口令？清除后只能匿名查询预告片。', '清除口令', { type: 'warning' });
  } catch { return; }
  clearing.value = true;
  try {
    await runActionData(() => api.discovery.javxyClearToken());
    tokenInput.value = '';
    proxy.value = null;
    say('口令已清除。', 'ok');
    await reload();
  } finally {
    clearing.value = false;
  }
}

async function probe(): Promise<void> {
  if (!hasApi) return;
  probing.value = true;
  try {
    const r = await runActionData(() => api.discovery.javxyProxyStatus());
    if (r) proxy.value = r;
  } finally {
    probing.value = false;
  }
}

function openAccount(): void {
  try {
    // 账号中心用系统浏览器打开（走用户已登录的会话）
    void api?.app?.openExternal?.(state.accountUrl);
  } catch { /* ignore */ }
}

onMounted(() => { void reload(); });
</script>

<style scoped>
.javxy-panel .blk { margin-bottom: 14px; }
.javxy-note { margin: 0 0 14px; font-size: 12px; line-height: 1.7; color: var(--el-text-color-secondary); }
.javxy-note a { color: var(--el-color-primary); }
.javxy-row { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.javxy-lb { width: 68px; flex: none; font-size: 12px; color: var(--el-text-color-regular); }
.javxy-acts { display: flex; gap: 8px; flex-wrap: wrap; }
.javxy-msg { margin: 10px 0 0; font-size: 12px; }
.javxy-msg.ok { color: var(--el-color-success); }
.javxy-msg.err { color: var(--el-color-danger); }
.javxy-status { display: flex; align-items: center; gap: 6px; margin-top: 12px; font-size: 12px; }
.javxy-status.ok { color: var(--el-color-success); }
.javxy-status.warn { color: var(--el-color-warning); }
.javxy-proxy { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 12px; color: var(--el-text-color-regular); }
.javxy-proxy-reason { color: var(--el-text-color-secondary); }
.javxy-help { margin: 0; padding-left: 18px; font-size: 12px; line-height: 1.9; color: var(--el-text-color-secondary); }
</style>
