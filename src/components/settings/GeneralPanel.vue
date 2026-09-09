<!-- 设置页 · 通用 -->
<template>
  <div class="panel">
    <div class="panel-head">
      <div>
        <h3>通用</h3>
        <p class="desc">界面语言、主题、卡片宽度与播放器路径等基础选项。</p>
      </div>
    </div>

    <el-form :model="general" label-width="140px" class="form">
      <el-form-item label="语言">
        <el-select v-model="general.CurrentLanguage" style="width:180px">
          <el-option label="简体中文" value="zh-CN" />
          <el-option label="English" value="en-US" />
          <el-option label="日本語" value="ja-JP" />
        </el-select>
      </el-form-item>
      <el-form-item label="深色模式">
        <el-switch v-model="general.dark" @change="onDarkToggle" />
      </el-form-item>
      <el-form-item label="卡片宽度">
        <el-slider v-model="general.cardWidth" :min="120" :max="360" />
      </el-form-item>
    </el-form>

    <el-divider content-position="left">窗口与调试</el-divider>
    <el-form :model="win" label-width="140px" class="form">
      <el-form-item label="关闭到任务栏"><el-switch v-model="win.CloseToTaskBar" /></el-form-item>
      <el-form-item label="图片缓存"><el-switch v-model="win.ImageCache" /></el-form-item>
      <el-form-item label="调试模式"><el-switch v-model="win.Debug" /></el-form-item>
      <el-form-item label="视频播放器路径">
        <el-input v-model="win.VideoPlayerPath" placeholder="留空使用系统默认播放器" style="width:420px">
          <template #append>
            <el-button :icon="FolderOpened" @click="onPickPlayer" />
          </template>
        </el-input>
      </el-form-item>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { FolderOpened } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { WindowSettingsConfig } from '../../../electron/services/config-service';

const props = defineProps<{
  general: { CurrentLanguage: string; dark: boolean; cardWidth: number };
  win: WindowSettingsConfig;
}>();
const general = props.general;
const win = props.win;

const { api, hasApi } = useApi();

function onDarkToggle(val: boolean): void {
  const html = document.documentElement;
  if (val) html.classList.add('dark'); else html.classList.remove('dark');
  try { window.api?.window?.setTitleBarOverlay?.(val); } catch { /* ignore */ }
}

async function onPickPlayer(): Promise<void> {
  if (!hasApi) return;
  try {
    const r: any = await api.dialog.openFile({
      title: '选择视频播放器可执行文件',
      filters: [{ name: '可执行文件', extensions: ['exe', 'lnk'] }, { name: '所有文件', extensions: ['*'] }],
    });
    if (r?.ok && r.data) win.VideoPlayerPath = String(r.data);
  } catch (e: any) {
    ElMessage.error(String(e?.message || e));
  }
}
</script>

<style scoped>
.panel-head { margin-bottom: 12px; }
.panel-head h3 { margin: 0 0 4px; font-size: 17px; font-weight: 600; }
.panel-head .desc { margin: 0; font-size: 12px; color: var(--window-muted-fg); }
.form { max-width: 760px; }
</style>
