<!-- 设置页 · 下载（含截图 / FFmpeg） -->
<template>
  <div class="panel">
    <div class="panel-head">
      <div>
        <h3>下载</h3>
        <p class="desc">刮削时自动下载哪些资源，以及是否覆盖本地已编辑的内容。</p>
      </div>
    </div>

    <el-alert type="info" show-icon :closable="false" style="margin-bottom:14px; max-width:820px"
      title="注意：开启「覆盖已存在信息」后重新下载会丢失本地编辑过的标题/简介，建议保持关闭。" />

    <el-form :model="dl" label-width="180px" class="form">
      <el-form-item label="下载影片信息"><el-switch v-model="dl.DownloadInfo" /></el-form-item>
      <el-form-item label="下载缩略图"><el-switch v-model="dl.DownloadThumbNail" /></el-form-item>
      <el-form-item label="下载海报（大图）"><el-switch v-model="dl.DownloadPoster" /></el-form-item>
      <el-form-item label="下载预览图组"><el-switch v-model="dl.DownloadPreviewImage" /></el-form-item>
      <el-form-item label="下载演员头像"><el-switch v-model="dl.DownloadActor" /></el-form-item>
      <el-form-item label="覆盖已存在信息"><el-switch v-model="dl.OverrideInfo" /></el-form-item>
    </el-form>

    <el-divider content-position="left">截图 / FFmpeg</el-divider>
    <el-form :model="ff" label-width="180px" class="form">
      <el-form-item label="FFmpeg 路径">
        <el-input v-model="ffmpegPath" placeholder="留空则尝试从 PATH 查找" style="width:420px">
          <template #append>
            <el-button :icon="FolderOpened" @click="onPickFfmpeg" />
          </template>
        </el-input>
      </el-form-item>
      <el-form-item label="线程数">
        <el-input-number v-model="ff.ThreadNum" :min="1" :max="16" style="width:160px" />
      </el-form-item>
      <el-form-item label="单部截图数量">
        <el-input-number v-model="ff.ScreenShotNum" :min="1" :max="20" style="width:160px" />
      </el-form-item>
      <el-form-item label="跳过开头（分钟）">
        <el-input-number v-model="ff.ScreenShotIgnoreStart" :min="0" :max="60" style="width:160px" />
      </el-form-item>
      <el-form-item label="跳过结尾（分钟）">
        <el-input-number v-model="ff.ScreenShotIgnoreEnd" :min="0" :max="60" style="width:160px" />
      </el-form-item>
      <el-form-item label="导入后自动截图"><el-switch v-model="ff.ScreenShotAfterImport" /></el-form-item>
      <el-form-item label="存在时跳过截图"><el-switch v-model="ff.SkipExistScreenShot" /></el-form-item>
    </el-form>

    <el-divider content-position="left">GIF</el-divider>
    <el-form :model="ff" label-width="180px" class="form">
      <el-form-item label="存在时跳过 GIF"><el-switch v-model="ff.SkipExistGif" /></el-form-item>
      <el-form-item label="GIF 宽度 (px)">
        <el-input-number v-model="ff.GifWidth" :min="120" :max="800" style="width:160px" />
      </el-form-item>
      <el-form-item label="GIF 自动高度"><el-switch v-model="ff.GifAutoHeight" /></el-form-item>
      <el-form-item label="GIF 高度 (px)">
        <el-input-number v-model="ff.GifHeight" :min="80" :max="600" :disabled="ff.GifAutoHeight" style="width:160px" />
      </el-form-item>
      <el-form-item label="GIF 时长 (秒)">
        <el-input-number v-model="ff.GifDuration" :min="1" :max="30" style="width:160px" />
      </el-form-item>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { ElMessage } from 'element-plus';
import { FolderOpened } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { DownloadConfigDefaults, FFmpegConfigDefaults } from '../../../electron/services/config-service';

const props = defineProps<{ dl: DownloadConfigDefaults; ff: FFmpegConfigDefaults }>();
const dl = props.dl;
const ff = props.ff;

const { api, hasApi } = useApi();

/** FFmpeg 路径允许为 null（用系统 PATH），这里做一层 string 桥接 */
const ffmpegPath = computed<string>({
  get: () => ff.Path ?? '',
  set: (v: string) => { ff.Path = v && v.trim() ? v : null; },
});

async function onPickFfmpeg(): Promise<void> {
  if (!hasApi) return;
  try {
    const r: any = await api.dialog.openFile({
      title: '选择 ffmpeg.exe',
      filters: [{ name: 'ffmpeg', extensions: ['exe'] }, { name: '所有文件', extensions: ['*'] }],
    });
    if (r?.ok && r.data) ffmpegPath.value = String(r.data);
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
</style>
