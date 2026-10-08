<!--
  设置页 · 网络 / 代理
  【结构】两张卡片：代理（含认证）/ 请求。
  原来「认证（可选）」是一个 el-divider，和代理主设置平级；
  放进同一张卡片里作为子段，才知道它是代理配置的一部分。
-->
<template>
  <div class="set-panel">
    <div class="set-head">
      <div>
        <h3 class="set-head-t">网络 / 代理</h3>
        <p class="set-head-d">爬虫与图片下载依赖此处的代理设置；修改后需重启应用才会对已有 HTTP 客户端生效。</p>
      </div>
    </div>

    <el-alert
      class="set-alert"
      type="warning"
      show-icon
      :closable="false"
      title="若刮削一直超时 / 失败，优先检查这里的代理配置与 HTTP 超时时间。" />

    <!-- ===== 代理 ===== -->
    <section class="set-card">
      <div class="set-card-hd">
        <span class="set-card-t">代理</span>
        <span class="set-card-d">
          {{ PROXY_MODE_TEXT[px.ProxyMode] || '' }}
        </span>
      </div>
      <div class="set-card-bd">
        <el-form :model="px" label-width="var(--set-label-w)" class="set-form">
          <el-form-item label="代理模式">
            <el-radio-group v-model="px.ProxyMode">
              <el-radio :value="0">不使用代理</el-radio>
              <el-radio :value="1">跟随系统</el-radio>
              <el-radio :value="2">自定义</el-radio>
            </el-radio-group>
          </el-form-item>

          <template v-if="px.ProxyMode === 2">
            <el-form-item label="代理类型">
              <el-radio-group v-model="px.ProxyType">
                <el-radio :value="0">HTTP</el-radio>
                <el-radio :value="1">SOCKS5</el-radio>
              </el-radio-group>
            </el-form-item>
            <el-form-item label="服务器地址">
              <el-input
                v-model="proxyServer"
                class="set-w-lg"
                placeholder="例如 127.0.0.1 或 proxy.example.com" />
            </el-form-item>
            <el-form-item label="端口">
              <el-input-number v-model="px.Port" :min="0" :max="65535" class="set-w-num" />
            </el-form-item>
            <el-form-item label="用户名">
              <el-input v-model="proxyUser" class="set-w-md" placeholder="无需认证则留空" />
            </el-form-item>
            <el-form-item label="密码">
              <el-input
                v-model="proxyPass"
                type="password"
                show-password
                class="set-w-md"
                placeholder="无需认证则留空" />
            </el-form-item>
          </template>
        </el-form>
      </div>
    </section>

    <!-- ===== 请求 ===== -->
    <section class="set-card">
      <div class="set-card-hd"><span class="set-card-t">请求</span></div>
      <div class="set-card-bd">
        <el-form :model="px" label-width="var(--set-label-w)" class="set-form">
          <el-form-item label="HTTP 超时 (秒)">
            <el-input-number v-model="px.HttpTimeout" :min="1" :max="300" class="set-w-num" />
          </el-form-item>
          <el-form-item label="忽略证书校验">
            <el-switch v-model="win.IgnoreCertVal" />
            <span class="set-hint-inline">自建证书的代理节点需要开启，否则握手会失败</span>
          </el-form-item>
        </el-form>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { ProxyConfigDefaults, WindowSettingsConfig } from '../../../electron/services/config-service';

const props = defineProps<{ px: ProxyConfigDefaults; win: WindowSettingsConfig }>();
const px = props.px;
const win = props.win;

/** 卡片标题右侧的状态摘要：不点开也能知道当前走的是哪条路 */
const PROXY_MODE_TEXT: Record<number, string> = {
  0: '当前：直连',
  1: '当前：跟随系统代理',
  2: '当前：自定义代理',
};

// 这几个字段在库里允许为 null，表单控件需要 string，做一层桥接
const proxyServer = computed<string>({
  get: () => px.Server ?? '',
  set: (v: string) => { px.Server = v && v.trim() ? v : null; },
});
const proxyUser = computed<string>({
  get: () => px.UserName ?? '',
  set: (v: string) => { px.UserName = v && v.trim() ? v : null; },
});
const proxyPass = computed<string>({
  get: () => px.Password ?? '',
  set: (v: string) => { px.Password = v && v.trim() ? v : null; },
});
</script>
