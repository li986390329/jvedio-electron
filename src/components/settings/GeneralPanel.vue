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
      <el-form-item label="外观模式">
        <el-radio-group
          :model-value="appStore.themeDark ? 'dark' : 'light'"
          @update:model-value="onModeChange">
          <el-radio-button value="dark">深色</el-radio-button>
          <el-radio-button value="light">浅色</el-radio-button>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="主题色">
        <div class="accent-picker">
          <button
            v-for="a in THEME_ACCENTS"
            :key="a.key"
            type="button"
            class="accent-dot"
            :class="{ active: appStore.themeAccent === a.key }"
            :style="{ background: a.color, '--dot-color': a.color }"
            :title="a.label"
            @click="onAccentChange(a.key)">
            <el-icon v-if="appStore.themeAccent === a.key" :size="14"><Check /></el-icon>
          </button>
          <span class="accent-name">
            {{ THEME_ACCENTS.find(a => a.key === appStore.themeAccent)?.label }}
          </span>
        </div>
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
      <el-form-item label="播放器">
        <el-switch
          v-model="win.UseInternalPlayer"
          active-text="内置播放器"
          inactive-text="系统/外部播放器" />
        <span class="hint">
          {{ win.UseInternalPlayer
            ? '使用自研播放器窗口播放（支持播放记录与续播进度）'
            : '使用系统默认或上方指定的外部播放器' }}
        </span>
      </el-form-item>
      <el-form-item v-if="win.UseInternalPlayer">
        <span class="hint">
          提示：内置播放器不支持的格式会自动提示，可随时点播放器窗口顶部的
          「用外部播放器打开」退回这里配置的播放器（留空则为系统默认）。
        </span>
      </el-form-item>
    </el-form>

    <el-divider content-position="left">外接磁盘</el-divider>
    <el-form :model="drive" label-width="140px" class="form">
      <el-form-item label="拔盘自动隐藏">
        <el-switch
          v-model="drive.AutoHide"
          active-text="自动隐藏"
          inactive-text="不隐藏" />
        <span class="hint">
          开启后，已扫描过但当前拔出的移动硬盘 / U 盘上的影片会被自动隐藏，避免库中混入「有路径却打不开」的条目；
          磁盘插回后自动恢复。关闭则立即恢复此前被隐藏的影片。
        </span>
      </el-form-item>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { FolderOpened, Check } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { useAppStore } from '@/stores/app.store';
import { THEME_ACCENTS } from '@/utils/theme';
import type { ThemeAccent } from '@/utils/theme';
import type { WindowSettingsConfig, DriveConfigDefaults } from '../../../electron/services/config-service';

const props = defineProps<{
  general: { CurrentLanguage: string; dark: boolean; cardWidth: number };
  win: WindowSettingsConfig;
  drive: DriveConfigDefaults;
}>();
const general = props.general;
const win = props.win;
const drive = props.drive;

const { api, hasApi } = useApi();
const appStore = useAppStore();

/** 切换深色 / 浅色 */
function onModeChange(val: any): void {
  appStore.setThemeMode(val === 'dark');
}

/** 切换主题色 */
function onAccentChange(key: ThemeAccent): void {
  appStore.setThemeAccent(key);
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
.panel-head h3 { margin: 0 0 4px; font-size: var(--fs-lg); font-weight: var(--fw-semibold); }
.panel-head .desc { margin: 0; font-size: var(--fs-sm); color: var(--window-muted-fg); }
.form { max-width: 760px; }

/* 设置项右侧的补充说明 */
.hint {
  margin-left: 10px;
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
  line-height: 1.5;
}

/* 主题色色板 */
.accent-picker { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.accent-dot {
  width: 26px; height: 26px;
  border-radius: 50%;
  border: none;
  padding: 0;
  cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  color: #fff;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, .12);
  transition: transform .12s, outline-color .12s;
}
.accent-dot:hover { transform: scale(1.1); }
.accent-dot.active {
  outline: 2px solid var(--dot-color);
  outline-offset: 2px;
}
.accent-name { font-size: var(--fs-sm); color: var(--window-muted-fg); }
</style>
