<!-- 设置页 · 网络 / 代理 -->
<template>
  <div class="panel">
    <div class="panel-head">
      <div>
        <h3>网络 / 代理</h3>
        <p class="desc">爬虫与图片下载依赖此处的代理设置；修改后需重启应用才会对已有 HTTP 客户端生效。</p>
      </div>
    </div>

    <el-alert type="warning" show-icon :closable="false" style="margin-bottom:14px; max-width:820px"
      title="若刮削一直超时/失败，优先检查这里的代理配置与 HTTP 超时时间。" />

    <el-form :model="px" label-width="180px" class="form">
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
          <el-input v-model="proxyServer" placeholder="例如 127.0.0.1 或 proxy.example.com" style="width:360px" />
        </el-form-item>
        <el-form-item label="端口">
          <el-input-number v-model="px.Port" :min="0" :max="65535" style="width:180px" />
        </el-form-item>
        <el-divider content-position="left">认证（可选）</el-divider>
        <el-form-item label="用户名">
          <el-input v-model="proxyUser" placeholder="无需认证则留空" style="width:280px" />
        </el-form-item>
        <el-form-item label="密码">
          <el-input v-model="proxyPass" type="password" show-password placeholder="无需认证则留空" style="width:280px" />
        </el-form-item>
      </template>

      <el-divider />
      <el-form-item label="HTTP 超时 (秒)">
        <el-input-number v-model="px.HttpTimeout" :min="1" :max="300" style="width:180px" />
      </el-form-item>
      <el-form-item label="忽略证书校验">
        <el-switch v-model="win.IgnoreCertVal" />
      </el-form-item>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { ProxyConfigDefaults, WindowSettingsConfig } from '../../../electron/services/config-service';

const props = defineProps<{ px: ProxyConfigDefaults; win: WindowSettingsConfig }>();
const px = props.px;
const win = props.win;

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

<style scoped>
.panel-head { margin-bottom: 12px; }
.panel-head h3 { margin: 0 0 4px; font-size: var(--fs-lg); font-weight: var(--fw-semibold); }
.panel-head .desc { margin: 0; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }
.form { max-width: 760px; }
</style>
