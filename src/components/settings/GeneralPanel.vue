<!--
  设置页 · 通用
  【结构】三张分组卡片：外观 / 窗口与调试 / 外接磁盘。
  之前是一整条 el-form 被 el-divider 切成三段 —— 分隔线只切出顺序、切不出层级，
  换成卡片后「哪几个开关属于同一件事」一眼可见。
-->
<template>
  <div class="set-panel">
    <!-- ===== 外观 ===== -->
    <section class="set-card">
      <div class="set-card-hd">
        <span class="set-card-t">外观</span>
        <span class="set-card-d">主题色与卡片宽度即时生效，无需重启</span>
      </div>
      <div class="set-card-bd">
        <el-form :model="general" label-width="var(--set-label-w)" class="set-form">
          <el-form-item label="语言">
            <el-select v-model="general.CurrentLanguage" class="set-w-md">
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
                :aria-label="`主题色：${a.label}`"
                :aria-pressed="appStore.themeAccent === a.key"
                @click="onAccentChange(a.key)">
                <el-icon v-if="appStore.themeAccent === a.key" :size="14"><Check /></el-icon>
              </button>
              <span class="accent-name">
                {{ THEME_ACCENTS.find(a => a.key === appStore.themeAccent)?.label }}
              </span>
            </div>
          </el-form-item>

          <el-form-item label="卡片尺寸">
            <el-slider v-model="general.cardWidth" :min="120" :max="360" class="card-width-slider" />
            <span class="set-hint-inline ds-num"
              title="布局基准刻度：网格视图按 75%、紧凑网格按 50% 换算成列宽下限；数值越大卡片越大、列数越少">
              {{ general.cardWidth }}
            </span>
          </el-form-item>
        </el-form>
      </div>
    </section>

    <!-- ===== 窗口与调试 ===== -->
    <section class="set-card">
      <div class="set-card-hd">
        <span class="set-card-t">窗口与调试</span>
      </div>
      <div class="set-card-bd">
        <el-form :model="win" label-width="var(--set-label-w)" class="set-form">
          <el-form-item label="关闭到任务栏"><el-switch v-model="win.CloseToTaskBar" /></el-form-item>
          <el-form-item label="托盘通知">
            <el-switch v-model="win.TrayNotifications" />
            <span class="set-hint-inline">任务全部完成 / 外接盘插拔时弹出系统通知（仅窗口隐藏时提醒盘变化）</span>
          </el-form-item>
          <el-form-item label="图片缓存"><el-switch v-model="win.ImageCache" /></el-form-item>
          <el-form-item label="调试模式"><el-switch v-model="win.Debug" /></el-form-item>
          <el-form-item label="视频播放器路径">
            <el-input v-model="win.VideoPlayerPath" class="set-w-path" placeholder="留空使用系统默认播放器">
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
            <span class="set-hint-inline">
              {{ win.UseInternalPlayer
                ? '使用自研播放器窗口播放（支持播放记录与续播进度）'
                : '使用系统默认或上方指定的外部播放器' }}
            </span>
          </el-form-item>
          <el-form-item v-if="win.UseInternalPlayer">
            <p class="set-hint">
              <el-icon :size="13"><InfoFilled /></el-icon>
              <span>
                内置播放器不支持的格式会自动提示，可随时点播放器窗口顶部的「用外部播放器打开」
                退回这里配置的播放器（留空则为系统默认）。
              </span>
            </p>
          </el-form-item>
          <el-form-item v-if="win.UseInternalPlayer" label="左右键快进">
            <el-input-number
              v-model="win.PlayerSeekSeconds"
              class="set-w-num"
              :min="1" :max="120" :step="1" :precision="0"
              controls-position="right" />
            <span class="set-hint-inline ds-num">秒（1~120，默认 5）· ← 快退 / → 快进；↑ / ↓ 调整音量</span>
          </el-form-item>
        </el-form>
      </div>
    </section>

    <!-- ===== 外接磁盘 ===== -->
    <section class="set-card">
      <div class="set-card-hd">
        <span class="set-card-t">外接磁盘</span>
      </div>
      <div class="set-card-bd">
        <el-form :model="drive" label-width="var(--set-label-w)" class="set-form">
          <el-form-item label="拔盘自动隐藏">
            <el-switch
              v-model="drive.AutoHide"
              active-text="自动隐藏"
              inactive-text="不隐藏" />
            <span class="set-hint-inline">
              开启后，已扫描过但当前拔出的移动硬盘 / U 盘上的影片会被自动隐藏，
              避免库中混入「有路径却打不开」的条目；磁盘插回后自动恢复。
            </span>
          </el-form-item>
        </el-form>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { FolderOpened, Check, InfoFilled } from '@element-plus/icons-vue';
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
  // 注意：文件选择框**不要**用 runAction —— 用户点「取消」时 handler 回的是
  // { ok:false, data:null }，会被统一提示当成失败弹一条错误。取消不是错误。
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
/* 滑块不要顶满整行：给右侧数值留出稳定位置，拖动时数字也不会跟着跑 */
.card-width-slider { flex: 1 1 auto; min-width: 160px; max-width: 260px; }

/* 主题色色板 */
.accent-picker { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.accent-dot {
  width: 26px; height: 26px;
  border-radius: 50%;
  border: none;
  padding: 0;
  cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  color: #fff;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, .12);
  transition:
    transform var(--dur-fast) var(--ease-spring),
    outline-color var(--dur-fast) var(--ease-standard);
}
.accent-dot:hover { transform: scale(1.1); }
.accent-dot:focus-visible { outline: 2px solid var(--window-fg); outline-offset: 2px; }
.accent-dot.active {
  outline: 2px solid var(--dot-color);
  outline-offset: 2px;
}
.accent-name { font-size: var(--fs-sm); color: var(--window-muted-fg); }
</style>
